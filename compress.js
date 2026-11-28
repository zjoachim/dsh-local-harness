/**
 * 上下文压缩的纯函数集合。
 * 单独成文件的原因：宿主侧（index.js）和转发层（proxy.js）都要用；
 * 转发层是唯一能真正改写「发给模型的请求体」的地方，压缩最终要在那里执行。
 */
/**
 * 递归截断旧消息里的长字符串。
 * 只动「值」，id / type / role / name 原样保留 —— 否则工具调用与结果的配对会断掉。
 * @param {unknown} value
 * @param {number} maxStr
 * @returns {unknown}
 */
export function shrinkDeep(value, maxStr) {
  if (typeof value === 'string') {
    // 幂等：同一级别已截过就原样返回。
    // 为什么要标记级别：骨架级(60)与截断级(300~400)对同一段文本产出不同结果，
    // 若每次都重算，历史每轮都在漂移 → 引擎前缀缓存全部失效（实测每轮白算 1.3 万 token ≈ 10 秒）。
    // 已有级别 L：L <= maxStr 说明已经压得足够狠（或正好同级）→ 原样返回；
    // L > maxStr 说明这次要压得更深 → 允许再压。
    const previous = /…\[已截断到 (\d+)\]$/.exec(value)
    if (previous !== null && Number(previous[1]) <= maxStr) return value
    return value.length > maxStr ? value.slice(0, maxStr) + ' …[已截断到 ' + maxStr + ']' : value
  }
  if (Array.isArray(value)) return value.map((item) => shrinkDeep(item, maxStr))
  if (value !== null && typeof value === 'object') {
    // 图片块整体跳过：剪断 base64 只会得到一张坏图，交给 stripOldImages 处理。
    if (typeof value.type === 'string' && /image/i.test(value.type)) return value
    const out = {}
    for (const [key, item] of Object.entries(value)) {
      // arguments 是模型自己发起调用时的参数，截断后会变成非法 JSON，
      // 模型就再也想不起来"我当初用什么提示词画的图"（实测 NeoHorse 因此拒绝重画）。
      if (key === 'arguments') out[key] = item
      else if (key === 'id' || key === 'type' || key === 'role' || key === 'name' || key === 'toolCallId') out[key] = item
      else out[key] = shrinkDeep(item, maxStr)
    }
    return out
  }
  return value
}
function readSettings() {
  try {
    const file = path.join(os.homedir(), '.dsh', 'local-harness-settings.json')
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return {}
  }
}


/**
 * 只保留最后 N 个图片块，更早的换成文字占位。
 * 为什么：一张图动辄上千 token，多轮对话里图片是上下文爆炸的主因，
 * 而「旧的图」通常已经没用了，留着只是占窗口。
 * @param {unknown} messages
 * @param {number} keep 保留最后几张
 * @returns {{ messages: unknown, stripped: number }}
 */

/**
 * 粗估一段消息的 token 数。
 * 关键：图片 base64 不能按字符数算 —— 引擎走视觉编码器，一张图固定约 1500 token，
 * 而它的 base64 有几十万字符，按字符算会把「一张图」估成「七万 token」，压缩逻辑随之失灵。
 * @param {unknown} messages
 * @param {number} imageTokens 单张图的固定估算
 * @returns {number}
 */

/**
 * 原地替换数组内容。
 * 为什么不用 `options.messages = x`：llm/stream 传来的 options 是只读对象，
 * 赋值会抛 "Cannot assign to read only property 'messages'"。
 * 但数组自身通常可写 —— 清空再 push 即可，不需要换引用。
 * @param {unknown} target
 * @param {unknown[]} next
 * @returns {boolean} 是否成功
 */
function replaceArrayInPlace(target, next) {
  if (!Array.isArray(target) || Object.isFrozen(target)) return false
  try {
    target.length = 0
    for (const item of next) target.push(item)
    return true
  } catch {
    return false
  }
}
export function estimateTokens(messages, imageTokens = 1500) {
  let chars = 0
  let cjk = 0
  let images = 0
  const walk = (value) => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item)
      return
    }
    if (value === null || typeof value !== 'object') return
    if (typeof value.type === 'string' && /image/i.test(value.type)) {
      images++
      return
    }
    for (const [key, item] of Object.entries(value)) {
      if (typeof item === 'string') {
        chars += item.length
        cjk += (item.match(/[\u4e00-\u9fa5]/g) ?? []).length
      } else {
        walk(item)
      }
    }
  }
  walk(messages)
  return Math.round(cjk + (chars - cjk) / 4 + images * imageTokens)
}
export function stripOldImages(messages, keep) {
  const list = Array.isArray(messages) ? messages : []
  // 先数出所有图片块的位置（路径 + 顺序）
  const spots = []
  const walk = (value, trail) => {
    if (Array.isArray(value)) {
      value.forEach((item, i) => walk(item, [...trail, i]))
      return
    }
    if (value === null || typeof value !== 'object') return
    if (typeof value.type === 'string' && /image/i.test(value.type)) {
      spots.push({ trail, node: value })
      return
    }
    for (const [k, v] of Object.entries(value)) walk(v, [...trail, k])
  }
  walk(list, [])
  if (spots.length <= keep) return { messages: list, stripped: 0 }
  const doomed = spots.slice(0, spots.length - keep)
  // 复制一份再改，避免动到原对象
  const clone = JSON.parse(JSON.stringify(list))
  let stripped = 0
  for (const spot of doomed) {
    let cursor = clone
    for (let i = 0; i < spot.trail.length - 1; i++) {
      cursor = cursor?.[spot.trail[i]]
      if (cursor === undefined || cursor === null) break
    }
    const lastKey = spot.trail[spot.trail.length - 1]
    if (cursor === undefined || cursor === null) continue
    cursor[lastKey] = { type: 'text', text: '[旧图片已省略，需要时请重新发送]' }
    stripped++
  }
  return { messages: clone, stripped }
}

/**
 * 按 token 预算逐级压紧消息：剥旧图 → 截长文本 → 压成骨架。
 * 三级都只改「值」，不动 id/type/role，工具调用与结果的配对不会断。
 * @param {unknown[]} messages
 * @param {{budget:number, keepTail:number, maxChars:number}} opts
 * @returns {{messages:unknown[], changed:boolean, tokens:number, notes:string[]}}
 */
export function squeezeMessages(messages, opts) {
  // system 消息承载系统提示与工具用法，压掉模型就废了 —— 一律跳过。
  const isProtected = (message) => message !== null && typeof message === 'object' && message.role === 'system'
  const budget = Number(opts?.budget) || 0
  const keepTail = Number(opts?.keepTail) || 8
  const maxChars = Number(opts?.maxChars) || 0
  const notes = []
  let msgs = messages
  let changed = false

  // 预算很小时连最后一张图都留不得（一张图固定约 1500 token）
  const img = stripOldImages(msgs, budget > 0 && budget < 8000 ? 0 : 1)
  if (img.stripped > 0) {
    msgs = img.messages
    changed = true
    notes.push(img.stripped + ' 张旧图片已换成占位')
  }
  if (budget <= 0) return { messages: msgs, changed, tokens: estimateTokens(msgs), notes }

  let tokens = estimateTokens(msgs)
  if (tokens > budget && maxChars > 0 && msgs.length > keepTail + 1) {
    const cutoff = msgs.length - keepTail
    let touched = 0
    msgs = msgs.map((message, index) => {
      if (index >= cutoff || isProtected(message)) return message
      const shrunk = shrinkDeep(message, maxChars)
      if (JSON.stringify(shrunk) !== JSON.stringify(message)) touched++
      return shrunk
    })
    if (touched > 0) {
      changed = true
      tokens = estimateTokens(msgs)
      notes.push(touched + ' 条旧消息截断到 ' + maxChars + ' 字符')
    }
  }
  if (tokens > budget && msgs.length > 4) {
    const hardCut = msgs.length - 4
    let touched = 0
    msgs = msgs.map((message, index) => {
      if (index >= hardCut || isProtected(message)) return message
      // 带工具调用的助手消息保留结构（含 arguments），只把正文压短
      const shrunk = Array.isArray(message?.tool_calls) && message.tool_calls.length > 0
        ? { ...message, content: shrinkDeep(message.content ?? '', 60) }
        : shrinkDeep(message, 60)
      if (JSON.stringify(shrunk) !== JSON.stringify(message)) touched++
      return shrunk
    })
    if (touched > 0) {
      changed = true
      tokens = estimateTokens(msgs)
      notes.push(touched + ' 条更老消息压到骨架')
    }
  }
  // ④ 还不够：连最近窗口也压，只留最后 2 条原样
  if (tokens > budget && msgs.length > 2) {
    const tailCut = msgs.length - 2
    let touched = 0
    msgs = msgs.map((message, index) => {
      if (index >= tailCut || isProtected(message)) return message
      const shrunk = shrinkDeep(message, Math.max(80, Math.floor(maxChars / 2)))
      if (JSON.stringify(shrunk) !== JSON.stringify(message)) touched++
      return shrunk
    })
    if (touched > 0) {
      changed = true
      tokens = estimateTokens(msgs)
      notes.push(touched + ' 条最近消息也截断')
    }
  }
  if (tokens > budget && msgs.length > 2) {
    const tailCut = msgs.length - 2
    let touched = 0
    msgs = msgs.map((message, index) => {
      if (index >= tailCut || isProtected(message)) return message
      const shrunk = shrinkDeep(message, 40)
      if (JSON.stringify(shrunk) !== JSON.stringify(message)) touched++
      return shrunk
    })
    if (touched > 0) {
      changed = true
      tokens = estimateTokens(msgs)
      notes.push(touched + ' 条最近消息压到极限')
    }
  }
  // 尾段收紧：最后 2 条也可能是大头（典型：assistant 的 tool_calls + 工具结果里带图片）。
  // 只保最后 1 条原样，倒数第 2 条允许裁剪；图片一律换占位（模型靠文字描述仍能继续）。
  if (tokens > budget && msgs.length >= 2) {
    const tailStart = msgs.length - 2;
    let touched = 0;
    msgs = msgs.map((message, index) => {
      if (index < tailStart || isProtected(message)) return message;
      // 图片块换占位
      let next = message;
      if (Array.isArray(message?.content)) {
        const mapped = message.content.map((blockItem) => {
          if (typeof blockItem?.type === 'string' && /image/i.test(blockItem.type)) {
            return { type: 'text', text: '[图片已省略]' };
          }
          return blockItem;
        });
        next = { ...message, content: mapped };
      }
      const shrunk = shrinkDeep(next, Math.max(300, Math.floor(maxChars || 400)));
      if (JSON.stringify(shrunk) !== JSON.stringify(message)) touched += 1;
      return shrunk;
    });
    if (touched > 0) {
      changed = true;
      tokens = estimateTokens(msgs);
      notes.push('尾段 ' + touched + ' 条已收紧');
    }
  }
  return { messages: msgs, changed, tokens, notes }
}