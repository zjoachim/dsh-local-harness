/**
 * 本地模型面板 —— 横板仪表盘。
 *
 * 版式：KPI 条 →（左：模型表 / 载入参数）（右：引擎与模型目录 / 引擎日志）→ 通栏「设置」。
 * 设置单独占一行，避免挤在窄列里换行，也避免左侧留大片空白。
 */

window.__ModuleLoader__.load({
  id: 'dsh-local-harness',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const PANEL_ID = 'local-harness'
    const API = '/local-harness/api'

    const CSS = `
.lh-root{width:100%;max-width:100%;box-sizing:border-box;height:100%;overflow:auto;padding:16px 20px 28px;color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.5}
.lh-root *{box-sizing:border-box}
.lh-mono{font-family:var(--ds-font-family-code,ui-monospace,Menlo,monospace);font-variant-numeric:tabular-nums;font-size:12px}
.lh-num{font-variant-numeric:tabular-nums;text-align:right}
.lh-head{display:flex;align-items:center;gap:10px;margin-bottom:14px}
.lh-title{font-size:16px;font-weight:600;margin:0}
.lh-sub{color:var(--dsw-alias-label-secondary);font-size:12px}
.lh-grow{flex:1}
.lh-btn{border:1px solid var(--dsw-alias-border-l3);border-radius:6px;background:rgba(0,0,0,.28);color:inherit;padding:5px 12px;font-size:12.5px;cursor:pointer;white-space:nowrap}
.lh-btn:hover{border-color:var(--dsw-alias-label-secondary)}
.lh-btn:disabled{opacity:.5;cursor:default}
.lh-btn-primary{border:1px solid transparent;border-radius:6px;background:var(--dsw-alias-state-success-primary,#30a46c);color:#fff;padding:5px 14px;font-size:12.5px;font-weight:500;cursor:pointer;white-space:nowrap}
.lh-btn-primary:disabled{opacity:.45;cursor:default}
.lh-btn-danger{border:1px solid transparent;border-radius:6px;background:var(--dsw-alias-state-error-primary,#e5484d);color:#fff;padding:5px 14px;font-size:12.5px;font-weight:500;cursor:pointer;white-space:nowrap}
.lh-btn-danger:disabled{opacity:.45;cursor:default}
.lh-btn-xs{border:1px solid var(--dsw-alias-border-l3);border-radius:5px;background:transparent;color:var(--dsw-alias-label-secondary);padding:1px 7px;font-size:11.5px;cursor:pointer}
.lh-btn-xs:hover{color:var(--dsw-alias-label-primary)}

.lh-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(168px,1fr));gap:8px;margin-bottom:10px}
.lh-kpi{border:1px solid var(--dsw-alias-border-l3);border-radius:8px;padding:8px 11px;min-width:0;background:rgba(0,0,0,.38)}
.lh-kpi-label{color:var(--dsw-alias-label-secondary);font-size:11px;margin-bottom:5px}
.lh-kpi-value{font-size:17px;font-weight:600;line-height:1.2;font-variant-numeric:tabular-nums;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lh-kpi-value.sm{font-size:14px;font-weight:500;line-height:1.45;white-space:normal}
.lh-kpi-foot{color:var(--dsw-alias-label-secondary);font-size:11.5px;margin-top:4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lh-ok{color:var(--dsw-alias-state-success-primary,#30a46c)}
.lh-bad{color:var(--dsw-alias-state-error-primary,#e5484d)}
.lh-warn{color:var(--dsw-alias-state-warning-primary,#d97706)}
.lh-muted{color:var(--dsw-alias-label-secondary)}
.lh-tag{display:inline-flex;align-items:center;gap:6px;font-size:12px;font-weight:500}
.lh-dot{width:7px;height:7px;border-radius:50%;background:currentColor;flex:none}

.lh-grid{display:grid;grid-template-columns:minmax(0,1fr) 340px;gap:14px;align-items:stretch}
@media (max-width:1080px){.lh-grid{grid-template-columns:minmax(0,1fr)}}
.lh-col{display:flex;flex-direction:column;gap:14px;min-width:0}
.lh-col>*:last-child{flex:1}
.lh-card{border:1px solid var(--dsw-alias-border-l3);border-radius:8px;padding:13px;min-width:0;background:rgba(0,0,0,.38)}
.lh-card-head{display:flex;align-items:center;gap:8px;margin-bottom:11px}
.lh-card-title{font-size:12.5px;font-weight:600}
.lh-card-hint{color:var(--dsw-alias-label-secondary);font-size:11.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lh-grow2{flex:1}

/* 模型表固定显示 5 行，滚动看其余；表头吸顶 */
.lh-table-scroll{max-height:196px;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain}
.lh-table-scroll::-webkit-scrollbar{width:8px}
.lh-table-scroll::-webkit-scrollbar-thumb{background:var(--dsw-alias-border-l3);border-radius:4px}
.lh-table thead th{position:sticky;top:0;z-index:1;background:rgba(0,0,0,.55);backdrop-filter:blur(4px)}
.lh-table{width:100%;table-layout:fixed;border-collapse:collapse;font-size:12.5px}
.lh-table-wrap{max-height:none;overflow:visible}
.lh-table th{text-align:left;padding:4px 7px;color:var(--dsw-alias-label-secondary);font-weight:500;font-size:11.5px;border-bottom:1px solid var(--dsw-alias-border-l3);white-space:nowrap}
.lh-table th.lh-num{text-align:right}
.lh-table td:last-child{overflow:visible;text-overflow:clip}
.lh-table td{padding:4px 7px;border-bottom:1px solid var(--dsw-alias-border-l3);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lh-table tbody tr{cursor:pointer}
.lh-table tbody tr:hover td{background:var(--dsw-alias-interactive-bg-hover)}
.lh-table tr.sel td{background:var(--dsw-alias-interactive-bg-hover)}
.lh-table col.c-size{width:80px}.lh-table col.c-arch{width:66px}.lh-table col.c-ctx{width:82px}.lh-table col.c-layer{width:44px}
.lh-table col.c-cap{width:116px}.lh-table col.c-act{width:46px}

.lh-field{display:grid;grid-template-columns:76px minmax(0,1fr);gap:10px;align-items:center;margin-bottom:9px}
.lh-field>span:first-child{color:var(--dsw-alias-label-secondary);font-size:11.5px}
.lh-controls{display:flex;align-items:center;gap:8px;min-width:0;flex-wrap:wrap}
.lh-controls .lh-input{width:104px}
.lh-settings .lh-controls .lh-input{width:auto;min-width:96px}
.lh-controls .lh-btn{width:56px;text-align:center;padding:5px 0}
.lh-controls .lh-select{width:168px;flex:none}
.lh-controls .lh-hint{min-width:96px}
.lh-input{background:rgba(0,0,0,.28);border:1px solid var(--dsw-alias-border-l3);border-radius:6px;color:inherit;padding:5px 8px;font-size:12.5px;min-width:0;outline:none;height:30px}
.lh-input:focus{border-color:var(--dsw-alias-state-business-primary,#4d6bfe)}
.lh-select{background:rgba(0,0,0,.28);border:1px solid var(--dsw-alias-border-l3);border-radius:6px;color:inherit;padding:5px 8px;font-size:12.5px;flex:1;min-width:0;height:30px}
.lh-hint{color:var(--dsw-alias-label-secondary);font-size:11.5px}

.lh-usage{display:flex;flex-wrap:wrap;gap:4px 14px;font-size:11.5px;color:var(--dsw-alias-label-secondary);margin:10px 0 7px}
.lh-usage b{color:var(--dsw-alias-label-primary);font-weight:600;font-variant-numeric:tabular-nums}
.lh-bar{height:6px;border-radius:3px;background:var(--dsw-alias-border-l3);overflow:hidden}
.lh-bar>i{display:block;height:100%;border-radius:3px}
.lh-bar-ok>i{background:var(--dsw-alias-state-success-primary,#30a46c)}
.lh-bar-bad>i{background:var(--dsw-alias-state-error-primary,#e5484d)}

.lh-radio-row{display:flex;gap:14px;flex-wrap:wrap;margin-bottom:8px}
.lh-radio{display:inline-flex;align-items:center;gap:5px;cursor:pointer;font-size:12px}
.lh-radio input{accent-color:var(--dsw-alias-state-business-primary,#4d6bfe);width:13px;height:13px;margin:0}

/* 两栏按行流动：字段依次填满左栏再进右栏，避免某一栏留大片空白 */
.lh-settings{column-count:2;column-gap:30px}
.lh-settings>div{break-inside:auto}
.lh-settings .lh-field,.lh-settings .lh-group-title{break-inside:avoid}
@media (max-width:980px){.lh-settings{column-count:1}}
.lh-settings .lh-field{grid-template-columns:98px minmax(0,1fr);align-items:start}
.lh-settings .lh-hint{min-width:0}
.lh-settings .lh-field>span:last-child{font-size:11px;line-height:1.45;min-width:0}
.lh-group-title{font-size:11px;color:var(--dsw-alias-label-secondary);margin-bottom:6px;letter-spacing:.3px;padding-bottom:4px;border-bottom:1px solid var(--dsw-alias-border-l3)}

.lh-dirs{display:grid;gap:4px;margin-bottom:7px}
.lh-dir{display:flex;align-items:center;gap:8px;border:1px solid var(--dsw-alias-border-l3);border-radius:6px;padding:3px 7px;font-size:11.5px;min-width:0}
.lh-dir span{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lh-modal-mask{position:fixed;inset:0;z-index:60;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;padding:24px}
.lh-modal{width:min(760px,100%);max-height:82vh;overflow:auto;border-radius:10px;background:rgba(14,16,22,.96);border:1px solid rgba(255,255,255,.10);box-shadow:0 18px 60px rgba(0,0,0,.55)}
.lh-modal-head{display:flex;align-items:center;gap:8px;padding:12px 16px;border-bottom:1px solid var(--dsw-alias-border-l3)}
.lh-modal-title{font-size:14px;font-weight:600;color:var(--dsw-alias-label-primary)}
.lh-modal-body{padding:12px 16px}
.lh-modal-foot{display:flex;justify-content:flex-end;gap:8px;padding:12px 16px;border-top:1px solid var(--dsw-alias-border-l3)}
.lh-chev{width:22px;height:22px;padding:0;flex:none;border-radius:5px;border:1px solid var(--dsw-alias-border-l3);background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;font-size:13px;line-height:1}
.lh-chev:hover{background:rgba(255,255,255,.08)}
.lh-cap{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;border-radius:5px;margin-right:5px;border:1px solid rgba(255,255,255,.08);color:var(--dsw-alias-label-secondary);background:rgba(0,0,0,.55)}

.lh-cap-eye{background:#15224a;color:#8fa8ff;border-color:#26386e}
.lh-cap-hand{background:#10301f;color:#66d99b;border-color:#1d5136}
.lh-cap-brain{background:#241a40;color:#b699ff;border-color:#3c2c66}
.lh-tools{max-height:170px;overflow:auto;border:1px solid var(--dsw-alias-border-l3);border-radius:6px;padding:7px 9px;background:rgba(0,0,0,.45)}

.lh-logs{margin:0;font-family:var(--ds-font-family-code,ui-monospace,Menlo,monospace);font-size:11.5px;color:var(--dsw-alias-label-secondary);background:rgba(0,0,0,.34);border:1px solid var(--dsw-alias-border-l3);border-radius:6px;padding:9px;max-height:240px;overflow:auto;white-space:pre-wrap}
.lh-alert{border:1px solid var(--dsw-alias-state-error-primary,#e5484d);color:var(--dsw-alias-state-error-primary,#e5484d);border-radius:6px;padding:8px 11px;font-size:12px;margin-bottom:12px}
`

    const gib = (mib) => (mib >= 1024 ? `${(mib / 1024).toFixed(2)} GiB` : `${Math.round(mib)} MiB`)

    /** 数字输入：空串就是"没填"，由调用方回退到默认值。 */
    const numOr = (raw, fallback) => {
      const n = Number(String(raw).trim())
      return Number.isFinite(n) && n > 0 ? n : fallback
    }


    /** 把模型文件名/声明 id 归一化后比对：去掉量化后缀、统一分隔符。 */
    const normalizeModelKey = (raw) =>
      String(raw)
        .toLowerCase()
        .replace(/\.gguf$/, '')
        .replace(/[-._](q\d[\w_]*|iq\d[\w_]*|f16|bf16|fp16)$/, '')
        .replace(/[\/\\]/g, '-')
        .replace(/[^a-z0-9.-]+/g, '-')
        .replace(/-+/g, '-')

    /** 在 provider 声明表里找这个模型文件对应的窗口。 */
    const matchDeclared = (declared, modelName) => {
      if (!declared || !modelName) return null
      const key = normalizeModelKey(modelName)
      const entries = Object.entries(declared)
      for (const [id, win] of entries) {
        if (normalizeModelKey(id) === key) return { id, win }
      }
      for (const [id, win] of entries) {
        const k = normalizeModelKey(id)
        if (k.includes(key) || key.includes(k)) return { id, win }
      }
      return null
    }
    function Icon() {
      return h('svg', { viewBox: '0 0 24 24', width: 20, height: 20, fill: 'none', 'aria-hidden': true },
        h('rect', { x: 3, y: 5, width: 18, height: 12, rx: 2.5, stroke: 'currentColor', strokeWidth: 1.6 }),
        h('path', { d: 'M8 21h8M12 17v4', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round' }))
    }

    /** 能力图标：视觉 / 工具 / 思考，和 LM Studio 一样一眼可辨。 */
    function IconEye() {
      return h('svg', { viewBox: '0 0 24 24', width: 19, height: 19, fill: 'none', stroke: 'currentColor',
        strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
        h('path', { d: 'M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12Z', strokeWidth: 1.8 }),
        h('circle', { cx: 12, cy: 12, r: 2.6, strokeWidth: 1.8 }))
    }

    /** 工具：实心手（Material pan_tool 造型，小尺寸比描边清晰）。 */
    function IconHand() {
      return h('svg', { viewBox: '0 0 24 24', width: 19, height: 19, fill: 'currentColor', 'aria-hidden': true },
        h('g', { transform: 'translate(3,2) scale(0.74)' },
          h('path', { d: 'M23 5.5V20c0 2.2-1.8 4-4 4h-7.3c-1.08 0-2.1-.43-2.85-1.19L1 14.83s1.26-1.23 1.3-1.25c.22-.19.49-.29.79-.29.22 0 .42.06.6.16.04.01 4.31 2.46 4.31 2.46V4c0-.83.67-1.5 1.5-1.5S11 3.17 11 4v7h1V1.5c0-.83.67-1.5 1.5-1.5S15 .67 15 1.5V11h1V2.5c0-.83.67-1.5 1.5-1.5s1.5.67 1.5 1.5V11h1V5.5c0-.83.67-1.5 1.5-1.5s1.5.67 1.5 1.5z' })))
    }

    function IconBrain() {
      return h('svg', { viewBox: '0 0 24 24', width: 19, height: 19, fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
        h('path', { d: 'M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z' }),
        h('path', { d: 'M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z' }),
        h('path', { d: 'M12 5v13' }))
    }

    function Radio({ value, current, onPick, text }) {
      return h('label', { className: 'lh-radio' },
        h('input', { type: 'radio', checked: current === value, onChange: () => onPick(value) }),
        h('span', null, text))
    }

    /** 输入框工具行里的显存/速度指示，只在模型加载后出现。 */
    function VramChip() {
      const [s, setS] = React.useState(null)
      React.useEffect(() => {
        let alive = true
        const tick = async () => {
          try {
            const d = await (await fetch(API + '/state')).json()
            if (!alive) return
            setS(d.ok ? d : null)
            // token/s 由消息底部的 TurnTps 负责，这里只管显存
          } catch {
            if (alive) setS(null)
          }
        }
        void tick()
        const tm = setInterval(tick, 4000)
        return () => { alive = false; clearInterval(tm) }
      }, [])
      if (!s || !s.engine || !s.engine.ready || !s.gpu || !s.gpu.ok) return null
      const used = s.gpu.totalMiB - s.gpu.freeMiB
      const pct = Math.round((used / s.gpu.totalMiB) * 100)
      const tone = pct >= 95 ? 'var(--dsw-alias-state-error-primary,#e5484d)' : 'var(--dsw-alias-label-primary,#fff)'
      return h('span', {
        title: (s.engine.modelPath || '') + '\n上下文 ' + (s.engine.context || ''),
        style: { display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, color: tone, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', padding: '0 2px' },
      },
        h('span', { style: { width: 5, height: 5, borderRadius: '50%', background: 'currentColor' } }),
        h('span', null,
          (typeof s.engine.estimatedMiB === 'number'
            ? '本地 ~' + (s.engine.estimatedMiB / 1024).toFixed(1) + 'G · '
            : '') + '整卡 ' + pct + '%'))
    }

    /** 每轮结束的生成速度，出现在动作行上方。 */
    function TurnTps(props) {
      const [info, setInfo] = React.useState(null)
      React.useEffect(() => {
        let alive = true
        void (async () => {
          try {
            // 先确认这个会话最近一次请求走的是本地 provider，
            // 否则 API 模型的会话也会显示本地引擎的吞吐。
            const sid = String(props?.sessionId ?? '')
            const who = await (await fetch(API + '/last-provider?session=' + encodeURIComponent(sid))).json()
            if (!alive || !who.ok || !/local|lmstudio|llamacpp|ollama/i.test(String(who.provider ?? ''))) return
            const st = await (await fetch(API + '/state')).json()
            if (!alive || !st.ok || !st.engine || !st.engine.ready) return
            const pf = await (await fetch(API + '/perf')).json()
            if (alive && pf.ok && typeof pf.tps === 'number') setInfo(pf)
          } catch {
            // 拿不到就不显示
          }
        })()
        return () => { alive = false }
      }, [])
      if (info === null) return null
      return h('div', {
        style: { fontSize: 11, lineHeight: '18px', color: 'var(--dsw-alias-label-secondary)', fontVariantNumeric: 'tabular-nums' },
        title: typeof info.promptTps === 'number' ? '预填充 ' + info.promptTps.toFixed(1) + ' token/s' : '',
      }, info.tps.toFixed(1) + ' token/s',
        info.overflowed === true &&
          h('span', { style: { color: 'var(--dsw-alias-state-warning-primary,#d97706)', marginLeft: 8 } },
            '⚠ 上次请求超出上下文，回复可能被截断（把上下文调大或把加载保护放到宽松）'))
    }

    function Panel() {
      const [state, setState] = React.useState(null)
      const [error, setError] = React.useState('')
      const [busy, setBusy] = React.useState('')
      const [selected, setSelected] = React.useState('')
      const [context, setContext] = React.useState('16384')
      const [gpuLayers, setGpuLayers] = React.useState('')
      const [kvType, setKvType] = React.useState('q8_0')
      const [estimate, setEstimate] = React.useState(null)
      const [logs, setLogs] = React.useState('')
      const [showLogs, setShowLogs] = React.useState(true)

      const [binary, setBinary] = React.useState('')
      const [template, setTemplate] = React.useState('')
      const [dirs, setDirs] = React.useState([])
      const [newDir, setNewDir] = React.useState('')
      const [contextMode, setContextMode] = React.useState('model-max')
      const [customContext, setCustomContext] = React.useState('16384')
      const [minContext, setMinContext] = React.useState('2048')
      const [guardrail, setGuardrail] = React.useState('balanced')
      const [overflow, setOverflow] = React.useState('truncate')
      const [kvOffload, setKvOffload] = React.useState(true)
      const [autoLoad, setAutoLoad] = React.useState(false)
      const [ttlMinutes, setTtlMinutes] = React.useState('0')
      const [allowEnforce, setAllowEnforce] = React.useState(false)
      const [proxyEnabled, setProxyEnabled] = React.useState(false)
      const [proxyPort, setProxyPort] = React.useState('5001')
      const [grammarMode, setGrammarMode] = React.useState('off')
      const [grammarPath, setGrammarPath] = React.useState('')
      const [enableThinking, setEnableThinking] = React.useState('auto')
      const [draftModel, setDraftModel] = React.useState('')
      const [draftNmax, setDraftNmax] = React.useState('3')
      const [toolResultLimit, setToolResultLimit] = React.useState('8000')
      const [oldContentChars, setOldContentChars] = React.useState('400')
      const [progressiveTools, setProgressiveTools] = React.useState(false)
      const [progressiveTopK, setProgressiveTopK] = React.useState('6')
      const [stripImagePrompt, setStripImagePrompt] = React.useState(true)
      const [pruneDegenerate, setPruneDegenerate] = React.useState(true)
      const [yieldVram, setYieldVram] = React.useState(false)
      const [pipelineMode, setPipelineMode] = React.useState('auto')
      const [advOpen, setAdvOpen] = React.useState(false)
      const [disk, setDisk] = React.useState(null)
      const [repo, setRepo] = React.useState('')
      const [q, setQ] = React.useState('')
      const [found, setFound] = React.useState([])
      const [repoFiles, setRepoFiles] = React.useState([])
      const [repoBusy, setRepoBusy] = React.useState('')
      const [picked, setPicked] = React.useState([])
      const [dl, setDl] = React.useState([])
      const [armedDelete, setArmedDelete] = React.useState('')
      const [dialogOpen, setDialogOpen] = React.useState(false)
      // 轮询靠这两个 ref 决定「能不能改用户的选择」——回弹的根就在这里。
      const userPickedRef = React.useRef(false)
      const dialogOpenRef = React.useRef(false)
      React.useEffect(() => {
        dialogOpenRef.current = dialogOpen
      }, [dialogOpen])
      const [mgmtMsg, setMgmtMsg] = React.useState('')
      const [doctor, setDoctor] = React.useState([])
      const [threads, setThreads] = React.useState('')
      const [batch, setBatch] = React.useState('')
      const [ubatch, setUbatch] = React.useState('')
      const [parallel, setParallel] = React.useState('1')
      const [seed, setSeed] = React.useState('-1')
      const [flashAttn, setFlashAttn] = React.useState(true)
      const [mmap, setMmap] = React.useState(true)
      const [useMmproj, setUseMmproj] = React.useState(true)
      const [extraArgs, setExtraArgs] = React.useState('')
      const [allowTools, setAllowTools] = React.useState([])
      const [toolList, setToolList] = React.useState({ mcp: [], tools: [] })
      const [tplCap, setTplCap] = React.useState(null)
      const [cfgLoaded, setCfgLoaded] = React.useState(false)

      const call = async (method, url, body) => {
        const res = await fetch(url, {
          method,
          headers: body ? { 'content-type': 'application/json' } : undefined,
          body: body ? JSON.stringify(body) : undefined,
        })
        return res.json()
      }

      const pushSetting = async (patch) => {
        try {
          await call('POST', `${API}/settings`, patch)
        } catch {
          // 保留本地状态，用户可再点一次
        }
      }

      /** 磁盘占用与下载进度：有任务在跑时刷得更勤。 */
      const pollMgmt = React.useCallback(async () => {
        try {
          const doc = await call('GET', `${API}/doctor`)
          if (doc.ok) setDoctor(doc.checks ?? [])
          const d = await call('GET', `${API}/disk`)
          if (d.ok) setDisk(d)
          const j = await call('GET', `${API}/downloads`)
          if (j.ok) setDl(j.downloads ?? [])
        } catch {
          // 下次再试
        }
      }, [])

      React.useEffect(() => {
        void pollMgmt()
        const tm = setInterval(pollMgmt, 2500)
        return () => clearInterval(tm)
      }, [pollMgmt])
      const loadTools = React.useCallback(async () => {
        try {
          const tl = await call('GET', `${API}/tools`)
          if (tl.ok) setToolList({ mcp: tl.mcp ?? [], tools: tl.tools ?? [] })
        } catch {
          // 下次挂载再试
        }
      }, [])

      React.useEffect(() => { void loadTools() }, [loadTools])

      // 引擎就绪后查一次模板能力；模型换了要重查。
      const templateKey = String(state?.engine?.modelPath ?? '') + '|' + String(state?.engine?.ready ?? false)
      React.useEffect(() => {
        if (!state?.engine?.ready) { setTplCap(null); return }
        let alive = true
        void (async () => {
          try {
            const r2 = await (await fetch(API + '/template')).json()
            if (alive) setTplCap(r2)
          } catch {
            if (alive) setTplCap(null)
          }
        })()
        return () => { alive = false }
      }, [templateKey, state?.engine?.ready])

      /** 列出仓库里的 gguf 文件。 */
      const queryRepo = async () => {
        const r0 = repo.trim()
        if (r0 === '') return setMgmtMsg('先填仓库，例如 Qwen/Qwen3-VL-2B-Instruct-GGUF')
        setRepoBusy('query')
        setMgmtMsg('')
        try {
          const j = await call('GET', `${API}/hf-files?repo=${encodeURIComponent(r0)}`)
          if (j.ok) { setRepoFiles(j.files ?? []); setPicked([]) }
          else setMgmtMsg('查询失败：' + (j.error ?? '未知'))
        } finally {
          setRepoBusy('')
        }
      }

      /** 模型发现：按下载量搜索 GGUF 仓库。 */
      const searchModels = async () => {
        setRepoBusy('search')
        setMgmtMsg('')
        try {
          const j = await call('GET', `${API}/hf-search?limit=15&q=${encodeURIComponent(q)}`)
          if (j.ok) setFound(j.models ?? [])
          else setMgmtMsg('搜索失败：' + (j.error ?? ''))
        } finally {
          setRepoBusy('')
        }
      }

      /** 点搜索结果：直接填入仓库并拉取文件列表。 */
      const pickRepo = async (id) => {
        setRepo(id)
        setRepoFiles([])
        setPicked([])
        setRepoBusy('query')
        try {
          const j = await call('GET', `${API}/hf-files?repo=${encodeURIComponent(id)}`)
          if (j.ok) setRepoFiles(j.files ?? [])
          else setMgmtMsg('查询失败：' + (j.error ?? ''))
        } finally {
          setRepoBusy('')
        }
      }
      const startDownload = async () => {
        if (picked.length === 0) return setMgmtMsg('先勾选要下载的文件')
        setRepoBusy('download')
        try {
          const j = await call('POST', `${API}/download`, { repo: repo.trim(), files: picked })
          setMgmtMsg(j.ok ? '已开始下载 ' + picked.length + ' 个文件' : '启动失败：' + (j.error ?? ''))
          await pollMgmt()
        } finally {
          setRepoBusy('')
        }
      }

      const deleteModel = async (m, withMmproj) => {
        try {
          const j = await call('POST', `${API}/delete`, { path: m.path, withMmproj, confirm: true })
          setMgmtMsg(j.ok ? '已删除 ' + m.name : '删除失败：' + (j.error ?? ''))
          setArmedDelete('')
          setCfgLoaded(false)
          await refresh()
        } catch (e) {
          setMgmtMsg('删除失败：' + String(e.message ?? e))
        }
      }
      const refresh = async () => {
        try {
          const data = await call('GET', `${API}/state`)
          if (!data.ok) throw new Error(data.error ?? '读取失败')
          // 不在这里清 error：轮询会把刚出现的失败提示刷掉
          setState(data)
          if (!cfgLoaded && data.config) {
            const c = data.config
            setBinary(c.binary ?? '')
            setTemplate(c.chatTemplateFile ?? '')
            setDirs(c.modelsDirs ?? [])
            setKvType(c.defaultKv ?? 'q8_0')
            setContextMode(c.contextMode ?? 'model-max')
            setCustomContext(String(c.customContext ?? 16384))
            setMinContext(String(c.minContext ?? 2048))
            setGuardrail(c.guardrail ?? 'balanced')
            setOverflow(c.overflow ?? 'truncate')
            setKvOffload(c.kvOffload !== false)
            setAutoLoad(c.autoLoad === true)
            setTtlMinutes(String(c.ttlMinutes ?? 0))
            setAllowEnforce(c.allowEnforce === true)
            setProxyEnabled(c.proxyEnabled === true)
            setProxyPort(String(c.proxyPort ?? 5001))
            setGrammarMode(c.grammarMode ?? 'off')
            setGrammarPath(c.grammarPath ?? '')
            setEnableThinking(c.enableThinking ?? 'auto')
            setDraftModel(c.draftModel ?? '')
            setDraftNmax(String(c.draftNmax ?? 3))
            setToolResultLimit(String(c.toolResultLimit ?? 8000))
            setOldContentChars(String(c.oldContentChars ?? 400))
            setProgressiveTools(c.progressiveTools === true)
            setProgressiveTopK(String(c.progressiveTopK ?? 6))
            setStripImagePrompt(c.stripImagePrompt !== false)
            setPruneDegenerate(c.pruneDegenerate !== false)
            setYieldVram(c.yieldVram === true)
            setPipelineMode(String(c.pipelineMode ?? 'auto'))
            setAllowTools(c.allowTools ?? [])
            setCfgLoaded(true)
          }
          // 自动选中只在「用户还没自己选过、弹窗也没开」时执行；
          // updater 内不做任何 setXxx（React 要求 updater 是纯函数，副作用会覆盖用户输入）。
          if (!userPickedRef.current && !dialogOpenRef.current) {
            const running = data.engine?.ready ? data.engine.modelPath : ''
            if (running) setSelected(running)
            else {
              setSelected((prev) => {
                if (prev !== '') return prev
                const free = data.gpu?.freeMiB ?? 0
                const list = data.models ?? []
                const fitting = list.filter((m) => m.bytes && m.bytes / 1048576 + 1200 <= free)
                const pick = fitting[0] ?? list[list.length - 1] ?? null
                return pick?.path ?? ''
              })
            }
          }
          try {
            const logRes = await call('GET', `${API}/logs?lines=40`)
            setLogs(logRes.ok ? logRes.text : '')
          } catch {
            // 日志是次要信息
          }
        } catch (e) {
          setError(String(e.message ?? e))
        }
      }

      React.useEffect(() => {
        void refresh()
        const timer = setInterval(() => void refresh(), 4000)
        return () => clearInterval(timer)
      }, [])

      const model = (state?.models ?? []).find((m) => m.path === selected)

      // 选中变化时套用保存过的参数：面板重挂载后靠它恢复，否则一刷新就回默认值。
      // 依赖只能写 [selected]。
      // 一旦加上 state?.saved，轮询每 4 秒产生新对象 → effect 每轮都跑 → 输入框被刷回旧值（回弹）。
      React.useEffect(() => {
        if (selected === '') return
        const s0 = state?.saved?.[selected]
        const m = (state?.models ?? []).find((x) => x.path === selected)
        const declared = matchDeclared(state?.config?.declaredWindows, m?.name ?? '')
        setContext(String(
          s0?.context ??
            declared?.win ??
            (m?.contextTrain ? Math.min(m.contextTrain, 16384) : 8192),
        ))
        setGpuLayers(String(s0?.gpuLayers ?? m?.layers ?? ''))
        setKvType(s0?.kvType ?? state?.config?.defaultKv ?? 'q8_0')
        setThreads(s0?.threads ? String(s0.threads) : '')
        setBatch(s0?.batch ? String(s0.batch) : '')
        setUbatch(s0?.ubatch ? String(s0.ubatch) : '')
        setParallel(String(s0?.parallel ?? 1))
        setSeed(String(s0?.seed ?? -1))
        setFlashAttn(s0?.flashAttn !== false)
        setMmap(s0?.mmap !== false)
        setUseMmproj(s0?.mmproj !== false)
        setExtraArgs(s0?.extraArgs ?? '')
      }, [selected])

      const chooseModel = (p) => {
        userPickedRef.current = true
        setSelected(p)
        const m = (state?.models ?? []).find((x) => x.path === p)
        setGpuLayers(String(m?.layers ?? ''))
        const saved = state?.saved?.[p]
        if (saved) {
          setContext(String(saved.context ?? 16384))
          setGpuLayers(String(saved.gpuLayers ?? m?.layers ?? ''))
          setKvType(saved.kvType ?? 'q8_0')
        } else {
          const declared = matchDeclared(state?.config?.declaredWindows, m?.name ?? '')
          if (declared !== null) setContext(String(declared.win))
          else if (m?.contextTrain) setContext(String(Math.min(m.contextTrain, 16384)))
        }
      }

      // provider 里声明的窗口：面板用它当默认，也用来做一致性提醒。
      const declaredCtx = matchDeclared(state?.config?.declaredWindows, model?.name ?? '')
      const ctxValue = numOr(context, 8192)
      const layersValue = numOr(gpuLayers, model?.layers ?? 0)

      const doEstimate = React.useCallback(async () => {
        if (!selected) return setEstimate(null)
        try {
          const data = await call('POST', `${API}/estimate`, {
            path: selected,
            context: numOr(context, 8192),
            gpuLayers: numOr(gpuLayers, model?.layers ?? 0),
            kvType,
          })
          setEstimate(data.ok ? data.estimate : null)
        } catch {
          setEstimate(null)
        }
      }, [selected, context, gpuLayers, kvType, model])

      React.useEffect(() => { void doEstimate() }, [doEstimate])

      /** 按空闲显存挑最大能装下的上下文，不低于设置里的最小上下文。 */
      /** 参数一改就落盘：之前只有加载成功才存，面板一重挂载就回弹。 */
      const saveModelParams = React.useCallback((patch) => {
        if (selected === '') return
        const body = {
          path: selected,
          context: numOr(patch.context ?? context, 8192),
          gpuLayers: Number(patch.gpuLayers ?? gpuLayers) || 0,
          kvType: patch.kvType ?? kvType,
          // 高级参数原样透传：patch 里给了什么就带什么
          ...patch,
        }
        void fetch(API + '/model-state', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }).catch(() => {})
      }, [selected, context, gpuLayers, kvType])

      /** 一次保存弹窗里的全部参数（不加载）。 */
      const saveAllParams = () => saveModelParams({
        context: numOr(context, 8192),
        gpuLayers: Number(gpuLayers) || 0,
        kvType,
        threads: Number(threads) || 0,
        batch: Number(batch) || 0,
        ubatch: Number(ubatch) || 0,
        parallel: Number(parallel) || 1,
        seed: Number(seed) >= 0 ? Number(seed) : -1,
        flashAttn,
        mmap,
        mmproj: useMmproj,
        extraArgs,
      })

      const autoTune = async () => {
        if (!selected) return
        const floor = numOr(minContext, 2048)
        const cap = model?.contextTrain ? Math.min(model.contextTrain, 32768) : 32768
        const candidates = [32768, 24576, 16384, 12288, 8192, 6144, 4096, 3072, 2048].filter((c) => c <= cap && c >= floor)
        for (const c of candidates) {
          const d = await call('POST', `${API}/estimate`, { path: selected, context: c, gpuLayers: layersValue, kvType })
          if (d.ok && d.estimate?.fits) return setContext(String(c))
        }
        if (candidates.length > 0) setContext(String(candidates[candidates.length - 1]))
      }

      const doLoad = async () => {
        if (!selected) return
        setBusy('load')
        try {
          const data = await call('POST', `${API}/load`, {
            path: selected,
            context: ctxValue,
            gpuLayers: layersValue || model?.layers,
            kvType,
            threads: Number(threads) || 0,
            batch: Number(batch) || 0,
            ubatch: Number(ubatch) || 0,
            parallel: Number(parallel) || 1,
            seed: Number(seed) >= 0 ? Number(seed) : -1,
            flashAttn,
            mmap,
            mmproj: useMmproj,
            extraArgs,
          })
          setError(data.ok ? '' : (data.error ?? '加载失败'))
          await refresh()
        } finally {
          setBusy('')
        }
      }

      const doUnload = async () => {
        setBusy('unload')
        try {
          await call('POST', `${API}/unload`, {})
          await refresh()
        } finally {
          setBusy('')
        }
      }

      const saveSettings = async () => {
        await call('POST', `${API}/settings`, {
          binary,
          chatTemplateFile: template,
          modelsDirs: dirs,
          port: state?.config?.port ?? 5000,
          contextMode,
          customContext: numOr(customContext, 16384),
          minContext: numOr(minContext, 2048),
          guardrail,
          overflow,
          kvOffload,
          autoLoad,
          ttlMinutes: Number(ttlMinutes) || 0,
          allowEnforce,
          allowTools,
          proxyEnabled,
          proxyPort: numOr(proxyPort, 5001),
          grammarMode,
          grammarPath,
          enableThinking,
          draftModel,
          draftNmax: numOr(draftNmax, 3),
          toolResultLimit: Number(toolResultLimit) || 0,
          oldContentChars: Number(oldContentChars) || 0,
          progressiveTools,
          progressiveTopK: numOr(progressiveTopK, 6),
          stripImagePrompt,
          pruneDegenerate,
          yieldVram,
          pipelineMode,
        })
        setCfgLoaded(false)
        await refresh()
      }

      const style = h('style', { key: 'css' }, CSS)

      if (state === null) {

      // 转发层自检：没指向 5001 时，图片翻译/压缩/退化剔除全部无效 —— 必须显式告知。
      const providerBaseUrl = String(state?.config?.providerBaseUrl ?? '')
      const proxyPort = Number(state?.config?.proxyPort ?? 5001)
      const proxyWiredWarning =
        state?.config?.proxyEnabled === true &&
        providerBaseUrl !== '' &&
        !providerBaseUrl.includes(':' + proxyPort)
          ? h('div', {
              className: 'lh-warn-box',
              style: {
                display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12,
                padding: '9px 12px', borderRadius: 6, fontSize: 12.5,
                background: 'rgba(229,72,77,.14)', border: '1px solid rgba(229,72,77,.45)',
                color: 'var(--dsw-alias-label-primary)',
              },
            },
              h('span', null, '⚠'),
              h('span', { style: { flex: 1 } },
                '转发层已开，但 provider 指向 ' + providerBaseUrl +
                '（不是 :' + proxyPort + '）→ 图片翻译、上下文压缩、退化回复剔除全部不生效。'),
              h('span', { className: 'lh-mono lh-hint' }, '把 baseURL 改成 http://127.0.0.1:' + proxyPort + '/v1'))
          : null

      return h('div', { className: 'lh-root' }, style,
        proxyWiredWarning,
          h('div', { className: 'lh-sub' }, error || '正在读取引擎状态…'))
      }

      const gpu = state.gpu ?? {}
      const engine = state.engine ?? {}
      const models = state.models ?? []
      const pct = estimate && estimate.freeMiB > 0 ? Math.round((estimate.totalMiB / estimate.freeMiB) * 100) : 0
      const loaded = Boolean(engine.ready && engine.modelPath && engine.modelPath === selected)
      const livePct = gpu.ok ? Math.round(((gpu.totalMiB - gpu.freeMiB) / gpu.totalMiB) * 100) : 0

      const toolCheck = (name) => allowTools.includes(name)
      const toggleTool = (name, on) => {
        const next = on ? [...new Set([...allowTools, name])] : allowTools.filter((n) => n !== name)
        setAllowTools(next)
        void pushSetting({ allowTools: next })
      }

      // ── 模型表 ──
      const modelTable = h('div', { className: 'lh-card' },
        h('div', { className: 'lh-card-head' },
          h('div', { className: 'lh-card-title' }, '模型'),
          h('div', { className: 'lh-grow2' }),
          h('div', { className: 'lh-card-hint' }, models.length + ' 个 · 显示 5 行，滚动看其余')),
        models.length === 0
          ? h('div', { className: 'lh-hint' }, '没找到 GGUF，检查模型目录。')
          : h('div', { className: 'lh-table-scroll' }, h('table', { className: 'lh-table' },
              h('colgroup', null,
                h('col', { className: 'c-name' }), h('col', { className: 'c-size' }),
                h('col', { className: 'c-arch' }), h('col', { className: 'c-ctx' }),
                h('col', { className: 'c-layer' }), h('col', { className: 'c-cap' }), h('col', { className: 'c-act' })),
              h('thead', null, h('tr', null,
                h('th', null, '模型'), h('th', { className: 'lh-num' }, '大小'),
                h('th', null, '架构'), h('th', { className: 'lh-num' }, '原生窗口'),
                h('th', { className: 'lh-num' }, '层'), h('th', null, '能力'), h('th', null, ''))),
              h('tbody', null, models.map((m) =>
                h('tr', { key: m.path, className: m.path === selected ? 'sel' : '', onClick: () => chooseModel(m.path), title: m.path },
                  h('td', null, m.name),
                  h('td', { className: 'lh-num lh-mono' }, m.bytes ? gib(m.bytes / 1048576) : '-'),
                  h('td', { className: 'lh-mono lh-muted' }, m.arch || '-'),
                  h('td', { className: 'lh-num lh-mono' }, m.contextTrain ? m.contextTrain.toLocaleString() : '-'),
                  h('td', { className: 'lh-num lh-mono' }, m.layers || '-'),
                  h('td', null,
                    m.vision === true && h('span', { className: 'lh-cap lh-cap-eye', title: '支持图像识别' }, h(IconEye)),
                    (m.tools === null || m.thinking === null) &&
                      h('span', { className: 'lh-cap', title: '模板读不到，工具/思考能力未知' }, '?'),
                    m.tools === true && h('span', { className: 'lh-cap lh-cap-hand', title: '支持工具调用' }, h(IconHand)),
                    m.thinking === true && h('span', { className: 'lh-cap lh-cap-brain', title: '支持思考段' }, h(IconBrain)),
                    m.vision !== true && m.tools !== true && m.thinking !== true &&
                      h('span', { className: 'lh-cap', title: '未检测到能力标记' }, '·')),
                  h('td', null,

                    h('button', {
                      className: 'lh-chev',
                      title: '打开这个模型的参数',
                      onClick: (ev) => {
                        ev.stopPropagation()
                        chooseModel(m.path)
                        setDialogOpen(true)
                      },
                    }, '›'))))))))

      // ── 载入参数 ──
      const paramsCard = model && h('div', { className: 'lh-card' },
        h('div', { className: 'lh-card-head' },
          h('div', { className: 'lh-card-title' }, '载入参数'),
          h('div', { className: 'lh-grow2' }),
          h('div', { className: 'lh-card-hint lh-mono' }, model.name)),

        h('div', { className: 'lh-field' },
          h('span', null, '上下文'),
          h('div', { className: 'lh-controls' },
            h('input', {
              className: 'lh-input lh-mono', style: { width: 104 }, type: 'number', min: 512, step: 512,
              value: context, placeholder: '8192',
              onChange: (e) => setContext(e.target.value),
              onBlur: (e) => saveModelParams({ context: e.target.value }),
            }),
            h('button', { className: 'lh-btn', onClick: () => void autoTune() }, '自动'),
            h('span', { className: 'lh-hint' }, model.contextTrain ? '原生 ' + model.contextTrain.toLocaleString() : ''),
            declaredCtx !== null && h('span', { className: 'lh-hint' }, '声明 ' + declaredCtx.win.toLocaleString()))),

        h('div', { className: 'lh-field' },
          h('span', null, 'GPU 层'),
          h('div', { className: 'lh-controls' },
            h('input', {
              className: 'lh-input lh-mono', style: { width: 104 }, type: 'number', min: 0,
              value: gpuLayers, placeholder: String(model.layers ?? ''),
              onChange: (e) => setGpuLayers(e.target.value),
              onBlur: (e) => saveModelParams({ gpuLayers: e.target.value }),
            }),
            h('button', { className: 'lh-btn', onClick: () => setGpuLayers(String(model.layers ?? '')) }, '全部'),
            h('span', { className: 'lh-hint' }, model.layers ? '共 ' + model.layers + ' 层' : ''))),

        h('div', { className: 'lh-field' },
          h('span', null, 'KV 精度'),
          h('div', { className: 'lh-controls' },
            h('select', { className: 'lh-select', value: kvType, onChange: (e) => { setKvType(e.target.value); saveModelParams({ kvType: e.target.value }) } },
              h('option', { value: 'f16' }, 'f16 — 最快，最吃显存'),
              h('option', { value: 'q8_0' }, 'q8_0 — 推荐'),
              h('option', { value: 'q4_0' }, 'q4_0 — 最省')))),

        ctxValue > 0 && declaredCtx !== null && ctxValue < declaredCtx.win &&
          h('div', { className: 'lh-hint lh-warn', style: { marginTop: -2 } },
            '面板上下文 ' + ctxValue + ' 小于 provider 声明 ' + declaredCtx.win + '：DSH 会按声明值放行，' +
            'prompt 可能撑过引擎窗口而报错。把这里调到 ' + declaredCtx.win + '，或改 profile 里的声明值。'),
        ctxValue > 0 && model.contextTrain > 0 && ctxValue > model.contextTrain &&
          h('div', { className: 'lh-hint lh-warn', style: { marginTop: -2 } },
            '超过原生窗口 ' + model.contextTrain.toLocaleString() + '，llama.cpp 会截断'),

        tplCap !== null && tplCap.ok === true &&
          h('div', {
            className: 'lh-hint',
            style: { marginTop: 4, color: tplCap.hasTools ? undefined : 'var(--dsw-alias-state-warning-primary,#d97706)' },
          },
            tplCap.hasTools
              ? '模板支持工具调用 ✓ (' + tplCap.length + ' 字符)'
              : '⚠ 该模型模板不支持工具调用（' + tplCap.length + ' 字符）—— 它只能手写调用文本，请在设置里指定 .jinja 对话模板'),
        h('div', { style: { marginTop: 8, borderTop: '1px solid var(--dsw-alias-border-l3)', paddingTop: 8 } },
          h('div', { className: 'lh-hint', style: { cursor: 'pointer', userSelect: 'none' }, onClick: () => setAdvOpen((v) => !v) },
            advOpen ? '高级参数 ▾' : '高级参数 ▸'),
          advOpen && h('div', { style: { marginTop: 8 } },
            h('div', { className: 'lh-field' },
              h('span', null, 'CPU 线程'),
              h('div', { className: 'lh-controls' },
                h('input', { className: 'lh-input lh-mono', type: 'number', min: 0, value: threads, placeholder: '自动',
                  onChange: (e) => setThreads(e.target.value),
                  onBlur: (e) => saveModelParams({ threads: Number(e.target.value) || 0 }) }),
                h('span', { className: 'lh-hint' }, '0 = llama.cpp 自选'))),
            h('div', { className: 'lh-field' },
              h('span', null, '批处理'),
              h('div', { className: 'lh-controls' },
                h('input', { className: 'lh-input lh-mono', type: 'number', min: 0, step: 128, value: batch, placeholder: '2048',
                  onChange: (e) => setBatch(e.target.value),
                  onBlur: (e) => saveModelParams({ batch: Number(e.target.value) || 0 }) }),
                h('input', { className: 'lh-input lh-mono', type: 'number', min: 0, step: 64, value: ubatch, placeholder: '512',
                  onChange: (e) => setUbatch(e.target.value),
                  onBlur: (e) => saveModelParams({ ubatch: Number(e.target.value) || 0 }) }),
                h('span', { className: 'lh-hint' }, '-b / -ub'))),
            h('div', { className: 'lh-field' },
              h('span', null, '并行槽位'),
              h('div', { className: 'lh-controls' },
                h('input', { className: 'lh-input lh-mono', type: 'number', min: 1, value: parallel, placeholder: '1',
                  onChange: (e) => setParallel(e.target.value),
                  onBlur: (e) => saveModelParams({ parallel: Number(e.target.value) || 1 }) }),
                h('span', { className: 'lh-hint' }, '上下文会被均分'))),
            h('div', { className: 'lh-field' },
              h('span', null, '种子'),
              h('div', { className: 'lh-controls' },
                h('input', { className: 'lh-input lh-mono', type: 'number', value: seed, placeholder: '-1',
                  onChange: (e) => setSeed(e.target.value),
                  onBlur: (e) => saveModelParams({ seed: Number(e.target.value) }) }),
                h('span', { className: 'lh-hint' }, '-1 = 随机'))),
            h('label', { className: 'lh-radio', style: { display: 'flex', marginBottom: 6 } },
              h('input', { type: 'checkbox', checked: flashAttn,
                onChange: (e) => { setFlashAttn(e.target.checked); saveModelParams({ flashAttn: e.target.checked }) } }),
              h('span', null, '快速注意力（-fa）')),
            h('label', { className: 'lh-radio', style: { display: 'flex', marginBottom: 8 } },
              h('input', { type: 'checkbox', checked: mmap,
                onChange: (e) => { setMmap(e.target.checked); saveModelParams({ mmap: e.target.checked }) } }),
              h('span', null, 'mmap 加载（关掉可省内存峰值）')),
            h('div', { className: 'lh-field' },
              h('span', null, '额外参数'),
              h('div', { className: 'lh-controls' },
                h('input', { className: 'lh-input lh-mono', style: { flex: 1, width: 'auto', fontSize: 11 }, value: extraArgs, placeholder: '原样追加，例如 --no-warmup',
                  onChange: (e) => setExtraArgs(e.target.value),
                  onBlur: (e) => saveModelParams({ extraArgs: e.target.value }) }))))),

        estimate && h('div', null,
          h('div', { className: 'lh-usage' },
            h('span', null, '权重 ', h('b', null, gib(estimate.weightsMiB))),
            h('span', null, 'KV ', h('b', null, gib(estimate.kvMiB))),
            h('span', null, '工作区 ', h('b', null, gib(estimate.workspaceMiB))),
            h('span', null, '合计 ', h('b', null, gib(estimate.totalMiB))),
            h('span', { className: loaded ? 'lh-muted' : (estimate.fits ? 'lh-ok' : 'lh-bad') },
              loaded ? ('已加载 · 实际占用 ' + livePct + '%')
                : (estimate.fits ? ('✓ 装得下（空闲 ' + gib(estimate.freeMiB) + '）') : ('✗ 缺 ' + gib(estimate.shortfallMiB))))),
          h('div', { className: 'lh-bar ' + (loaded ? (livePct >= 95 ? 'lh-bar-bad' : 'lh-bar-ok') : (estimate.fits ? 'lh-bar-ok' : 'lh-bar-bad')) },
            h('i', { style: { width: Math.min(100, loaded ? livePct : pct) + '%' } }))))

      // ── 引擎与目录 ──
      const engineCard = h('div', { className: 'lh-card' },
        h('div', { className: 'lh-card-head' }, h('div', { className: 'lh-card-title' }, '引擎与模型目录')),
        h('div', { className: 'lh-field' },
          h('span', null, '引擎'),
          h('div', { className: 'lh-controls' },
            h('input', { className: 'lh-input lh-mono', style: { flex: 1, fontSize: 11.5 }, value: binary, placeholder: 'llama-server 完整路径', onChange: (e) => setBinary(e.target.value) }))),
        h('div', { className: 'lh-hint', style: { marginBottom: 6 } }, '模型目录'),
        h('div', { className: 'lh-dirs' },
          dirs.length === 0 && h('div', { className: 'lh-hint' }, '还没配置目录'),
          dirs.map((d, i) => h('div', { key: d + '-' + i, className: 'lh-dir' },
            h('span', { className: 'lh-mono' }, d),
            h('button', { className: 'lh-btn-xs', onClick: () => setDirs(dirs.filter((_, k) => k !== i)) }, '移除')))),
        h('div', { className: 'lh-controls' },
          h('input', { className: 'lh-input', style: { flex: 1 }, value: newDir, placeholder: '新增目录', onChange: (e) => setNewDir(e.target.value) }),
          h('button', {
            className: 'lh-btn',
            onClick: () => {
              const v = newDir.trim()
              if (v !== '') { setDirs([...dirs, v]); setNewDir('') }
            },
          }, '添加')))

      // ── 日志 ──
      const logsCard = h('div', { className: 'lh-card' },
        h('div', { className: 'lh-card-head', style: { cursor: 'pointer', marginBottom: showLogs ? 10 : 0 }, onClick: () => setShowLogs((v) => !v) },
          h('div', { className: 'lh-card-title' }, showLogs ? '引擎日志 ▾' : '引擎日志 ▸'),
          h('div', { className: 'lh-grow2' }),
          h('div', { className: 'lh-card-hint lh-mono' }, state?.config?.engineLogPath ?? '')),
        showLogs && h('pre', { className: 'lh-logs' }, logs || '（空）'))

      // ── 通栏设置 ──
      const field = (label, control, hint) =>
        h('div', { className: 'lh-field' },
          h('span', null, label),
          h('div', { className: 'lh-controls' },
            control,
            hint !== undefined && h('span', { className: 'lh-hint' }, hint)))

      const settingsCard = h('div', { className: 'lh-card', style: { marginTop: 14 } },
        h('div', { className: 'lh-card-head' },
          h('div', { className: 'lh-card-title' }, '设置'),
          h('div', { className: 'lh-grow2' }),
          h('button', { className: 'lh-btn', onClick: () => void saveSettings() }, '保存设置')),

        h('div', { className: 'lh-settings' },
          // 组 1
          h('div', null,
            h('div', { className: 'lh-group-title' }, '上下文与显存'),
            field('默认上下文',
              h('div', { className: 'lh-radio-row', style: { margin: 0 } },
                h(Radio, { value: 'model-max', current: contextMode, text: '模型最大值',
                  onPick: (v) => { setContextMode(v); void pushSetting({ contextMode: v }) } }),
                h(Radio, { value: 'custom', current: contextMode, text: '自定义',
                  onPick: (v) => { setContextMode(v); void pushSetting({ contextMode: v }) } }),
                contextMode === 'custom' && h('input', {
                  className: 'lh-input lh-mono', style: { width: 96 }, type: 'number', min: 512, step: 512,
                  value: customContext, placeholder: '16384',
                  onChange: (ev) => setCustomContext(ev.target.value),
                  onBlur: (ev) => void pushSetting({ customContext: numOr(ev.target.value, 16384) }),
                }))),
            field('最小上下文',
              h('input', {
                className: 'lh-input lh-mono', type: 'number', min: 512, step: 512,
                value: minContext, placeholder: '2048',
                onChange: (ev) => setMinContext(ev.target.value),
                onBlur: (ev) => void pushSetting({ minContext: numOr(ev.target.value, 2048) }),
              }),
              '「自动」不会低于此值'),
            field('加载保护',
              h('div', { className: 'lh-radio-row', style: { margin: 0 } },
                h(Radio, { value: 'off', current: guardrail, text: '关闭', onPick: (v) => { setGuardrail(v); void pushSetting({ guardrail: v }) } }),
                h(Radio, { value: 'loose', current: guardrail, text: '宽松', onPick: (v) => { setGuardrail(v); void pushSetting({ guardrail: v }) } }),
                h(Radio, { value: 'balanced', current: guardrail, text: '平衡', onPick: (v) => { setGuardrail(v); void pushSetting({ guardrail: v }) } }),
                h(Radio, { value: 'strict', current: guardrail, text: '严格', onPick: (v) => { setGuardrail(v); void pushSetting({ guardrail: v }) } }))),
            field('上下文溢出',
              h('div', { className: 'lh-radio-row', style: { margin: 0 } },
                h(Radio, { value: 'truncate', current: overflow, text: '截断',
                  onPick: (v) => { setOverflow(v); void pushSetting({ overflow: v }) } }),
                h(Radio, { value: 'shift', current: overflow, text: '滚窗',
                  onPick: (v) => { setOverflow(v); void pushSetting({ overflow: v }) } }))),
            h('div', { className: 'lh-field' },
              h('span', null, 'KV 位置'),
              h('div', { className: 'lh-controls' },
                h('label', { className: 'lh-radio' },
                  h('input', {
                    type: 'checkbox', checked: kvOffload,
                    onChange: (ev) => { setKvOffload(ev.target.checked); void pushSetting({ kvOffload: ev.target.checked }) },
                  }),
                  h('span', null, '缓存放 GPU'))))),

          // 组 2
          h('div', null,
            h('div', { className: 'lh-group-title' }, '引擎'),
            field('对话模板',
              h('input', {
                className: 'lh-input lh-mono', style: { flex: 1, width: 'auto', fontSize: 11 },
                value: template, placeholder: '模型不带工具模板时，指定 .jinja',
                onChange: (ev) => setTemplate(ev.target.value),
              })),
            field('结构化输出',
              h('div', { className: 'lh-radio-row', style: { margin: 0 } },
                [['off', '关闭'], ['json', 'JSON 对象'], ['schema-file', 'Schema 文件'], ['grammar-file', 'GBNF 文件']].map(([v, label]) =>
                  h(Radio, {
                    key: v, value: v, current: grammarMode, text: label,
                    onPick: (nv) => { setGrammarMode(nv); void pushSetting({ grammarMode: nv }) },
                  })))),
            (grammarMode === 'schema-file' || grammarMode === 'grammar-file') &&
              field('约束文件',
                h('input', {
                  className: 'lh-input lh-mono', style: { flex: 1, width: 'auto', fontSize: 11 },
                  value: grammarPath, placeholder: grammarMode === 'schema-file' ? 'JSON Schema 文件路径' : 'GBNF 语法文件路径',
                  onChange: (ev) => setGrammarPath(ev.target.value),
                  onBlur: (ev) => void pushSetting({ grammarPath: ev.target.value }),
                })),
            field('思考开关',
              h('div', { className: 'lh-radio-row', style: { margin: 0 } },
                [['auto', '跟随模型'], ['off', '关闭'], ['on', '强制开']].map(([v, label]) =>
                  h(Radio, {
                    key: v, value: v, current: enableThinking, text: label,
                    onPick: (nv) => { setEnableThinking(nv); void pushSetting({ enableThinking: nv }) },
                  })))),
            field('草稿模型',
              h('input', {
                className: 'lh-input lh-mono', style: { flex: 1, width: 'auto', fontSize: 11 },
                value: draftModel, placeholder: '投机解码用的草稿模型路径（留空关闭）',
                onChange: (ev) => setDraftModel(ev.target.value),
                onBlur: (ev) => void pushSetting({ draftModel: ev.target.value }),
              })),

            // 上下文处理：这三个是压缩的关键参数
            h('div', { className: 'lh-group-title', style: { marginTop: 4 } }, '上下文处理'),
            field('工具结果上限',
              h('div', { className: 'lh-controls', style: { margin: 0 } },
                h('input', {
                  className: 'lh-input lh-mono', type: 'number', min: 0, step: 500, style: { width: 96 },
                  value: toolResultLimit, placeholder: '8000',
                  onChange: (ev) => setToolResultLimit(ev.target.value),
                  onBlur: (ev) => void pushSetting({ toolResultLimit: Number(ev.target.value) || 0 }),
                }),
                h('span', { className: 'lh-hint' }, '字符，超出即截断'))),
            field('旧内容上限',
              h('div', { className: 'lh-controls', style: { margin: 0 } },
                h('input', {
                  className: 'lh-input lh-mono', type: 'number', min: 0, step: 100, style: { width: 96 },
                  value: oldContentChars, placeholder: '400',
                  onChange: (ev) => setOldContentChars(ev.target.value),
                  onBlur: (ev) => void pushSetting({ oldContentChars: Number(ev.target.value) || 0 }),
                }),
                h('span', { className: 'lh-hint' }, '字符，更早消息里的长内容会被截断'))),
            field('工具暴露',
              h('div', { className: 'lh-controls', style: { margin: 0, flexWrap: 'wrap' } },
                h('label', { className: 'lh-radio', style: { display: 'flex' } },
                  h('input', { type: 'checkbox', checked: progressiveTools,
                    onChange: (ev) => { setProgressiveTools(ev.target.checked); void pushSetting({ progressiveTools: ev.target.checked }) } }),
                  h('span', null, '按对话只下发最相关的')),
                h('input', {
                  className: 'lh-input lh-mono', type: 'number', min: 1, step: 1, style: { width: 68 },
                  value: progressiveTopK, placeholder: '6',
                  onChange: (ev) => setProgressiveTopK(ev.target.value),
                  onBlur: (ev) => void pushSetting({ progressiveTopK: Number(ev.target.value) || 6 }),
                }),
                h('span', { className: 'lh-hint' }, '个工具'))),

            // 组内再分节，避免一列过长
            h('div', { className: 'lh-group-title', style: { marginTop: 4 } }, '转发层与线程'),
            field('转发层处理',
              h('div', { className: 'lh-controls', style: { margin: 0, flexWrap: 'wrap' } },
                h('label', { className: 'lh-radio', style: { display: 'flex' } },
                  h('input', { type: 'checkbox', checked: stripImagePrompt,
                    onChange: (e) => { setStripImagePrompt(e.target.checked); void pushSetting({ stripImagePrompt: e.target.checked }) } }),
                  h('span', null, '剥生图指令（有绘图工具时自动保留）')),
                h('label', { className: 'lh-radio', style: { display: 'flex' } },
                  h('input', { type: 'checkbox', checked: pruneDegenerate,
                    onChange: (e) => { setPruneDegenerate(e.target.checked); void pushSetting({ pruneDegenerate: e.target.checked }) } }),
                  h('span', null, '剔除退化回复')))),
            field('流水线模式',
              h('div', { className: 'lh-radio-row', style: { margin: 0 } },
                h(Radio, { value: 'off', current: pipelineMode, text: '关',
                  onPick: (v) => { setPipelineMode(v); void pushSetting({ pipelineMode: v }) } }),
                h(Radio, { value: 'auto', current: pipelineMode, text: '自动（带工具时）',
                  onPick: (v) => { setPipelineMode(v); void pushSetting({ pipelineMode: v }) } }),
                h(Radio, { value: 'on', current: pipelineMode, text: '总是',
                  onPick: (v) => { setPipelineMode(v); void pushSetting({ pipelineMode: v }) } })),
              '给小模型先计划再动手，收尾强制自检'),
            field('显存让路',
              h('div', { className: 'lh-controls', style: { margin: 0 } },
                h('label', { className: 'lh-radio', style: { display: 'flex' } },
                  h('input', { type: 'checkbox', checked: yieldVram,
                    onChange: (e) => { setYieldVram(e.target.checked); void pushSetting({ yieldVram: e.target.checked }) } }),
                  h('span', null, '调绘图工具前卸载引擎')),
                h('span', { className: 'lh-hint' }, '画完自动重载；重载可能失败'))),
            grammarMode !== 'off' &&
              h('div', { className: 'lh-hint lh-warn', style: { marginTop: -4, marginBottom: 10 } },
                '注意：这是服务端全局约束，开启后工具调用会失效（工具调用需要自由格式）。只在纯对话/取结构化数据时开。'),
            field('转发层',
              h('div', { className: 'lh-controls' },
                h('label', { className: 'lh-radio' },
                  h('input', {
                    type: 'checkbox', checked: proxyEnabled,
                    onChange: (ev) => { setProxyEnabled(ev.target.checked); void pushSetting({ proxyEnabled: ev.target.checked }) },
                  }),
                  h('span', null, '开')),
                h('input', {
                  className: 'lh-input lh-mono', type: 'number', min: 1024, max: 65535,
                  value: proxyPort, placeholder: '5001',
                  onChange: (ev) => setProxyPort(ev.target.value),
                  onBlur: (ev) => void pushSetting({ proxyPort: numOr(ev.target.value, 5001) }),
                }),
                h('span', { className: 'lh-hint' }, 'think 分离'))),
            proxyEnabled && h('div', { className: 'lh-hint', style: { marginTop: -4, marginBottom: 8 } },
              '已开启：把 provider 的 baseURL 改成 http://127.0.0.1:' + numOr(proxyPort, 5001) + '/v1 才会走转发层'),
            field('空闲卸载',
              h('input', {
                className: 'lh-input lh-mono', type: 'number', min: 0,
                value: ttlMinutes, placeholder: '0',
                onChange: (ev) => setTtlMinutes(ev.target.value),
                onBlur: (ev) => void pushSetting({ ttlMinutes: Number(ev.target.value) || 0 }),
              }),
              '分钟，0 = 不卸载'),
            h('div', { className: 'lh-field' },
              h('span', null, '启动加载'),
              h('div', { className: 'lh-controls' },
                h('label', { className: 'lh-radio' },
                  h('input', {
                    type: 'checkbox', checked: autoLoad,
                    onChange: (ev) => { setAutoLoad(ev.target.checked); void pushSetting({ autoLoad: ev.target.checked }) },
                  }),
                  h('span', null, '自动加载上次的模型')))),

          // 组 3
          h('div', null,
            h('div', { className: 'lh-group-title' }, '本地模型可用范围'),
            h('label', { className: 'lh-radio', style: { display: 'flex', marginBottom: 8 } },
              h('input', {
                type: 'checkbox', checked: allowEnforce,
                onChange: (ev) => { setAllowEnforce(ev.target.checked); void pushSetting({ allowEnforce: ev.target.checked }) },
              }),
              h('span', null, '只允许勾选的工具')),
            (allowEnforce || state?.config?.allowEnforce === true) && h('div', { className: 'lh-tools' },
              toolList.mcp.length > 0 && h('div', { className: 'lh-hint', style: { marginBottom: 4 } }, 'MCP 服务器（整组放行）'),
              toolList.mcp.map((server) => {
                const own = toolList.tools.filter((n) => n.startsWith('mcp__' + server + '__'))
                const allOn = own.length > 0 && own.every((n) => allowTools.includes(n))
                return h('label', { key: 'mcp-' + server, className: 'lh-radio', style: { display: 'flex', marginBottom: 3 } },
                  h('input', {
                    type: 'checkbox', checked: allOn,
                    onChange: (ev) => {
                      const next = ev.target.checked ? [...new Set([...allowTools, ...own])] : allowTools.filter((n) => !own.includes(n))
                      setAllowTools(next)
                      void pushSetting({ allowTools: next })
                    },
                  }),
                  h('span', { className: 'lh-mono' }, 'mcp__' + server + ' · ' + own.length + ' 个'))
              }),
              h('div', { className: 'lh-hint', style: { margin: '6px 0 4px' } }, '其它工具'),
              toolList.tools.filter((n) => !n.startsWith('mcp__')).map((name) =>
                h('label', { key: name, className: 'lh-radio', style: { display: 'flex', marginBottom: 3 } },
                  h('input', { type: 'checkbox', checked: toolCheck(name), onChange: (ev) => toggleTool(name, ev.target.checked) }),
                  h('span', { className: 'lh-mono' }, name))),
              toolList.tools.length === 0 && h('div', { className: 'lh-hint' }, '清单未加载（刷新页面重试）'),
              h('div', { className: 'lh-hint', style: { marginTop: 4 } }, '共 ' + toolList.tools.length + ' 个，已选 ' + allowTools.length))))))

        // ── 单模型参数弹窗（对应 LM Studio 点箭头进设置）──
      const modelDialog = dialogOpen && selected !== '' && h('div', {
        className: 'lh-modal-mask',
        onClick: () => setDialogOpen(false),
      },
        h('div', {
          className: 'lh-modal',
          onClick: (ev) => ev.stopPropagation(),
        },
          h('div', { className: 'lh-modal-head' },
            h('button', { className: 'lh-chev', onClick: () => setDialogOpen(false), style: { marginRight: 4 } }, '‹'),
            h('div', { className: 'lh-modal-title' }, model === null ? '载入设置' : model.name),
            h('div', { className: 'lh-grow2' }),
            h('div', { className: 'lh-card-hint lh-mono' },
              model?.layers ? '原生 ' + (model.contextTrain ?? 0).toLocaleString() + ' · ' + model.layers + ' 层' : '')),

          h('div', { className: 'lh-modal-body' },
            h('div', { className: 'lh-field' },
              h('span', null, '上下文长度'),
              h('div', { className: 'lh-controls' },
                h('input', { className: 'lh-input lh-mono', type: 'number', min: 512, step: 512, value: context,
                  onChange: (e) => setContext(e.target.value),
                  onBlur: (e) => saveModelParams({ context: e.target.value }) }),
                h('button', { className: 'lh-btn', onClick: () => void autoTune() }, '自动'),
                declaredCtx !== null && h('span', { className: 'lh-hint' }, '声明 ' + declaredCtx.win.toLocaleString()))),

            h('div', { className: 'lh-field' },
              h('span', null, 'GPU 卸载'),
              h('div', { className: 'lh-controls' },
                h('input', { className: 'lh-input lh-mono', type: 'number', min: 0, value: gpuLayers,
                  placeholder: String(model?.layers ?? ''), onChange: (e) => setGpuLayers(e.target.value),
                  onBlur: (e) => saveModelParams({ gpuLayers: e.target.value }) }),
                h('button', { className: 'lh-btn', onClick: () => setGpuLayers(String(model?.layers ?? '')) }, '全部'))),

            h('div', { className: 'lh-field' },
              h('span', null, 'CPU 线程'),
              h('div', { className: 'lh-controls' },
                h('input', { className: 'lh-input lh-mono', type: 'number', min: 0, value: threads, placeholder: '自动',
                  onChange: (e) => setThreads(e.target.value),
                  onBlur: (e) => saveModelParams({ threads: Number(e.target.value) || 0 }) }))),

            h('div', { className: 'lh-field' },
              h('span', null, '批处理'),
              h('div', { className: 'lh-controls' },
                h('input', { className: 'lh-input lh-mono', type: 'number', min: 0, step: 128, value: batch, placeholder: '2048',
                  onChange: (e) => setBatch(e.target.value),
                  onBlur: (e) => saveModelParams({ batch: Number(e.target.value) || 0 }) }),
                h('input', { className: 'lh-input lh-mono', type: 'number', min: 0, step: 64, value: ubatch, placeholder: '512',
                  onChange: (e) => setUbatch(e.target.value),
                  onBlur: (e) => saveModelParams({ ubatch: Number(e.target.value) || 0 }) }),
                h('span', { className: 'lh-hint' }, '-b / -ub'))),

            h('div', { className: 'lh-field' },
              h('span', null, '并行槽位'),
              h('div', { className: 'lh-controls' },
                h('input', { className: 'lh-input lh-mono', type: 'number', min: 1, value: parallel,
                  onChange: (e) => setParallel(e.target.value),
                  onBlur: (e) => saveModelParams({ parallel: Number(e.target.value) || 1 }) }),
                h('span', { className: 'lh-hint' }, '上下文会被均分'))),

            h('div', { className: 'lh-field' },
              h('span', null, 'KV 量化'),
              h('div', { className: 'lh-controls' },
                h('select', { className: 'lh-select', value: kvType,
                  onChange: (e) => { setKvType(e.target.value); saveModelParams({ kvType: e.target.value }) } },
                  ['q8_0', 'q4_0', 'f16'].map((v) => h('option', { key: v, value: v }, v))))),

            h('div', { className: 'lh-field' },
              h('span', null, '种子'),
              h('div', { className: 'lh-controls' },
                h('input', { className: 'lh-input lh-mono', type: 'number', value: seed,
                  onChange: (e) => setSeed(e.target.value),
                  onBlur: (e) => saveModelParams({ seed: Number(e.target.value) }) }),
                h('span', { className: 'lh-hint' }, '-1 = 随机'))),

            h('label', { className: 'lh-radio', style: { display: 'flex', marginBottom: 6 } },
              h('input', { type: 'checkbox', checked: flashAttn,
                onChange: (e) => { setFlashAttn(e.target.checked); saveModelParams({ flashAttn: e.target.checked }) } }),
              h('span', null, '快速注意力（-fa）')),
            h('label', { className: 'lh-radio', style: { display: 'flex', marginBottom: 6 } },
              h('input', { type: 'checkbox', checked: mmap,
                onChange: (e) => { setMmap(e.target.checked); saveModelParams({ mmap: e.target.checked }) } }),
              h('span', null, 'mmap 加载')),
            h('label', { className: 'lh-radio', style: { display: 'flex', marginBottom: 10 } },
              h('input', { type: 'checkbox', checked: useMmproj,
                onChange: (e) => { setUseMmproj(e.target.checked); saveModelParams({ mmproj: e.target.checked }) } }),
              h('span', null, '加载视觉投影（mmproj，关掉可省约 0.9 GiB）')),

            h('div', { className: 'lh-field' },
              h('span', null, '额外参数'),
              h('div', { className: 'lh-controls' },
                h('input', { className: 'lh-input lh-mono', style: { flex: 1, width: 'auto', fontSize: 11 }, value: extraArgs,
                  placeholder: '原样追加给 llama-server', onChange: (e) => setExtraArgs(e.target.value),
                  onBlur: (e) => saveModelParams({ extraArgs: e.target.value }) })))),

          h('div', { className: 'lh-modal-foot' },
            h('button', {
              className: 'lh-btn',
              style: { background: 'transparent', border: 'none', fontSize: 11.5, color: armedDelete === selected ? 'var(--dsw-alias-state-error-primary,#e5484d)' : 'var(--dsw-alias-label-tertiary)' },
              title: '删除这个模型文件（含同目录 mmproj）',
              onClick: () => {
                if (model === null) return
                if (armedDelete === selected) { setDialogOpen(false); void deleteModel(model, true) }
                else { setArmedDelete(selected); setMgmtMsg('再点一次确认删除这个模型文件（含同目录 mmproj）') }
              },
            }, armedDelete === selected ? '确认删除' : '删除文件'),
            estimate && h('div', { className: 'lh-hint', style: { flex: 1, alignSelf: 'center', textAlign: 'center' } },
              '预计 ' + (estimate.totalMiB / 1024).toFixed(1) + ' GiB' + (estimate.fits ? ' · 装得下' : ' · 可能溢出')),
            h('button', { className: 'lh-btn', onClick: () => { saveAllParams(); setMgmtMsg('参数已保存：' + (model?.name ?? '')) } }, '保存'),
            h('button', { className: 'lh-btn-primary', onClick: () => { saveAllParams(); setDialogOpen(false); void doLoad() } }, '加载模型'))))

      // ── 配置自检：给「让 agent 帮用户配」这条路提供可读结论 ──
      const doctorCard = h('div', { className: 'lh-card', style: { marginTop: 14 } },
        h('div', { className: 'lh-card-head' },
          h('div', { className: 'lh-card-title' }, '配置自检'),
          h('div', { className: 'lh-grow2' }),
          h('div', { className: 'lh-card-hint' },
            doctor.length === 0 ? '' : (doctor.filter((x) => x.ok).length + ' / ' + doctor.length + ' 项通过'))),
        doctor.length === 0
          ? h('div', { className: 'lh-hint' }, '正在检查…')
          : h('div', null, doctor.map((item) =>
              h('div', { key: item.id, style: { display: 'flex', gap: 8, padding: '4px 0', fontSize: 12, alignItems: 'flex-start' } },
                h('span', { style: { color: item.ok ? 'var(--dsw-alias-state-success-primary,#30a46c)' : 'var(--dsw-alias-state-error-primary,#e5484d)', flex: 'none' } },
                  item.ok ? '✓' : '✗'),
                h('div', { style: { flex: 1 } },
                  h('div', null, item.detail),
                  !item.ok && item.fix !== '' && h('div', { className: 'lh-hint' }, '→ ' + item.fix))))))

      // ── 模型管理（下载 / 删除 / 磁盘）──
      const managementCard = h('div', { className: 'lh-card', style: { marginTop: 14 } },
        h('div', { className: 'lh-card-head' },
          h('div', { className: 'lh-card-title' }, '模型管理'),
          h('div', { className: 'lh-grow2' }),
          disk !== null && h('div', { className: 'lh-card-hint' },
            disk.count + ' 个模型 · 占用 ' + (disk.totalMiB / 1024).toFixed(1) + ' GiB')),

        h('div', { className: 'lh-field' },
          h('span', null, '搜索模型'),
          h('div', { className: 'lh-controls' },
            h('input', {
              className: 'lh-input', style: { flex: 1, width: 'auto' },
              value: q, placeholder: '按名称搜索 GGUF 仓库，例如 qwen3-vl / gemma',
              onChange: (ev) => setQ(ev.target.value),
              onKeyDown: (ev) => { if (ev.key === 'Enter') void searchModels() },
            }),
            h('button', { className: 'lh-btn', onClick: () => void searchModels(), disabled: repoBusy !== '' },
              repoBusy === 'search' ? '搜索中…' : '搜索'))),

        found.length > 0 && h('div', { style: { maxHeight: 200, overflow: 'auto', border: '1px solid var(--dsw-alias-border-l3)', borderRadius: 6, padding: '6px 9px', background: 'rgba(0,0,0,.45)', marginBottom: 12 } },
          found.map((m) =>
            h('div', {
              key: m.id,
              style: { display: 'flex', alignItems: 'center', gap: 8, padding: '3px 0', cursor: 'pointer', fontSize: 12 },
              onClick: () => void pickRepo(m.id),
              title: m.tags.join(', '),
            },
              m.vision && h('span', { className: 'lh-cap lh-cap-eye', style: { width: 20, height: 20 }, title: '视觉模型' }, h(IconEye)),
              h('span', { className: 'lh-mono', style: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, m.id),
              h('span', { className: 'lh-hint', style: { flex: 'none' } }, (m.downloads / 1000).toFixed(0) + 'k 下载')))),

        h('div', { className: 'lh-field' },
          h('span', null, '下载仓库'),
          h('div', { className: 'lh-controls' },
            h('input', {
              className: 'lh-input lh-mono', style: { flex: 1, width: 'auto', fontSize: 11.5 },
              value: repo, placeholder: 'owner/repo，例如 Qwen/Qwen3-VL-2B-Instruct-GGUF',
              onChange: (ev) => setRepo(ev.target.value),
            }),
            h('button', { className: 'lh-btn', onClick: () => void queryRepo(), disabled: repoBusy !== '' },
              repoBusy === 'query' ? '查询中…' : '查询文件'))),

        repoFiles.length > 0 && h('div', { style: { maxHeight: 170, overflow: 'auto', border: '1px solid var(--dsw-alias-border-l3)', borderRadius: 6, padding: '6px 9px', background: 'rgba(0,0,0,.45)', marginBottom: 10 } },
          repoFiles.map((f) =>
            h('label', { key: f.name, className: 'lh-radio', style: { display: 'flex', marginBottom: 3 } },
              h('input', {
                type: 'checkbox',
                checked: picked.includes(f.name),
                onChange: (ev) => setPicked((prev) => ev.target.checked ? [...new Set([...prev, f.name])] : prev.filter((x) => x !== f.name)),
              }),
              h('span', { className: 'lh-mono', style: { flex: 1 } }, f.name),
              h('span', { className: 'lh-hint' }, (f.size / 1073741824).toFixed(2) + ' GiB')))),

        repoFiles.length > 0 && h('div', { className: 'lh-controls', style: { marginBottom: 10 } },
          h('button', { className: 'lh-btn-primary', onClick: () => void startDownload(), disabled: repoBusy !== '' || picked.length === 0 },
            repoBusy === 'download' ? '启动中…' : '下载所选（' + picked.length + '）')),

        dl.length > 0 && h('div', { style: { marginBottom: 8 } },
          dl.map((d) => h('div', { key: d.path, style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5, marginBottom: 4 } },
            h('span', { className: 'lh-mono', style: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, d.name),
            h('div', { style: { width: 120, height: 5, borderRadius: 3, background: 'var(--dsw-alias-border-l3)', overflow: 'hidden' } },
              h('i', {
                style: {
                  display: 'block', height: '100%',
                  width: (d.total > 0 ? Math.min(100, Math.round((d.got / d.total) * 100)) : (d.status === 'done' ? 100 : 8)) + '%',
                  background: d.status === 'failed'
                    ? 'var(--dsw-alias-state-error-primary,#e5484d)'
                    : d.status === 'done'
                      ? 'var(--dsw-alias-state-success-primary,#30a46c)'
                      : 'var(--dsw-alias-state-business-primary,#4d6bfe)',
                },
              })),
            h('span', { style: { width: 96, textAlign: 'right', color: 'var(--dsw-alias-label-secondary)' } },
              d.status === 'done' ? '完成' : d.status === 'failed' ? '失败' : (d.got / 1048576).toFixed(0) + ' MiB')))),
        mgmtMsg !== '' && h('div', { className: 'lh-hint', style: { marginTop: 4 } }, mgmtMsg))

      return h('div', { className: 'lh-root' }, style,

        h('div', { className: 'lh-head' },
          h('div', null,
            h('div', { className: 'lh-title' }, '本地模型'),
            h('div', { className: 'lh-sub' },
              engine.ready && engine.modelPath
                ? '已加载 ' + String(engine.modelPath).split(/[\\/]/).pop() + ' · '
                : '未加载 · ',
              models.length + ' 个模型 · 端口 ' + (engine.port ?? '-'))),
          h('div', { className: 'lh-grow' }),
          h('button', { className: 'lh-btn-primary', onClick: doLoad, disabled: busy !== '' || !selected || engine.ready },
            busy === 'load' ? '加载中…' : '加载模型'),
          h('button', { className: 'lh-btn-danger', onClick: doUnload, disabled: busy !== '' || !engine.ready },
            busy === 'unload' ? '卸载中…' : '卸载模型')),

        error !== '' && h('div', { className: 'lh-alert', style: { display: 'flex', alignItems: 'flex-start', gap: 10 } },
          h('div', { style: { flex: 1 } }, error),
          h('button', {
            className: 'lh-btn-xs',
            style: { flex: 'none', marginTop: 1 },
            onClick: () => setError(''),
          }, '关闭')),

        engine.ready && selected !== '' && selected !== engine.modelPath &&
          h('div', { className: 'lh-hint', style: { marginBottom: 10 } },
            '点「加载模型」会先卸载当前正在跑的模型（同一时间只跑一个，避免抢显存）。'),

        h('div', { className: 'lh-kpis' },
          h('div', { className: 'lh-kpi' },
            h('div', { className: 'lh-kpi-label' }, '引擎状态'),
            engine.ready
              ? h('span', { className: 'lh-tag lh-ok' }, h('span', { className: 'lh-dot' }), '运行中')
              : engine.binaryExists
                ? h('span', { className: 'lh-tag lh-muted' }, h('span', { className: 'lh-dot' }), '未运行')
                : h('span', { className: 'lh-tag lh-bad' }, h('span', { className: 'lh-dot' }), '未配置'),
            h('div', { className: 'lh-kpi-foot' },
              engine.ready
                ? (engine.pid === null || engine.pid === undefined
                    ? '外部进程（本插件未托管，无法卸载/统计）'
                    : 'pid ' + engine.pid + ' · ctx ' + (engine.context ?? '-'))
                : '二进制已配置')),
          h('div', { className: 'lh-kpi' },
            h('div', { className: 'lh-kpi-label' }, '显卡'),
            h('div', { className: 'lh-kpi-value sm' }, gpu.ok ? gpu.name.replace('NVIDIA GeForce ', '') : '读不到'),
            h('div', { className: 'lh-kpi-foot' }, gpu.ok ? '共 ' + gib(gpu.totalMiB) : (gpu.reason ?? ''))),
          h('div', { className: 'lh-kpi' },
            h('div', { className: 'lh-kpi-label' }, '空闲显存'),
            h('div', { className: 'lh-kpi-value' }, gpu.ok ? gib(gpu.freeMiB) : '-'),
            h('div', { className: 'lh-kpi-foot' }, gpu.ok ? '已用 ' + gib(gpu.totalMiB - gpu.freeMiB) : '')),
          h('div', { className: 'lh-kpi' },
            h('div', { className: 'lh-kpi-label' }, '选中模型预估'),
            h('div', { className: 'lh-kpi-value ' + (estimate ? (estimate.fits ? 'lh-ok' : 'lh-bad') : '') },
              estimate ? gib(estimate.totalMiB) : '-'),
            h('div', { className: 'lh-kpi-foot' },
              estimate ? (loaded ? '已加载 · 占用 ' + livePct + '%' : (estimate.fits ? '装得下 · 空闲 ' + gib(estimate.freeMiB) : '缺 ' + gib(estimate.shortfallMiB))) : '未选模型'))),

        h('div', { className: 'lh-grid' },
          h('div', { className: 'lh-col' }, modelTable, paramsCard),
          h('div', { className: 'lh-col' }, engineCard, logsCard)),

        settingsCard,

        doctorCard,

        managementCard,

        modelDialog)
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID, locale: 'local-harness' }, Panel))
        ctx.slots.inject('conversation.chat.turnTail', () =>
          ctx.slots.register({ name: 'conversation.chat.turnTail', id: 'lh-turn-tps', order: 5 }, TurnTps))
        ctx.slots.inject('conversation.input.left', () =>
          ctx.slots.register({ name: 'conversation.input.left', id: 'lh-vram', order: 20 }, VramChip))
        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: 10, label: () => '本地模型', locale: 'local-harness' }, Icon))
      },
    }
  },
})
