# dsh-local-harness

> **实验性插件** · 目前只在 **Windows + NVIDIA（8 GB 显存）** 上验证过；Linux / macOS / AMD / 纯 CPU 未测。
> 装之前先看 [KNOWN-ISSUES.md](KNOWN-ISSUES.md)。

**它解决什么问题**：让 DSH 能用本地 GGUF 模型当 agent —— 不只是"能加载模型"，而是能看图、能调工具、长对话不爆窗。

**它不解决什么问题**：它不会让本地 4B/9B 变聪明。同一套验收题，本地模型 1–4/4 分波动，云端模型稳定满分。如果你需要"聪明的 agent"，这个插件帮不上。

## 适合谁

- 已有 llama.cpp 的 `llama-server`，并且机器能跑本地模型
- 接受"本地模型比云端弱、但完全离线、不计费"
- 愿意改一次 DSH 的 profile（或者让你的 agent 替你改，见 [SETUP.md](SETUP.md)）

## 不适合谁

- 期望装上就能用、不想碰配置文件
- 需要稳定的多步推理（本地 4B/9B 会失败）
- 显存 < 8 GB，或内存 < 16 GB

---

安装步骤见 [SETUP.md](SETUP.md)；面板里有「配置自检」，任何一项红叉都会直接写出怎么修。

---

## 一、它到底做了什么

```
DSH  (provider baseURL = http://127.0.0.1:5001/v1)
  │
  ▼
转发层 proxy.js  ← 唯一能改写「真正发出去的请求体」的地方
  │  ① 图片格式翻译（pi-ai → OpenAI image_url）
  │  ② 按引擎真实 ctx 压缩历史
  │  ③ 剔除退化回复（过短 / 生图套话）
  │  ④ 系统提示瘦身（有绘图工具时自动保留生图指令）
  │  ⑤ <think> 分离到 reasoning_content
  ▼
引擎 llama-server  (127.0.0.1:5000，单个模型，插件负责起停)
```

**转发层不是可选项。** 不开它，图片送不进模型、长对话会撞 `CONTEXT_WINDOW_EXCEEDED`、退化的历史会一直复读——这三件事是这个插件存在的主要理由。

---

## 二、配置建议（通用）

### 先拿一个模型

仓库**不携带模型权重**（GitHub 单文件上限 100 MB，且不涉及再分发他人权重）。用带清单的下载器：

```bash
node tools/get-model.mjs                 # 看推荐清单（含体积、许可、实测水平）
node tools/get-model.mjs qwen3-vl-2b     # 下载最小的「看图 + 工具」组合（约 1 GiB + 投影）
node tools/get-model.mjs qwen3-vl-2b --dir D:\models           # 换目录
node tools/get-model.mjs qwen3-vl-2b --host https://hf-mirror.com   # 换镜像
```

下载器是 12 并发分块 + 断点续传，中断后重跑同一条命令即可续上。

清单在 [models.json](models.json)：想加自己的模型就往里加一条（`hfRepo` + `file` + 体积）。

### 引擎

| 项 | 建议 |
|---|---|
| `llama-server` | [llama.cpp 官方构建](https://github.com/ggml-org/llama.cpp/releases)，N 卡优先 CUDA，其次 Vulkan；**需要较新构建**（插件会传 `--n-cpu-moe` / `--cache-reuse`） |
| 端口 | 引擎 5000 / 转发层 5001（都可在面板改） |
| 加载保护 | 8 GB 卡建议 `loose`——严格模式会在只差一两百 MiB 时误拒 |
| 上下文溢出 | `滚窗`（`--context-shift`），比截断更适合连续对话 |

### 按显存选模型（经验值，不是清单）

| 显存 | 能跑的上限 | 说明 |
|---|---|---|
| 6 GB | 4B Q4 纯文本 | 视觉模型会挤不下 |
| **8 GB** | **4B + 视觉**、或 **9B 纯文本** | 9B 再挂视觉投影（约 0.9 GiB）就装不下了 |
| 12 GB | 9B + 视觉 | |
| 16 GB+ | 14B、或 30B 级 MoE（配合 `--n-cpu-moe`） | MoE 的速度取决于内存带宽 |

**内存同样重要**：MoE 模型每 token 只算一小部分参数，但整份权重得放下——12 GiB 的模型配 16 GB 内存会疯狂换页（一次实测速度掉到 8 tok/s）。

### 面板里要设的三件事

1. **上下文**：按你实际能用的大小设（不要照抄别人的数字；设大了装不进，设小了浪费）
2. **视觉投影（mmproj）**：显存不够时关掉——模型退化成纯文本，但能装下
3. **工具白名单**：按场景勾。绘图 + `bash` 混在一起时，模型经常"想画图却先去 `ls`"


## 三、面板

左侧栏「本地模型」，五个区块：

| 区块 | 内容 |
|---|---|
| KPI | 引擎状态（含 pid/ctx）、显卡、空闲显存、选中模型预估 |
| 模型表 | 名称/大小/架构/原生窗口/层数/**能力图标（视·具·思）**/`›` 弹窗 |
| 载入参数 | 上下文、GPU 层、KV 量化 + 高级参数（线程/批处理/并行/种子/-fa/mmap/额外参数） |
| 配置自检 | 六项检查，红叉写修法 |
| 设置 | 引擎 / 上下文与显存 / 本地模型可用范围 / 转发层处理 / 显存让路 |
| 模型管理 | 搜 HF、列文件、并发下载、删除、磁盘占用 |

**每模型参数**：点模型行的 `›` 打开弹窗，改完「保存」，以后选这个模型自动带出来。

**能力图标**从 GGUF 元数据读，不需要加载：眼睛=视觉（元数据或同目录 mmproj）、手=工具（对话模板里有 tool_calls）、脑=思考。模板读不到的模型显示 `?`。

---

## 四、转发层在做什么（每条都对应一个踩过的坑）

| 处理 | 为什么必须做 |
|---|---|
| **图片格式翻译** | DSH 的 pi-ai 发 `{type:"image",data,mimeType}`，llama-server 只认 `image_url`。不翻译 = 引擎**静默忽略**该块 = 模型从未收到图，它只会回「我需要先查看图片」 |
| **图像 token 下限** | 引擎启动会警告 `Qwen-VL requires at minimum 1024 image tokens`。不给就"看到了但看不清" |
| **按引擎 ctx 压缩** | 预算 = 引擎真实 ctx × 0.72。三级递进：剥旧图 → 截长文本 → 压成骨架；**system 提示永不压缩**；尾巴（工具结果带图）也会收紧 |
| **退化回复剔除** | 历史里一旦出现「我」这类 1 token 回复或生图套话，模型会一直模仿——换更大模型也没用，模式在历史里。只在请求体里剔，不改会话记录 |
| **系统提示瘦身** | DSH 系统提示里有一段「【最高优先级】判断是不是生图请求…调用 draw_image」。2B 看到图会照字面执行。**请求里带绘图工具时自动保留这段**，不带才剥 |
| `<think>` 分离` | 推理模型的思考段塞在 content 里，会当正文显示 |

---

## 五、实测数据

### 本地模型 agent 验收（同一套 4 题，`tools/agent-bench.mjs`）

| 模型规模 | 得分区间 | 说明 |
|---|---|---|
| 4B 级（带视觉） | 3–4 / 4 | 单步稳定；多步偶尔不收敛 |
| 9B 级（纯文本） | 3–4 / 4 | 比 4B 稳，速度约为一半 |
| 2B 级 | agent 很弱 | 能看图，不适合当 agent |

题目：① 读文件报内容 ② 写文件并回读 ③ 比较两个文件谁更大 ④ 读不存在的文件不许编造。

> 上表来自一次 **8 GB 显存 + 16 GB 内存** 环境的实测。换机器、换量化、换上下文设置，速度会明显不同；**分数**的波动也很大（同一模型重复跑会差 1–2 分）。
脚本会真执行模型要求的命令（沙盒 + 命令白名单），判分看真实文件状态。

### 上下文压缩

```
84051 tokens → 10967 tokens（引擎 ctx 23040，预算 16588）
63055 → 通过    流式 49 个 SSE 事件、finish: stop
```

### 显存

```
2B + 视觉投影   ctx 24576  约 2.6 GiB
4B + 视觉投影   ctx 16384  约 3.2 GiB
9B 纯文本       ctx 12288  约 5.4 GiB
ComfyUI 出图     2–7 GiB（它会自己 offload，不会硬 OOM，只是变慢）
```

8 GB 显存上 **9B + 视觉投影装不下**（权重 5.38 + 投影 0.86 = 6.24 GiB），所以要么关掉投影，要么换 4B 视觉模型。

---

## 六、已知限制

1. **只有 Windows + NVIDIA 验证过**；Linux/macOS/AMD/纯 CPU 未测
2. **9B + 视觉投影在 8 GB 显存上装不下**；要么用小模型，要么关投影
3. **本地 agent 不稳定**：同一套任务 2–4 分波动，失败模式是工具循环 / 撞 token 上限 / 吐畸形参数（引擎回 500）
4. **转发层是必需**，但它也是新增的一跳；插件没加载时本地模型完全不可用
5. **能力图标只反映模板**，不代表模型用得好（DS 蒸馏版模板有工具但实际很弱）
6. **改 profile 会释放所有插件上下文**，必须重启 DSH

---

## 七、排障

**先跑自检**：`GET /local-harness/api/doctor`，或看面板卡片的红叉。

| 症状 | 常见原因 |
|---|---|
| 模型只会说「我需要先查看图片」 | 没走转发层（baseURL 还是 5000）→ 图片没翻译 |
| `CONTEXT_WINDOW_EXCEEDED` | 声明窗口 ≥ 引擎 ctx，或转发层没开。声明窗口要比加载时的 `-c` **小** |
| 只回一个字然后「输出 token 上限」 | prompt 快满窗口 → 输出预算被算成 1；或历史已退化 |
| `500 Failed to parse tool call arguments` | 模型吐畸形 tool_call；检查模板是否错套（别给 qwen3vl 塞 qwen3 模板） |
| 模型纠结"要不要生成图片" | 系统提示里的生图段在起作用；白名单不含绘图工具时应被剥掉 |
| 引擎起不来 / 缺显存 | 面板「加载保护」调 loose；或降 ctx、关 mmproj |

**日志**：`~/.dsh/local-harness.log`（插件）、`~/.dsh/local-engine.log`（引擎原生日志，看 `n_tokens` 和 `prompt eval time`）

---

## 八、文件

| 文件 | 作用 |
|---|---|
| `index.js` | 插件入口：工具收窄、结果瘦身、按需加载、显存让路 |
| `routes.js` | HTTP 接口（state/load/unload/estimate/model-state/doctor/模型管理）+ 引擎进程管理 |
| `proxy.js` | 转发层（见第四节） |
| `compress.js` | 压缩纯函数（估算/剥图/骨架/级联） |
| `engine.js` | GGUF 解析、能力标记、显存估算 |
| `executor.js` | preset 里的收窄执行器 |
| `client.js` | 面板 UI |
| `cordis.patch.yml` | 默认配置 + `preset-local-agent` 声明 |
| `test/` | 17 个单元测试（`npm test`） |

脚本（工作区 `scripts/`，不入包）：`agent-bench.mjs`（agent 验收）、`dl-chunks.mjs`（并发分块下载）。

---

## 九、配置项

引擎：`binary` `modelsDirs` `port` `defaultContext` `contextMode` `customContext` `minContext` `guardrail` `overflow` `defaultKv` `kvOffload` `autoLoad` `ttlMinutes` `mmprojAuto`

转发层：`proxyEnabled` `proxyPort` `stripImagePrompt` `pruneDegenerate` `yieldVram` `debugDump`

上下文：`oldContentChars`（旧内容截断阈值，默认 400） `keepRecentMessages`（保留最近几条，默认 8） `toolResultLimit`（工具结果上限，默认 8000）

工具：`allowEnforce` `allowTools` `progressiveTools` `progressiveTopK`

模型行为：`enableThinking`（auto/off/on） `draftModel` `draftNmax` `chatTemplateFile` `grammarMode` `grammarPath` `hfHost` `profilePatch`

全部存 `~/.dsh/local-harness-settings.json`，面板改动立即写盘。

