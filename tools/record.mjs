#!/usr/bin/env node
// Dev only: film the Edith Lite window in a hidden Chrome and save an MP4 (used for the README GIF and for checks).
//   node tools/record.mjs <out.mp4> <link printed by edith-lite> [max seconds] [--shots <dir> <everyMs>]
// Stops by itself a few seconds after the edit is done (when the waitlist card is on screen).
import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import { spawn, spawnSync } from "node:child_process";
const [out, url, maxSec = "900"] = process.argv.slice(2);
const shotsAt = process.argv.indexOf("--shots"), shotDir = shotsAt > 0 ? process.argv[shotsAt + 1] : null, shotEvery = shotsAt > 0 ? Number(process.argv[shotsAt + 2] || 3000) : 0;
const size = process.env.SIZE || "1440,900", [w, h] = size.split(",").map(Number);
const CHROME = ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge", "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"].find((p) => fs.existsSync(p));
if (!CHROME) { console.error("Needs Chrome, Chromium, Edge or Brave."); process.exit(1); }
const work = fs.mkdtempSync(path.join(os.tmpdir(), "edith-lite-rec-")), frames = path.join(work, "frames");
fs.mkdirSync(frames); if (shotDir) fs.mkdirSync(shotDir, { recursive: true });
const child = spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${path.join(work, "profile")}`, "--no-first-run", "--mute-audio", `--window-size=${size}`, "--autoplay-policy=no-user-gesture-required", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
const wsUrl = await new Promise((res) => { let b = ""; child.stderr.on("data", (d) => { b += d; const m = b.match(/DevTools listening on (ws:\/\/\S+)/); if (m) res(m[1]); }); });
const ws = new WebSocket(wsUrl); await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let id = 0, sessionId = null; const wait = new Map(), shots = [], logs = [];
const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; wait.set(i, (m) => (m.error ? rej(new Error(m.error.message)) : res(m.result))); ws.send(JSON.stringify({ id: i, method, params, ...(sessionId ? { sessionId } : {}) })); });
ws.addEventListener("message", (e) => {
  const m = JSON.parse(e.data);
  if (m.id && wait.has(m.id)) { wait.get(m.id)(m); wait.delete(m.id); return; }
  if (m.method === "Page.screencastFrame") {
    const f = path.join(frames, `f-${String(shots.length).padStart(6, "0")}.jpg`);
    fs.writeFileSync(f, Buffer.from(m.params.data, "base64")); shots.push({ f, t: m.params.metadata.timestamp });
    send("Page.screencastFrameAck", { sessionId: m.params.sessionId }).catch(() => {});
  } else if (m.method === "Runtime.exceptionThrown") logs.push("EXCEPTION " + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
  else if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") logs.push("ERROR " + m.params.args.map((a) => a.value ?? a.description).join(" "));
});
const { targetId } = await send("Target.createTarget", { url: "about:blank" });
sessionId = (await send("Target.attachToTarget", { targetId, flatten: true })).sessionId;
await send("Runtime.enable"); await send("Page.enable");
await send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false });
await send("Page.startScreencast", { format: "jpeg", quality: 80, maxWidth: w, maxHeight: h, everyNthFrame: 1 });
await send("Page.navigate", { url });
const t0 = Date.now(); let doneAt = 0, n = 0, nextShot = Date.now() + 1500;
while (Date.now() - t0 < Number(maxSec) * 1000) {
  await new Promise((r) => setTimeout(r, 500));
  if (shotDir && Date.now() >= nextShot) {
    nextShot += shotEvery;
    const s = await send("Page.captureScreenshot", { format: "jpeg", quality: 85 }).catch(() => null);
    if (s) fs.writeFileSync(path.join(shotDir, `shot-${String(n++).padStart(3, "0")}.jpg`), Buffer.from(s.data, "base64"));
  }
  const r = await send("Runtime.evaluate", { expression: "document.body.className + '|' + (document.getElementById('waitlist')?.hidden === false)", returnByValue: true }).catch(() => null);
  const v = r?.result?.value || "";
  if (!doneAt && (v.endsWith("|true") || v.includes("error"))) doneAt = Date.now();
  if (doneAt && Date.now() - doneAt > 6000) break;
}
await send("Page.stopScreencast").catch(() => {});
const end = shots.at(-1)?.t ?? 0;
const list = ["ffconcat version 1.0"]; shots.forEach((s, i) => { list.push(`file '${s.f}'`, `duration ${Math.max(0.01, (shots[i + 1]?.t ?? end + 0.2) - s.t).toFixed(4)}`); }); if (shots.length) list.push(`file '${shots.at(-1).f}'`);
fs.writeFileSync(path.join(work, "list.txt"), list.join("\n"));
const r = spawnSync("ffmpeg", ["-nostdin", "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", path.join(work, "list.txt"), "-vf", "fps=30,format=yuv420p", "-c:v", "libx264", "-preset", "medium", "-crf", "20", "-movflags", "+faststart", out]);
console.log(`${shots.length} frames over ${(end - (shots[0]?.t ?? 0)).toFixed(1)} s -> ${out}`, r.status === 0 ? "ok" : r.stderr.toString().slice(-300));
if (logs.length) console.log(logs.join("\n"));
ws.close(); child.kill("SIGKILL"); await new Promise((res) => child.on("exit", res)); await new Promise((res) => setTimeout(res, 300));
try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
process.exit(0);
