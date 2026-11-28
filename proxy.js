/**
 * 本地引擎的 /v1 转发层（可选，默认关闭）。
 *
 * 存在的理由：有些事只有在"读得到模型响应"的地方才能做，工具层做不到。
 *   1) `<think>` 分离 —— 推理模型把思考塞在 content 里，DSH 会把它当正文显示。
 *      这里把 `<think>…</think>` 挪到 reasoning_content，正文只留答案。
 *   2) 统一错误 —— 引擎没起时直接返回一句能看懂的话，而不是让客户端重试 5 次。
 *
 * 用法：把 provider 的 baseURL 从 :5000 改成 :5001（本模块监听的端口）。
 * 不改这里也能用 —— 关着的时候行为和直连完全一致。
 */

import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { estimateTokens, squeezeMessages } from './compress.js'

/**
 * 缓冲区末尾有多少字符可能是标签的开头。
 * 只有真的能接上标签时才扣住，否则普通文本会被永久卡在 pending 里。
 * @param {string} buffer
 * @param {string} tag
 * @returns {number}
 */
function partialTagLength(buffer, tag) {
  const max = Math.min(tag.length - 1, buffer.length)
  for (let k = max; k > 0; k--) {
    if (tag.startsWith(buffer.slice(-k))) return k
  }
  return 0
}

/** 流式拆分用的状态机：把 `<think>` 区间和正文分开。 */
function createThinkSplitter() {
  return { inThink: false, pending: '' }
}

/**
 * 吃进一段文本，吐出 { think, content } 两部分增量。
 * @param {object} state - 由 createThinkSplitter 创建，跨 chunk 复用。
 * @param {string} text - 新的文本增量。
 * @returns {{think: string, content: string}} 拆分结果。
 */
export function splitThink(state, text) {
  const OPEN = '<think>'
  const CLOSE = '</think>'
  let think = ''
  let content = ''
  let buffer = state.pending + text
  state.pending = ''

  for (;;) {
    if (buffer === '') break
    if (!state.inThink) {
      const at = buffer.indexOf(OPEN)
      if (at < 0) {
        // 可能是半个标签，留到最后
        const keep = partialTagLength(buffer, OPEN)
        content += keep === 0 ? buffer : buffer.slice(0, buffer.length - keep)
        state.pending = keep === 0 ? '' : buffer.slice(buffer.length - keep)
        break
      }
      content += buffer.slice(0, at)
      buffer = buffer.slice(at + OPEN.length)
      state.inThink = true
    } else {
      const at = buffer.indexOf(CLOSE)
      if (at < 0) {
        const keep = partialTagLength(buffer, CLOSE)
        think += keep === 0 ? buffer : buffer.slice(0, buffer.length - keep)
        state.pending = keep === 0 ? '' : buffer.slice(buffer.length - keep)
        break
      }
      think += buffer.slice(0, at)
      buffer = buffer.slice(at + CLOSE.length)
      state.inThink = false
    }
  }
  return { think, content }
}

/**
 * 非流式响应：把 content 里的 think 段挪到 reasoning_content。
 * @param {object} payload - OpenAI 兼容响应体，就地修改。
 * @returns {object} 同一个对象。
 */
/**
 * 流结束时把扣住的尾巴吐出去。
 * @param {object} state
 * @returns {{think: string, content: string}}
 */
export function flushSplit(state) {
  const rest = state.pending
  state.pending = ''
  if (rest === '') return { think: '', content: '' }
  return state.inThink ? { think: rest, content: '' } : { think: '', content: rest }
}

export function stripThinkFromPayload(payload) {
  const choice = payload?.choices?.[0]
  const message = choice?.message
  if (!message || typeof message.content !== 'string') return payload
  if (!message.content.includes('<think>')) return payload
  const state = createThinkSplitter()
  const { think, content } = splitThink(state, message.content)
  if (think === '') return payload
  message.content = content
  message.reasoning_content = think
  return payload
}

/**
 * 起一个转发服务。
 * @param {object} opts
 * @param {number} opts.port - 监听端口。
 * @param {number} opts.upstreamPort - llama-server 端口。
 * @param {(msg: string) => void} [opts.log] - 日志出口。
 * @param {() => boolean} [opts.isUp] - 上游是否就绪。
 * @returns {{close: () => void, port: number}}
 */

/**
 * 读引擎真实上下文窗口（llama-server 的 /props）。
 * 缓存 20 秒：窗口只在加载时变，不必每次请求都问。
 * @param {number} upstreamPort
 * @returns {Promise<number>} 0 表示读不到
 */
let ctxCache = { at: 0, value: 0 }
async function readEngineCtx(upstreamPort) {
  const now = Date.now()
  if (now - ctxCache.at < 20000 && ctxCache.value > 0) return ctxCache.value
  try {
    const res = await fetch(`http://127.0.0.1:${upstreamPort}/props`, { signal: AbortSignal.timeout(4000) })
    if (!res.ok) return 0
    const data = await res.json()
    const ctx = Number(data?.default_generation_settings?.n_ctx ?? data?.n_ctx ?? 0)
    if (ctx > 0) ctxCache = { at: now, value: ctx }
    return ctx
  } catch {
    return 0
  }
}

/**
 * 请求体压缩：把 messages 按引擎窗口压到 72% 以内，并给输出留够空间。
 * 这里是唯一能真正改写请求体的地方 —— 宿主的 llm/stream 钩子拿到的对象是只读的。
 * @param {object} payload 请求 JSON
 * @param {number} engineCtx
 * @param {Function} log
 * @returns {object} 可能被修改的 payload
 */
/** 是否把请求体落盘（默认关：那文件含图片 base64，别的用户不该悄悄产生它）。 */
/** 读插件设置（每次请求读一次，文件很小；失败就用默认值）。 */
function readPluginSettings() {
  try {
    const settingsPath = path.join(os.homedir(), '.dsh', 'local-harness-settings.json')
    return JSON.parse(fs.readFileSync(settingsPath, 'utf8'))
  } catch {
    return {}
  }
}

function debugDumpEnabled() {
  return readPluginSettings().debugDump === true
}

/**
 * 工具循环检测（v3：看「有没有进展」，不看「叫了几次」）。
 *
 * 教训：v2 只看调用次数，把「让模型画 4 张图」误判成死循环，
 * 第 4 张画成功时还在思考里写「已调用工具四次，仍未得到有效结果，停止工具调用」。
 * 判据必须结合工具结果：
 *
 *   ① 同工具同参数 ≥3 次，且**结果全都一样**        → 真死循环
 *   ② 同工具 ≥4 次，但**结果只有一种且不像成功**    → 反复无效尝试
 *   ③ 连续工具调用 ≥8 次且没有任何助手正文          → 一直不收敛
 *
 * 生成类工具（draw_image / comfyui_* / motion_* 等）每次产出不同，天然不会命中 ①②；
 * 它们只在 ③ 兜底时被约束。
 *
 * @param {object} payload 请求体（原地修改）
 * @param {Function} log
 * @returns {number} 注入了几条提示（0/1）
 */
export function guardToolLoop(payload, log) {
  if (readPluginSettings().loopGuard === false) return 0
  const messages = payload?.messages
  if (!Array.isArray(messages)) return 0

  // tool_call_id → 结果文本（用来判断"有没有新信息"）
  const results = new Map()
  for (const message of messages) {
    if (message?.role !== 'tool') continue
    const text2 = Array.isArray(message.content)
      ? message.content.map((block) => String(block?.text ?? '')).join('')
      : String(message.content ?? '')
    results.set(String(message.tool_call_id ?? ''), text2.trim())
  }

  const bySignature = new Map() // name|args → { name, count, results:Set }
  const byName = new Map() // name → { count, results:Set }
  let tailCalls = 0

  for (const message of messages) {
    const calls = message?.tool_calls ?? []
    if (message?.role === 'assistant' && calls.length === 0) {
      const text2 = Array.isArray(message.content)
        ? message.content.map((block) => (block?.type === 'text' ? String(block.text ?? '') : '')).join('')
        : String(message.content ?? '')
      if (text2.trim().length > 0) tailCalls = 0
      continue
    }
    for (const call of calls) {
      const name = String(call?.function?.name ?? '')
      const args = String(call?.function?.arguments ?? '')
      const result = results.get(String(call?.id ?? '')) ?? ''
      const sig = name + '|' + args

      const sigEntry = bySignature.get(sig) ?? { name, count: 0, results: new Set() }
      sigEntry.count += 1
      sigEntry.results.add(result)
      bySignature.set(sig, sigEntry)

      const nameEntry = byName.get(name) ?? { count: 0, results: new Set() }
      nameEntry.count += 1
      nameEntry.results.add(result)
      byName.set(name, nameEntry)

      tailCalls += 1
    }
  }

  /** 结果看起来像"没有产出"：空、报错、或者只有一个字。 */
  const barren = (text2) => text2 === '' || /error|失败|错误|not found|不存在|invalid/i.test(text2) || text2.length < 12

  let reason = ''

  // ① 同参数同结果 ≥3 → 真死循环
  for (const [sig, entry] of bySignature) {
    if (entry.count >= 3 && entry.results.size === 1) {
      reason = '你已经用完全相同的参数调用 ' + entry.name + ' ' + entry.count + ' 次，每次结果都一样。'
      break
    }
    void sig
  }

  // ② 同工具 ≥4 次但结果始终只有一种、且像个失败 → 反复无效尝试
  if (reason === '') {
    for (const [name, entry] of byName) {
      if (entry.count < 4) continue
      if (entry.results.size > 1) continue // 有不同结果 = 有进展，放行
      const only = [...entry.results][0] ?? ''
      if (!barren(only)) continue // 结果看起来是成功的，放行
      reason = '你已经调用 ' + name + ' ' + entry.count + ' 次，结果基本一致且看起来没有产出。'
      break
    }
  }

  // ③ 连续 8 次调用仍无结论
  if (reason === '' && tailCalls >= 8) {
    reason = '你连续发起了 ' + tailCalls + ' 次工具调用，一直没有给出结论。'
  }

  if (reason === '') return 0

  messages.push({
    role: 'user',
    content:
      reason +
      ' 如果现有的结果里已经有可用的东西（比如已经产出图片/文件），请直接使用它并回答；' +
      '确实还缺信息，就说明缺什么、以及已经试过哪些方法。',
  })
  log('转发层：检测到工具循环（' + reason.trim() + '），已注入提示')
  return 1
}
/**
 * 合并连续的 user 消息。
 *
 * 为什么必须做：pruneDegenerateAssistant 会删掉退化的 assistant 回复（"The"、半句话…），
 * 删多了历史就变成一堵连续的 user 墙。实测报错现象是引擎 prompt 12883 tokens、
 * eval 只出 1 token 就 EOS —— 因为对话模板看到「用户连续说了 17 句、中间没有我说话」，
 * 模型直接闭嘴。
 *
 * 合并后保证 user → assistant → user 交替。tool 消息与带 tool_calls 的助手消息不参与合并，
 * 否则会破坏工具调用链。
 *
 * @param {object} payload 请求体（原地修改）
 * @param {Function} log
 * @returns {number} 合并掉了几条
 */
/**
 * 清理合并后的 user 文本：
 *   ① 连续的完全相同的短句折叠成「xxx（重复 N 次）」——否则模型会把
 *      「没事，直接生成」×3 当真，一次连发 3 个 draw_image（实测发生了）
 *   ② 去掉 DSH 注入的「Session clock for session-…」噪声行
 * 长句（>40 字符）不去重：那可能是真实不同内容。
 */
export function cleanupMergedContent(text) {
  const parts = String(text).split(/\n{2,}/).map((s) => s.trim()).filter((s) => s !== '')
  const out = []
  let prev = ''
  let repeats = 1
  const flush = () => {
    if (prev === '') return
    out.push(repeats > 1 ? prev + '（重复 ' + repeats + ' 次）' : prev)
  }
  for (const part of parts) {
    if (/^Session clock for session-/.test(part)) continue
    if (part.length <= 40 && part === prev) { repeats += 1; continue }
    flush()
    prev = part
    repeats = 1
  }
  flush()
  return out.join('\n\n')
}

export function mergeConsecutiveUsers(payload, log) {
  const messages = payload?.messages
  if (!Array.isArray(messages)) return 0
  const out = []
  let merged = 0
  for (const message of messages) {
    const previous = out[out.length - 1]
    const mergeable =
      message?.role === 'user' &&
      previous?.role === 'user' &&
      !message?.tool_calls && !previous?.tool_calls
    if (!mergeable) {
      out.push(message)
      continue
    }
    merged += 1
    const a = previous.content
    const b = message.content
    if (typeof a === 'string' && typeof b === 'string') {
      previous.content = a + '\n\n' + b
    } else {
      const blocksA = Array.isArray(a) ? a : [{ type: 'text', text: String(a ?? '') }]
      const blocksB = Array.isArray(b) ? b : [{ type: 'text', text: String(b ?? '') }]
      previous.content = [...blocksA, ...blocksB]
    }
  }
  if (merged > 0) {
    payload.messages = out
    log('转发层：合并了 ' + merged + ' 条连续 user 消息（保持对话交替，避免模型闭嘴）')
  }
  return merged
}

/**
 * 给本地小模型注入「流水线 + 自检」约束。
 *
 * 为什么：4B/9B 自由跑容易乱（实测 Qwythos ③ 换着参数调 5 次不收尾、Huihui 8B 同一调用重复 6 次）。
 * 而 LearningCircuit/local-deep-research 在单张 3090 上用 27B 打出 ~95% SimpleQA，
 * 靠的正是"固定流水线 + 分阶段校验"而不是更大的模型。这里把同一思路做成提示层约束：
 *   · 先写一行计划（最多 3 步），每步只调 1 个工具
 *   · 每步返回后先判断是否推进，再决定下一步
 *   · 收尾前必须打一行自检清单
 *
 * 三档：off 不加；auto 只在本次请求带工具时加（纯聊天不加）；on 一律加。
 *
 * @param {object} payload 请求体（原地修改）
 * @param {Function} log
 * @returns {boolean} 是否注入了
 */
export function injectWorkflow(payload, log) {
  const settings = readPluginSettings()
  const mode = typeof settings.pipelineMode === 'string' ? settings.pipelineMode : 'auto'
  if (mode === 'off') return false
  const hasTools = Array.isArray(payload?.tools) && payload.tools.length > 0
  if (mode === 'auto' && !hasTools) return false
  if (mode === 'on' && payload?.messages === undefined) return false

  const block = [
    '【工作方式（必须遵守，不要复述这段话）】',
    '1. 动手前先用一行写计划：最多 3 步，每步只调用 1 个工具。',
    '2. 每次工具返回后，先用一句话判断"这一步解决了什么"，再决定下一步；不要重复同样的调用。',
    '3. 给最终答案前，在正文最后单独一行写自检：',
    '   自检：① 用户要的东西齐了吗 ② 有没有编造的内容 ③ 有没有做不到、需要说明的部分',
  ].join('\n')

  const messages = payload.messages
  const systemIndex = messages.findIndex((m) => m?.role === 'system')
  if (systemIndex >= 0) {
    const message = messages[systemIndex]
    if (typeof message.content === 'string') {
      if (message.content.includes('【工作方式（必须遵守')) return false
      message.content = message.content + '\n\n' + block
    } else if (Array.isArray(message.content)) {
      message.content = [...message.content, { type: 'text', text: block }]
    } else {
      message.content = block
    }
  } else {
    messages.unshift({ role: 'system', content: block })
  }
  log('转发层：已注入工作流约束（流水线 + 收尾自检，模式 ' + mode + '）')
  return true
}

export function squeezePayload(payload, engineCtx, log) {
  if (!payload || !Array.isArray(payload.messages)) return payload
  // 先翻译图片格式，否则引擎收不到图（与窗口大小无关，必须无条件做）
  slimSystemPrompt(payload, log)
  pruneDegenerateAssistant(payload, log)
  guardToolLoop(payload, log)
  mergeConsecutiveUsers(payload, log)
  stripToolsIfDisabled(payload, log)
  injectWorkflow(payload, log)
  rememberSystemPrompt(payload)
  const convertedImages = normalizeImages(payload)
  if (convertedImages > 0) log('转发层：已转换 ' + convertedImages + ' 张图片为 image_url')
  if (engineCtx <= 0) return payload
  const budget = Math.floor(engineCtx * 0.72)
  const before = estimateTokens(payload.messages)
  const result = squeezeMessages(payload.messages, { budget, keepTail: 8, maxChars: 400 })
  if (result.changed) {
    payload.messages = result.messages
    for (const note of result.notes) log('转发层压缩：' + note)
    log('转发层压缩：' + before + ' → ' + result.tokens + ' tokens（引擎 ctx ' + engineCtx + '，预算 ' + budget + '）')
  }
  // 诊断：把上游真正收到的关键参数记下来（输出被夹成个位数时最需要这个）
  if (debugDumpEnabled()) dumpRequest(payload)
  // 输出空间：prompt 贴着 ctx 时只剩几百 token，模型会被砍在半句上，
  // 而用户再发「继续」只会让历史更长 → 死亡螺旋。
  // 所以剩余空间不足时**再压一轮历史**，保证答案至少有两千 token 的余量。
  const ANSWER_ROOM = 2048
  let room = engineCtx - result.tokens - 256
  if (room < ANSWER_ROOM) {
    const harderBudget = Math.max(1024, engineCtx - ANSWER_ROOM - 512)
    const again = squeezeMessages(payload.messages, { budget: harderBudget, keepTail: 4, maxChars: 200 })
    if (again.changed) {
      payload.messages = again.messages
      for (const note of again.notes) log('转发层加压：' + note)
      log('转发层加压：输出空间不足，历史 ' + result.tokens + ' → ' + again.tokens + ' tokens（引擎 ctx ' + engineCtx + '）')
      result.tokens = again.tokens
      room = engineCtx - again.tokens - 256
    }
  }
  // 预算给足但封顶：太小会「想到一半被砍」（finish=length），太大则空转变慢。
  const cap = Number(readPluginSettings().maxTokensCap) > 0
    ? Number(readPluginSettings().maxTokensCap)
    : 4096
  if (room > 0) {
    // 关键：DSH 发的是 max_completion_tokens（不是 max_tokens），llama-server 优先读它。
    // 实测 DSH 把 max_completion_tokens 钳到 1 → 引擎每次只生成 1 个 token 就 finish=length，
    // 用户看到「已达到输出 token 上限」，发「继续」还是 1。只改 max_tokens 根本无效。
    // 这里两个字段一起纠正，并保证最终值 ≥256（除非 DSH 明确要更短的）。
    const requested = Number(payload.max_completion_tokens ?? payload.max_tokens)
    const target = Math.max(256, Math.min(room, cap))
    const trustCurrent = Number.isFinite(requested) && requested >= 256
    const finalValue = trustCurrent ? Math.min(requested, target) : target
    payload.max_tokens = finalValue
    payload.max_completion_tokens = finalValue
    if (Number.isFinite(requested) && requested > 0 && requested < 256) {
      log('转发层：DSH 给的输出预算=' + requested + ' 太小（疑似被钳），已纠正为 ' + finalValue)
    }
    if (room < ANSWER_ROOM) log('转发层：输出空间紧张（剩余 ' + room + '），输出预算=' + finalValue)
  }
  log('转发参数（最终）：max_tokens=' + String(payload.max_tokens) + ' msg=' + payload.messages.length +
    ' 引擎ctx=' + engineCtx + ' 估算prompt=' + result.tokens + ' 剩余=' + room)
  return payload
}
/**
 * 把最近一次请求体落盘（图片数据只留前 60 字符）。
 * 用途：确认上游真正收到的消息结构 —— 尤其图片有没有被正确带上。
 * @param {object} payload
 */
function dumpRequest(payload) {
  try {
    const clone = JSON.parse(JSON.stringify(payload));
    for (const message of clone.messages ?? []) {
      if (!Array.isArray(message.content)) continue;
      for (const block of message.content) {
        if (block?.image_url?.url && typeof block.image_url.url === 'string') {
          block.image_url.url = block.image_url.url.slice(0, 60) + '…[共 ' + block.image_url.url.length + ' 字符]';
        }
        if (block?.source?.data && typeof block.source.data === 'string') {
          block.source.data = block.source.data.slice(0, 60) + '…[共 ' + block.source.data.length + ' 字符]';
        }
      }
    }
    fs.writeFileSync(
      path.join(os.homedir(), '.dsh', 'local-harness-last-request.json'),
      JSON.stringify(clone, null, 2),
    );
  } catch {
    // 调试写盘失败不影响转发
  }
}

/**
 * 把各种图片内容块统一成 OpenAI 的 image_url。
 *
 * 为什么必须做：DSH 的 pi-ai 适配器发的是自己的形状
 *   { type: "image", data: "<base64>", mimeType: "image/png" }
 * 而 llama-server 只认 OpenAI 的
 *   { type: "image_url", image_url: { url: "data:<mime>;base64,<data>" } }
 * 不翻译的话引擎会忽略这个块 —— 模型等于没收到图，只会回「我需要先看图」。
 *
 * @param {object} payload 请求体（原地修改）
 * @returns {number} 转换了几张图
 */
export function normalizeImages(payload) {
  let converted = 0;
  for (const message of payload?.messages ?? []) {
    if (!Array.isArray(message?.content)) continue;
    for (let i = 0; i < message.content.length; i++) {
      const block = message.content[i];
      if (block === null || typeof block !== 'object') continue;
      const type = String(block.type ?? '');
      // 已经是 OpenAI 形状
      if (type === 'image_url' && typeof block.image_url?.url === 'string') continue;
      // pi-ai 形状：{ type:'image', data, mimeType }
      if (type === 'image' && typeof block.data === 'string') {
        const mime = typeof block.mimeType === 'string' ? block.mimeType : 'image/png';
        message.content[i] = { type: 'image_url', image_url: { url: `data:${mime};base64,${block.data}` } };
        converted += 1;
        continue;
      }
      // Anthropic 形状：{ type:'image', source:{ type:'base64', media_type, data } }
      if (type === 'image' && typeof block.source?.data === 'string') {
        const mime = typeof block.source.media_type === 'string' ? block.source.media_type : 'image/png';
        message.content[i] = { type: 'image_url', image_url: { url: `data:${mime};base64,${block.source.data}` } };
        converted += 1;
        continue;
      }
      // Responses API 形状：{ type:'input_image', image_url:'data:...' }
      if (type === 'input_image' && typeof block.image_url === 'string') {
        message.content[i] = { type: 'image_url', image_url: { url: block.image_url } };
        converted += 1;
      }
    }
  }
  return converted;
}

/**
 * 给本地小模型瘦身系统提示。
 *
 * 为什么必须做：DSH 的系统提示里有一段「【最高优先级】判断用户是不是想生成图片…
 * 立刻调用 draw_image」。那段是给云端大模型写的。2B 模型会照字面执行：
 * 用户发任何图 → 它先纠结「要不要生图」→ 整段回复都在说 draw_image，
 * 完全不描述图片。实测剥掉后模型才正常看图答话。
 *
 * 注意：系统提示是普通字符串（不是内容块数组），所以直接改 message.content。
 *
 * @param {object} payload 请求体（原地修改）
 * @param {Function} log
 * @returns {number} 剥掉的字符数
 */
export function slimSystemPrompt(payload, log) {
  // 只有当这次请求里**没有**绘图工具时才剥掉生图指令：
  // 白名单勾了 draw_image / comfyui_* 时，那段指令就是模型画图的说明书，剥了它模型反而不会画。
  const hasImageTool = (payload?.tools ?? []).some((tool) =>
    /draw_image|comfyui|paint/i.test(String(tool?.function?.name ?? tool?.name ?? '')),
  );
  if (hasImageTool) return 0
  if (readPluginSettings().stripImagePrompt === false) return 0
  let removed = 0;
  for (const message of payload?.messages ?? []) {
    if (message?.role !== 'system') continue;
    const original = typeof message.content === 'string'
      ? message.content
      : Array.isArray(message.content)
        ? message.content.map((block) => (block?.type === 'text' ? String(block.text ?? '') : '')).join('\n')
        : '';
    if (original === '') continue;
    const cleaned = original
      // 「最高优先级：判断是不是生图请求」整段
      .replace(/【最高优先级】[\s\S]*?直接回一句话、调用工具即可。/g, '')
      // draw_image 的 Markdown 展示要求
      .replace(/用 draw_image 出图后[\s\S]*?也不要只给路径或链接而不给图。/g, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    if (cleaned.length !== original.length) {
      removed += original.length - cleaned.length;
      if (typeof message.content === 'string') message.content = cleaned;
      else message.content = [{ type: 'text', text: cleaned }];
    }
  }
  if (removed > 0) log('转发层：系统提示已剥掉 ' + removed + ' 字符（本地模型不适用的生图指令）');
  return removed;
}

/**
 * 剔除「退化」的助手回复。
 *
 * 场景：本地小模型曾回过一句套话（"我需要先确认用户是否想生成图片…draw_image…"）
 * 或只吐了一两个字（"我"）。这些回复进了历史后，模型会一直模仿它们 ——
 * 换更大的模型也一样，因为模式在历史里。
 *
 * 这里只在「发给模型的请求体」里过滤，不改动 DSH 的会话记录，
 * 所以界面上仍能看到那些旧回复，但模型不会再被它们带跑。
 *
 * @param {object} payload 请求体（原地修改）
 * @param {Function} log
 * @returns {number} 剔掉的条数
 */
export function pruneDegenerateAssistant(payload, log) {
  if (readPluginSettings().pruneDegenerate === false) return 0
  const messages = payload?.messages;
  if (!Array.isArray(messages)) return 0;
  const DEGENERATE = /我需要先(确认|查看)|draw_image|生成一张与之匹配的图|请确认用户要求的图片生成/;
  const kept = [];
  let dropped = 0;
  for (const message of messages) {
    if (message?.role !== 'assistant') {
      kept.push(message);
      continue;
    }
    const textOf = Array.isArray(message.content)
      ? message.content.map((block) => (block?.type === 'text' ? String(block.text ?? '') : '')).join('')
      : String(message.content ?? '');
    const trimmed = textOf.trim();
    const hasToolCalls = Array.isArray(message.tool_calls) && message.tool_calls.length > 0;
    // 有工具调用的回复保留（那是正常流程），只清掉纯文本的退化回复
    if (!hasToolCalls && (trimmed.length < 8 || DEGENERATE.test(trimmed))) {
      dropped += 1;
      // 不能直接丢掉：删多了历史会变成一堵连续 user 墙，模型看到「用户连说十几句、
      // 中间没有我」就直接 EOS（实测 prompt 12883 tokens 只生成 1 个 token）。
      // 换成占位，保住 user → assistant → user 的交替。
      kept.push({ role: 'assistant', content: '（这一轮回复过短或退化，已省略）' });
      continue;
    }
    kept.push(message);
  }
  if (dropped > 0) {
    payload.messages = kept;
    log('转发层：已从历史剔除 ' + dropped + ' 条退化回复（过短或生图套话）');
  }
  return dropped;
}

/**
 * 白名单为空时，直接把 tools 从请求里去掉。
 *
 * 背景：插件里 restrict 的语义是「允许列表」，空列表会被当成「不限制」，
 * 结果变成 147 个工具全下发 —— 对 2B 模型是灾难（它会乱调工具、吐畸形 tool_call）。
 * 用户的本意是「一个工具都别给」，所以这里按本意执行。
 *
 * @param {object} payload 请求体（原地修改）
 * @param {Function} log
 * @returns {boolean} 是否去掉了 tools
 */
function stripToolsIfDisabled(payload, log) {
  try {
    const settingsPath = path.join(os.homedir(), '.dsh', 'local-harness-settings.json');
    const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    const enforced = settings.allowEnforce === true;
    const list = Array.isArray(settings.allowTools) ? settings.allowTools : [];
    if (!enforced || list.length > 0) return false;
    if (!Array.isArray(payload.tools) || payload.tools.length === 0) return false;
    delete payload.tools;
    log('转发层：白名单为空，已去掉全部工具定义（' + '模型不再看到任何工具）');
    return true;
  } catch {
    return false;
  }
}

/**
 * 引擎因为「工具调用参数不是合法 JSON」返回 500 时，追加一句格式要求重试一次。
 *
 * 为什么：8B 级模型偶尔吐出残缺的 arguments，引擎解析失败直接 500，
 * 整轮就废了。重试一次（降 temperature + 明确要求 JSON）能救回一部分。
 *
 * @param {object} payload 原始请求体
 * @param {number} upstreamPort
 * @param {Function} log
 * @returns {Promise<Response|null>} 成功返回新响应，否则 null
 */
async function retryMalformedToolCall(payload, upstreamPort, log) {
  if (readPluginSettings().retryMalformedToolCall === false) return null
  try {
    const retryPayload = JSON.parse(JSON.stringify(payload))
    retryPayload.temperature = 0
    retryPayload.messages = [
      ...(retryPayload.messages ?? []),
      {
        role: 'user',
        content: '注意：上一次的工具调用参数不是合法 JSON。请重新发起调用，arguments 必须是严格合法的 JSON（双引号、不能有结尾逗号或中文标点）。',
      },
    ]
    const res = await fetch(`http://127.0.0.1:${upstreamPort}${'/v1/chat/completions'}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(retryPayload),
    })
    if (res.ok) {
      log('转发层：畸形工具调用已自动重试一次')
      return res
    }
    return null
  } catch (error) {
    log('转发层：重试畸形工具调用失败 ' + String(error?.message ?? error))
    return null
  }
}

/**
 * 记住这次真正发出去的 system 提示。
 *
 * 为什么：system 提示（含工作流约束）约 5000 token，占首轮 prefill 的大头。
 * 模型重新加载后 KV 缓存是空的，首轮要重算；把上次的 system 存在磁盘上，
 * 加载完先灌一遍，下一轮就能命中缓存（实测同样前缀第二次只要 70ms）。
 */
export function rememberSystemPrompt(payload) {
  try {
    const messages = payload?.messages
    if (!Array.isArray(messages)) return
    const system = messages.find((m) => m?.role === 'system')
    if (system === undefined) return
    const text = typeof system.content === 'string'
      ? system.content
      : Array.isArray(system.content)
        ? system.content.map((b) => (b?.type === 'text' ? String(b.text ?? '') : '')).join('\n')
        : ''
    if (text.length < 200) return
    const file = path.join(os.homedir(), '.dsh', 'local-harness-warmup.json')
    let previous = ''
    try { previous = JSON.parse(fs.readFileSync(file, 'utf8')).system ?? '' } catch { previous = '' }
    if (previous === text) return
    fs.writeFileSync(file, JSON.stringify({ system: text, at: new Date().toISOString() }))
  } catch {
    // 预热是优化，失败不影响主流程
  }
}

export function startProxy({ port, upstreamPort, log = () => {}, isUp = () => true }) {
  const server = http.createServer(async (req, res) => {
    // GET /v1/models 之类直接透传
    if (req.method !== 'POST') {
      proxySimple(req, res, upstreamPort)
      return
    }

    let raw = ''
    try {
      for await (const chunk of req) raw += chunk
    } catch {
      res.writeHead(400).end('bad body')
      return
    }

    if (isUp() === false) {
      // 引擎没起：给一句能看懂的话，别让客户端盲重试
      res.writeHead(503, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({
        error: {
          message: '本地模型未加载：请在 DSH 的「本地模型」面板里点『加载模型』，或在设置里开启「启动时自动加载」。',
          type: 'local_engine_not_loaded',
          code: 503,
        },
      }))
      return
    }

    let payload
    try {
      payload = JSON.parse(raw)
    } catch {
      res.writeHead(400).end('bad json')
      return
    }

    const streaming = payload.stream === true
    let upstream
    try {
      upstream = await fetch(`http://127.0.0.1:${upstreamPort}${req.url}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(squeezePayload(payload, await readEngineCtx(upstreamPort), log)),
      })
    } catch (error) {
      res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: { message: '连不上本地引擎：' + String(error?.message ?? error) } }))
      return
    }

    // 引擎因畸形工具参数回 500：重试一次再决定。
    if (upstream.status === 500) {
      const rawError = await upstream.clone().text()
      if (/Failed to parse tool call|parse_error/i.test(rawError)) {
        const retried = await retryMalformedToolCall(payload, upstreamPort, log)
        if (retried !== null) upstream = retried
      }
    }

    if (!streaming) {
      const text = await upstream.text()
      res.writeHead(upstream.status, { 'content-type': 'application/json; charset=utf-8' })
      try {
        res.end(JSON.stringify(stripThinkFromPayload(JSON.parse(text))))
      } catch {
        res.end(text)
      }
      return
    }

    // 流式：逐行改写 SSE
    res.writeHead(upstream.status, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
    })
    const state = createThinkSplitter()
    const reader = upstream.body?.getReader()
    if (reader === undefined) {
      res.end()
      return
    }
    const decoder = new TextDecoder()
    let carry = ''
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        carry += decoder.decode(value, { stream: true })
        const lines = carry.split('\n')
        carry = lines.pop() ?? ''
        for (const line of lines) {
          res.write(rewriteSseLine(line, state) + '\n')
        }
      }
      if (carry !== '') res.write(rewriteSseLine(carry, state))
      res.end()
    } catch (error) {
      log('转发中断 ' + (error?.message ?? error))
      try {
        res.end()
      } catch {
        // 客户端已断开
      }
    }
  })

  server.listen(port, '127.0.0.1')
  log(`转发层已启动 http://127.0.0.1:${port}/v1 → :${upstreamPort}`)
  return {
    port,
    close: () => {
      try {
        server.close()
      } catch {
        // 已关闭
      }
    },
  }
}

/** 改写一行 SSE：把 delta.content 里的 think 段移到 reasoning_content。 */
function rewriteSseLine(line, state) {
  const trimmed = line.trimStart()
  if (!trimmed.startsWith('data:')) return line
  const payloadText = trimmed.slice(5).trim()
  if (payloadText === '' || payloadText === '[DONE]') return line
  let payload
  try {
    payload = JSON.parse(payloadText)
  } catch {
    return line
  }
  const delta = payload?.choices?.[0]?.delta
  if (delta && typeof delta.content === 'string' && delta.content !== '') {
    const { think, content } = splitThink(state, delta.content)
    if (think !== '') delta.reasoning_content = (delta.reasoning_content ?? '') + think
    if (content === '') delete delta.content
    else delta.content = content
  }
  return 'data: ' + JSON.stringify(payload)
}

/** 非 POST 请求简单透传。 */
function proxySimple(req, res, upstreamPort) {
  const upstream = http.request(
    { host: '127.0.0.1', port: upstreamPort, path: req.url, method: req.method, headers: req.headers },
    (up) => {
      res.writeHead(up.statusCode ?? 502, up.headers)
      up.pipe(res)
    },
  )
  upstream.on('error', () => {
    try {
      res.writeHead(502).end('upstream error')
    } catch {
      // 已结束
    }
  })
  req.pipe(upstream)
}
