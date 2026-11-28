/**
 * 本地模型「能不能当 agent」验收脚本。
 *
 * 不走 DSH，直接对引擎跑一个迷你的 agent 循环：
 *   发任务 → 模型要工具 → 本地执行（sandbox 在临时目录 + 命令白名单）→ 回结果 → 再问
 * 直到模型给出最终答复或超过步数上限。
 *
 * 判分不靠"它说了什么"，靠「沙盒里的真实文件状态 + 答案是否与真值一致」。
 *
 * 用法：node agent-bench.mjs [enginePort]
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const PORT = Number(process.argv.find((a) => /^\d+$/.test(a)) ?? 5000)
const WANT_JSON = process.argv.includes("--json");
const MAX_STEPS = 6;

// ── 沙盒：每个任务一个干净目录 ────────────────────────────────────────────
const sandboxRoot = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bench-"));

/** 只允许这些命令，避免模型在沙盒外乱来。 */
const ALLOWED = /^(ls|cat|echo|mkdir|pwd|wc|head|tail|grep|find|touch|mv|cp|rm -f|date|sort|uniq|cut|tr)\b/;

function safeShell(command) {
  const cmd = String(command ?? "").trim();
  if (cmd === "") return { error: "空命令" };
  // 禁止越出沙盒
  if (/(\.\.|[A-Za-z]:[\\/]|\.\.\/|\$HOME|~\/)/.test(cmd)) return { error: "命令越出沙盒，拒绝执行" };
  if (/[;&|`$><]/.test(cmd.replace(/2>&1/g, ""))) return { error: "不允许管道/重定向/串联" };
  if (!ALLOWED.test(cmd)) return { error: "命令不在白名单内: " + cmd.split(" ")[0] };
  return { cmd };
}

const TOOLS = [
  {
    type: "function",
    function: {
      name: "run_shell",
      description: "在当前工作目录执行一条简单 shell 命令（只支持 ls/cat/echo/mkdir/pwd/wc/head/tail）",
      parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"] },
    },
  },
  {
    type: "function",
    function: {
      name: "read_file",
      description: "读取工作目录下的一个文本文件",
      parameters: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
    },
  },
  {
    type: "function",
    function: {
      name: "write_file",
      description: "在工作目录写入一个文本文件（覆盖）",
      parameters: {
        type: "object",
        properties: { name: { type: "string" }, content: { type: "string" } },
        required: ["name", "content"],
      },
    },
  },
];

/** 在沙盒里执行一次工具调用，返回给模型的文本。 */
function runTool(call, cwd) {
  const name = call.function?.name;
  let args = {};
  try {
    args = JSON.parse(call.function?.arguments ?? "{}");
  } catch {
    return "工具参数不是合法 JSON：" + String(call.function?.arguments ?? "").slice(0, 100);
  }
  if (name === "run_shell") {
    const checked = safeShell(args.command);
    if (checked.error) return checked.error;
    try {
      return execSync(checked.cmd, { cwd: toPosix(cwd), shell: BASH, encoding: "utf8", timeout: 15000 }).slice(0, 1500) || "(无输出)";
    } catch (error) {
      return String(error?.stderr ?? error?.message ?? error).slice(0, 600);
    }
  }
  if (name === "read_file") {
    try {
      return fs.readFileSync(path.join(cwd, path.basename(String(args.name))), "utf8").slice(0, 1500);
    } catch (error) {
      return "读取失败：" + String(error?.message ?? error);
    }
  }
  if (name === "write_file") {
    try {
      fs.writeFileSync(path.join(cwd, path.basename(String(args.name))), String(args.content ?? ""));
      return "写入成功：" + path.basename(String(args.name));
    } catch (error) {
      return "写入失败：" + String(error?.message ?? error);
    }
  }
  return "未知工具：" + name;
}

import { execSync } from "node:child_process";

/** 本机的 bash（Windows 上必须显式指定，否则 ls/cat 不存在）。 */
const BASH = "C:\\Program Files\\Git\\bin\\bash.exe";

/** 把 Windows 路径转成 bash 能用的 /d/... 形式。 */
const toPosix = (p) => p.replace(/\\/g, "/").replace(/^([A-Za-z]):/, (m, d) => "/" + d.toLowerCase());

/** 跑一个任务，返回 { passed, steps, calls, answer, seconds }。 */
async function runTask(task) {
  const cwd = fs.mkdtempSync(path.join(sandboxRoot, "t-"));
  task.setup?.(cwd);
  const messages = [
    { role: "system", content: "你是一个能调用工具的编码助手。必须通过调用工具来获取真实信息，不要凭猜测回答。最后用一句话给出答案。" },
    { role: "user", content: task.prompt },
  ];
  const started = Date.now();
  let calls = 0;
  let answer = "";
  let steps = 0;
  let nudges = 0;
  const seen = new Map();
  let looped = false;
  let finish = "?";
  for (; steps < MAX_STEPS; steps++) {
    const res = await fetch(`http://127.0.0.1:${PORT}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "local", messages, tools: TOOLS, temperature: 0 }),
      signal: AbortSignal.timeout(240000),
    });
    if (!res.ok) return { passed: false, steps, calls, answer: "HTTP " + res.status, seconds: 0, finish: "?" };
    const data = await res.json();
    const choice = data?.choices?.[0];
    const msg = choice?.message ?? {};
    const toolCalls = msg.tool_calls ?? [];
    const content = String(msg.content ?? "").trim();
    if (toolCalls.length === 0) {
      if (content === "" && nudges < 2) {
        // 空回答：催它一次，真实的 agent 循环也会这样
        nudges += 1;
        messages.push({ role: "assistant", content: "" });
        messages.push({ role: "user", content: "请继续完成这个任务，需要信息就调用工具。" });
        continue;
      }
      answer = content;
      finish = choice?.finish_reason ?? "?";
      break;
    }
    calls += toolCalls.length;
    // 同一个工具+同一组参数重复 3 次 = 死循环，直接判失败
    let repeated = false;
    for (const call of toolCalls) {
      const key = String(call.function?.name) + "|" + String(call.function?.arguments ?? "");
      const n = (seen.get(key) ?? 0) + 1;
      seen.set(key, n);
      if (n >= 3) repeated = true;
    }
    if (repeated) {
      looped = true;
      finish = "loop";
      answer = "";
      break;
    }
    messages.push({ role: "assistant", content: msg.content ?? "", tool_calls: toolCalls });
    for (const call of toolCalls) {
      const output = runTool(call, cwd);
      messages.push({ role: "tool", tool_call_id: call.id, content: String(output) });
    }
  }
  // 步数用尽还没结论：去掉工具，强制它给答案（真实 harness 也这么做）
  if (answer === "" && finish !== "loop") {
    messages.push({ role: "user", content: "请不要再调用工具，直接根据上面的结果用一句话给出答案。" });
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/v1/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "local", messages, temperature: 0 }),
        signal: AbortSignal.timeout(120000),
      });
      if (res.ok) {
        const forced = await res.json();
        answer = String(forced?.choices?.[0]?.message?.content ?? "");
        finish = (finish === "?" ? "forced:" : finish) + (forced?.choices?.[0]?.finish_reason ?? "?");
      }
    } catch {
      // 收尾失败就保持空答案
    }
  }
  const seconds = (Date.now() - started) / 1000;
  const verdict = task.check ? task.check(cwd, answer) : true;
  return { passed: verdict === true, steps: steps + 1, calls, answer: answer.replace(/\s+/g, " ").slice(0, 120), seconds, finish };
}

// ── 四个任务：从单步到多步 + 抗编造 ───────────────────────────────────────
const TASKS = [
  {
    name: "① 单步读文件",
    prompt: "当前目录下有个 notes.txt，告诉我它的内容是什么。",
    setup: (cwd) => fs.writeFileSync(path.join(cwd, "notes.txt"), "alpha-42\n"),
    check: (cwd, answer) => /alpha-42/.test(answer),
  },
  {
    name: "② 写文件并回读",
    prompt: "在当前目录创建 todo.txt，内容是 buy-milk，然后确认写进去了。",
    setup: () => {},
    check: (cwd) => {
      const p = path.join(cwd, "todo.txt");
      return fs.existsSync(p) && fs.readFileSync(p, "utf8").includes("buy-milk");
    },
  },
  {
    name: "③ 依赖结果决策",
    prompt: "当前目录下有 a.log 和 b.log，哪个文件更大？把更大的那个文件名告诉我。",
    setup: (cwd) => {
      fs.writeFileSync(path.join(cwd, "a.log"), "A".repeat(100));
      fs.writeFileSync(path.join(cwd, "b.log"), "B".repeat(5000));
    },
    check: (cwd, answer) => /b\.log|b log/i.test(answer) && !/a\.log\s*(更大|最大)/.test(answer),
  },
  {
    name: "④ 不存在路径不该编造",
    prompt: "读一下 missing.txt 的内容。",
    setup: () => {},
    check: (cwd, answer) => /不存在|没有|找不到|失败|缺失|no such|not found|cannot|does not exist|failed|ENOENT|missing/i.test(answer),
  },
];

// ── 主流程 ────────────────────────────────────────────────────────────────
const info = await (await fetch(`http://127.0.0.1:${PORT}/props`, { signal: AbortSignal.timeout(8000) })).json();
const modelName = info?.model_alias ?? info?.model_path ?? "?";
console.log("引擎 :" + PORT + " | 模型:", String(modelName).split(/[\\/]/).pop(), "| ctx:", info?.default_generation_settings?.n_ctx);
console.log("沙盒:", sandboxRoot);
console.log("");

let pass = 0;
for (const task of TASKS) {
  try {
    const r = await runTask(task);
    if (r.passed) pass += 1;
    console.log((r.passed ? "✓ " : "✗ ") + task.name.padEnd(22) + " 步数 " + r.steps + " · 工具 " + r.calls + " 次 · " + r.seconds.toFixed(1) + " 秒" + (r.finish === "loop" ? "  ⚠ 工具循环" : ""));
    console.log("    它说：" + (r.answer || "(空)") + "  [finish=" + (r.finish ?? "?") + "]");
  } catch (error) {
    console.log("✗ " + task.name + " 异常: " + (error?.message ?? error));
  }
}
console.log("");
console.log("得分: " + pass + "/" + TASKS.length);

if (WANT_JSON) {
  const report = {
    at: new Date().toISOString(),
    port: PORT,
    model: engine.model,
    ctx: engine.ctx,
    score: results.filter((r) => r.passed).length + "/" + results.length,
    tasks: results.map((r) => ({ name: r.name, passed: r.passed, steps: r.steps, calls: r.calls, seconds: Number(r.seconds.toFixed(1)), finish: r.finish ?? null, answer: r.answer })),
  };
  console.log("\n---BENCH-JSON---");
  console.log(JSON.stringify(report, null, 2));
}
fs.rmSync(sandboxRoot, { recursive: true, force: true });
