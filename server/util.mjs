import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/**
 * Run a program with an argument LIST (never a shell string, so a file name can never be read as a command).
 * Resolves with { code, stdout, stderr }. Rejects when the exit code is not 0, unless opts.allowFail.
 */
export function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], cwd: opts.cwd, env: opts.env ?? process.env });
    const out = [], err = [];
    let errTail = "";
    child.stdout.on("data", (d) => { if (opts.onStdout) opts.onStdout(d); if (opts.collect !== false) out.push(d); });
    child.stderr.on("data", (d) => { if (opts.onStderr) opts.onStderr(d); errTail = (errTail + d.toString()).slice(-4000); if (opts.collectErr) err.push(d); });
    if (opts.onSpawn) opts.onSpawn(child);
    child.on("error", (e) => reject(new Error(`${cmd} could not start: ${e.message}`)));
    child.on("close", (code) => {
      const res = { code, stdout: Buffer.concat(out), stderr: opts.collectErr ? Buffer.concat(err).toString() : errTail };
      if (code === 0 || opts.allowFail) resolve(res);
      else reject(new Error(`${path.basename(cmd)} failed (${code}): ${errTail.trim().split("\n").slice(-4).join(" | ")}`));
    });
  });
}

/** Feed lines of a stream to a callback as they arrive. */
export function lineReader(onLine) {
  let buf = "";
  return (d) => {
    buf += d.toString();
    let i;
    while ((i = buf.search(/[\r\n]/)) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (line.trim()) onLine(line); }
  };
}

export const WIN = process.platform === "win32";
export function which(name, extra = []) {
  const dirs = [...extra, ...(process.env.PATH || "").split(WIN ? ";" : ":"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"];
  const names = WIN && !name.endsWith(".exe") ? [name + ".exe", name] : [name];
  for (const d of dirs) for (const n of names) { if (!d) continue; const p = path.join(d, n); try { fs.accessSync(p, WIN ? fs.constants.F_OK : fs.constants.X_OK); return p; } catch {} }
  return null;
}

export const exists = (p) => { try { fs.accessSync(p); return true; } catch { return false; } };
export const readJson = (p, fallback = null) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return fallback; } };
export function writeJson(p, data) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 1));
  fs.renameSync(tmp, p);                                   // a crash mid-save never leaves half a file
}

/** Write text the same careful way: a new file swapped into place. A shortcut sitting where the file goes is replaced, never followed. */
export function writeText(p, text) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, text, { flag: "w" });
  fs.renameSync(tmp, p);
}

/** A file name that is safe on every drive: no slashes, no control characters, no leading dots. */
export function safeName(name, fallback = "untitled") {
  const s = String(name ?? "").normalize("NFC").replace(/[\/\\:*?"<>|\u0000-\u001f]/g, " ").replace(/\s+/g, " ").replace(/^\.+/, "").trim().slice(0, 120);
  return s || fallback;
}

/** True only when `child` is inside `root` (blocks ../ tricks). */
export function inside(root, child) {
  const r = path.resolve(root) + path.sep, c = path.resolve(child);
  return c === path.resolve(root) || c.startsWith(r);
}

export function wavHeader(samples, sr = 16000) {
  const h = Buffer.alloc(44), bytes = samples * 2;
  h.write("RIFF", 0); h.writeUInt32LE(36 + bytes, 4); h.write("WAVE", 8); h.write("fmt ", 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(sr, 24);
  h.writeUInt32LE(sr * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(bytes, 40);
  return h;
}
export function writeWav(file, pcm, sr = 16000) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.concat([wavHeader(pcm.length, sr), Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength)]));
}

export const ymd = (d = new Date()) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
