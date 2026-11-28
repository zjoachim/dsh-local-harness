/**
 * dsh-local-harness — 给上下文窗口小的模型一条低预算工具通道。
 *
 * 为什么需要：DSH 的工具面是"一个工具一个 JSON schema"，默认组合有 150+ 个工具，
 * 光 schema 就 6 万多 token。云端大模型无所谓，8k/16k/40k 窗口的本地模型直接撞墙
 * （实测 62,991 tokens vs 8192，或 6.3 万 vs 4 万训练上限）。
 *
 * 怎么做：装一个 **tool executor**（`ctx.tools.setExecutor`）。决定哪些 schema 上线路的
 * 不是 `ctx.tools.restrict()`（实测它只影响执行、不影响下发的 schema），而是 executor
 * 的 `describe()`——DSH 自带的 PTC 模式就是这么把整个工具面压成一个 `run_code` 的。
 *
 * 判定依据只有模型的上下文窗口，不绑定任何具体模型、provider、端口或路径。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { defineTool, projectToolSchema } from '@deepseek-ai/dsh-tools'
import { ToolExecutionPipeline, executeToolBatch } from '@deepseek-ai/dsh-tools/pipeline'
import { registerEngineApi, engineControl } from './routes.js'
import { fileURLToPath } from 'node:url'
import { estimateTokens, stripOldImages, shrinkDeep, squeezeMessages } from './compress.js'

/** 收窄时模型唯一看到的工具名。 */
const TOOL = 'local_tool'
const LIST = '__list__'
const STATS = '__stats__'

/** 默认收窄阈值。 */
const DEFAULT_NARROW_BELOW = 65536

export const name = 'local-harness'

export const inject = ['tools', 'llm', 'webServer']

/** 状态日志：宿主把插件日志写在自己的终端里，这个文件是唯一观测面。 */
function makeLog(cfg) {
  const configured = typeof cfg.logFile === 'string' ? cfg.logFile.trim() : ''
  const expanded = configured.startsWith('~')
    ? path.join(os.homedir(), configured.slice(1).replace(/^[\\/]+/, ''))
    : configured
  const file = expanded || path.join(os.homedir(), '.dsh', 'local-harness.log')
  return (message) => {
    if (cfg.debug === false) return
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      try {
        if (fs.statSync(file).size > 1_000_000) fs.renameSync(file, `${file}.1`)
      } catch {
        /* 文件还不存在 */
      }
      fs.appendFileSync(file, `${new Date().toISOString()} ${message}\n`)
    } catch {
      /* 日志写不了不能影响主流程 */
    }
  }
}

function oneLine(text, max = 110) {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

/**
 * 只呈现少量 schema、但执行上不设限的执行器。
 *
 * `describe()` 是唯一决定"哪些 schema 上线路"的地方；`execute()` 用一条不带
 * 来源覆盖的普通 pipeline，所以被隐藏的工具只要名字对，照样能执行。
 */
class BudgetExecutor {
  constructor(ctx, cfg, log, localTool) {
    this.ctx = ctx
    this.cfg = cfg
    this.log = log
    this.localTool = localTool
    /**
     * local_tool 不在注册表里（它只由本 executor 呈现），所以 pipeline 必须自己解析它；
     * 其余名字照常走注册表，这样被隐藏的工具在被分派时仍然能执行。
     */
    this.pipeline = new ToolExecutionPipeline(ctx, {
      get: (toolName, scope, toolSet) =>
        toolName === TOOL ? this.localTool : ctx.tools.executable(toolName, scope, toolSet),
      reject: () => undefined,
    })
    /** 是否进入低预算模式；由 pre-step 的模型判定写入。 */
    this.narrow = false
    this.reason = ''
  }

  /** 低预算时呈现的工具：local_tool 打头，加名单里额外保留的。 */
  #presented(tools) {
    const keep = new Set([TOOL, ...this.cfg.keep])
    const schemas = [this.#describedSchema(tools)]
    for (const definition of tools) {
      if (definition.name !== TOOL && keep.has(definition.name)) {
        schemas.push(projectToolSchema(definition, false))
      }
    }
    return schemas
  }

  /**
   * 把"有哪些工具名"写进分派工具的说明里。
   *
   * 为什么要占这点 token：实测 4B 面对唯一工具时不会先去 __list__，而是直接瞎猜
   * 工具名（把路径里的 "llm" 当成工具名）。一份纯名字清单几十个词，比让它多一次
   * 往返猜错划算得多；参数格式仍然按需用 __schema__ 查。
   */
  #describedSchema(tools) {
    const names = tools.map((definition) => definition.name).filter((n) => n !== TOOL)
    const schema = projectToolSchema(this.localTool, false)
    const list =
      names.length > 120
        ? `${names.slice(0, 120).join(', ')} ... (total ${names.length})`
        : names.join(', ')
    return { ...schema, description: `${schema.description}\nTool names: ${list}` }
  }

  describe(tools) {
    if (!this.narrow) {
      return {
        schemas: tools.map((definition) => projectToolSchema(definition, false)),
        knownNames: tools.map((definition) => definition.name),
      }
    }
    // knownNames 保留全部：被隐藏的工具名仍然合法，local_tool 才能转发过去。
    return { schemas: this.#presented(tools), knownNames: tools.map((definition) => definition.name) }
  }

  execute(input) {
    return executeToolBatch(input, this.pipeline, 1)
  }
}

/** 目录：名字 + 一行说明。渐进披露入口，不进 schema。 */
function catalogText(ctx) {
  const others = ctx.tools.definitions().filter((definition) => definition.name !== TOOL)
  if (others.length === 0) return '当前没有其它工具可分派。'
  return [
    `可分派工具 ${others.length} 个，用 local_tool({ name: "<工具名>", args: {...} }) 调用：`,
    ...others.map((definition) => `- ${definition.name}: ${oneLine(definition.description)}`),
  ].join('\n')
}

function statsText(ctx) {
  const others = ctx.tools.definitions().filter((definition) => definition.name !== TOOL)
  const chars = others.reduce(
    (sum, definition) =>
      sum + definition.name.length + String(definition.description ?? '').length + JSON.stringify(definition.parameters ?? {}).length,
    0,
  )
  return [
    `被收起的工具：${others.length} 个`,
    `它们的 schema 合计约 ${chars} 字符（粗算 ≈ ${Math.round(chars / 3.2)} tokens）`,
    `模型当前实际看到的工具：${TOOL}（1 个）`,
  ].join('\n')
}

/** 分派工具定义。 */
function makeLocalTool(ctx) {
  return defineTool({
    name: TOOL,
    description:
      '调用任意可用工具：name 是工具名，args 是它的参数对象。' +
      `先传 name="${LIST}" 拿清单（每个工具带一行说明），name="__schema__:<工具名>" 查该工具的参数格式，传 name="${STATS}" 看统计。` +
      '这是当前唯一的工具入口，读文件、跑命令、搜索等能力都要经过它。',
    parameters: {
      name: {
        type: 'string',
        required: true,
        description: `目标工具名；或 "${LIST}" 列清单、"${STATS}" 看统计。`,
      },
      args: {
        type: 'object',
        additionalProperties: true,
        description: '传给目标工具的参数对象，按该工具的 schema 填；无参数时省略。',
      },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
    },
    async execute(args, exec) {
      const target = String(args?.name ?? '').trim()
      if (target === '' || target === LIST) return catalogText(ctx)
      if (target === STATS) return statsText(ctx)
      if (target.startsWith('__schema__')) {
        const wanted = target.slice('__schema__'.length).replace(/^[:：]/, '').trim()
        const definition = wanted === '' ? undefined : ctx.tools.executable(wanted)
        if (definition === undefined) return `没有工具 ${wanted || '(空)'}`
        return JSON.stringify(definition.parameters ?? {})
      }
      if (target === TOOL) throw new Error(`${TOOL} 不能调用自己`)

      const definition = ctx.tools.executable(target)
      if (definition === undefined) {
        const names = ctx.tools.definitions().map((item) => item.name)
        throw new Error(`没有工具 ${target}。可用：${names.join(', ') || '（无）'}`)
      }
      try {
        const value = await definition.execute(args?.args ?? {}, exec)
        const text = typeof value === 'string' ? value : JSON.stringify(value)
        return text === undefined ? '（该工具没有返回内容）' : text
      } catch (error) {
        // 参数猜错是最常见的失败。把目标工具的参数格式一并回给它，下一步就能自己改对。
        const schema = JSON.stringify(definition.parameters ?? {})
        throw new Error(`${error?.message ?? error}\n${target} 的参数格式：${schema}`)
      }
    },
    presentCall: (args) => ({
      card: 'generic',
      title: `local_tool → ${String(args?.name ?? '?')}`,
      kind: 'other',
      rawInput: args?.args,
    }),
  })
}

/**
 * 本地模型的工具白名单。按 agent 作用域 restrict，不动全局工具面。
 * 勾选存在 ~/.dsh/local-harness-settings.json 的 allowEnforce / allowTools。
 */

/**
 * 读插件设置文件。
 * 注意：抽 compress.js 时这个函数被误删过，导致工具结果瘦身/显存让路静默失效 ——
 * 引用它的地方都包了 try/catch，所以现象是「功能不生效」而不是报错，很难发现。
 * @returns {object}
 */
function readSettings() {
  try {
    const file = path.join(os.homedir(), '.dsh', 'local-harness-settings.json')
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return {}
  }
}

function readAllowSettings() {
  try {
    const file = path.join(os.homedir(), '.dsh', 'local-harness-settings.json')
    const s = JSON.parse(fs.readFileSync(file, 'utf8'))
    return {
      enabled: s.allowEnforce === true,
      allow: Array.isArray(s.allowTools) ? s.allowTools : [],
      progressive: s.progressiveTools === true,
      topK: Number(s.progressiveTopK) > 0 ? Number(s.progressiveTopK) : 6,
    }
  } catch {
    return { enabled: false, allow: [], progressive: false, topK: 6 }
  }
}
let configRef = null

/**
 * 判定某个 provider 是不是指向本机引擎的那一个。
 * 不跟收窄名单（forceNarrowProviders）耦合 —— 那个默认是空的。
 */
function isLocalProvider(provider) {
  const name = String(provider ?? '')
  if (name === '') return false
  if (/local|lmstudio|llamacpp|ollama/i.test(name)) return true
  const configured = (configRef?.localProviders ?? [])
  return Array.isArray(configured) && configured.includes(name)
}
/** 工具失败计数：连续失败 2 次就从本地模型的工具面里摘掉，避免无限重试。 */
const brokenTools = new Map()

export function apply(ctx, config) {
  configRef = config
  const cfg = {
    narrowBelow: DEFAULT_NARROW_BELOW,
    assumeNarrowWhenUnknown: true,
    forceNarrowProviders: [],
    keep: [],
    ...(config ?? {}),
  }
  const narrowBelow =
    Number.isFinite(Number(cfg.narrowBelow)) && Number(cfg.narrowBelow) > 0
      ? Number(cfg.narrowBelow)
      : DEFAULT_NARROW_BELOW
  const assumeNarrow = cfg.assumeNarrowWhenUnknown === undefined ? true : cfg.assumeNarrowWhenUnknown !== false
  const keep = Array.isArray(cfg.keep) ? cfg.keep.filter((item) => typeof item === 'string') : []
  const forceProviders = Array.isArray(cfg.forceNarrowProviders)
    ? cfg.forceNarrowProviders.filter((item) => typeof item === 'string' && item !== '')
    : []
  const log = makeLog(cfg)
  const localTool = makeLocalTool(ctx)
  /**
   * 工具通道是否启用。
   *
   * 为什么默认关：ctx.tools.setExecutor 是全局唯一槽位，装上之后所有会话的
   * 工具面都归它管；插件一旦被卸载，槽位指向已销毁的上下文，DSH 明确不降级，
   * 于是所有会话一起报 "The selected tool executor is unavailable"。
   * 所以只有用户明确指定了要收窄的 provider，才允许占这个槽。
   */
  const executorEnabled = forceProviders.length > 0

  const CACHE_TTL_MS = 30_000
  const smallCache = new Map()
  /** agent -> executor（每个 agent 一个，安装在自己的 scope 上） */
  /** agent -> { disposer, allow }：记录已生效的白名单，设置变化时能立刻重算。 */
  
// ── 渐进式工具暴露 ──────────────────────────────────────────────────────
// 小模型工具一多就乱选。这里按「最近对话里出现的词」给工具打分，只下发 Top-K，
// 并把最近几轮真正用过的工具强制保留（避免上下文切换时把正在用的工具抽走）。

/** agentId -> 最近用过的工具名（新的在前）。 */
const recentTools = new Map()
/** agentId -> 最近对话里出现过的词。 */
const lastTokens = new Map()

/** 工具名 → 中文/别名提示词，命中加权。 */
const TOOL_HINTS = [
  [/bash|shell|exec|command/i, ['命令', '运行', '执行', '脚本', '终端', 'shell', 'bash', '命令']],
  [/read|write|edit|ops_|file|dir|glob|grep/i, ['文件', '读取', '写入', '修改', '目录', '搜索', 'file', 'read', 'edit', 'grep', 'glob']],
  [/browser|navigate|screenshot|click|snapshot/i, ['网页', '浏览器', '打开', '截图', '点击', 'url', 'browser', 'page']],
  [/comfyui|image|draw|paint|vision/i, ['图', '画', '生成图', '绘图', '图片', 'image', 'draw']],
  [/diagram|motion|shotcraft|mg_style/i, ['画布', '分镜', '动画', '视频', 'diagram', 'canvas']],
  [/audio|voice|sfx|music/i, ['音频', '配音', '音效', '音乐', 'audio', 'voice']],
  [/task_board|team|squad/i, ['任务', '看板', '团队', 'task', 'team']],
  [/ssh|remote/i, ['服务器', '远程', 'ssh', 'remote']],
  [/mcp_|blender|scrapling|scrape/i, ['模型', '渲染', '抓取', 'blender', 'scrape']],
  [/skill|agent|preset/i, ['技能', '代理', '预设', 'skill', 'agent']],
]

/**
 * 从消息里抽词：英文取长度 > 2 的词，中文取字。
 * @param {unknown} messages
 * @returns {Set<string>}
 */
function extractTokens(messages) {
  const text = JSON.stringify(messages ?? []).slice(-4000).toLowerCase()
  const tokens = new Set()
  for (const w of text.match(/[a-z][a-z0-9_-]{2,}/g) ?? []) tokens.add(w)
  // 中文：单字 + 双字。提示词是「网页」「截图」这类双字词，只拆单字永远匹配不上。
  for (const run of text.match(/[\u4e00-\u9fa5]+/g) ?? []) {
    for (let i = 0; i < run.length; i++) {
      tokens.add(run[i])
      if (i + 1 < run.length) tokens.add(run.slice(i, i + 2))
    }
  }
  return { tokens, text }
}

/**
 * 在候选工具里挑出与当前对话最相关的若干个。
 * @param {string[]} usable 已通过熔断过滤的工具名
 * @param {Map<string,string>} descs 工具名 → 描述
 * @param {Set<string>} tokens 当前对话的词
 * @param {string[]} recent 最近用过的工具名
 * @param {number} topK
 * @returns {string[]}
 */
function pickRelevantTools(usable, descs, ctx, recent, topK) {
  const tokens = ctx?.tokens ?? new Set()
  const text = ctx?.text ?? ''
  const scored = usable.map((name, index) => {
    let score = 0
    const hay = (name + ' ' + (descs.get(name) ?? '')).toLowerCase()
    // 只拿英文长词去匹配描述：单字中文会命中一切，等于没打分。
    for (const token of tokens) {
      if (token.length > 3 && /^[a-z]/.test(token) && hay.includes(token)) score += 1
    }
    for (const [pattern, words] of TOOL_HINTS) {
      if (!pattern.test(name)) continue
      for (const w of words) if (tokens.has(w) || text.includes(w)) score += 2
    }
    if (recent.includes(name)) score += 6
    return { name, score, index }
  })
  scored.sort((a, b) => (b.score - a.score) || (a.index - b.index))
  const picked = scored.filter((x) => x.score > 0).slice(0, topK).map((x) => x.name)
  // 一个都没命中时不要把工具全抽走：按用户白名单顺序留前 K 个。
  if (picked.length === 0) return usable.slice(0, topK)
  // 最近用过的必须留（否则模型正在用的工具会突然消失）
  for (const name of recent) {
    if (usable.includes(name) && !picked.includes(name)) picked.push(name)
  }
  return picked
}
const restricted = new Map()
  /** 所有用本地 provider 出现的会话 —— 开开关时要能立刻补上限制。 */
  const localAgents = new Set()

  /**
   * 让某个 agent 的工具白名单对齐当前设置。
   * 关键：不是只装一次 —— 每次设置变化或每步都会重算，改完立即生效。
   */
  const syncAllow = (agent, isLocal, ctx) => {
    if (!agent) return
    if (isLocal) localAgents.add(agent)
    const settings = readAllowSettings()
    // 过滤掉这个作用域里不存在的工具名：只要有一个不存在，restrict 会整份拒绝。
    let known = new Set()
    const descs = new Map()
    try {
      for (const d of agent.ctx.tools.definitions()) {
        descs.set(d.name, String(d.description ?? ''))
      }
      known = new Set(descs.keys())
    } catch {
      known = new Set()
    }
    const filtered = settings.allow.filter((n) => known.size === 0 || known.has(n))
    if (isLocal && settings.enabled && filtered.length !== settings.allow.length) {
      const dropped = settings.allow.filter((n) => !filtered.includes(n))
      log('白名单里有不存在的工具，已忽略：' + dropped.join(', '))
    }
    // 连续失败的工具不再呈现：让模型只能换方法。
    const usable = filtered.filter((n) => (brokenTools.get(n) ?? 0) < 2)
    if (isLocal && settings.enabled && usable.length !== filtered.length) {
      log('已摘掉熔断工具：' + filtered.filter((n) => !usable.includes(n)).join(', '))
    }
    let want = isLocal && settings.enabled ? usable : []
    // 渐进式暴露：只下发与当前对话最相关的 Top-K（最近用过的强制保留）。
    if (want.length > 0 && settings.progressive === true && ctx !== undefined) {
      const agentKey = String(agent?.id ?? '')
      const recent = recentTools.get(agentKey) ?? []
      if (want.length > settings.topK) {
        const picked = pickRelevantTools(want, descs, ctx, recent, settings.topK)
        if (picked.length > 0 && picked.length < want.length) {
          log('渐进式工具暴露：' + want.length + ' → ' + picked.length + ' 个（' + picked.join(', ') + '）')
          want = picked
        }
      }
    }
    const entry = restricted.get(agent)
    const current = entry === undefined ? [] : entry.allow
    if (want.length === current.length && want.every((n) => current.includes(n))) return

    if (entry !== undefined) {
      try {
        entry.disposer()
      } catch {
        // 已释放
      }
      restricted.delete(agent)
    }
    if (want.length === 0) {
      if (current.length > 0) log('工具白名单已解除')
      return
    }
    try {
      const disposer = agent.ctx.tools.restrict({ allow: want })
      restricted.set(agent, { disposer, allow: [...want] })
      log('本地模型工具白名单生效：' + want.length + ' 个工具')
    } catch (error) {
      log('restrict 失败 ' + (error?.message ?? error))
    }
  }


  // ── 显存让路 ────────────────────────────────────────────────────────────
  // 8G 卡上「本地模型 + ComfyUI」同时驻留必然 OOM（实测 9B 占 5.4G，只剩 2.1G）。
  // 所以调绘图/视频类工具前先卸载引擎，工具结束后按原参数重载。
  const yieldState = new Map() // agentId -> 被让路前的加载参数
  /** 需要让路的工具（绘图、视频生成这些会吃满显存的）。 */
  const YIELD_TOOL = /comfyui|draw_image|paint|motion_render/i

  ctx.effect(
    () =>
      ctx.on('tools/pre-execute', async (exec, next) => {
        try {
          const cfg = readSettings()
          if (cfg.yieldVram !== true) return next()
          const name = String(exec?.name ?? '')
          const agentKey = String(exec?.agent?.id ?? '')
          if (!YIELD_TOOL.test(name) || agentKey === '') return next()
          const st = await engineControl.status()
          if (st?.ready !== true) return next()
          // 记住当前参数，结束后原样拉起
          yieldState.set(agentKey, {
            path: st.modelPath,
            context: st.context,
            gpuLayers: st.gpuLayers,
            kvType: st.kvType,
          })
          log('显存让路：调用 ' + name + ' 前卸载引擎（释放 ' + (st.context ? 'ctx ' + st.context + ' 的' : '') + '显存）')
          await engineControl.unload()
        } catch (error) {
          log('显存让路失败 ' + (error?.message ?? error))
        }
        return next()
      }),
    'local-harness: yield vram pre',
  )

  ctx.effect(
    () =>
      ctx.on('tools/post-execute', async (exec, result, next) => {
        try {
          const agentKey = String(exec?.agent?.id ?? '')
          const saved = yieldState.get(agentKey)
          if (saved === undefined) return next()
          yieldState.delete(agentKey)
          if (typeof engineControl.load === 'function') {
            log('显存让路：工具结束，重新加载 ' + String(saved.path ?? '').split(/[\\/]/).pop())
            await engineControl.load(saved)
          }
        } catch (error) {
          log('显存让路后重载失败 ' + (error?.message ?? error))
        }
        return next()
      }),
    'local-harness: yield vram post',
  )

  /** 设置一变就把所有受管 agent 重算一遍（热生效，不用开新会话）。 */
  const resyncAll = () => {
    const targets = new Set([...localAgents, ...restricted.keys()])
    for (const agent of targets) syncAllow(agent, true, lastTokens.get(String(agent?.id ?? '')))
    log('白名单已按新设置重算（' + targets.size + ' 个本地会话）')
  }
  const executors = new Map()

  const decide = async (selection, signal) => {
    if (selection === undefined || selection === null) return { narrow: false, reason: '未知模型' }
    const key = `${selection.provider}\u0000${selection.model}`
    const hit = smallCache.get(key)
    if (hit !== undefined && Date.now() - hit.at < CACHE_TTL_MS) return hit

    const forced = forceProviders.find(
      (item) => selection.provider === item || selection.provider.startsWith(item),
    )
    if (forced !== undefined) {
      const verdict = { narrow: true, reason: `provider ${selection.provider} 在 forceNarrowProviders 中`, at: Date.now() }
      smallCache.set(key, verdict)
      log(`decide ${key.replace('\u0000', '/')} -> NARROW（${verdict.reason}）`)
      return verdict
    }

    let narrow = false
    let reason = ''
    try {
      const info = await ctx.llm.resolveModelInfo(selection.provider, selection.model, signal)
      const window = info?.context?.contextWindow
      if (typeof window === 'number' && Number.isFinite(window) && window > 0) {
        narrow = window < narrowBelow
        reason = `窗口 ${window}`
      } else {
        narrow = assumeNarrow
        reason = 'provider 未上报窗口'
      }
    } catch (error) {
      narrow = assumeNarrow
      reason = '解析窗口失败'
    }
    const verdict = { narrow, reason, at: Date.now() }
    smallCache.set(key, verdict)
    log(`decide ${key.replace('\u0000', '/')} -> ${narrow ? 'NARROW' : 'FULL'}（${reason}）`)
    return verdict
  }

  // 每个 agent 装一个 executor：describe() 决定线路上的 schema。
  const installFor = (agent) => {
    if (!executorEnabled) return undefined
    if (agent?.ctx === undefined) return undefined
    if (executors.has(agent)) return executors.get(agent)
    try {
      const executor = new BudgetExecutor(agent.ctx, { keep }, log, localTool)
      const dispose = agent.ctx.effect(() => {
        const off = agent.ctx.tools.setExecutor(executor)
        return () => off()
      }, 'local-harness: executor')
      const entry = { executor, dispose }
      executors.set(agent, entry)
      log(`executor 已装到 agent ${String(agent.id ?? '?').slice(0, 8)}`)
      return entry
    } catch (error) {
      log(`装 executor 失败 ${error?.stack ?? error}`)
      return undefined
    }
  }

  ctx.effect(
    () =>
      ctx.on('agent/created', ({ agent }) => {
        installFor(agent)
      }),
    'local-harness: executor per agent',
  )

  // 每一步按模型判定是否进入低预算模式（executor 实例常驻，只翻转标志）。
  ctx.effect(
    () =>
      ctx.on('agent/pre-step', async (payload, next) => {
        try {
          const provider = payload.modelSelection?.provider ?? ''
        try {
          engineControl.providers?.set(String(payload.agent?.id ?? ''), provider)
        } catch {
          // 记录失败不影响主流程
        }
        const tokenCtx = extractTokens(payload.messages)
        try {
          lastTokens.set(String(payload.agent?.id ?? ''), tokenCtx)
        } catch {
          // 记录失败不影响主流程
        }
        syncAllow(payload.agent, isLocalProvider(provider), tokenCtx)
        } catch (error) {
          log('白名单同步失败 ' + (error?.message ?? error))
        }
        if (!executorEnabled) return next()
        try {
          const entry = installFor(payload.agent) ?? executors.get(payload.agent)
          if (entry !== undefined) {
            const verdict = await decide(payload.modelSelection, payload.signal)
            if (verdict.narrow !== entry.executor.narrow) {
              entry.executor.narrow = verdict.narrow
              entry.executor.reason = verdict.reason
              log(`agent ${String(payload.agent.id ?? '?').slice(0, 8)} narrow=${verdict.narrow}（${verdict.reason}）`)
            }
          }
        } catch (error) {
          log(`pre-step 异常 ${error?.stack ?? error}`)
        }
        return next()
      }),
    'local-harness: pre-step',
  )

  // 模型请求失败时把原因记下来——否则只能靠截图猜。
  ctx.effect(
    () =>
      ctx.on('agent/request-error', async (payload, next) => {
        // 用本地模型但引擎没起：先把上次的模型拉起来，再让 DSH 重试一次。
        // 比让用户看 5 次 "Connection error" 好得多。
        try {
          const provider = payload?.provider ?? ''
          if (isLocalProvider(provider) && typeof engineControl.load === 'function') {
            const st = await engineControl.status()
            if (!st.ready) {
              const cfg = engineControl.settings()
              const target = (cfg.autoLoadModel ?? '') !== '' ? cfg.autoLoadModel : ''
              if (target !== '') {
                log('请求打到本地模型但引擎未运行，即时加载：' + target)
                const saved = {}
                await engineControl.load({ path: target, ...saved })
                return { kind: 'retry' }
              }
              log('本地引擎未运行，且没有可自动加载的模型（先在面板里加载一次）')
            }
          }
        } catch (error) {
          log('即时加载失败 ' + (error?.message ?? error))
        }
        try {
          const failure = payload?.failure ?? {}
          log(
            `request-error provider=${payload?.provider ?? '?'} code=${failure.code ?? '?'} :: ` +
              String(failure.message ?? '').replace(/\s+/g, ' ').slice(0, 500),
          )
        } catch (error) {
          log(`request-error 记录失败 ${error?.message ?? error}`)
        }
        return next()
      }),
    'local-harness: request-error',
  )

  ctx.effect(
    () =>
      ctx.on('llm/models-updated', () => {
        smallCache.clear()
        log('cache cleared: llm/models-updated')
      }),
    'local-harness: models-updated',
  )

  ctx.effect(
    () =>
      ctx.on('agent/disposed', ({ agent }) => {
        const entry = executors.get(agent)
        if (entry !== undefined) {
          try {
            entry.dispose()
          } catch {
            /* agent 可能先被销毁 */
          }
          executors.delete(agent)
        }
      }),
    'local-harness: cleanup',
  )

  // 插件卸载时必须释放所有 executor：否则它留在 agent scope 里，
  // 下次重新加载会撞上 "Only one tool executor may be registered in each scope"。
  ctx.effect(
    () => () => {
      for (const [, entry] of executors) {
        try {
          entry.dispose()
        } catch {
          /* 忽略 */
        }
      }
      executors.clear()
    },
    'local-harness: dispose executors',
  )

  // 引擎管理接口：左侧栏面板通过它列模型、估显存、加载/卸载。

  // 失败熔断：同一工具连续失败 2 次就不再呈现给它（避免 24 次空转）。
  ctx.effect(
    () =>
      ctx.on('tools/result', (exec, result) => {
        try {
          const name = String(exec?.tool?.name ?? exec?.name ?? '')
          if (name === '') return
          const text = JSON.stringify(result ?? {})
          const failed = /\"isError\"\s*:\s*true|SANDBOX_UNSUPPORTED|Error:/.test(text)
          if (failed) {
            const next = (brokenTools.get(name) ?? 0) + 1
            brokenTools.set(name, next)
            if (next === 2) log('熔断：' + name + ' 连续失败 2 次，本机不再向本地模型提供该工具')
          } else {
            brokenTools.delete(name)
          }
        } catch {
          // 事件结构变化不影响主流程
        }
      }),
    'local-harness: tool fuse',
  )

  // ── 工具结果瘦身 ────────────────────────────────────────────────────────
  // 本地模型窗口小，一条 ls/grep 输出就能吃掉大半上下文。
  // 只对本地 provider 的会话生效；超出上限时保留头尾并提示如何取全量。
  ctx.effect(
    () =>
      ctx.on('tools/post-execute', async (exec, result, next) => {
        try {
          // 记录最近用过的工具：渐进式暴露靠它保证「正在用的不消失」。
          const usedKey = String(exec?.agent?.id ?? '')
          const usedName = String(exec?.name ?? '')
          if (usedKey !== '' && usedName !== '') {
            const prev = recentTools.get(usedKey) ?? []
            recentTools.set(usedKey, [usedName, ...prev.filter((n) => n !== usedName)].slice(0, 6))
          }
        } catch {
          // 记录失败不影响结果
        }
        try {
          const agentId = String(exec?.agent?.id ?? '')
          const provider = engineControl.providers?.get(agentId) ?? ''
          if (!isLocalProvider(provider)) return next()
          const limit = Number(readSettings().toolResultLimit) || 0
          if (limit <= 0 || result?.isError === true) return next()
          const blocks = Array.isArray(result?.content) ? result.content : []
          let total = 0
          for (const block of blocks) {
            if (block?.type === 'text' && typeof block.text === 'string') total += block.text.length
          }
          if (total <= limit) return next()
          const headLen = Math.floor(limit * 0.65)
          const tailLen = Math.floor(limit * 0.25)
          const trimmed = blocks.map((block) => {
            if (block?.type !== 'text' || typeof block.text !== 'string') return block
            const text = block.text
            if (text.length <= limit) return block
            // 按整行切：半行截断会让模型误读（尤其表格/JSON 片段）
            let head = text.slice(0, headLen)
            const headCut = head.lastIndexOf('\n')
            if (headCut > headLen * 0.5) head = head.slice(0, headCut)
            let tail = text.slice(-tailLen)
            const tailCut = tail.indexOf('\n')
            if (tailCut >= 0 && tailCut < tailLen * 0.5) tail = tail.slice(tailCut + 1)
            const dropped = text.length - head.length - tail.length
            const droppedLines = (head + tail).split('\n').length === 0
              ? 0
              : text.split('\n').length - (head.split('\n').length + tail.split('\n').length)
            return {
              ...block,
              text:
                head +
                '\n\n…（已省略 ' + dropped + ' 字符 / ' + droppedLines + ' 行，原始 ' + text.length + ' 字符）\n如需完整内容：换更精确的路径/关键词重查，或用 offset/limit 分页读取具体行\n\n' +
                tail,
            }
          })
          log('工具结果瘦身：' + (exec?.name ?? '?') + ' ' + total + ' → 约 ' + limit + ' 字符')
          return { kind: 'accept', content: trimmed }
        } catch (error) {
          log('工具结果瘦身失败 ' + (error?.message ?? error))
          return next()
        }
      }),
    'local-harness: tool result trim',
  )

  // 注：请求体压缩已移到 proxy.js。
  // 曾经的 llm/stream 钩子行不通 —— options 被 deepFreeze（agent-loop 里 structuredClone 后冻结），
  // 既不能换引用也不能原地改数组，压缩结果落不到真正发出去的请求上。

  ctx.effect(() => registerEngineApi(ctx, cfg, log, // 用全局视图：restrict 只认这套名字，作用域内的（如 ext_*）勾了也会被拒。
    () => { try { return [...ctx.tools.view(undefined).values()].map((d) => d.name) } catch { return ctx.tools.definitions().map((d) => d.name) } }, resyncAll), 'local-harness: engine api')

  // 卸载时释放所有 restrict，别留下指向已销毁上下文的白名单。
  ctx.effect(
    () => () => {
      for (const entry of restricted.values()) {
        try {
          entry.disposer()
        } catch {
          // 忽略
        }
      }
      restricted.clear()
      localAgents.clear()
    },
    'local-harness: release restrictions',
  )




  log(
    `apply: start narrowBelow=${narrowBelow} assumeNarrowWhenUnknown=${assumeNarrow} ` +
      `force=[${forceProviders.join(',')}] keep=[${keep.join(',')}] globals=${ctx.tools.definitions().length} 工具通道=${executorEnabled ? '开' : '关'}`,
  )
}
