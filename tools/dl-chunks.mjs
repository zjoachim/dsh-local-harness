/**
 * 并发 chunk 池下载器。
 *
 * 为什么不用"大分片"：hf-mirror 对 GB 级的 range 请求不流式返回（实测 12 个
 * 221 MB 的分片 40 秒 0 字节）。改成 4 MiB 一个 chunk、多 worker 抢着拉，
 * 实测能到 1.3 MiB/s 且稳定。
 *
 * 续传：进度写 <file>.progress（已完成的 chunk 编号），重跑会跳过。
 *
 * 用法：node dl-chunks.mjs <repo> <file...>
 *   PARTS=12        并发数
 *   CHUNK_MB=4      每个 chunk 大小
 *   HF_HOST         下载源（默认 hf-mirror.com）
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const [repo, ...files] = process.argv.slice(2);
if (!repo || files.length === 0) {
  console.error("用法: node dl-chunks.mjs <repo> <file...>");
  process.exit(1);
}

const HOST = process.env.HF_HOST ?? "https://hf-mirror.com";
const WORKERS = Number(process.env.PARTS ?? 12);
const CHUNK = Number(process.env.CHUNK_MB ?? 4) * 1024 * 1024;
const [owner, name] = repo.split("/");
const dir = path.join(os.homedir(), ".lmstudio", "models", owner, name);
fs.mkdirSync(dir, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function remoteSize(url) {
  const res = await fetch(url, { method: "HEAD", redirect: "follow", signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error("HEAD " + res.status);
  return Number(res.headers.get("content-length") ?? 0);
}

/** 拉一个 chunk，带重试。 */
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

for (const file of files) {
  const target = path.join(dir, file);
  // 目标可能在仓库的子目录里（如 GGUF/xxx.gguf），先建好父目录
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const progressPath = target + ".progress";
  const url = `${HOST}/${repo}/resolve/main/${file}`;
  let size = 0;
  try {
    size = await remoteSize(url);
  } catch (error) {
    console.log("✗ " + file + " 取大小失败: " + (error?.message ?? error));
    continue;
  }
  if (size === 0) { console.log("✗ " + file + " 远端 0 字节"); continue }

  const total = Math.ceil(size / CHUNK);
  let done = new Set();
  try {
    const saved = JSON.parse(fs.readFileSync(progressPath, "utf8"));
    if (Array.isArray(saved.done)) done = new Set(saved.done);
  } catch { /* 首次 */ }

  // 完成与否只能看块数：文件是预分配的，大小一开始就等于最终大小。
  if (done.size >= total) {
    console.log("skip 已完成 " + file + "（" + done.size + "/" + total + " 块）");
    try { fs.unlinkSync(progressPath) } catch { /* 忽略 */ }
    continue
  }

  console.log("下载 " + file + "  " + (size / 1073741824).toFixed(2) + " GiB · " +
    total + " 个 chunk · " + WORKERS + " 并发 · 已完成 " + done.size);

  // 预分配文件，按时长写入
  // 文件不存在时要用 w 创建，r+ 只能打开已存在的
  const fd = fs.openSync(target, fs.existsSync(target) ? "r+" : "w");
  try { fs.ftruncateSync(fd, size) } catch { /* 已够大 */ }

  let cursor = 0;
  let bytes = done.size * CHUNK;
  const started = Date.now();
  let lastReport = Date.now();

  const nextIndex = () => {
    while (cursor < total && done.has(cursor)) cursor += 1;
    if (cursor >= total) return -1;
    const i = cursor;
    cursor += 1;
    return i;
  };

  const worker = async () => {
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
        console.log("  " + (Math.min(bytes, size) / 1073741824).toFixed(2) + " / " +
          (size / 1073741824).toFixed(2) + " GiB  " +
          ((bytes - done.size * 0) / 1048576 / Math.max(secs, 1)).toFixed(2) + " MiB/s");
      }
    }
  };

  await Promise.all([...Array(WORKERS).keys()].map(() => worker()));
  fs.closeSync(fd);
  const finalSize = fs.statSync(target).size;
  console.log("完成 " + file + " → " + (finalSize / 1073741824).toFixed(2) + " GiB" + (finalSize === size ? " ✓" : " ⚠ 大小不符"));
  if (done.size >= total) { try { fs.unlinkSync(progressPath) } catch { /* 忽略 */ } }
}

console.log("ALL DONE " + dir);
