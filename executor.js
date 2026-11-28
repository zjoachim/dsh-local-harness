/**
 * 低预算工具面：收窄工具面，并让小模型能真的把工具调起来。
 *
 * 由 agent preset 挂载，只在选该模式的会话生效，不占全局 executor 槽。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { defineTool, projectToolSchema } from '@deepseek-ai/dsh-tools'
import { ToolExecutionPipeline, executeToolBatch, toolErrorMessage } from '@deepseek-ai/dsh-tools/pipeline'

/** 面板里勾选的工具白名单。 */
function readAllowList() {
  try {
    const file = path.join(os.homedir(), '.dsh', 'local-harness-settings.json')
    const s = JSON.parse(fs.readFileSync(file, 'utf8'))
    return s.allowEnforce === true && Array.isArray(s.allowTools) ? s.allowTools : []
  } catch {
    return []
  }
}

// 模块级日志出口：类方法里也能写日志（apply 里赋值）。
let LOG = () => {}

export const name = 'local-harness-executor'

export const inject = ['tools']
const TOOL = 'local_tool'
const LIST = '__list__'
const STATS = '__stats__'

/** 默认收窄阈值。 */
const DEFAULT_NARROW_BELOW = 65536



/** 状态日志：宿主把插件日志写在自己的终端里，这个文件是唯一观测面。 */

// 工具描述压缩：小窗口模型的清单越长越容易挑错，默认只留一句。
let COMPACT = true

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
    // 每次组装工具面时实时读白名单：面板里勾选后不需要重启。
    const live = readAllowList()
    const allow = live.length > 0 ? live : this.cfg.keep
    const keep = new Set([TOOL, ...allow])
    const direct = tools.filter((definition) => definition.name !== TOOL && keep.has(definition.name))
    // 白名单里的工具很少时直接呈现它们：小模型不必再嵌套一层分派调用。
    const threshold = typeof this.cfg.directThreshold === 'number' ? this.cfg.directThreshold : 8
    if (direct.length > 0 && direct.length <= threshold) {
      const wire = direct.map((definition) => projectToolSchema(definition, false))
      try {
        LOG('presented(' + wire.length + '): ' + JSON.stringify(wire).slice(0, 3000))
      } catch {
        // 序列化失败不影响呈现
      }
      return wire
    }
    const schemas = [this.#describedSchema(tools)]
    for (const definition of direct) schemas.push(projectToolSchema(definition, false))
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
    ...others.map((definition) => `- ${definition.name}: ${oneLine(definition.description, COMPACT ? 56 : 110)}`),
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
  // 最近几次调用签名；连续重复说明模型卡住了。
  const recent = []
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
    const signature = String(args?.name ?? '') + ':' + JSON.stringify(args?.args ?? {})
    recent.push(signature)
    if (recent.length > 6) recent.shift()
    const last3 = recent.slice(-3)
    if (last3.length === 3 && last3.every((s) => s === signature)) {
      recent.length = 0
      return (
        '同一个调用已经连续出现 3 次，结果不会变。换个做法：' +
        '先用 ' + LIST + ' 看有没有别的工具，或者改参数再试一次；不要重复同样的调用。'
      )
    }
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
function readAllowSettings() {
  try {
    const file = path.join(os.homedir(), '.dsh', 'local-harness-settings.json')
    const s = JSON.parse(fs.readFileSync(file, 'utf8'))
    return { enabled: s.allowEnforce === true, allow: Array.isArray(s.allowTools) ? s.allowTools : [] }
  } catch {
    return { enabled: false, allow: [] }
  }
}

export function apply(ctx, config = {}) {
  const allowList = readAllowList()
  // 勾了白名单就用它当呈现集合，否则用配置里的 keep。
  const keep = allowList.length > 0 ? allowList : (Array.isArray(config.keep) ? config.keep : [])
  if (config.compactDescriptions === false) COMPACT = false
  const logFile = path.join(os.homedir(), '.dsh', 'local-harness.log')
  const log = (m) => {
    const line = new Date().toISOString() + ' preset-executor ' + m + '\n'
    try {
      fs.appendFileSync(logFile, line)
    } catch {
      // 写不了就算了
    }
    try {
      console.log('[local-harness] ' + m)
    } catch {
      // 无控制台
    }
  }
  LOG = log
  try {
    log('apply 进入，工具总数 ' + ctx.tools.definitions().length)
  } catch (error) {
    log('apply 读取工具表失败 ' + (error?.message ?? error))
  }
  const localTool = makeLocalTool(ctx)
  const executor = new BudgetExecutor(ctx, { keep, directThreshold: config.directThreshold }, log, localTool)
  executor.narrow = true
  executor.reason = 'preset:local-agent'
  try {
    ctx.tools.setExecutor(executor)
  } catch (error) {
    log('setExecutor 失败：' + (error?.message ?? error))
    throw error
  }
  log('executor 已接管：白名单 ' + keep.length + ' 个工具')
  ctx.effect(() => () => { try { executor.dispose?.() } catch { /* 已销毁 */ } }, 'local-harness-executor: dispose')
}
