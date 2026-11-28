/**
 * 引擎管理：扫描 GGUF、算显存、起停 llama-server。
 *
 * 设计参考（LM Studio 闭源，但那三样是公开的）：
 *   - llama.cpp 的启动参数与显存模型（它就是 LM Studio 的后端）
 *   - `lms load --context-length / --gpu / --parallel` 的调参面
 *   - Bionic 打包里的引擎/模型分层（同团队，本机可读）
 *
 * 这里不含任何具体机器路径：引擎二进制与模型目录全部来自插件配置。
 */

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'

/** KV 元素类型 -> 每元素字节数（llama.cpp 的块量化开销已折算）。 */
const KV_BYTES = { f16: 2, q8_0: 1.0625, q4_0: 0.5625 }

/** 运行时工作区预留（llama.cpp 的 compute buffer 等），MiB。 */
const WORKSPACE_MIB = 512

/** GGUF 元数据类型 -> 宽度。 */
const GV = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 7: 1, 10: 8, 11: 8, 12: 8, 6: 4 }

/**
 * 读一个 GGUF 的头部元数据。上限 64 MB（大模型 tokenizer 表很长）。
 * @param {string} file - GGUF 路径。
 * @returns {object} 架构、层数、注意力头、原生上下文、量化等。
 */
export function readGguf(file) {
  const size = fs.statSync(file).size
  // 大模型的 tokenizer 表可能几十 MB，8MB 会在 kv 表中间断掉。
  const cap = Math.min(size, 64 * 1024 * 1024)
  const buf = Buffer.alloc(cap)
  const fd = fs.openSync(file, 'r')
  try {
    fs.readSync(fd, buf, 0, cap, 0)
  } finally {
    fs.closeSync(fd)
  }
  if (buf.toString('ascii', 0, 4) !== 'GGUF') return { ok: false, reason: '不是 GGUF' }

  let o = 4
  const version = buf.readUInt32LE(o)
  o += 4
  o += 8 // tensor_count
  const kvCount = Number(buf.readBigUInt64LE(o))
  o += 8

  const str = () => {
    const n = Number(buf.readBigUInt64LE(o))
    o += 8
    const v = buf.toString('utf8', o, o + n)
    o += n
    return v
  }
  const skip = (t) => {
    if (t === 8) return str()
    if (t === 9) {
      const it = buf.readUInt32LE(o)
      o += 4
      const n = Number(buf.readBigUInt64LE(o))
      o += 8
      for (let i = 0; i < n; i++) skip(it)
      return undefined
    }
    o += GV[t] ?? 0
    return undefined
  }

  const meta = Object.create(null)
  for (let i = 0; i < kvCount && o < buf.length; i++) {
    const key = str()
    const t = buf.readUInt32LE(o)
    o += 4
    if (t === 8) {
      const v = str()
      if (/general\.(name|architecture|file_type)/.test(key)) meta[key] = v
      // 能力标记：模板里有没有工具调用 / 思考段；元数据里有没有视觉编码器。
      else if (key === 'tokenizer.chat_template') meta.__template = v
      else if (/^(clip\.|vision\.)/.test(key) || /vision_encoder|has_vision|image_token/.test(key)) meta.__vision = true
    } else if (t === 9) {
      skip(9)
    } else if (t === 6) {
      o += 4
    } else if (t === 12) {
      o += 8
    } else {
      const w = GV[t] ?? 0
      const v = w === 8 ? Number(buf.readBigUInt64LE(o)) : w === 4 ? buf.readUInt32LE(o) : w === 2 ? buf.readUInt16LE(o) : buf.readUInt8(o)
      if (/\.(context_length|block_count|attention\.head_count|attention\.head_count_kv|attention\.key_length|attention\.value_length|embedding_length)$/.test(key)) {
        meta[key] = v
      }
      o += w
    }
  }

  const arch = meta['general.architecture'] ?? ''
  const pick = (name) => meta[`${arch}.${name}`]
  const layers = pick('block_count') ?? 0
  const heads = pick('attention.head_count') ?? 0
  const kvHeadsRaw = pick('attention.head_count_kv')
  // head_count_kv 可能是数组（逐层不同），取最大值做保守估计。
  const kvHeads = Array.isArray(kvHeadsRaw) ? Math.max(...kvHeadsRaw) : (kvHeadsRaw ?? heads)
  const embed = pick('embedding_length') ?? 0
  const headDim = heads > 0 ? Math.round(embed / heads) : (pick('attention.key_length') ?? 0)

  // 能力标记：模板里有没有工具调用 / 思考段；元数据里有没有视觉编码器。
  const tpl = meta.__template ?? ''
  // 模板读不到（解析中断）时给 null = 未知，别误报成「不支持」。
  const tools = tpl === '' ? null : /<tool_call>|tool_calls|<tool_call/.test(tpl)
  const thinking = tpl === '' ? null : /<think|reasoning_content/.test(tpl)
  const visionByKey = meta.__vision === true
  let hasSiblingMmproj = false
  try {
    hasSiblingMmproj = fs.readdirSync(path.dirname(file)).some((f) => /^mmproj.*\.gguf$/i.test(f))
  } catch {
    hasSiblingMmproj = false
  }
  const visionByArch = /vl$|vision|llava|internvl|minicpmv|gemma3|molmo|pixtral/i.test(String(arch ?? ''))
  delete meta.__template
  delete meta.__vision

  return {
    ok: true,
    tools,
    thinking,
    vision: visionByKey || visionByArch || hasSiblingMmproj,
    version,
    arch,
    name: meta['general.name'] ?? path.basename(file, '.gguf'),
    layers,
    heads,
    kvHeads: Number(kvHeads) || 0,
    headDim: Number(headDim) || 0,
    contextTrain: Number(pick('context_length')) || 0,
    bytes: size,
  }
}

/**
 * 一个 token 的 KV 字节数。
 * @param {object} g - readGguf 的结果。
 * @param {string} kvType - f16 / q8_0 / q4_0。
 * @returns {number} 每 token 字节数（未知结构时返回 0）。
 */
export function kvBytesPerToken(g, kvType) {
  const per = KV_BYTES[kvType] ?? KV_BYTES.f16
  if (!g?.layers || !g?.kvHeads || !g?.headDim) return 0
  return g.layers * 2 * g.kvHeads * g.headDim * per
}

/**
 * 显存预算。跟 LM Studio 那个 "Estimated Memory Usage" 同一个模型：
 * 权重 + KV 池 + 工作区，对比实测空闲。
 * @param {object} g - GGUF 元数据。
 * @param {{context:number, kvType:string, parallel:number, freeMiB:number, gpuLayers:number, totalLayers:number}} opts
 * @returns {object} 分项与合计。
 */
/**
 * 估算 compute buffer 占用：与权重同数量级的经验比例。
 * 依据两次真机实测：4.79 GB 模型（16k / q4_0）实际用 6309 MiB，
 * 扣掉权重 4795 + KV 648 后约 866 MiB，故系数取 0.075。
 * @param {number} weightsMiB - 上到 GPU 的权重大小。
 * @returns {number} 工作区 MiB。
 */
function unitsPerBatchMiB(weightsMiB) {
  return 512 + weightsMiB * 0.075
}

export function estimate(g, opts) {
  const { context, kvType, parallel, freeMiB, gpuLayers, totalLayers } = opts
  const weightsMiB = (g.bytes / 1048576) * (totalLayers > 0 ? gpuLayers / totalLayers : 1)
  const kvMiB = (kvBytesPerToken(g, kvType) * context * Math.max(1, parallel)) / 1048576
  // 工作区（compute buffer 等）跟模型大小相关：实测 4.7 GB 模型约需 1.5 GB。
  // 写死 512 MiB 会低估约 1 GB，于是“装得下”会骗人。
  const workspaceMiB = Math.min(2560, Math.max(512, Math.round(unitsPerBatchMiB(weightsMiB))))
  const totalMiB = Math.round(weightsMiB + kvMiB + workspaceMiB)
  return {
    weightsMiB: Math.round(weightsMiB),
    kvMiB: Math.round(kvMiB),
    workspaceMiB,
    totalMiB,
    freeMiB: Math.round(freeMiB),
    fits: totalMiB <= freeMiB,
    shortfallMiB: Math.max(0, totalMiB - Math.round(freeMiB)),
  }
}

/**
 * 查显卡型号、总量与空闲显存。
 * @returns {Promise<object>} 失败时 ok:false，不抛。
 */
export function gpuInfo() {
  return new Promise((resolve) => {
    execFile(
      'nvidia-smi',
      ['--query-gpu=name,memory.total,memory.free', '--format=csv,noheader,nounits'],
      { windowsHide: true, timeout: 8000 },
      (error, stdout) => {
        if (error) return resolve({ ok: false, reason: String(error.message ?? error) })
        const line = String(stdout).trim().split(/\r?\n/)[0] ?? ''
        const [name, total, free] = line.split(',').map((s) => s.trim())
        const totalMiB = Number(total)
        const freeMiB = Number(free)
        if (!Number.isFinite(totalMiB)) return resolve({ ok: false, reason: 'nvidia-smi 输出无法解析' })
        resolve({ ok: true, name, totalMiB, freeMiB })
      },
    )
  })
}

/** 递归找出目录下的 .gguf。 */
export function findModels(dirs) {
  const out = []
  const walk = (dir, depth) => {
    if (depth > 6) return
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const p = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(p, depth + 1)
      else if (entry.name.toLowerCase().endsWith('.gguf')) out.push(p)
    }
  }
  for (const d of dirs) walk(d, 0)
  return out
}

/** 探测某个端口的 OpenAI 服务是否活着。 */
export function probe(port, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const req = http.get(
      { host: '127.0.0.1', port, path: '/v1/models', timeout: timeoutMs },
      (res) => {
        let body = ''
        res.on('data', (c) => (body += c))
        res.on('end', () => {
          try {
            const j = JSON.parse(body)
            resolve({ ready: res.statusCode === 200, models: (j.data ?? []).map((m) => m.id) })
          } catch {
            resolve({ ready: res.statusCode === 200, models: [] })
          }
        })
      },
    )
    req.on('timeout', () => req.destroy())
    req.on('error', () => resolve({ ready: false, models: [] }))
  })
}
