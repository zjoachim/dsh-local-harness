# 让 agent 帮你装（SETUP）

> 这个插件的安装分五步，其中两步要改 DSH 的 profile 文件。**正常做法是把下面整段提示词粘给你的 DSH agent，让它替你做**，每一步它都能用面板自检（`/doctor`）验证。

---

## 复制这段给你的 agent

```text
帮我配置 dsh-local-harness 插件（本地模型支持）。按顺序做，每步做完用
GET http://127.0.0.1:3080/local-harness/api/doctor 检查结果，全部通过再停。

【第 1 步：llama.cpp】
1. 在本机查找 llama-server 可执行文件（常见位置：用户目录下的 llama.cpp 构建、
   LM Studio 的 runtime 目录、D:\ 下的引擎目录）。
2. 找不到就告诉我去下载（https://github.com/ggml-org/llama.cpp/releases），
   优先 CUDA 构建，N 卡没有 CUDA 就用 Vulkan。
3. 找到后把绝对路径写进插件设置：
   POST /local-harness/api/settings {"binary":"<绝对路径>"}

【第 2 步：模型目录】
1. 找到本机放 GGUF 的目录（LM Studio 默认 ~/.lmstudio/models）。
2. 没有模型就先跑 `node tools/get-model.mjs qwen3-vl-2b`（仓库自带下载器，约 1 GiB，断点续传）；
   或用面板「模型管理 → 搜索模型」。先下小的把链路试通。
3. 写进设置：POST /local-harness/api/settings {"modelsDirs":["<目录>"]}

【第 3 步：profile 加 provider】⚠ 这一步会释放所有插件上下文，放最后做

推荐做法：**只声明一个模型条目**，模型切换全部交给插件面板。

在 ~/.dsh/profiles/web/cordis.patch.yml 的 llm-pi-ai 配置里，加一个 local provider：

  - id: local
    name: local
    baseURL: http://127.0.0.1:5001/v1     # 转发层，不是 5000
    api: openai-completions
    models:
      - id: local                          # 名字随便，引擎不看它
        name: 本地模型
        contextWindow: 16384               # 设成你常用模型的上限，别设小（DSH 会提前压缩）
        maxTokens: 4096
        input: [text, image]               # 想让它能接图就写上
    timeoutMs: 900000
    streamIdleTimeoutMs: 900000

为什么只声明一个：llama-server **忽略请求里的 model 字段**，永远服务当前加载的那个。
声明多个条目只会让"DSH 显示 A、引擎实际跑 B"这种不一致发生，而窗口预算还会按错的条目算。
真要精确控制每模型的窗口，就靠插件面板的「每模型参数」——那边设的才是引擎真正用的值。


【第 4 步：开转发层】
POST /local-harness/api/settings {"proxyEnabled":true,"proxyPort":5001}
（图片翻译、上下文压缩、退化回复剔除都在转发层里，不开这些都不生效）

【第 5 步：重启并验证】
改完 profile 必须重启 DSH。重启后再跑一次 /doctor，应该全部 ✓。
然后加载一个模型，在本地会话里发一句话确认有回复。

注意：
- 改 cordis.patch.yml 之前先备份。
- 每次改完 profile 立刻停下告诉我，让我手动重启（你自己改完工具会掉线）。
```

---

## 面板里的「配置自检」

插件自带六项检查，任何一项红叉都会直接写出**怎么修**：

| 检查 | 不通过时说明什么 |
|---|---|
| `binary` | 没配 llama-server，或路径不存在 |
| `models` | 没有扫描到任何 GGUF |
| `provider` | profile 里没有本地 provider，或没声明 `contextWindow`（只声明一个 `local` 就够了） |
| `proxy-wired` | 转发层开着但 provider 还指向 5000 → 图片/压缩全失效 |
| `tools` | 白名单为空 → 模型看不到任何工具 |
| `engine` | 引擎没起来 |

自检接口：`GET /local-harness/api/doctor`

---

## 已知限制（装之前先知道）

- **只有 Windows + NVIDIA 验证过**；Linux/macOS/AMD/纯 CPU 未测试
- **8 GB 显存**下：视觉模型和 ComfyUI 抢显存，9B 视觉装不下（权重 5.38 + mmproj 0.86 GiB）
- 本地模型的 agent 能力有波动：实测同一套任务，4B/9B 得分 2–4 分（满分 4）
- 转发层是**核心**：不开就只能当"能加载模型的遥控器"，图片和压缩都不会工作

---

## 手动安装（不想让 agent 做）

1. 下 llama.cpp 的 `llama-server`
2. 面板 → 引擎 → 填二进制路径；模型目录加一个含 GGUF 的文件夹
3. 面板 → 模型行点 `›` → 填上下文 / 层数 / KV，点「加载模型」
4. 面板 → 转发层 → 勾开（端口 5001）
5. 手工把 profile 里 provider 的 `baseURL` 改成 `http://127.0.0.1:5001/v1`
6. 重启 DSH
