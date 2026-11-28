#!/usr/bin/env node
/**
 * 一键取模型：按 models.json 里的 id 下载 GGUF（含可选 mmproj）。
 *
 * 为什么不做成"仓库自带权重"：
 *   · GitHub 单文件上限 100 MB，能用的模型至少 1 GB —— 直接提交不可行
 *   · Git LFS 让每个 clone 的人都要装 LFS，且拉取慢
 *   · 把权重放进本仓库还会牵扯模型许可的再分发问题
 * 所以仓库只带「清单 + 下载器」：权重从 Hugging Face 按各自许可下载，本仓库不再分发。
 *
 * 用法：
 *   node tools/get-model.mjs                     列出清单
 *   node tools/get-model.mjs qwen3-vl-2b         下载该模型（含 mmproj）
 *   node tools/get-model.mjs qwen3-vl-2b --dir D:\models   指定目录
 *   node tools/get-model.mjs qwen3-vl-2b --host https://hf-mirror.com   换镜像
 *
 * 特性：12 并发分块 + 断点续传（进度存 .progress）+ 大小校验。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const HOST_DEFAULT = process.env.HF_HOST ?? "https://huggingface.co";
const WORKERS = Number(process.env.PARTS ?? 12);
const CHUNK = Number(process.env.CHUNK_MB ?? 4) * 1024 * 1024;

const args = process.argv.slice(2);
const want = args.find((a) => !a.startsWith("--"));
const dirArg = args.includes("--dir") ? args[args.indexOf("--dir") + 1] : null;
const host = args.includes("--host") ? args[args.indexOf("--host") + 1] : HOST_DEFAULT;

const manifestPath = path.join(import.meta.dirname, "..", "models.json");
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));

if (want === undefined) {
  console.log("可选模型：\n");
  for (const m of manifest.models) {
    const size = m.sizeGiB ? m.sizeGiB + " GiB" : "?";
    console.log("  " + m.id.padEnd(16) + size.padStart(8) + "  " + m.name);
    if (m.hfRepo === "") console.log("       （请自行挑选：见 " + m.why.slice(0, 50) + "…）");
    else console.log("       " + m.why);
    console.log("       许可：" + m.license + " · 实测：" + m.tested + "\n");
  }
  console.log("用法：node tools/get-model.mjs " + (manifest.models[0]?.id ?? "<id>") + " [--dir <目录>] [--host <镜像>]");
  process.exit(0);
}

const entry = manifest.models.find((m) => m.id === want);
if (entry === undefined) {
  console.error("没有这个模型：" + want + "（用不带参数运行可看清单）");
  process.exit(1);
}
if (entry.hfRepo === "") {
  console.error(entry.name + " 需要你自己挑选：\n  " + entry.why);
  process.exit(1);
}

const baseDir = dirArg ?? path.join(os.homedir(), ".lmstudio", "models", ...entry.hfRepo.split("/"));
fs.mkdirSync(baseDir, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function remoteSize(url) {
  const res = await fetch(url, { method: "HEAD", redirect: "follow", signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error("HEAD " + res.status);
  return Number(res.headers.get("content-length") ?? 0);
}

async function pull(url, start, end, attempt = 1) {
  try {
    const res = await fetch(url, {
      headers: { range: `bytes=${start}-${end}` },
      redirect: "follow",
      signal: AbortSignal.timeout(180000),
    });
    if (!res.ok && res.status !== 206) throw new Error("HTTP " + res.status);
    const chunks = [];
    for await (const c of res.body) chunks.push(c);
    return Buffer.concat(chunks);
  } catch (error) {
    if (attempt >= 4) throw error;
    await sleep(1000 * attempt);
    return pull(url, start, end, attempt + 1);
  }
}

async function download(file) {
  const target = path.join(baseDir, path.basename(file));
  const progressPath = target + ".progress";
  const url = `${host}/${entry.hfRepo}/resolve/main/${file}`;
  let size = 0;
  try {
    size = await remoteSize(url);
  } catch (error) {
    console.log("✗ " + file + "：取不到文件信息（" + (error?.message ?? error) + "）");
    return false;
  }
  if (size === 0) { console.log("✗ " + file + "：远端大小 0"); return false }

  const total = Math.ceil(size / CHUNK);
  let done = new Set();
  try { done = new Set(JSON.parse(fs.readFileSync(progressPath, "utf8")).done ?? []) } catch { /* 首次 */ }
  if (done.size >= total) {
    console.log("skip 已完成 " + file);
    try { fs.unlinkSync(progressPath) } catch { /* 忽略 */ }
    return true;
  }

  console.log("下载 " + file + "  " + (size / 1073741824).toFixed(2) + " GiB · " + WORKERS + " 并发" +
    (done.size > 0 ? " · 续传 " + done.size + "/" + total : ""));
  const fd = fs.openSync(target, fs.existsSync(target) ? "r+" : "w");
  try { fs.ftruncateSync(fd, size) } catch { /* 已够大 */ }

  let cursor = 0;
  const started = Date.now();
  let lastReport = Date.now();
  let bytes = done.size * CHUNK;
  const nextIndex = () => {
    while (cursor < total && done.has(cursor)) cursor += 1;
    if (cursor >= total) return -1;
    const i = cursor; cursor += 1; return i;
  };
  await Promise.all([...Array(WORKERS).keys()].map(async () => {
    for (;;) {
      const i = nextIndex();
      if (i < 0) return;
      const start = i * CHUNK;
      const end = Math.min(size - 1, start + CHUNK - 1);
      const buf = await pull(url, start, end);
      fs.writeSync(fd, buf, 0, buf.length, start);
      done.add(i);
      bytes += buf.length;
      if (Date.now() - lastReport > 15000) {
        lastReport = Date.now();
        const secs = (Date.now() - started) / 1000;
        fs.writeFileSync(progressPath, JSON.stringify({ done: [...done] }));
        const gib = Math.min(bytes, size) / 1073741824;
        console.log("  " + gib.toFixed(2) + " GiB  " + (bytes / 1048576 / Math.max(secs, 1)).toFixed(1) + " MiB/s");
      }
    }
  }));
  fs.closeSync(fd);

  const finalSize = fs.statSync(target).size;
  if (done.size >= total && finalSize === size) {
    console.log("✓ " + path.basename(file) + " " + (size / 1073741824).toFixed(2) + " GiB");
    try { fs.unlinkSync(progressPath) } catch { /* 忽略 */ }
    return true;
  }
  console.log("⚠ " + path.basename(file) + " 未完成（" + done.size + "/" + total + " 块），重跑本命令会续传");
  return false;
}

console.log("模型：" + entry.name + "（" + entry.license + "）");
console.log("目标目录：" + baseDir + "\n");

const files = [entry.file];
if (entry.mmproj) files.push(entry.mmproj);
let allOk = true;
for (const f of files) {
  if (!(await download(f))) allOk = false;
}

if (allOk) {
  console.log("\n下一步：");
  console.log("  1) 打开 DSH → 左侧「本地模型」，把上面的目标目录加进「模型目录」");
  console.log("  2) 点模型行的 ›，按建议值填：");
  for (const [k, v] of Object.entries(entry.suggest ?? {})) console.log("       " + k + " = " + v);
  console.log("  3) 点「加载模型」，然后发一句话确认有回复");
} else {
  process.exitCode = 1;
}
