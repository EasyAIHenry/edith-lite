#!/usr/bin/env node
// Edith Lite. Run with no clip to open the window; with clips to edit them straight away.
//   edith-lite                      opens the app in your browser
//   edith-lite take1.mp4 take2.mov  opens the app and starts on these clips
//   edith-lite --headless clip.mp4  edits in the terminal only (no window)
// Options: --pace tight|natural   --careful (only cut retakes it is sure of)   --keep-colour (leave log footage flat)   --out <folder>   --no-open   --port <n>
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { Job, clock } from "./server/engine.mjs";
import { findWhisper } from "./server/whisper.mjs";
import { FFMPEG } from "./server/media.mjs";
import { ymd } from "./server/util.mjs";

const argv = process.argv.slice(2), opts = { pace: "tight", colour: true, open: true, headless: false, mode: "best", out: null, port: 4321 }, files = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--pace") opts.pace = argv[++i] === "natural" ? "natural" : "tight";
  else if (a === "--keep-colour" || a === "--keep-color") opts.colour = false;
  else if (a === "--headless") opts.headless = true;
  else if (a === "--careful") opts.mode = "careful";
  else if (a === "--no-open") opts.open = false;
  else if (a === "--out") opts.out = argv[++i];
  else if (a === "--port") opts.port = Number(argv[++i]) || opts.port;
  else if (a === "-h" || a === "--help") { console.log(fs.readFileSync(new URL(import.meta.url), "utf8").split("\n").slice(1, 6).map((l) => l.replace(/^\/\/ ?/, "")).join("\n")); process.exit(0); }
  else files.push(path.resolve(a));
}

const missing = [];
if (!FFMPEG) missing.push("ffmpeg");
const wh = findWhisper();
if (!wh.bin) missing.push("whisper-cli (whisper.cpp)");
else if (!wh.ok) missing.push("a speech model file (run the installer again)");
if (missing.length) { console.error(`Edith Lite needs: ${missing.join(", ")}.\nRun the one-line installer from https://github.com/EasyAIHenry/edith-lite`); process.exit(1); }
for (const f of files) if (!fs.existsSync(f)) { console.error(`Can't find ${f}`); process.exit(1); }

export const OUT_ROOT = opts.out ? path.resolve(opts.out) : path.join(os.homedir(), process.platform === "win32" ? "Videos" : "Movies", "Edith Lite");
export function newFolder(name) {
  const base = `${ymd()} ${String(name).replace(/[\/\\:*?"<>|]/g, " ").trim().slice(0, 60) || "My clip"}`;
  let dir = path.join(OUT_ROOT, base), n = 2;
  while (fs.existsSync(dir)) dir = path.join(OUT_ROOT, `${base} ${n++}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

if (opts.headless) {
  if (!files.length) { console.error("Give it a clip: edith-lite --headless my-clip.mp4"); process.exit(1); }
  const name = path.parse(files[0]).name, job = new Job({ files, dir: newFolder(name), name, pacing: opts.pace, colour: opts.colour, mode: opts.mode });
  job.on("event", (e) => {
    if (e.type === "step" && e.status !== "active") console.log(`${e.status === "done" ? "✓" : "✗"} ${e.label}${e.detail ? ` — ${e.detail}` : ""}`);
    else if (e.type === "check") console.log(`   ${e.ok ? "✓" : "!"} ${e.label}: ${e.detail}`);
    else if (e.type === "error") console.error("Stopped: " + e.message);
    else if (e.type === "done") console.log(`\n${clock(e.raw)} → ${clock(e.edit)} (${clock(e.saved)} cut) in ${e.seconds} s\n${e.file}\n\nWant captions, colour, music and 9:16 too? Join the Edith waitlist: https://easyaihenry.github.io/edith-lite/?source=cli`);
  });
  process.on("SIGINT", () => { job.stop(); process.exit(130); });
  await job.run();
  process.exit(job.result ? 0 : 1);
} else {
  const { serve } = await import("./server/index.mjs");
  await serve({ files, opts, newFolder, OUT_ROOT });
}
