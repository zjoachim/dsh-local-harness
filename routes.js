/**
 * 引擎管理的 HTTP API + 起停控制。
 *
 * 配置来源分两层：
 *   1) 包内 cordis.patch.yml 的 config.engine —— 只放可移植的默认值（端口、上下文、KV）
 *   2) 用户目录里的设置文件 —— 放机器相关的东西（引擎二进制、模型目录）
 *
 * 为什么这样分：包要能被别人直接装，绝对不能写死某台机器的绝对路径。
 * 面板负责写第 2 层，所以换机器只需要在界面里改路径，不用碰配置文件。
 */

import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { estimate, findModels, gpuInfo, probe, readGguf } from './engine.js'
import { startProxy } from './proxy.js'

const PREFIX = '/local-harness/api'

/** 供宿主侧按需调用（请求失败时即时加载引擎）。注册时填充。 */
/**
 * 加载完立刻用上次的 system 提示做一次 1-token 预热，让 KV 缓存先持有这段前缀。
 * 失败只记日志（预热是优化，不是功能）。
 */
async function warmUpPrompt(port, log) {
  try {
    const file = path.join(os.homedir(), '.dsh', 'local-harness-warmup.json')
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
    const system = typeof saved?.system === 'string' ? saved.system : ''
    if (system.length < 200) return
    const res = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'warmup',
        messages: [{ role: 'system', content: system }, { role: 'user', content: 'ok' }],
        max_tokens: 1,
        temperature: 0,
      }),
      signal: AbortSignal.timeout(120000),
    })
    if (res.ok) log('预热：已把上次的 system 提示（' + system.length + ' 字符）灌进 KV 缓存，首轮不必重算')
  } catch (error) {
    log('预热跳过：' + String(error?.message ?? error))
  }
}
export const engineControl = {
  load: null,
  status: null,
  settings: null,
  /** sessionId -> 最近一次请求用的 provider，供面板判断要不要显示 token/s。 */
  providers: new Map(),
}

/** 模型元数据缓存：路径 -> 元数据（GGUF 头部不会中途变）。 */
const metaCache = new Map()

function json(res, status, body) {
  if (res.writableEnded) return
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

async function readBody(req) {
  let raw = ''
  for await (const chunk of req) raw += chunk
  if (raw === '') return {}
  try {
    return JSON.parse(raw)
  } catch {
    return {}
  }
}

function killTree(pid) {
  if (!pid) return
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true })
    else process.kill(pid, 'SIGKILL')
  } catch {
    /* 可能已经不在了 */
  }
}

function expandHome(value) {
  return typeof value === 'string' ? value.replace(/^~(?=$|[\\/])/, os.homedir()) : ''
}

/** KV 类型白名单。 */
function kvSafe(value) {
  const v = String(value ?? '').trim()
  return v === 'f16' || v === 'q8_0' || v === 'q4_0' ? v : undefined
}

/**
 * 注册引擎管理接口。
 * @param ctx - 插件上下文（要 webServer）。
 * @param cfg - 插件配置（config.engine 为可移植默认值）。
 * @param log - 状态日志函数。
 * @returns {() => void} 注销函数。
 */

/**
 * 读 provider 里声明的 contextWindow。
 * 为什么需要：provider 不声明时 DSH 按 1,000,000 处理，于是从不压缩历史，
 * 一路涨到撞上引擎真实的 -c 才报 400。面板要按这里声明的值给默认。
 * @param {string} patchPath - profile 的 cordis.patch.yml。
 * @returns {Record<string, number>} 模型 id → 窗口。
 */
function readDeclaredWindows(patchPath) {
  try {
    const text = fs.readFileSync(patchPath, 'utf8')
    const map = {}
    let current = null
    for (const line of text.split(/\r?\n/)) {
      const idMatch = /^\s*-\s*id:\s*(\S+)\s*$/.exec(line)
      if (idMatch !== null) { current = idMatch[1]; continue }
      const winMatch = /^\s*contextWindow:\s*(\d+)\s*$/.exec(line)
      if (winMatch !== null && current !== null) {
        map[current] = Number(winMatch[1])
        current = null
      }
    }
    return map
  } catch {
    return {}
  }
}
/**
 * 从 profile patch 里读出本地 provider 的 baseURL。
 * 用途：判断用户到底把 provider 指到了引擎(5000)还是转发层(5001)。
 * 没走转发层时，图片翻译/压缩/退化剔除全部失效 —— 面板必须能说清这件事。
 * @param {string} patchPath
 * @returns {string} 找不到返回空串
 */
function readProviderBaseUrl(patchPath) {
  try {
    const text = fs.readFileSync(patchPath, 'utf8')
    const lines = text.split(/\r?\n/)
    let inLocal = false
    for (const line of lines) {
      if (/^\s{4,}local:\s*$/.test(line)) inLocal = true
      else if (inLocal && /^\s{0,4}\S/.test(line)) inLocal = false
      const m = /^\s*baseURL:\s*(\S+)\s*$/.exec(line)
      if (m !== null && inLocal) return m[1]
    }
    return ''
  } catch {
    return ''
  }
}
export function registerEngineApi(ctx, cfg, log, toolInventory, onSettingsChanged) {
  const engineCfg = cfg.engine ?? {}

  const settingsPath =
    expandHome(engineCfg.settingsPath) || path.join(os.homedir(), '.dsh', 'local-harness-settings.json')
  const engineLogPath =
    expandHome(engineCfg.logPath) || path.join(os.homedir(), '.dsh', 'local-engine.log')
  const modelStatePath =
    expandHome(engineCfg.statePath) || path.join(os.homedir(), '.dsh', 'local-harness-models.json')

  const readJson = (file, fallback) => {
    try {
      const value = JSON.parse(fs.readFileSync(file, 'utf8'))
      return value !== null && typeof value === 'object' ? value : fallback
    } catch {
      return fallback
    }
  }
  const writeJson = (file, data) => {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, JSON.stringify(data, null, 2))
      return true
    } catch (error) {
      log(`写设置失败 ${file}: ${error?.message ?? error}`)
      return false
    }
  }

  /** 每次读盘：面板改了设置立刻生效，不需要重启。 */
  const settings = () => {
    const s = readJson(settingsPath, {})
    const dirs = Array.isArray(s.modelsDirs) ? s.modelsDirs.filter((d) => typeof d === 'string' && d !== '') : null
    return {
      binary: typeof s.binary === 'string' && s.binary !== '' ? s.binary : (engineCfg.binary ?? ''),
      modelsDirs: dirs ?? (Array.isArray(engineCfg.modelsDirs) ? engineCfg.modelsDirs : []),
      port: Number(s.port) > 0 ? Number(s.port) : Number(engineCfg.port) || 5000,
      defaultContext: Number(engineCfg.defaultContext) || 16384,
      // 默认上下文策略：模型最大值 / 自定义
      contextMode: s.contextMode === 'custom' ? 'custom' : 'model-max',
      customContext: Number(s.customContext) > 0 ? Number(s.customContext) : (Number(engineCfg.defaultContext) || 8192),
      // 加载保护：off / loose / balanced / strict
      guardrail: ['off', 'loose', 'balanced', 'strict'].includes(s.guardrail) ? s.guardrail : 'loose',
      allowEnforce: s.allowEnforce === true,
      // 空闲多少分钟后自动卸载；0 = 不自动卸。
      ttlMinutes: Number(s.ttlMinutes) > 0 ? Number(s.ttlMinutes) : 0,
      // 插件启动时把上次用的模型直接拉起来；省掉“没加载就发请求 → 一直重试”。
      autoLoad: s.autoLoad === true,
    // 自定义对话模板（模型的 GGUF 没带工具模板时用这个补上）
      chatTemplateFile: typeof s.chatTemplateFile === 'string' ? s.chatTemplateFile : '',
      // 自动选上下文时的下限（防止为了塞进显存把窗口压到没法用）
      minContext: Number(s.minContext) > 0 ? Number(s.minContext) : 2048,
      // /v1 转发层（默认关）：开了之后把 provider 指向 proxyPort 才能拿到 think 分离。
      proxyEnabled: s.proxyEnabled === true,
      proxyPort: Number(s.proxyPort) > 0 ? Number(s.proxyPort) : 5001,
      // 自动带同类目录下的 mmproj（视觉模型需要）
      mmprojAuto: s.mmprojAuto !== false,
      // 工具结果瘦身：本地会话里超过这个字符数就截断（0 = 关）
      toolResultLimit: Number(s.toolResultLimit) > 0 ? Number(s.toolResultLimit) : 8000,
      // 渐进式工具暴露：按当前对话只下发最相关的几个工具
      progressiveTools: s.progressiveTools === true,
      progressiveTopK: Number(s.progressiveTopK) > 0 ? Number(s.progressiveTopK) : 6,
      // 转发层行为开关（默认开；关掉就退回「原样转发」）
      stripImagePrompt: s.stripImagePrompt !== false,
      pruneDegenerate: s.pruneDegenerate !== false,
      // 调绘图工具前是否卸载引擎给显存让路（默认关：重载有失败风险）
      yieldVram: s.yieldVram === true,
      // 把每次请求体落盘（调试用，含图片 base64，默认关）
      debugDump: s.debugDump === true,
      // agent 侧三个防护（A 循环检测 / B 畸形调用重试 / C 输出预算封顶）
      loopGuard: s.loopGuard !== false,
      retryMalformedToolCall: s.retryMalformedToolCall !== false,
      maxTokensCap: Number(s.maxTokensCap) > 0 ? Number(s.maxTokensCap) : 4096,
      // 流水线模式：off 不加约束 / auto 只在带工具时加 / on 一律加
      pipelineMode: ['off', 'auto', 'on'].includes(String(s.pipelineMode)) ? String(s.pipelineMode) : 'auto',
      // 前缀复用最小块（0 = 关闭）。改大更容易命中，但复用成本也高。
      cacheReuse: Number(s.cacheReuse) >= 0 ? Number(s.cacheReuse) : 256,
      // 上下文压缩：旧消息里超过这个长度的字符串会被截断（0 = 关）
      oldContentChars: Number(s.oldContentChars) > 0 ? Number(s.oldContentChars) : 400,
      // 最近多少条消息保持原样
      keepRecentMessages: Number(s.keepRecentMessages) > 0 ? Number(s.keepRecentMessages) : 8,
      // 思考开关：auto 不动模板参数 / off 关掉思考段 / on 强制开
      enableThinking: ['off', 'on'].includes(s.enableThinking) ? s.enableThinking : 'auto',
      // 投机解码：草稿模型路径（空 = 关）
      draftModel: typeof s.draftModel === 'string' ? s.draftModel : '',
      draftNmax: Number(s.draftNmax) > 0 ? Number(s.draftNmax) : 3,
      // 下载源：国内默认镜像
      hfHost: typeof s.hfHost === 'string' && s.hfHost !== '' ? s.hfHost : 'https://hf-mirror.com',
      // 结构化输出（服务端全局约束）：off / json / schema-file / grammar-file
      grammarMode: ['json', 'schema-file', 'grammar-file'].includes(s.grammarMode) ? s.grammarMode : 'off',
      grammarPath: typeof s.grammarPath === 'string' ? s.grammarPath : '',
      // provider 声明窗口的来源文件（面板据此给默认值、做一致性提醒）。
      profilePatch: typeof s.profilePatch === 'string' && s.profilePatch !== ''
        ? s.profilePatch
        : path.join(os.homedir(), '.dsh', 'profiles', 'web', 'cordis.patch.yml'),
      autoLoadModel: typeof s.autoLoadModel === 'string' ? s.autoLoadModel : '',
      allowTools: Array.isArray(s.allowTools) ? s.allowTools : [],
      // KV 缓存放不放 GPU（false = 传 -nkvo，省显存换速度）
      kvOffload: s.kvOffload !== false,
      // 上下文满了怎么办：truncate 截断 / shift 滚窗（--context-shift）
      // 默认滚窗：撞窗口时 llama.cpp 会丢掉最老的 token 继续，而不是直接 400。
      overflow: s.overflow === 'truncate' ? 'truncate' : 'shift',
      defaultKv: kvSafe(engineCfg.kvType) ?? 'q8_0',
    }
  }

  /** 当前由本插件拉起的引擎。 */
  let current = null

  /**
   * 当前加载配置的显存估算。
   * 用途：面板里把「本地引擎占用」和「整卡占用」分开显示 ——
   * ComfyUI 之类别的程序吃掉的显存不该算到本地模型头上。
   * @returns {number|null} MiB，没加载时 null。
   */
  const estimateCurrentUsage = () => {
    try {
      if (current === null) return null
      const meta = getMeta(current.modelPath)
      const totalLayers = meta.layers || 1
      const est = estimate(meta, {
        context: current.context,
        kvType: current.kvType,
        parallel: current.parallel ?? 1,
        freeMiB: 0,
        gpuLayers: Math.min(current.gpuLayers, totalLayers),
        totalLayers,
      })
      return est.totalMiB
    } catch {
      return null
    }
  }
  const status = async () => {
    const eff = settings()
    const live = await probe(eff.port)
    return {
      running: live.ready || current !== null,
      ready: live.ready,
      port: eff.port,
      models: live.models,
      pid: current?.child?.pid ?? null,
      modelPath: current?.modelPath ?? null,
      context: current?.context ?? null,
      gpuLayers: current?.gpuLayers ?? null,
      kvType: current?.kvType ?? null,
      binary: eff.binary,
      binaryExists: eff.binary !== '' && fs.existsSync(eff.binary),
      // 引擎自己的估算占用（Windows 拿不到每进程显存，只能算）
      estimatedMiB: estimateCurrentUsage()
    }
  }

  /** 取模型元数据，文件变了就重读（下载中的半截文件不会固化）。 */
  const getMeta = (file) => {
    let stamp = ''
    try {
      const st = fs.statSync(file)
      stamp = st.size + ':' + Math.round(st.mtimeMs)
    } catch {
      stamp = ''
    }
    const hit = metaCache.get(file)
    if (hit !== undefined && hit.stamp === stamp) return hit.meta
    let meta
    try {
      meta = readGguf(file)
    } catch (error) {
      meta = { ok: false, reason: String(error?.message ?? error) }
    }
    metaCache.set(file, { stamp, meta })
    return meta
  }
  const listModels = async () => {
    const eff = settings()
    const files = findModels(eff.modelsDirs.map(expandHome))
    const out = []
    for (const file of files) {
      // 缓存键带上大小与 mtime：下载中的半截文件不会把错误的元数据固化下来。
      let st = null
      try {
        st = fs.statSync(file)
      } catch {
        st = null
      }
      const stamp = st === null ? '' : st.size + ':' + Math.round(st.mtimeMs)
      const meta0 = getMeta(file)
      let meta = meta0
      // 头部解析失败也要给出大小，否则面板上是一片 NaN。
      if (meta.ok !== true) {
        let bytes = 0
        try {
          bytes = fs.statSync(file).size
        } catch {
          /* 忽略 */
        }
        meta = { ...meta, bytes }
      }
      out.push({ path: file, name: path.basename(file), ...meta })
    }
    return out
      // 视觉投影（mmproj）与 clip 架构不是语言模型，不能当引擎加载。
      .filter((m) => m.arch !== 'clip' && !/^mmproj/i.test(m.name))
      .sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0))
  }


/**
   * 在模型同目录里找视觉投影文件（mmproj*.gguf）。
   * 视觉模型必须把它传给 --mmproj，否则只能当纯文本用。
   * @param {string} modelPath
   * @returns {string} 找不到返回空串。
   */
  const findMmproj = (modelPath) => {
    try {
      const dir = path.dirname(modelPath)
      const hit = fs.readdirSync(dir).filter((f) => /^mmproj.*\.gguf$/i.test(f)).sort()[0]
      return hit === undefined ? '' : path.join(dir, hit)
    } catch {
      return ''
    }
  }
  const load = async (body) => {
    const eff = settings()
    if (eff.binary === '' || !fs.existsSync(eff.binary)) {
      return { ok: false, error: `引擎二进制没配置或不存在：${eff.binary || '(未配置)'}` }
    }
    const modelPath = String(body.path ?? '')
    if (!modelPath || !fs.existsSync(modelPath)) return { ok: false, error: `模型文件不存在：${modelPath}` }

    if (current !== null) {
      killTree(current.child?.pid)
      current = null
      await new Promise((r) => setTimeout(r, 1200))
    }

    const meta = getMeta(modelPath)

    // 上下文来源：面板显式给 > 设置里的策略（模型最大值 / 自定义）
    const wanted = Number(body.context) > 0
      ? Number(body.context)
      : eff.contextMode === 'model-max'
        ? (meta.contextTrain > 0 ? meta.contextTrain : eff.customContext)
        : eff.customContext
    const context = Math.max(512, wanted || eff.defaultContext)
    const gpuLayers = Number.isFinite(Number(body.gpuLayers)) ? Number(body.gpuLayers) : 99
    const kvType = kvSafe(body.kvType) ?? eff.defaultKv
    const parallel = Math.max(1, Number(body.parallel) || 1)
    // 每个模型一套的高级参数（对应 LM Studio 的 advanced settings）
    const threads = Number(body.threads) > 0 ? Number(body.threads) : 0
    const batch = Number(body.batch) > 0 ? Number(body.batch) : 0
    const ubatch = Number(body.ubatch) > 0 ? Number(body.ubatch) : 0
    const seed = Number.isFinite(Number(body.seed)) ? Number(body.seed) : -1
    const flashAttn = body.flashAttn !== false
    const mmap = body.mmap !== false
    const extraArgs = typeof body.extraArgs === 'string' ? body.extraArgs.trim() : ''

    const args = [
      '-m', modelPath,
      '-c', String(context),
      '--parallel', String(parallel),
      '-ngl', String(gpuLayers),
      '-fa', flashAttn ? 'on' : 'off',
      '--jinja',
      '--host', '127.0.0.1',
      '--port', String(eff.port),
      '--alias', path.basename(modelPath, path.extname(modelPath)),
    ]
    if (threads > 0) args.push('-t', String(threads))
    if (batch > 0) args.push('-b', String(batch))
    if (ubatch > 0) args.push('-ub', String(ubatch))
    if (seed >= 0) args.push('--seed', String(seed))
    if (mmap === false) args.push('--no-mmap')
    // 逃生舱：面板里可以直接追加任意 llama.cpp 参数
    if (extraArgs !== '') args.push(...extraArgs.split(/\s+/).filter((x) => x !== ''))
    // 前缀缓存：历史被压缩改动后，靠 KV shifting 从最近的公共前缀接着算。
    // 实测未开时每轮全量 prefill 1.3 万 token（≈10 秒）；开启后改动量小时可复用大半。
    if (!extraArgs.includes('--cache-reuse')) args.push('--cache-reuse', String(Number(eff.cacheReuse) > 0 ? Number(eff.cacheReuse) : 256))
    // KV 量化：f16 是默认，不需要显式传。
    if (kvType !== 'f16') args.push('-ctk', kvType, '-ctv', kvType)
    // 视觉投影：同目录有 mmproj 就带上，模型才能看图。
    // 视觉投影可按需关闭：9B 这类大模型在 8G 卡上，0.86 GiB 的 mmproj 往往就是压垮骆驼的那根稻草。
    const wantMmproj = body.mmproj !== false && eff.mmprojAuto !== false
    const mmproj = wantMmproj ? findMmproj(modelPath) : ''
    if (mmproj !== '') {
      args.push('--mmproj', mmproj)
      try {
        const mmSize = fs.statSync(mmproj).size
        log('视觉投影 ' + path.basename(mmproj) + ' 占 ' + (mmSize / 1048576).toFixed(0) + ' MiB')
      } catch {
        // 尺寸读不到不影响加载
      }
    } else if (wantMmproj === false) {
      log('已按设置跳过视觉投影（模型只能当纯文本用）')
    }
    // 思考开关：直接改模板参数，比事后剥离更省 token（模型根本不生成思考段）。
    if (eff.enableThinking === 'off') args.push('--chat-template-kwargs', '{"enable_thinking":false}')
    else if (eff.enableThinking === 'on') args.push('--chat-template-kwargs', '{"enable_thinking":true}')
    // 投机解码：给一个小的草稿模型，生成速度通常能提升 1.3–1.8 倍。
    if (eff.draftModel !== '' && fs.existsSync(eff.draftModel)) {
      args.push('--model-draft', eff.draftModel, '--spec-draft-n-max', String(eff.draftNmax))
    }
    // 结构化输出（全局约束）。注意：开了之后工具调用会失效，工具调用需要自由格式。
    if (eff.grammarMode === 'json') args.push('-j', '{"type":"object"}')
    else if (eff.grammarMode === 'schema-file' && eff.grammarPath !== '' && fs.existsSync(eff.grammarPath)) args.push('-jf', eff.grammarPath)
    else if (eff.grammarMode === 'grammar-file' && eff.grammarPath !== '' && fs.existsSync(eff.grammarPath)) args.push('--grammar-file', eff.grammarPath)
    // 自定义对话模板：模型的 GGUF 自带模板不支持工具调用时，用它补上。
    if (eff.chatTemplateFile !== '' && fs.existsSync(eff.chatTemplateFile)) {
      args.push('--chat-template-file', eff.chatTemplateFile)
    }
    // KV 不驻留显存：省 VRAM，代价是每步都要走 PCIe
    if (eff.kvOffload === false) args.push('-nkvo')
    // 上下文满了：滚窗而不是直接报错
    if (eff.overflow === 'shift') args.push('--context-shift')

    // 加载保护（对应 LM Studio 的 Model Loading Guardrails）
    try {
      const gpu = await gpuInfo()
      const totalLayers = meta.layers || 1
      const est = estimate(meta, {
        context,
        kvType,
        parallel,
        freeMiB: gpu.freeMiB ?? 0,
        gpuLayers: Math.min(gpuLayers, totalLayers),
        totalLayers,
      })
      if (!est.fits && (eff.guardrail === 'strict' || eff.guardrail === 'balanced')) {
        return {
          ok: false,
          estimate: est,
          error: `显存不够：需要 ${est.totalMiB} MiB，空闲 ${est.freeMiB} MiB，缺 ${est.shortfallMiB} MiB（加载保护=${eff.guardrail}）。` +
            '调小上下文/换更省的 KV 精度，或把加载保护调成"宽松"或"关闭"。',
        }
      }
      if (!est.fits) log(`加载保护=${eff.guardrail}，显存缺 ${est.shortfallMiB} MiB，仍然加载`)
    } catch {
      /* 估算失败不拦加载 */
    }

    log(`引擎启动 ${path.basename(modelPath)} ctx=${context} ngl=${gpuLayers} kv=${kvType} parallel=${parallel}${mmproj !== '' ? ' mmproj=' + path.basename(mmproj) : ''}`)

    let fd
    try {
      fd = fs.openSync(engineLogPath, 'w')
      fs.writeSync(fd, `# ${new Date().toISOString()} ${eff.binary} ${args.join(' ')}\n`)
    } catch {
      fd = undefined
    }
    const child = spawn(eff.binary, args, {
      cwd: path.dirname(eff.binary),
      windowsHide: true,
      stdio: ['ignore', fd ?? 'ignore', fd ?? 'ignore'],
    })
    if (fd !== undefined) {
      try {
        fs.closeSync(fd)
      } catch {
        /* 子进程已持有句柄 */
      }
    }
    current = { child, modelPath, context, gpuLayers, kvType, args }
    child.once('exit', (code) => {
      log(`引擎退出 code=${code}`)
      if (current?.child === child) current = null
    })

    // 等就绪：模型加载 + KV 分配，大模型可能几十秒。
    const deadline = Date.now() + 180_000
    while (Date.now() < deadline) {
      const live = await probe(eff.port, 1200)
      if (live.ready) {
        const saved = readJson(modelStatePath, {})
        saved[modelPath] = {
          context, gpuLayers, kvType, parallel,
          threads, batch, ubatch, seed, flashAttn, mmap, extraArgs,
          mmproj: wantMmproj,
          at: Date.now(),
        }
        try {
          const cfgSaved = readJson(settingsPath, {})
          cfgSaved.autoLoadModel = modelPath
          writeJson(settingsPath, cfgSaved)
        } catch {
          // 记不住不影响加载
        }
        writeJson(modelStatePath, saved)
        // 预热：用上次的 system 提示先灌一遍 KV 缓存（不阻塞主流程）
        void warmUpPrompt(eff.port, log)
        // 加载成功顺手看一眼模板能力：不支持工具的模型只会手写调用文本。
        try {
          const props = await (await fetch('http://127.0.0.1:' + eff.port + '/props', { signal: AbortSignal.timeout(5000) })).json()
          const tpl = String(props.chat_template ?? '')
          const hasTools = /tool_calls|tool_call|"tools"/.test(tpl)
          log('模板能力：' + tpl.length + ' 字符，' + (hasTools ? '支持工具调用' : '不支持工具调用（需要 --chat-template-file）'))
        } catch {
          // 查不到不影响加载结果
        }
        return { ok: true, args, status: await status() }
      }
      if (current === null) return { ok: false, error: '引擎进程退出了，看日志' }
      await new Promise((r) => setTimeout(r, 700))
    }
    return { ok: false, error: '180 秒内没就绪，看日志' }
  }

  const unload = async () => {
    if (current !== null) {
      killTree(current.child?.pid)
      current = null
      log('引擎已卸载')
      await new Promise((r) => setTimeout(r, 800))
    }
    return { ok: true, status: await status() }
  }

  // 暴露给 index.js：请求打到本地 provider 但引擎没起时，用它即时加载。
  engineControl.load = load
  engineControl.status = status
  engineControl.settings = settings
// 供 index.js 在「让路」时释放显存
engineControl.unload = unload


  // ── 模型管理：下载 / 删除 / 磁盘 ─────────────────────────────────────────
  /** 下载任务：文件路径 -> { status, got, total, error }。 */
  const downloads = new Map()

  /** 目标模型目录里、安全路径下的绝对路径（防止越界删除）。 */
  const safeModelPath = (raw) => {
    if (typeof raw !== 'string' || raw === '') return null
    const resolved = path.resolve(raw)
    const dirs = settings().modelsDirs.map((d) => path.resolve(expandHome(d)))
    const inside = dirs.some((dir) => resolved.toLowerCase().startsWith(dir.toLowerCase() + path.sep))
    return inside ? resolved : null
  }

  /** 后台下载一个文件到 <模型目录>/<owner>/<repo>/ 下。 */
  const startDownload = async (repo, file) => {
    const [owner, name] = String(repo).split('/')
    if (!owner || !name) throw new Error('repo 格式应为 owner/name')
    const root = settings().modelsDirs[0]
    if (!root) throw new Error('还没配置模型目录')
    const dir = path.join(expandHome(root), owner, name)
    fs.mkdirSync(dir, { recursive: true })
    const target = path.join(dir, path.basename(file))
    const host = settings().hfHost || 'https://hf-mirror.com'
    const url = host + '/' + repo + '/resolve/main/' + encodeURIComponent(file).replace(/%2F/g, '/')
    downloads.set(target, { status: 'running', got: 0, total: 0, error: null, repo, file })
    void (async () => {
      try {
        const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(7200000) })
        if (!res.ok || res.body === null) throw new Error('HTTP ' + res.status)
        const total = Number(res.headers.get('content-length') ?? 0)
        const out = fs.createWriteStream(target)
        let got = 0
        for await (const chunk of res.body) {
          if (!out.write(chunk)) await new Promise((r) => out.once('drain', r))
          got += chunk.length
          const entry = downloads.get(target)
          if (entry) { entry.got = got; entry.total = total }
        }
        await new Promise((r) => out.end(r))
        downloads.set(target, { status: 'done', got, total, error: null, repo, file })
        log('下载完成 ' + file + ' ' + (got / 1048576).toFixed(0) + ' MiB')
      } catch (error) {
        downloads.set(target, { status: 'failed', got: 0, total: 0, error: String(error?.message ?? error), repo, file })
        log('下载失败 ' + file + ' ' + (error?.message ?? error))
      }
    })()
    return target
  }

  /**
   * 配置自检。每条检查都返回「现状 + 怎么修」，让 agent 能照着做。
   * @returns {Promise<Array<{id:string, ok:boolean, detail:string, fix:string}>>}
   */
  const doctor = async () => {
    const eff = settings()
    const checks = []
    const push = (id, pass, detail, fix) => checks.push({ id, ok: pass, detail, fix })

    // ① llama-server 二进制
    const binOk = eff.binary !== '' && fs.existsSync(eff.binary)
    push('binary', binOk,
      binOk ? '已配置 ' + eff.binary : (eff.binary === '' ? '未配置 llama-server 路径' : '路径不存在: ' + eff.binary),
      '下载 llama.cpp 的 llama-server（CUDA/Vulkan/CPU 任一构建），在面板「引擎」里填入可执行文件路径')

    // ② 模型目录与模型文件
    const dirs = eff.modelsDirs.map((d) => expandHome(d))
    const liveDirs = dirs.filter((d) => { try { return fs.statSync(d).isDirectory() } catch { return false } })
    const models = await listModels()
    push('models', models.length > 0,
      models.length > 0 ? '发现 ' + models.length + ' 个 GGUF（' + (liveDirs.length) + ' 个目录有效）' : '没有找到任何 GGUF 模型',
      models.length > 0 ? '' : '在面板里添加模型目录（放 GGUF 的文件夹），或用「模型管理 → 搜索模型」下载一个')

    // ③ provider 是否声明了这些模型
    let declared = {}
    try { declared = readDeclaredWindows(eff.profilePatch) } catch { declared = {} }
    const providerBase = readProviderBaseUrl(eff.profilePatch)
    const declaredCount = Object.keys(declared).length
    push('provider', providerBase !== '' && declaredCount > 0,
      providerBase === ''
        ? 'profile 里没有本地 provider'
        : 'provider baseURL=' + providerBase + '，声明了 ' + declaredCount + ' 个模型',
      providerBase === '' ? '在 ' + eff.profilePatch + ' 的 llm-pi-ai providers 下新增一个 local provider（api: openai-completions），并给每个模型写 contextWindow / maxTokens / input:[text,image]' : '')

    // ④ baseURL 是否指向转发层
    const wired = providerBase !== '' && providerBase.includes(':' + eff.proxyPort)
    push('proxy-wired', !eff.proxyEnabled || wired,
      eff.proxyEnabled ? (wired ? '已指向转发层 :' + eff.proxyPort : '转发层开着，但 provider 指向 ' + (providerBase || '(空)')) : '转发层未启用（图片翻译/压缩/退化剔除不会生效）',
      eff.proxyEnabled && !wired ? '把 provider 的 baseURL 改成 http://127.0.0.1:' + eff.proxyPort + '/v1，然后重启 DSH' : '')

    // ⑤ 工具白名单（空 = 本地模型拿不到工具）
    let allow = []
    try {
      const s2 = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.dsh', 'local-harness-settings.json'), 'utf8'))
      allow = Array.isArray(s2.allowTools) ? s2.allowTools : []
    } catch { allow = [] }
    push('tools', allow.length > 0,
      allow.length > 0 ? '白名单 ' + allow.length + ' 个工具' : '白名单为空 → 本地模型不会看到任何工具',
      allow.length > 0 ? '' : '在面板「本地模型可用范围」里勾选要允许的工具（例如 win_bash / working_directory，或 draw_image / comfyui_workflow）')

    // ⑥ 引擎能否起来（只在没跑时检查配置，不主动加载）
    const st = await status()
    push('engine', st.ready === true || binOk,
      st.ready === true ? '引擎运行中（' + String(st.modelPath ?? '').split(/[\\/]/).pop() + '）' : '引擎未运行',
      st.ready === true ? '' : (binOk ? '在面板里选一个模型点「加载模型」' : '先配置 llama-server 路径'))

    return checks
  }
  const route = async (req, res, url) => {
    const action = url.pathname.slice(PREFIX.length) || '/'
    const method = (req.method ?? 'GET').toUpperCase()
    try {
      if (method === 'GET' && action === '/state') {
        const eff = settings()
        const [gpu, models] = await Promise.all([gpuInfo(), listModels()])
        return json(res, 200, {
          ok: true,
          gpu,
          models,
          engine: await status(),
          config: {
            binary: eff.binary,
            modelsDirs: eff.modelsDirs,
            port: eff.port,
            defaultContext: eff.defaultContext,
            defaultKv: eff.defaultKv,
            settingsPath,
            engineLogPath,
            contextMode: eff.contextMode,
            customContext: eff.customContext,
            guardrail: eff.guardrail,
            kvOffload: eff.kvOffload,
            overflow: eff.overflow,
            allowEnforce: eff.allowEnforce,
            allowTools: eff.allowTools,
            ttlMinutes: eff.ttlMinutes,
            autoLoad: eff.autoLoad,
            autoLoadModel: eff.autoLoadModel,
            chatTemplateFile: eff.chatTemplateFile,
            minContext: eff.minContext,
            proxyEnabled: eff.proxyEnabled,
            proxyPort: eff.proxyPort,
            providerBaseUrl: readProviderBaseUrl(eff.profilePatch),
            mmprojAuto: eff.mmprojAuto,
            toolResultLimit: eff.toolResultLimit,
            progressiveTools: eff.progressiveTools,
            progressiveTopK: eff.progressiveTopK,
            stripImagePrompt: eff.stripImagePrompt,
            pruneDegenerate: eff.pruneDegenerate,
            yieldVram: eff.yieldVram,
            debugDump: eff.debugDump,
            loopGuard: eff.loopGuard,
            retryMalformedToolCall: eff.retryMalformedToolCall,
            maxTokensCap: eff.maxTokensCap,
            pipelineMode: eff.pipelineMode,
            cacheReuse: eff.cacheReuse,
            oldContentChars: eff.oldContentChars,
            keepRecentMessages: eff.keepRecentMessages,
            enableThinking: eff.enableThinking,
            draftModel: eff.draftModel,
            draftNmax: eff.draftNmax,
            grammarMode: eff.grammarMode,
            grammarPath: eff.grammarPath,
            profilePatch: eff.profilePatch,
            declaredWindows: readDeclaredWindows(eff.profilePatch),
          },
          saved: readJson(modelStatePath, {}),
        })
      }
      if (method === 'GET' && action === '/template') {
        // 模型的 GGUF 模板不带工具支持时，llama.cpp 会把工具定义丢掉，
        // 模型于是只能手写调用文本 —— 这个检查能提前告诉用户。
        const eff = settings()
        try {
          const res2 = await fetch('http://127.0.0.1:' + eff.port + '/props', { signal: AbortSignal.timeout(5000) })
          const props = await res2.json()
          const tpl = String(props.chat_template ?? '')
          return json(res, 200, {
            ok: true,
            length: tpl.length,
            hasTools: /tool_calls|tool_call|"tools"/.test(tpl),
          })
        } catch (error) {
          return json(res, 200, { ok: false, reason: String(error?.message ?? error) })
        }
      }
      if (method === 'GET' && action === '/last-provider') {
        const id = String(url.searchParams.get('session') ?? '')
        const provider = id === '' ? '' : (engineControl.providers.get(id) ?? '')
        return json(res, 200, { ok: true, provider })
      }
      if (method === 'POST' && action === '/model-state') {
        const body = await readBody(req)
        const key = String(body.path ?? '')
        if (key === '') return json(res, 400, { ok: false, error: '缺 path' })
        const saved = readJson(modelStatePath, {})
        const prev = saved[key] ?? {}
        saved[key] = {
          ...prev,
          context: Number(body.context) > 0 ? Number(body.context) : (prev.context ?? defaultContext),
          gpuLayers: Number.isFinite(Number(body.gpuLayers)) ? Number(body.gpuLayers) : (prev.gpuLayers ?? 99),
          kvType: kvSafe(body.kvType) ?? prev.kvType ?? 'q8_0',
          parallel: Number(body.parallel) > 0 ? Number(body.parallel) : (prev.parallel ?? 1),
          threads: Number(body.threads) > 0 ? Number(body.threads) : (prev.threads ?? 0),
          batch: Number(body.batch) > 0 ? Number(body.batch) : (prev.batch ?? 0),
          ubatch: Number(body.ubatch) > 0 ? Number(body.ubatch) : (prev.ubatch ?? 0),
          seed: Number.isFinite(Number(body.seed)) ? Number(body.seed) : (prev.seed ?? -1),
          flashAttn: typeof body.flashAttn === 'boolean' ? body.flashAttn : (prev.flashAttn !== false),
          mmap: typeof body.mmap === 'boolean' ? body.mmap : (prev.mmap !== false),
          mmproj: typeof body.mmproj === 'boolean' ? body.mmproj : (prev.mmproj !== false),
          extraArgs: typeof body.extraArgs === 'string' ? body.extraArgs : (prev.extraArgs ?? ''),
          at: Date.now(),
        }
        writeJson(modelStatePath, saved)
        return json(res, 200, { ok: true, saved: saved[key] })
      }

      if (method === 'GET' && action === '/doctor') {
        // 配置自检：给「让 agent 帮用户配置」这条路径提供可执行、可验证的清单。
        // 每条都是 { id, ok, detail, fix }，agent 读一遍就知道下一步该做什么。
        return json(res, 200, { ok: true, checks: await doctor() })
      }
      if (method === 'GET' && action === '/downloads') {
        const list = [...downloads.entries()].map(([target, info]) => ({
          path: target,
          name: path.basename(target),
          ...info,
        }))
        return json(res, 200, { ok: true, downloads: list })
      }
      if (method === 'POST' && action === '/download') {
        const body = await readBody(req)
        const repo = String(body.repo ?? '').trim()
        const files = Array.isArray(body.files) ? body.files.map((f) => String(f)) : []
        if (repo === '' || files.length === 0) return json(res, 400, { ok: false, error: '需要 repo 与 files' })
        const started = []
        for (const file of files) {
          try {
            started.push(await startDownload(repo, file))
          } catch (error) {
            log('下载启动失败 ' + file + ' ' + (error?.message ?? error))
          }
        }
        return json(res, 200, { ok: true, started })
      }
      if (method === 'GET' && action === '/hf-search') {
        // 模型发现：对标 LM Studio 的 Model Search（按下载量排，只看 GGUF 仓库）
        const q = String(url.searchParams.get('q') ?? '').trim()
        const limit = Math.min(30, Math.max(3, Number(url.searchParams.get('limit') ?? 15)))
        const host = settings().hfHost || 'https://hf-mirror.com'
        const target =
          host + '/api/models?filter=gguf&sort=downloads&direction=-1&limit=' + limit +
          (q === '' ? '' : '&search=' + encodeURIComponent(q))
        try {
          const r2 = await fetch(target, { signal: AbortSignal.timeout(15000) })
          if (!r2.ok) return json(res, 200, { ok: false, error: 'HTTP ' + r2.status })
          const data = await r2.json()
          const models = (Array.isArray(data) ? data : []).map((m) => {
            const tags = Array.isArray(m.tags) ? m.tags : []
            return {
              id: m.id,
              downloads: Number(m.downloads ?? 0),
              likes: Number(m.likes ?? 0),
              vision: tags.includes('image-text-to-text') || tags.includes('image-to-text'),
              tags: tags.slice(0, 8),
            }
          })
          return json(res, 200, { ok: true, models })
        } catch (error) {
          return json(res, 200, { ok: false, error: String(error?.message ?? error) })
        }
      }
      if (method === 'GET' && action === '/hf-files') {
        // 列出某个 HF 仓库里的 gguf 文件（走镜像的 API，和下载同源）
        const repo = String(url.searchParams.get('repo') ?? '').trim()
        if (repo === '') return json(res, 400, { ok: false, error: '缺 repo' })
        const host = settings().hfHost || 'https://hf-mirror.com'
        try {
          const upstream = host.replace('hf-mirror.com', 'hf-mirror.com') + '/api/models/' + repo + '?blobs=true'
          const r2 = await fetch(upstream, { signal: AbortSignal.timeout(15000) })
          if (!r2.ok) return json(res, 200, { ok: false, error: 'HTTP ' + r2.status })
          const data = await r2.json()
          const files = (data.siblings ?? [])
            .filter((s) => String(s.rfilename).endsWith('.gguf'))
            .map((s) => ({ name: s.rfilename, size: Number(s.size ?? 0) }))
          return json(res, 200, { ok: true, files })
        } catch (error) {
          return json(res, 200, { ok: false, error: String(error?.message ?? error) })
        }
      }
      if (method === 'POST' && action === '/delete') {
        const body = await readBody(req)
        if (body.confirm !== true) return json(res, 400, { ok: false, error: '需要 confirm:true' })
        const target = safeModelPath(body.path)
        if (target === null) return json(res, 400, { ok: false, error: '路径不在模型目录内，拒绝删除' })
        const removed = []
        try {
          if (fs.existsSync(target)) { fs.unlinkSync(target); removed.push(target) }
          if (body.withMmproj === true) {
            const dir = path.dirname(target)
            for (const f of fs.readdirSync(dir)) {
              if (/^mmproj.*\.gguf$/i.test(f)) {
                const mm = path.join(dir, f)
                fs.unlinkSync(mm)
                removed.push(mm)
              }
            }
          }
          metaCache.delete(target)
          log('已删除模型 ' + path.basename(target) + (body.withMmproj === true ? '（含 mmproj）' : ''))
          return json(res, 200, { ok: true, removed })
        } catch (error) {
          return json(res, 500, { ok: false, error: String(error?.message ?? error), removed })
        }
      }
      if (method === 'GET' && action === '/disk') {
        let total = 0
        let count = 0
        for (const m of await listModels()) {
          total += Number(m.bytes) || 0
          count++
        }
        return json(res, 200, { ok: true, count, totalMiB: Math.round(total / 1048576) })
      }
      if (method === 'GET' && action === '/tools') {
        let names = []
        try {
          names = typeof toolInventory === 'function' ? toolInventory() : []
        } catch {
          names = []
        }
        const tools = names.filter((n) => n !== 'local_tool').sort()
        const mcp = [...new Set(tools.filter((n) => n.startsWith('mcp__')).map((n) => String(n).split('__')[1] ?? n))].sort()
        return json(res, 200, { ok: true, count: tools.length, mcp, tools })
      }
      if (method === 'GET' && action === '/perf') {
        // llama.cpp 每次请求都会打吞吐；直接读日志，不做代理层。
        let text = ''
        try {
          text = fs.readFileSync(engineLogPath, 'utf8')
        } catch {
          return json(res, 200, { ok: true, tps: null, promptTps: null, lastActivityMs: null })
        }
        // 顺便看一眼有没有上下文溢出的报错，面板要据此提醒用户。
        const overflowed = /exceed_context_size_error|exceeds the available context size/.test(text.slice(-4000))
        const lines = text.split(/\r?\n/).filter((l) => l !== '')
        const tail = lines.slice(-400)
        let tps = null
        let promptTps = null
        for (let i = tail.length - 1; i >= 0; i--) {
          const line = tail[i]
          if (tps === null) {
            const m = /eval time\s*=.*?([0-9.]+)\s*tokens per second/s.exec(line)
            if (m !== null) tps = Number(m[1])
          }
          if (promptTps === null) {
            const pm = /prompt eval time\s*=.*?([0-9.]+)\s*tokens per second/s.exec(line)
            if (pm !== null) promptTps = Number(pm[1])
          }
          if (tps !== null && promptTps !== null) break
        }
        return json(res, 200, { ok: true, tps, promptTps, overflowed })
      }
      if (method === 'GET' && action === '/settings') return json(res, 200, { ok: true, settings: settings(), path: settingsPath })
      if (method === 'POST' && action === '/settings') {
        const body = await readBody(req)
        const next = readJson(settingsPath, {})
        if (typeof body.binary === 'string') next.binary = body.binary.trim()
        if (Array.isArray(body.modelsDirs)) {
          next.modelsDirs = body.modelsDirs.map((d) => String(d ?? '').trim()).filter((d) => d !== '')
        }
        if (Number(body.port) > 0) next.port = Number(body.port)
        if (body.contextMode === 'custom' || body.contextMode === 'model-max') next.contextMode = body.contextMode
        if (Number(body.customContext) > 0) next.customContext = Number(body.customContext)
        if (['off', 'loose', 'balanced', 'strict'].includes(body.guardrail)) next.guardrail = body.guardrail
        if (typeof body.kvOffload === 'boolean') next.kvOffload = body.kvOffload
        if (typeof body.allowEnforce === 'boolean') next.allowEnforce = body.allowEnforce
        if (body.ttlMinutes !== undefined) next.ttlMinutes = Math.max(0, Number(body.ttlMinutes) || 0)
        if (typeof body.autoLoad === 'boolean') next.autoLoad = body.autoLoad
        if (typeof body.chatTemplateFile === 'string') next.chatTemplateFile = body.chatTemplateFile
        if (Number(body.minContext) > 0) next.minContext = Number(body.minContext)
        if (typeof body.proxyEnabled === 'boolean') next.proxyEnabled = body.proxyEnabled
        if (typeof body.mmprojAuto === 'boolean') next.mmprojAuto = body.mmprojAuto
        if (body.toolResultLimit !== undefined) next.toolResultLimit = Math.max(0, Number(body.toolResultLimit) || 0)
        if (typeof body.progressiveTools === 'boolean') next.progressiveTools = body.progressiveTools
        if (typeof body.stripImagePrompt === 'boolean') next.stripImagePrompt = body.stripImagePrompt
        if (typeof body.pruneDegenerate === 'boolean') next.pruneDegenerate = body.pruneDegenerate
        if (typeof body.yieldVram === 'boolean') next.yieldVram = body.yieldVram
        if (typeof body.debugDump === 'boolean') next.debugDump = body.debugDump
        if (typeof body.loopGuard === 'boolean') next.loopGuard = body.loopGuard
        if (typeof body.retryMalformedToolCall === 'boolean') next.retryMalformedToolCall = body.retryMalformedToolCall
        if (body.maxTokensCap !== undefined) next.maxTokensCap = Math.max(256, Number(body.maxTokensCap) || 4096)
        if (['off', 'auto', 'on'].includes(String(body.pipelineMode))) next.pipelineMode = String(body.pipelineMode)
        if (body.cacheReuse !== undefined) next.cacheReuse = Math.max(0, Number(body.cacheReuse) || 0)
        if (body.progressiveTopK !== undefined) next.progressiveTopK = Math.max(1, Number(body.progressiveTopK) || 6)
        if (body.oldContentChars !== undefined) next.oldContentChars = Math.max(0, Number(body.oldContentChars) || 0)
        if (body.keepRecentMessages !== undefined) next.keepRecentMessages = Math.max(1, Number(body.keepRecentMessages) || 8)
        if (['auto', 'off', 'on'].includes(body.enableThinking)) next.enableThinking = body.enableThinking
        if (typeof body.draftModel === 'string') next.draftModel = body.draftModel
        if (body.draftNmax !== undefined) next.draftNmax = Math.max(1, Number(body.draftNmax) || 3)
        if (typeof body.hfHost === 'string' && body.hfHost !== '') next.hfHost = body.hfHost
        if (['off', 'json', 'schema-file', 'grammar-file'].includes(body.grammarMode)) next.grammarMode = body.grammarMode
        if (typeof body.grammarPath === 'string') next.grammarPath = body.grammarPath
        if (Number(body.proxyPort) > 0) next.proxyPort = Number(body.proxyPort)
        if (typeof body.autoLoadModel === 'string') next.autoLoadModel = body.autoLoadModel
        if (Array.isArray(body.allowTools)) next.allowTools = body.allowTools.map((x) => String(x ?? '')).filter((x) => x !== '')
        if (body.overflow === 'shift' || body.overflow === 'truncate') next.overflow = body.overflow
        writeJson(settingsPath, next)
        metaCache.clear()
        // 白名单改动立刻对当前会话生效，不需要开新会话。
        syncProxy()
        try {
          if (typeof onSettingsChanged === 'function') onSettingsChanged()
        } catch (error) {
          log('设置变更回调失败 ' + (error?.message ?? error))
        }
        log(`设置已更新 binary=${next.binary ?? ''} dirs=${(next.modelsDirs ?? []).join(';')}`)
        return json(res, 200, { ok: true, settings: settings() })
      }
      if (method === 'POST' && action === '/estimate') {
        const body = await readBody(req)
        const clip = (m) => ({ ok: false, bytes: 0, layers: 0, arch: 'clip', contextTrain: 0, name: m && m.name })
        void clip
        let meta
        try {
          meta = getMeta(String(body.path))
        } catch {
          meta = { layers: 0, bytes: 0 }
        }
        const gpu = await gpuInfo()
        const context = Number(body.context) || settings().defaultContext
        const kvType = kvSafe(body.kvType) ?? settings().defaultKv
        const requested = Number.isFinite(Number(body.gpuLayers)) ? Number(body.gpuLayers) : meta.layers
        // 99 在 llama.cpp 里表示"全部"，不能拿它当比例：必须夹到总层数。
        const gpuLayers = Math.min(Math.max(0, requested || 0), meta.layers || requested || 0)
        const est = estimate(meta, {
          context,
          kvType,
          parallel: Math.max(1, Number(body.parallel) || 1),
          freeMiB: gpu.freeMiB ?? 0,
          gpuLayers: gpuLayers || meta.layers || 1,
          totalLayers: meta.layers || 1,
        })
        return json(res, 200, { ok: true, estimate: est, gpu })
      }
      if (method === 'GET' && action === '/logs') {
        const want = Number(url.searchParams.get('lines'))
        const lines = Number.isFinite(want) ? Math.min(600, Math.max(10, Math.trunc(want))) : 120
        let text = ''
        try {
          text = fs
            .readFileSync(engineLogPath, 'utf8')
            .split(/\r?\n/)
            .slice(-lines)
            .join('\n')
        } catch {
          text = '（还没有引擎日志）'
        }
        return json(res, 200, { ok: true, path: engineLogPath, text })
      }
      if (method === 'POST' && action === '/load') return json(res, 200, await load(await readBody(req)))
      if (method === 'POST' && action === '/unload') return json(res, 200, await unload())
      return json(res, 404, { ok: false, error: `unknown ${method} ${action}` })
    } catch (error) {
      log(`接口异常 ${action}: ${error?.stack ?? error}`)
      return json(res, 500, { ok: false, error: String(error?.message ?? error) })
    }
  }


  // ── 空闲自动卸载 ──────────────────────────────────────────────────────
  // 判定依据：llama.cpp 收到请求就写日志，所以日志文件的 mtime 就是最后活动时间。
  // 不用拦请求、不用代理，够用且没有额外开销。
  let ttlTimer = null
  const startTtl = () => {
    if (ttlTimer !== null) return
    ttlTimer = setInterval(() => {
      try {
        const minutes = settings().ttlMinutes
        if (minutes <= 0 || current === null) return
        let idleMinutes = Infinity
        try {
          idleMinutes = (Date.now() - fs.statSync(engineLogPath).mtimeMs) / 60000
        } catch {
          return
        }
        if (idleMinutes >= minutes) {
          log('空闲 ' + Math.round(idleMinutes) + ' 分钟，自动卸载模型')
          void unload()
        }
      } catch (error) {
        log('TTL 检查异常 ' + (error?.message ?? error))
      }
    }, 60_000)
    if (typeof ttlTimer.unref === 'function') ttlTimer.unref()
  }
  startTtl()

  // 启动即加载：避免客户端在引擎未加载时一直重试模型请求。
  setTimeout(() => {
    void (async () => {
      try {
        const eff = settings()
        if (!eff.autoLoad || eff.autoLoadModel === '') return
        if (!fs.existsSync(eff.autoLoadModel)) return
        const live = await probe(eff.port, 1000)
        if (live.ready) return
        log('自动加载上次的模型：' + path.basename(eff.autoLoadModel))
        const saved = readJson(modelStatePath, {})[eff.autoLoadModel] ?? {}
        await load({ path: eff.autoLoadModel, ...saved })
      } catch (error) {
        log('自动加载失败 ' + (error?.message ?? error))
      }
    })()
  }, 3000)

  // ── /v1 转发层（可选）────────────────────────────────────────────────
  // 只在设置打开时监听；负责 think 分离，以及把「引擎没起」变成一句明确的话。
  let proxyHandle = null
  const syncProxy = () => {
    const eff = settings()
    if (!eff.proxyEnabled) {
      if (proxyHandle !== null) { proxyHandle.close(); proxyHandle = null; log('转发层已停止') }
      return
    }
    if (proxyHandle !== null) return
    try {
      proxyHandle = startProxy({ port: eff.proxyPort, upstreamPort: eff.port, log, isUp: () => current !== null })
    } catch (error) {
      log('转发层启动失败 ' + (error?.message ?? error))
    }
  }
  syncProxy()

  const dispose = ctx.webServer.register({
    kind: 'prefix',
    path: PREFIX,
    handler: (req, res) => {
      const url = new URL(req.url ?? PREFIX, 'http://127.0.0.1')
      void route(req, res, url)
    },
  })

  return () => {
    try {
      dispose()
    } catch {
      /* 已经注销 */
    }
    if (current !== null) killTree(current.child?.pid)
    if (ttlTimer !== null) clearInterval(ttlTimer)
    if (proxyHandle !== null) { try { proxyHandle.close() } catch { /* 已关 */ } }
  }
}
