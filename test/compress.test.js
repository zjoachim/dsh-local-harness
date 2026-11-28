import test from "node:test";
import assert from "node:assert/strict";

import {
  estimateTokens,
  shrinkDeep,
  squeezeMessages,
  stripOldImages,
} from "../compress.js";

/** 造一张"大图"块：base64 很长，但按固定 token 计。 */
const imageBlock = (kb = 200) => ({
  type: "image",
  source: { type: "base64", mediaType: "image/png", data: "A".repeat(kb * 1024) },
});

/** 造一段被污染的长历史：多轮图片 + 长文本。 */
function pollutedHistory(rounds = 6) {
  const messages = [{ role: "system", content: "你是助手，规则若干。" }];
  const longText = "日志内容行。".repeat(800);
  for (let i = 0; i < rounds; i++) {
    messages.push({ role: "user", content: [{ type: "text", text: `第 ${i} 张图` }, imageBlock()] });
    messages.push({ role: "assistant", content: "看到了" });
    messages.push({ role: "user", content: longText });
    messages.push({ role: "assistant", content: "处理完" });
  }
  messages.push({ role: "user", content: "继续" });
  return messages;
}

test("estimateTokens：图片按固定 token 计，不按 base64 长度", () => {
  const oneImage = [{ role: "user", content: [imageBlock(500)] }];
  const tokens = estimateTokens(oneImage);
  // 一张图固定 ~1500，加少量文本；绝不能因为 500KB base64 算成十几万
  assert.ok(tokens > 1400 && tokens < 1700, `一张图估算应约 1500，实际 ${tokens}`);
});

test("estimateTokens：中文按字计，英文按 4 字符", () => {
  const zh = estimateTokens([{ role: "user", content: "你好世界" }]);
  const en = estimateTokens([{ role: "user", content: "abcdefgh" }]);
  // 估算会把 role 等英文键也算进去，所以四字中文约 5 token
  assert.ok(zh >= 4 && zh <= 6, `四字中文应约 4-6 token，实际 ${zh}`);
  assert.ok(en >= 2 && en <= 3, `8 个英文字符应约 2 token，实际 ${en}`);
});

test("stripOldImages：只保留最后 1 张，且不改动入参", () => {
  const messages = [
    { role: "user", content: [imageBlock(), imageBlock()] },
    { role: "user", content: [imageBlock()] },
  ];
  const before = JSON.stringify(messages);
  const { messages: out, stripped } = stripOldImages(messages, 1);
  assert.equal(stripped, 2);
  assert.equal(JSON.parse(before).length !== undefined, true);
  assert.equal(JSON.stringify(messages), before, "入参不应被修改");
  const remaining = JSON.stringify(out).match(/"type":"image"/g) ?? [];
  assert.equal(remaining.length, 1, "应只剩 1 张图");
});

test("shrinkDeep：图片块整体跳过（不能剪断 base64）", () => {
  const value = { type: "image", source: { type: "base64", data: "B".repeat(5000) } };
  const out = shrinkDeep(value, 10);
  assert.equal(out, value, "图片块应原样返回");
});

test("shrinkDeep：保留 id/type/role，只截断字符串值", () => {
  const message = { role: "user", id: "m1", content: "x".repeat(500) };
  const out = shrinkDeep(message, 20);
  assert.equal(out.id, "m1");
  assert.equal(out.role, "user");
  assert.ok(String(out.content).length < 100);
});

test("squeezeMessages：system 提示永远不被压缩", () => {
  const messages = pollutedHistory(6);
  const systemLen = messages[0].content.length;
  for (const ctx of [8192, 12288, 32768]) {
    const out = squeezeMessages(structuredClone(messages), {
      budget: Math.floor(ctx * 0.72),
      keepTail: 8,
      maxChars: 400,
    });
    assert.equal(out.messages[0].content.length, systemLen, `ctx ${ctx} 下 system 被改动了`);
  }
});

test("squeezeMessages：三档预算都能压进预算内", () => {
  for (const ctx of [8192, 12288, 32768]) {
    const budget = Math.floor(ctx * 0.72);
    const out = squeezeMessages(pollutedHistory(6), { budget, keepTail: 8, maxChars: 400 });
    assert.ok(out.tokens <= budget, `ctx ${ctx}：压后 ${out.tokens} 仍超预算 ${budget}`);
    assert.equal(out.changed, true, `ctx ${ctx} 下标示未变更`);
  }
});

test("squeezeMessages：不必压缩时保持原样", () => {
  const messages = [{ role: "system", content: "简短" }, { role: "user", content: "你好" }];
  const out = squeezeMessages(messages, { budget: 100000, keepTail: 8, maxChars: 400 });
  assert.equal(out.changed, false);
  assert.equal(out.messages.length, messages.length);
});

test("squeezeMessages：预算为 0 时只剥图，不做骨架压缩", () => {
  const messages = pollutedHistory(2);
  const out = squeezeMessages(messages, { budget: 0, keepTail: 8, maxChars: 400 });
  assert.ok(out.tokens > 0);
  const images = JSON.stringify(out.messages).match(/"type":"image"/g) ?? [];
  assert.ok(images.length <= 1, "预算 0 时应把多余图片剥掉");
});

test("压缩不得破坏工具调用参数（否则模型想不起自己用的提示词）", async () => {
  const { squeezeMessages } = await import("../compress.js");
  const longPrompt = "白色蕾丝边吊带裙、森林草地、暖色逆光、3:4 竖构图、人物居中、柔和肤色、胶片颗粒、浅景深、午后光斑、微风拂发";
  const messages = [{ role: "system", content: "你是助手。" }];
  for (let i = 0; i < 8; i++) {
    messages.push({ role: "user", content: "画第 " + i + " 张：" + longPrompt.repeat(6) });
    messages.push({
      role: "assistant",
      content: "",
      tool_calls: [{ id: "c" + i, type: "function", function: { name: "draw_image", arguments: JSON.stringify({ prompt: longPrompt, size: "3:4" }) } }],
    });
    messages.push({ role: "tool", tool_call_id: "c" + i, content: "图片已保存到 /out/p" + i + ".png" });
  }
  messages.push({ role: "user", content: "再来一张差不多的" });

  const out = squeezeMessages(structuredClone(messages), { budget: 1200, keepTail: 4, maxChars: 120 });
  // 所有留存的工具调用，arguments 必须仍是合法 JSON 且 prompt 完整
  let checked = 0;
  for (const message of out.messages) {
    for (const call of message?.tool_calls ?? []) {
      const parsed = JSON.parse(call.function.arguments);
      assert.equal(parsed.prompt, longPrompt, "提示词被截断了");
      checked++;
    }
  }
  assert.ok(checked > 0, "压缩后应仍保留工具调用记录");
});

test("压缩必须幂等：同一段历史压两次结果完全一致（否则前缀缓存每轮失效）", async () => {
  const { squeezeMessages } = await import("../compress.js");
  const messages = [{ role: "system", content: "你是助手。" }];
  for (let i = 0; i < 12; i++) {
    messages.push({ role: "user", content: "很长的内容：" + "数据".repeat(400) });
    messages.push({ role: "assistant", content: "收到。" });
  }
  const budget = 1500;
  const first = squeezeMessages(structuredClone(messages), { budget, keepTail: 4, maxChars: 400 });
  const second = squeezeMessages(structuredClone(first.messages), { budget, keepTail: 4, maxChars: 400 });
  assert.equal(JSON.stringify(second.messages), JSON.stringify(first.messages), "第二次压缩改变了历史 → 前缀会失效");
  assert.equal(second.tokens <= first.tokens + 1, true, "token 数不应上升");
});

test("骨架级可以压得比截断级更深，且各自幂等", async () => {
  const { shrinkDeep } = await import("../compress.js");
  const text = "x".repeat(2000);
  const at400 = shrinkDeep(text, 400);
  const again400 = shrinkDeep(at400, 400);
  assert.equal(again400, at400, "同级应幂等");
  const at60 = shrinkDeep(again400, 60);
  assert.ok(at60.length < at400.length, "更深的级别应继续压缩");
  assert.equal(shrinkDeep(at60, 60), at60, "骨架级也应幂等");
});
