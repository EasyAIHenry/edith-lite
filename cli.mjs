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
import { getAccount, createAccount, projectsFolder, retryPending, CONSENT } from "./server/account.mjs";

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

// where projects go: --out, else the folder chosen when the free account was made
const outRoot = () => (opts.out ? path.resolve(opts.out) : projectsFolder());
function newFolder(name) {
  const root = outRoot();
  const base = `${ymd()} ${String(name).replace(/[\/\\:*?"<>|]/g, " ").trim().slice(0, 60) || "My clip"}`;
  let dir = path.join(root, base), n = 2;
  while (fs.existsSync(dir)) dir = path.join(root, `${base} ${n++}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

retryPending().catch(() => {});

/** No free account yet: make one in the terminal (the window has its own sign-up screen). */
async function signUpInTerminal() {
  if (!process.stdin.isTTY) { console.error("Edith Lite needs a free account first. Run edith-lite once without --headless to make one."); process.exit(1); }
  const { createInterface } = await import("node:readline/promises");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  console.log("\n  Edith Lite is free. Make your free account first (it stays on this computer).\n  Your projects are saved in: " + outRoot() + "\n");
  const email = (await rl.question("  Your email: ")).trim();
  const handle = (await rl.question("  Instagram or TikTok @ (optional): ")).trim();
  console.log("\n  Zero Context (Singapore) uses your email only to tell you about Edith edit. Every email has an unsubscribe link.");
  const yes = /^y/i.test((await rl.question(`  ${CONSENT}? (y/n) `)).trim());
  rl.close();
  try { const a = await createAccount({ email, handle, consent: yes, folder: opts.out ? "" : outRoot() }, "cli"); console.log(`\n  Done. You're on the Edith updates list as ${a.email}.\n`); }
  catch (e) { console.error("  " + e.message); process.exit(1); }
}

if (opts.headless) {
  if (!files.length) { console.error("Give it a clip: edith-lite --headless my-clip.mp4"); process.exit(1); }
  if (!getAccount()) await signUpInTerminal();
  const name = path.parse(files[0]).name, job = new Job({ files, dir: newFolder(name), name, pacing: opts.pace, colour: opts.colour, mode: opts.mode });
  job.on("event", (e) => {
    if (e.type === "step" && e.status !== "active") console.log(`${e.status === "done" ? "✓" : "✗"} ${e.label}${e.detail ? ` — ${e.detail}` : ""}`);
    else if (e.type === "check") console.log(`   ${e.ok ? "✓" : "!"} ${e.label}: ${e.detail}`);
    else if (e.type === "error") console.error("Stopped: " + e.message);
    else if (e.type === "done") console.log(`\n${clock(e.raw)} → ${clock(e.edit)} (${clock(e.saved)} cut) in ${e.seconds} s\n${e.file}\n\nWant captions, colour, music and 9:16 too? The full Edith edit is free: https://github.com/EasyAIHenry/edith-edit`);
  });
  process.on("SIGINT", () => { job.stop(); process.exit(130); });
  await job.run();
  process.exit(job.result ? 0 : 1);
} else {
  const { serve } = await import("./server/index.mjs");
  await serve({ files, opts, newFolder, outRoot });
}
