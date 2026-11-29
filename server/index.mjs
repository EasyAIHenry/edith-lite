// The local server: shows the window, takes the clip, streams what the Job is doing. Only this computer can reach it,
// and only a page opened with this run's secret key can use it (another website open in the browser cannot).
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Job } from "./engine.mjs";
import { safeName, inside, WIN, run } from "./util.mjs";
import { getAccount, createAccount, setFolder, projectsFolder } from "./account.mjs";

const APP = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "app");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".mp4": "video/mp4", ".mov": "video/quicktime", ".m4v": "video/mp4", ".webm": "video/webm", ".json": "application/json", ".woff2": "font/woff2" };
const VIDEO = /\.(mp4|mov|m4v|mkv|webm|avi|mts)$/i;

export async function serve({ files, opts, newFolder, outRoot }) {
  const key = crypto.randomBytes(18).toString("base64url");
  const jobs = new Map();
  const preset = files.length ? files : null;              // clips named on the command line: the only paths the window may ask for

  const start = (job) => { jobs.set(job.id, job); job.run().then(() => { if (job.uploaded) for (const f of job.files) fs.rmSync(f, { force: true }); }); return job; };
  const makeJob = (list, name, uploaded = false, dir = null) => {
    const j = new Job({ files: list, dir: dir || newFolder(name), name, pacing: opts.pace, colour: opts.colour, mode: opts.mode });
    j.id = crypto.randomBytes(6).toString("hex"); j.uploaded = uploaded; return j;
  };
  const pending = new Map();                                // upload folders waiting for "start"
  let presetJob = null, COOKIE = "edith";                   // the cookie is named per port, so another local app can't read or plant it
  const oops = (e) => { console.error("Edith Lite:", e?.message || e); return "Something went wrong there. The details are in the terminal window."; };

  const server = http.createServer((req, res) => handle(req, res).catch((e) => { oops(e); try { if (!res.headersSent) res.writeHead(400); res.end(); } catch {} }));
  server.requestTimeout = 0;                                 // a big clip can take longer than Node's 5-minute default to copy in
  process.on("unhandledRejection", (e) => oops(e));

  async function handle(req, res) {
    let url; try { url = new URL(req.url, "http://x"); } catch { res.writeHead(400); return res.end(); }
    const send = (code, body, type = "application/json") => { res.writeHead(code, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff" }); res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body)); };
    // a page from another site that points at 127.0.0.1 (DNS rebinding) carries its own host name: refuse it
    const host = String(req.headers.host || "");
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) return send(403, { error: "Not allowed" });
    const cookieKey = [...String(req.headers.cookie || "").matchAll(/(?:^|;\s*)([\w-]+)=([\w-]+)/g)].some(([, n, v]) => n === COOKIE && v === key) ? key : null;

    // the window itself
    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
      if (url.searchParams.get("k") === key) { res.writeHead(302, { "set-cookie": `${COOKIE}=${key}; Path=/; HttpOnly; SameSite=Strict`, location: "/" }); return res.end(); }
      if (cookieKey !== key) return send(403, "Open Edith Lite from the link in your terminal.", "text/plain");
    }
    if (req.method === "GET" && !url.pathname.startsWith("/api/")) {
      const p = path.join(APP, path.normalize(url.pathname === "/" ? "index.html" : url.pathname).replace(/^([/\\])+/, ""));
      if (!inside(APP, p) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) return send(404, "Not found", "text/plain");
      return send(200, fs.readFileSync(p), TYPES[path.extname(p)] || "application/octet-stream");
    }
    // everything under /api needs the key
    if (cookieKey !== key) return send(403, { error: "Not allowed" });
    if (req.method !== "GET") {                              // only this window may start or change anything
      if (req.headers.origin && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.origin)) return send(403, { error: "Not allowed" });
      const site = req.headers["sec-fetch-site"]; if (site && !["same-origin", "none"].includes(site)) return send(403, { error: "Not allowed" });
    }

    try {
      if (req.method === "GET" && url.pathname === "/api/hello") { // dev only (README recordings): moments of the raw take the preview may show, e.g. to skip a gesture. Not for users.
        let demoSafe = null; try { if (process.env.EDITH_DEMO_SAFE) demoSafe = JSON.parse(fs.readFileSync(process.env.EDITH_DEMO_SAFE, "utf8")); } catch {}
        const a = getAccount();
        return send(200, { preset: preset ? preset.map((f) => path.basename(f)) : null, out: outRoot(), platform: process.platform, demoSafe,
          account: a ? { email: a.email, handle: a.handle, folder: a.folder, joined: a.joined } : null });
      }
      if (req.method === "POST" && url.pathname === "/api/account") {
        const body = await readBody(req, 4096);
        const a = await createAccount({ email: body.email, handle: body.handle, folder: body.folder, consent: body.consent === true }, "edith-lite").catch((e) => ({ error: e.message }));
        if (a.error) return send(400, { error: a.error });
        return send(200, { email: a.email, folder: a.folder, joined: a.joined });
      }
      if (req.method === "POST" && url.pathname === "/api/pick-folder") {
        const folder = await pickFolder(getAccount()?.folder || projectsFolder());
        if (!folder) return send(200, { folder: null });
        if (getAccount()) setFolder(folder);
        return send(200, { folder });
      }
      // every edit needs the free account first
      if (req.method === "POST" && ["/api/start-preset", "/api/upload", "/api/start"].includes(url.pathname) && !getAccount()) return send(403, { error: "Create your free account first." });
      if (req.method === "POST" && url.pathname === "/api/start-preset") {
        if (!preset) return send(400, { error: "No clip was given on the command line." });
        if (!presetJob) presetJob = start(makeJob(preset, path.parse(preset[0]).name));   // a reload shows the same edit, it never starts a second one
        return send(200, { id: presetJob.id });
      }
      if (req.method === "POST" && url.pathname === "/api/upload") {
        // one clip per request, streamed to disk. ?batch= groups several clips into one edit.
        const raw = String(url.searchParams.get("name") || "clip.mp4"), ext = path.extname(raw).toLowerCase().slice(0, 6);
        const name = safeName(path.basename(raw, path.extname(raw)), "clip").slice(0, 80) + ext;
        if (!VIDEO.test(name)) return send(400, { error: "That does not look like a video file." });
        let batch = url.searchParams.get("batch");
        if (!batch || !pending.has(batch)) { batch = crypto.randomBytes(6).toString("hex"); const dir = newFolder(path.parse(name).name); pending.set(batch, { dir, files: [], name: path.parse(name).name }); }
        const b = pending.get(batch), into = path.join(b.dir, "work", "clips");
        fs.mkdirSync(into, { recursive: true });
        const file = path.join(into, `${b.files.length + 1} ${name}`);   // two clips with the same name never overwrite each other
        await new Promise((ok, bad) => { const w = fs.createWriteStream(file); req.pipe(w); w.on("finish", ok); w.on("error", bad); req.on("error", bad); });
        b.files.push(file);
        return send(200, { batch });
      }
      if (req.method === "POST" && url.pathname === "/api/start") {
        const b = pending.get(url.searchParams.get("batch"));
        if (!b) return send(400, { error: "Nothing was uploaded." });
        pending.delete(url.searchParams.get("batch"));
        const j = start(makeJob(b.files, b.name, true, b.dir));
        return send(200, { id: j.id });
      }
      const m = url.pathname.match(/^\/api\/job\/([0-9a-f]{12})\/(events|file|reveal)(?:\/(.+))?$/);
      const job = m && jobs.get(m[1]);
      if (!job) return send(404, { error: "No such edit" });
      if (m[2] === "events") {
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
        const out = (e) => res.write(`data: ${JSON.stringify(e)}\n\n`);
        for (const e of job.log) out(e);
        job.on("event", out);
        const ping = setInterval(() => res.write(": ping\n\n"), 15000);
        req.on("close", () => { job.off("event", out); clearInterval(ping); });
        return;
      }
      if (m[2] === "file") {
        const ci = /^clip\/(\d+)$/.exec(m[3] || "");
        const f = m[3] === "result" ? job.result?.file : ci ? job.sources?.[Number(ci[1])]?.path : ["poster.jpg", "preview.mp4"].includes(m[3]) ? job.w(m[3]) : null;
        if (!f || !fs.existsSync(f)) return send(404, { error: "Not ready" });
        return stream(req, res, f);
      }
      if (m[2] === "reveal" && req.method === "POST" && job.result) {
        const f = job.result.file;
        const [cmd, args] = process.platform === "darwin" ? ["open", ["-R", f]] : WIN ? ["explorer.exe", [`/select,${f}`]] : ["xdg-open", [path.dirname(f)]];
        spawn(cmd, args, { stdio: "ignore", detached: true }).unref();
        return send(200, { ok: true });
      }
      return send(404, { error: "Not found" });
    } catch (e) { return send(500, { error: oops(e) }); }
  }

  let port = opts.port;
  await new Promise((resolve, reject) => {
    const tryListen = () => { server.once("error", (e) => { if (e.code === "EADDRINUSE" && port < opts.port + 20) { port++; tryListen(); } else reject(e); }); server.listen(port, "127.0.0.1", resolve); };
    tryListen();
  });
  COOKIE = `edith_${port}`;
  const link = `http://127.0.0.1:${port}/?k=${key}`;
  console.log(`\n  Edith Lite is running on this computer only.\n  Open: ${link}\n  Your edits are saved in: ${outRoot()}\n  Press Ctrl+C to stop.\n`);
  if (opts.open) {
    const [cmd, args] = process.platform === "darwin" ? ["open", [link]] : WIN ? ["cmd", ["/c", "start", "", link]] : ["xdg-open", [link]];
    spawn(cmd, args, { stdio: "ignore", detached: true }).unref();
  }
  const quit = () => { for (const j of jobs.values()) j.stop(); process.exit(0); };
  process.on("SIGINT", quit); process.on("SIGTERM", quit);
}

/** A small JSON request body (refuses anything bigger than `max` bytes). */
function readBody(req, max) {
  return new Promise((ok) => { let n = 0; const parts = []; req.on("data", (d) => { n += d.length; if (n <= max) parts.push(d); }); req.on("end", () => { try { ok(n <= max ? JSON.parse(Buffer.concat(parts).toString() || "{}") : {}); } catch { ok({}); } }); req.on("error", () => ok({})); });
}

/** The computer's own "choose a folder" window. Returns the chosen path, or null if cancelled. */
async function pickFolder(start) {
  if (!fs.existsSync(start)) start = process.env.HOME || process.env.USERPROFILE || "/";
  try {
    if (process.platform === "darwin") {
      const script = `POSIX path of (choose folder with prompt "Where should Edith Lite save your projects?" default location (POSIX file ${JSON.stringify(start)}))`;
      const { stdout } = await run("osascript", ["-e", script], { allowFail: true });
      const p = stdout.toString().trim(); return p ? p.replace(/\/$/, "") : null;
    }
    if (WIN) {
      const ps = "Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description = 'Where should Edith Lite save your projects?'; if ($d.ShowDialog() -eq 'OK') { $d.SelectedPath }";
      const { stdout } = await run("powershell", ["-NoProfile", "-Command", ps], { allowFail: true });
      return stdout.toString().trim() || null;
    }
  } catch {}
  return null;
}

/** Send a file with Range support, so the video player can seek. */
function stream(req, res, file) {
  const size = fs.statSync(file).size, type = TYPES[path.extname(file).toLowerCase()] || "application/octet-stream";
  const r = /bytes=(\d*)-(\d*)/.exec(req.headers.range || "");
  if (r) {
    const a = r[1] ? Number(r[1]) : Math.max(0, size - Number(r[2])), b = r[1] && r[2] ? Math.min(size - 1, Number(r[2])) : size - 1;
    if (a > b || a >= size) { res.writeHead(416, { "content-range": `bytes */${size}` }); return res.end(); }
    res.writeHead(206, { "content-type": type, "content-length": b - a + 1, "content-range": `bytes ${a}-${b}/${size}`, "accept-ranges": "bytes" });
    return fs.createReadStream(file, { start: a, end: b }).pipe(res);
  }
  res.writeHead(200, { "content-type": type, "content-length": size, "accept-ranges": "bytes" });
  fs.createReadStream(file).pipe(res);
}
