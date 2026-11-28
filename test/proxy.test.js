import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  normalizeImages,
  pruneDegenerateAssistant,
  slimSystemPrompt,
  squeezePayload,
  splitThink,
} from "../proxy.js";

/** pi-ai 的真实形状：{type:"image", data, mimeType}。 */
const piAiImage = { type: "image", data: "QUJD", mimeType: "image/jpeg" };

test("normalizeImages：pi-ai 形状 → image_url", () => {
  const payload = { messages: [{ role: "user", content: [piAiImage] }] };
  const n = normalizeImages(payload);
  assert.equal(n, 1);
  const block = payload.messages[0].content[0];
  assert.equal(block.type, "image_url");
  assert.equal(block.image_url.url, "data:image/jpeg;base64,QUJD");
});

test("normalizeImages：Anthropic 形状 → image_url", () => {
  const payload = {
    messages: [
      { role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "WFla" } }] },
    ],
  };
  assert.equal(normalizeImages(payload), 1);
  assert.equal(payload.messages[0].content[0].image_url.url, "data:image/png;base64,WFla");
});

test("normalizeImages：已是 image_url 的不重复转换", () => {
  const payload = {
    messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "data:image/png;base64,QQ==" } }] }],
  };
  assert.equal(normalizeImages(payload), 0);
  assert.equal(payload.messages[0].content[0].image_url.url, "data:image/png;base64,QQ==");
});

test("pruneDegenerateAssistant：剔除套话与过短回复，保留工具调用", () => {
  const payload = {
    messages: [
      { role: "system", content: "sys" },
      { role: "user", content: "看图" },
      { role: "assistant", content: "我需要先确认用户是否想生成图片，然后调用 draw_image" },
      { role: "assistant", content: "我" },
      { role: "user", content: "继续" },
      {
        role: "assistant",
        content: "",
        tool_calls: [{ id: "1", type: "function", function: { name: "win_bash", arguments: "{}" } }],
      },
      { role: "assistant", content: "这是一段足够长的正常回答，应该被保留。" },
    ],
  };
  const dropped = pruneDegenerateAssistant(payload, () => {});
  assert.equal(dropped, 2, "应剔除套话 1 条 + 过短 1 条");
  // 剔除后留下占位，角色交替保持
  const roles = payload.messages.map((m) => m.role);
  // 剔除套话/过短后换成占位，所以 assistant 条数 = 工具调用 1 + 正常回答 1 + 占位 2
  assert.equal(roles.filter((r) => r === "assistant").length, 4, "工具调用、正常回答与占位都应保留");
});

test("slimSystemPrompt：请求里有绘图工具时保留生图指令", () => {
  const instruction =
    "【最高优先级】判断用户是不是想生成图片（「画个…」）—— 这是你最优先要判断的一件事。★ 一旦判断是生图请求，你的第一个动作就是调用 draw_image：不要先写分析。直接回一句话、调用工具即可。";
  const payload = {
    messages: [{ role: "system", content: "说明。" + instruction }],
    tools: [{ type: "function", function: { name: "draw_image" } }],
  };
  assert.equal(slimSystemPrompt(payload, () => {}), 0, "带绘图工具时不应剥离");
  assert.ok(String(payload.messages[0].content).includes("最高优先级"));
});

test("slimSystemPrompt：没有绘图工具时剥掉生图指令", () => {
  const instruction =
    "【最高优先级】判断用户是不是想生成图片（「画个…」）—— 这是你最优先要判断的一件事。★ 一旦判断是生图请求，你的第一个动作就是调用 draw_image：不要先写分析。直接回一句话、调用工具即可。";
  const payload = {
    messages: [{ role: "system", content: "说明。" + instruction }],
    tools: [{ type: "function", function: { name: "win_bash" } }],
  };
  const removed = slimSystemPrompt(payload, () => {});
  assert.ok(removed > 0, "应剥掉内容");
  assert.equal(String(payload.messages[0].content).includes("最高优先级"), false);
});

test("squeezePayload：无引擎 ctx 时仍会翻译图片并剥生图指令", () => {
  const payload = {
    messages: [
      { role: "system", content: "【最高优先级】判断用户是不是想生成图片（「画个…」）—— 这是你最优先要判断的一件事。★ 一旦判断是生图请求，你的第一个动作就是调用 draw_image：不要先写分析。直接回一句话、调用工具即可。" },
      { role: "user", content: [piAiImage, { type: "text", text: "看下这张图" }] },
    ],
  };
  squeezePayload(payload, 0, () => {});
  assert.equal(payload.messages[1].content[0].type, "image_url", "图片应被翻译");
  assert.equal(String(payload.messages[0].content).includes("最高优先级"), false, "生图指令应被剥");
});

test("splitThink：把 <think> 段落挪出正文", () => {
  const state = { inThink: false, pending: "" };
  const first = splitThink(state, "<thi");
  const second = splitThink(state, "nk>内部推理</thi");
  const third = splitThink(state, "nk>正文答案");
  const content = [first.content, second.content, third.content].join("");
  const think = [first.think, second.think, third.think].join("");
  assert.equal(content.trim(), "正文答案");
  assert.ok(think.includes("内部推理"), "思考内容应被分离出来");
});

test("guardToolLoop：同一调用重复 3 次时注入收尾提示", async () => {
  const { guardToolLoop } = await import("../proxy.js");
  const repeated = {
    messages: [
      { role: "user", content: "比较两个文件" },
      { role: "assistant", content: "", tool_calls: [{ id: "1", type: "function", function: { name: "run_shell", arguments: "{\"command\":\"ls\"}" } }] },
      { role: "tool", tool_call_id: "1", content: "a.log b.log" },
      { role: "assistant", content: "", tool_calls: [{ id: "2", type: "function", function: { name: "run_shell", arguments: "{\"command\":\"ls\"}" } }] },
      { role: "tool", tool_call_id: "2", content: "a.log b.log" },
      { role: "assistant", content: "", tool_calls: [{ id: "3", type: "function", function: { name: "run_shell", arguments: "{\"command\":\"ls\"}" } }] },
      { role: "tool", tool_call_id: "3", content: "a.log b.log" },
    ],
  };
  const before = repeated.messages.length;
  const injected = guardToolLoop(repeated, () => {});
  assert.equal(injected, 1);
  assert.equal(repeated.messages.length, before + 1);
  assert.match(String(repeated.messages.at(-1).content), /完全相同的参数调用/);
});

test("guardToolLoop：只调用一两次时不干预", async () => {
  const { guardToolLoop } = await import("../proxy.js");
  const once = {
    messages: [
      { role: "assistant", content: "", tool_calls: [{ id: "1", type: "function", function: { name: "x", arguments: "{}" } }] },
    ],
  };
  assert.equal(guardToolLoop(once, () => {}), 0);
  assert.equal(once.messages.length, 1);
});

test("guardToolLoop：同一工具换参数且结果不同 4 次 → 视为有进展，不拦（v3 语义）", async () => {
  const { guardToolLoop } = await import("../proxy.js");
  const varied = {
    messages: [
      { role: "user", content: "比较两个文件" },
      { role: "assistant", content: "", tool_calls: [{ id: "1", type: "function", function: { name: "run_shell", arguments: "{\"command\":\"ls\"}" } }] },
      { role: "tool", tool_call_id: "1", content: "a.log b.log" },
      { role: "assistant", content: "", tool_calls: [{ id: "2", type: "function", function: { name: "run_shell", arguments: "{\"command\":\"ls -l a.log\"}" } }] },
      { role: "tool", tool_call_id: "2", content: "-rw 100 a.log" },
      { role: "assistant", content: "", tool_calls: [{ id: "3", type: "function", function: { name: "run_shell", arguments: "{\"command\":\"ls -l b.log\"}" } }] },
      { role: "tool", tool_call_id: "3", content: "-rw 5000 b.log" },
      { role: "assistant", content: "", tool_calls: [{ id: "4", type: "function", function: { name: "run_shell", arguments: "{\"command\":\"wc -c a.log b.log\"}" } }] },
      { role: "tool", tool_call_id: "4", content: "100 5000" },
    ],
  };
  // v3：每次结果都不同 = 有进展，属于正常多步调查，不能打断
  assert.equal(guardToolLoop(varied, () => {}), 0, "结果有差异时不该拦");
});

test("guardToolLoop：连续 8 次调用无结论时拦截", async () => {
  const { guardToolLoop } = await import("../proxy.js");
  const messages = [{ role: "user", content: "做个任务" }];
  for (let i = 1; i <= 8; i++) {
    messages.push({ role: "assistant", content: "", tool_calls: [{ id: String(i), type: "function", function: { name: "tool" + i, arguments: "{}" } }] });
    messages.push({ role: "tool", tool_call_id: String(i), content: "ok" });
  }
  const payload = { messages };
  assert.equal(guardToolLoop(payload, () => {}), 1, "6 次不同工具也应拦截");
  assert.match(String(payload.messages.at(-1).content), /一直没有给出结论/);
});

test("guardToolLoop：有阶段性正文后重新计数，不误报", async () => {
  const { guardToolLoop } = await import("../proxy.js");
  const payload = {
    messages: [
      { role: "user", content: "任务" },
      { role: "assistant", content: "", tool_calls: [{ id: "1", type: "function", function: { name: "a", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "1", content: "ok" },
      { role: "assistant", content: "", tool_calls: [{ id: "2", type: "function", function: { name: "a", arguments: "x-different" } }] },
      { role: "tool", tool_call_id: "2", content: "ok" },
      { role: "assistant", content: "我先看了目录，接下来读文件。" },
      { role: "assistant", content: "", tool_calls: [{ id: "3", type: "function", function: { name: "b", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "3", content: "ok" },
    ],
  };
  assert.equal(guardToolLoop(payload, () => {}), 0, "有结论且次数不足时不应干预");
});

test("guardToolLoop：连续画 4 张图（结果各不相同）不应被拦", async () => {
  const { guardToolLoop } = await import("../proxy.js");
  const messages = [{ role: "user", content: "画四张不同风格的猫" }];
  for (let i = 1; i <= 4; i++) {
    messages.push({
      role: "assistant", content: "",
      tool_calls: [{ id: "c" + i, type: "function", function: { name: "draw_image", arguments: `{"prompt":"猫 第${i}张"}` } }],
    });
    messages.push({ role: "tool", tool_call_id: "c" + i, content: `/out/cat-${i}.png` });
  }
  const payload = { messages };
  assert.equal(guardToolLoop(payload, () => {}), 0, "4 张不同结果属于正常作图，不该拦");
});

test("guardToolLoop：同工具 4 次但每次都是同样的报错 → 拦截", async () => {
  const { guardToolLoop } = await import("../proxy.js");
  const messages = [{ role: "user", content: "读文件" }];
  for (let i = 1; i <= 4; i++) {
    messages.push({
      role: "assistant", content: "",
      tool_calls: [{ id: "c" + i, type: "function", function: { name: "read_file", arguments: `{"name":"x${i}"}` } }],
    });
    messages.push({ role: "tool", tool_call_id: "c" + i, content: "读取失败：ENOENT" });
  }
  const payload = { messages };
  assert.equal(guardToolLoop(payload, () => {}), 1, "同样失败 4 次应拦");
  assert.match(String(payload.messages.at(-1).content), /没有产出/);
});

test("guardToolLoop：同参数同结果 3 次仍拦（真死循环）", async () => {
  const { guardToolLoop } = await import("../proxy.js");
  const messages = [{ role: "user", content: "看目录" }];
  for (let i = 1; i <= 3; i++) {
    messages.push({
      role: "assistant", content: "",
      tool_calls: [{ id: "c" + i, type: "function", function: { name: "run_shell", arguments: "{\"command\":\"ls\"}" } }],
    });
    messages.push({ role: "tool", tool_call_id: "c" + i, content: "a.log b.log" });
  }
  assert.equal(guardToolLoop({ messages }, () => {}), 1);
});

test("squeezePayload：历史很大时也要给答案留出输出空间（防「继续」无效）", async () => {
  const { squeezePayload } = await import("../proxy.js");
  const longText = "这是一段很长的历史内容。".repeat(600);
  const messages = [{ role: "system", content: "你是助手。" }];
  for (let i = 0; i < 10; i++) {
    messages.push({ role: "user", content: longText });
    messages.push({ role: "assistant", content: longText });
  }
  messages.push({ role: "user", content: "继续" });

  const engineCtx = 16384;
  const payload = { messages, max_tokens: 4096 };
  squeezePayload(payload, engineCtx, () => {});

  const promptTokens = (await import("../compress.js")).estimateTokens(payload.messages);
  const room = engineCtx - promptTokens - 256;
  assert.ok(room >= 1024, "输出空间应被压到至少 1024，实际 " + room);
  assert.ok(Number(payload.max_tokens) > 0, "max_tokens 必须被设置");
  assert.ok(Number(payload.max_tokens) <= room + 256, "max_tokens 不能超过剩余空间");
});

test("squeezePayload：DSH 把 max_completion_tokens 钳到 1 时要纠正过来（真正的坑）", async () => {
  const { squeezePayload } = await import("../proxy.js");
  const messages = [
    { role: "system", content: "你是助手。" },
    { role: "user", content: "继续" },
  ];
  const payload = { messages, max_completion_tokens: 1, stream: true };
  squeezePayload(payload, 16384, () => {});
  assert.ok(payload.max_completion_tokens >= 256, "max_completion_tokens 必须被纠正，实际 " + payload.max_completion_tokens);
  assert.ok(payload.max_tokens >= 256, "max_tokens 也要同步纠正，实际 " + payload.max_tokens);
});

test("squeezePayload：DSH 给的合理预算要尊重", async () => {
  const { squeezePayload } = await import("../proxy.js");
  const messages = [
    { role: "system", content: "你是助手。" },
    { role: "user", content: "你好" },
  ];
  const payload = { messages, max_tokens: 600 };
  squeezePayload(payload, 16384, () => {});
  assert.ok(payload.max_tokens <= 600, "不该擅自放大到 4096，实际 " + payload.max_tokens);
  assert.ok(payload.max_tokens >= 256, "也不该缩小，实际 " + payload.max_tokens);
});

test("mergeConsecutiveUsers：连续 user 必须合并，否则模型会闭嘴", async () => {
  const { mergeConsecutiveUsers } = await import("../proxy.js");
  const messages = [{ role: "system", content: "你是助手。" }];
  for (let i = 0; i < 6; i++) messages.push({ role: "user", content: "没事，直接生成 " + i });
  messages.push({ role: "user", content: "继续" });

  const payload = { messages };
  const merged = mergeConsecutiveUsers(payload, () => {});
  assert.equal(merged, 6, "应合并 6 条");
  const roles = payload.messages.map((m) => m.role);
  for (let i = 1; i < roles.length; i++) {
    assert.ok(!(roles[i] === "user" && roles[i - 1] === "user"), "仍有连续 user: " + roles.join(","));
  }
  assert.match(String(payload.messages.at(-1).content), /继续/, "最后一条要包含最新用户输入");
});

test("mergeConsecutiveUsers：带工具调用的助手消息不参与合并", async () => {
  const { mergeConsecutiveUsers } = await import("../proxy.js");
  const messages = [
    { role: "user", content: "看图" },
    { role: "assistant", content: "", tool_calls: [{ id: "1", type: "function", function: { name: "x", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "1", content: "ok" },
    { role: "user", content: "继续" },
  ];
  const payload = { messages };
  const before = messages.length;
  mergeConsecutiveUsers(payload, () => {});
  assert.equal(payload.messages.length, before, "工具链结构必须保持不变");
});

test("cleanupMergedContent：重复短句折叠 + Session clock 噪声去掉", async () => {
  const { cleanupMergedContent } = await import("../proxy.js");
  const text = [
    "没事，直接生成",
    "Session clock for session-abc: previous user message 1m ago",
    "没事，直接生成",
    "Session clock for session-abc: previous user message 2m ago",
    "没事，直接生成",
    "继续",
  ].join("\n\n");
  const out = cleanupMergedContent(text);
  assert.ok(!/Session clock/.test(out), "Session clock 应被去掉: " + out);
  assert.match(out, /没事，直接生成（重复 3 次）/, "应折叠为重复 3 次: " + out);
  assert.match(out, /继续/, "最新指令必须保留: " + out);
});

test("cleanupMergedContent：长句不去重", async () => {
  const { cleanupMergedContent } = await import("../proxy.js");
  const long = "这是一段很长的、明显不同的内容说明，不能因为连续出现就被折叠掉。".repeat(2).split("。").slice(0, 2).join("。") + "。";
  const out = cleanupMergedContent(long + "\\n\\n" + long);
  assert.ok(out.length > 40, "长内容应保留");
});

test("injectWorkflow：auto 模式只在带工具时注入", async () => {
  const { injectWorkflow } = await import("../proxy.js");
  const plain = { messages: [{ role: "system", content: "你是助手。" }, { role: "user", content: "你好" }] };
  assert.equal(injectWorkflow(plain, () => {}), false, "纯聊天不该注入");
  assert.ok(!String(plain.messages[0].content).includes("工作方式"));

  const withTools = {
    messages: [{ role: "system", content: "你是助手。" }, { role: "user", content: "读文件" }],
    tools: [{ type: "function", function: { name: "read_file" } }],
  };
  assert.equal(injectWorkflow(withTools, () => {}), true, "带工具应注入");
  const sys = String(withTools.messages[0].content);
  assert.match(sys, /最多 3 步/, "应包含计划约束");
  assert.match(sys, /自检：①/, "应包含自检清单");
});

test("injectWorkflow：重复注入只加一次", async () => {
  const { injectWorkflow } = await import("../proxy.js");
  const payload = {
    messages: [{ role: "system", content: "x" }],
    tools: [{ type: "function", function: { name: "t" } }],
  };
  assert.equal(injectWorkflow(payload, () => {}), true);
  assert.equal(injectWorkflow(payload, () => {}), false, "第二次应跳过");
  const count = (String(payload.messages[0].content).match(/【工作方式（必须遵守/g) ?? []).length;
  assert.equal(count, 1);
});

test("injectWorkflow：没有 system 消息时插入一条", async () => {
  const { injectWorkflow } = await import("../proxy.js");
  const payload = { messages: [{ role: "user", content: "干活" }], tools: [{ type: "function", function: { name: "t" } }] };
  assert.equal(injectWorkflow(payload, () => {}), true);
  assert.equal(payload.messages[0].role, "system");
});
