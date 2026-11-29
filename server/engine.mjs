// One edit = one Job. It runs the real steps in order and reports each one as an event, so the window can show
// exactly what is being done, when it is done. Nothing is drawn that this file did not do.
import fs from "node:fs";
import path from "node:path";
import { EventEmitter } from "node:events";
import * as A from "./analysis.mjs";
import { hear } from "./listen.mjs";
import { transcribe } from "./whisper.mjs";
import { CAN_TONEMAP, probe, outputFps, outputSize, readVoice, poster, makeProxy, measureLoudness, renderCut, inspectExport, encoders, FFMPEG } from "./media.mjs";
import { findLook, lookFilter } from "./look.mjs";
import { run, writeJson, safeName } from "./util.mjs";

export const STEPS = [
  ["load", "Clip loaded"],
  ["listen", "Every word heard"],
  ["deadair", "Dead air and long pauses cut"],
  ["retakes", "Retakes cut, best take kept"],
  ["export", "Assembled and exported"],
  ["checks", "Checked before you see it"],
];
export const clock = (t) => { const m = Math.floor(t / 60), s = Math.round(t - m * 60); return `${m}:${String(s).padStart(2, "0")}`; };

export class Job extends EventEmitter {
  /** files: absolute paths of the clips, in any order. dir: a new folder for this edit. */
  constructor({ files, dir, name, pacing = "tight", colour = true, mode = "best" }) {
    super();
    this.mode = mode;
    this.files = files; this.dir = dir; this.name = safeName(name || path.parse(files[0]).name, "My clip");
    this.pacing = pacing; this.colour = colour;
    this.log = []; this.children = new Set(); this.done = false;
    this.steps = STEPS.map(([id, label]) => ({ id, label, status: "wait", detail: "" }));
    fs.mkdirSync(path.join(dir, "work"), { recursive: true });
  }
  /** Every event is kept, so a window that opens late (or reloads) can catch up from the start. */
  send(type, data = {}) { const ev = { type, at: Date.now(), n: this.log.length, ...data }; this.log.push(ev); this.emit("event", ev); }
  step(id, status, detail = "") { const st = this.steps.find((x) => x.id === id); st.status = status; st.detail = detail; this.send("step", { id, status, detail, label: st.label }); }
  track = (c) => { this.children.add(c); c.on("close", () => this.children.delete(c)); };
  stop() { for (const c of this.children) { try { c.kill("SIGKILL"); } catch {} } }
  w = (...p) => path.join(this.dir, "work", ...p);

  async run() {
    const t0 = Date.now();
    try {
      await this.load();
      const proxy = this.preview().catch(() => null);         // the moving picture for the window, made while it listens
      await this.listen();
      this.cut();
      await this.export();
      await proxy;
      this.send("done", { ...this.result, seconds: Math.round((Date.now() - t0) / 1000) });
    } catch (e) {
      const active = this.steps.find((x) => x.status === "active");
      if (active) this.step(active.id, "error", e.message);
      this.send("error", { message: e.message });
    } finally { this.done = true; this.stop(); }
  }

  // ---------------------------------------------------------------- 1. load
  async load() {
    this.step("load", "active", "Looking at your clip");
    const good = [];
    for (const file of this.files) {
      const info = await probe(file).catch((e) => ({ ok: false, reason: e.message }));
      if (!info.ok) { this.send("skipped", { name: path.basename(file), reason: info.reason }); continue; }
      const src = { path: file, name: path.basename(file), ...info };
      // HDR footage is not "flat log" even though it can measure that way before tone mapping, so it is never colour-fixed
      if (this.colour && !info.hdr) src.look = await findLook(file, info.duration, { onChild: this.track }).catch(() => null);
      if (info.hdr && !CAN_TONEMAP) this.send("skipped", { name: src.name, reason: "This is HDR video. On this computer it is exported without HDR conversion, so colours may look washed out." , kept: true });
      src.colour = lookFilter(src.look);
      good.push(src);
    }
    if (!good.length) throw new Error("None of these files has video in it.");
    if (good.reduce((n, x) => n + x.duration, 0) > 2 * 3600) throw new Error("That is more than 2 hours of footage. Try a shorter clip.");
    good.sort((a, b) => String(a.created || a.name).localeCompare(String(b.created || b.name)));   // the order they were filmed
    const fps = outputFps(good[0].fpsStd), fpsNum = fps[0] / fps[1];
    let offset = 0;
    for (const s of good) { s.frames = Math.max(1, Math.floor(s.duration * fpsNum)); s.offset = offset; offset += s.frames; }
    this.sources = good; this.fps = fps; this.fpsNum = fpsNum; this.totalFrames = offset; this.total = offset / fpsNum;
    this.size = outputSize(good[0].width, good[0].height);
    const k = 640 / Math.max(this.size.W, this.size.H), ev = (x) => Math.max(2, Math.round((x * k) / 2) * 2);
    this.previewSize = { W: ev(this.size.W), H: ev(this.size.H) };
    await poster(good[0].path, Math.min(good[0].duration / 2, 3), this.w("poster.jpg"), this.previewSize.W, good[0].colour, good[0]).catch(() => null);
    this.send("loaded", {
      clips: good.map((s) => ({ name: s.name, duration: s.duration, offset: s.offset / fpsNum, flat: !!s.colour })),
      total: this.total, width: this.size.W, height: this.size.H, fps: fpsNum, poster: "poster.jpg",
    });
    const flat = good.filter((s) => s.colour).length;
    this.step("load", "done", `${good.length} clip${good.length > 1 ? "s" : ""} · ${clock(this.total)} · ${this.size.W}x${this.size.H}${flat ? " · flat colour fixed" : ""}`);
  }

  async preview() {
    let last = 0;
    await makeProxy({ sources: this.sources, fps: this.fps, size: this.previewSize, out: this.w("preview.mp4"), onChild: this.track,
      onProgress: (p) => { if (p - last > 0.1) { last = p; this.send("preview-progress", { p }); } } });
    this.send("preview", { url: "preview.mp4" });
  }

  // ---------------------------------------------------------------- 2. listen
  async listen() {
    this.step("listen", "active", "Pulling out the voice");
    const sr = 16000, pcm = new Int16Array(Math.round(this.total * sr));
    let any = false;
    for (const s of this.sources) {
      if (!s.hasAudio) continue;
      const v = await readVoice(s.path);
      const at = Math.round((s.offset / this.fpsNum) * sr), room = Math.round((s.frames / this.fpsNum) * sr);
      pcm.set(v.subarray(0, Math.min(v.length, room, pcm.length - at)), at);
      any = true;
    }
    if (!any) throw new Error("This clip has no sound, so there is no voice to cut by.");
    this.step("listen", "active", "Listening to every word");
    const res = await hear({ pcm, sr, dir: this.w("audio"), onChild: this.track,
      on: (stage, d) => {
        if (stage === "levels") this.send("levels", { peaks: A.peaks(d.db, d.stats, 25), perSec: 25, speech: d.atoms });
        else if (stage === "progress") { this.step("listen", "active", `Listening to every word · ${Math.round(d.p * 100)}%`); this.send("scan", { t: d.t, p: d.p }); }
        else if (stage === "heard") this.send("heard", { t0: d.t0, t1: d.t1, text: d.text });
        else if (stage === "relisten") this.send("relisten", { t0: d.t0, t1: d.t1, text: d.text });
      } });
    if (res.words.length < 3) throw new Error("No one is talking in this clip. Edith Lite cuts by the voice, so it needs speech.");
    // Lite keeps only the best take: unsure repeats are cut too ("bold"), and a read restarted from the top replaces the old one
    if (this.mode !== "careful") A.markCuts(res.atoms, res.words, { bold: true });
    A.restartCuts(res.atoms, res.words);
    this.atoms = res.atoms; this.words = res.words;
    writeJson(this.w("transcript.json"), { model: res.model, atoms: res.atoms, words: res.words });
    const lines = A.buildLines(res.atoms, res.words).map((l) => ({ id: l.id, t0: l.t0, t1: l.t1, atoms: l.atoms, text: l.atoms.map((i) => res.atoms[i].text).filter(Boolean).join(" ") }));
    this.lines = lines;
    this.send("lines", { lines, atoms: res.atoms.map((a) => ({ id: a.id, t0: a.t0, t1: a.t1, text: a.text, auto: a.auto, flag: a.flag })), model: res.model });
    this.step("listen", "done", `${res.words.length} words · ${lines.length} lines`);
  }

  // ---------------------------------------------------------------- 3 + 4. what to cut (instant, shown one beat at a time)
  cut() {
    const bounds = this.sources.slice(1).map((s) => s.offset / this.fpsNum);
    this.edit = A.buildEdit(this.atoms, this.words, { fps: this.fpsNum, total: this.total, pacing: this.pacing, bounds });
    const sum = A.summarise(this.atoms, this.edit);
    const byKind = (ks) => this.edit.cuts.filter((c) => ks.includes(c.kind));
    const secs = (list) => list.reduce((n, c) => n + (c.t1 - c.t0), 0);
    const air = byKind(["dead air", "lead-in", "tail", "um", "breath"]), takes = byKind(["repeat", "false start", "retake"]);
    this.step("deadair", "active", "Finding every gap");
    this.send("deadair", { cuts: air });
    this.step("deadair", "done", `${air.length} gaps · ${secs(air).toFixed(1)} s of silence`);
    this.step("retakes", "active", "Comparing every line with the ones after it");
    const why = takes.map((c) => ({ ...c, why: c.atoms.map((i) => this.atoms[i].auto?.why).find(Boolean) || "", text: c.atoms.map((i) => this.atoms[i].text).filter(Boolean).join(" ") }));
    this.send("retakes", { cuts: why });
    this.step("retakes", "done", takes.length ? `${sum.repeats + sum.retakes} retakes · ${sum.falseStarts} false starts · ${secs(takes).toFixed(1)} s` : "no retakes found");
    this.send("edit", { segments: this.edit.segments.map((s) => ({ t0: s.f0 / this.fpsNum, t1: s.f1 / this.fpsNum })), duration: this.edit.duration, raw: this.total, summary: sum });
  }

  renderSegments() {
    const out = [];
    for (const seg of this.edit.segments) for (const s of this.sources) {
      const a = Math.max(seg.f0, s.offset), b = Math.min(seg.f1, s.offset + s.frames);
      if (b - a >= 1) out.push({ path: s.path, hasAudio: s.hasAudio, local0: a - s.offset, local1: b - s.offset, zoom: seg.zoom, colour: s.colour, hdr: s.hdr, sar: s.sar });
    }
    return out;
  }

  // ---------------------------------------------------------------- 5 + 6. render, then check it
  async export() {
    if (!this.edit.segments.length || this.edit.duration < 2) throw new Error("Almost nothing was left after the cuts, so nothing was exported. Try --careful.");
    this.step("export", "active", "Setting the voice level");
    const segments = this.renderSegments();
    if (segments.length > 1500) throw new Error("This clip has more cuts than one export can handle. Try --pace natural.");
    const loud = await measureLoudness({ segments, fps: this.fps }).catch(() => null);
    const out = path.join(this.dir, `${this.name} (Edith Lite).mp4`), part = out.replace(/\.mp4$/, ".part.mp4");
    const enc = await encoders();
    this.step("export", "active", "Joining the kept parts");
    let last = 0;
    try {
      await renderCut({ segments, fps: this.fps, size: this.size, out: part, loud, encoder: enc.x264 ? "libx264" : "h264_videotoolbox", onChild: this.track,
        onProgress: (p) => { if (p - last > 0.01) { last = p; this.send("render", { p }); this.step("export", "active", `Joining the kept parts · ${Math.round(p * 100)}%`); } } });
    } catch (e) { fs.rmSync(part, { force: true }); throw e; }
    this.step("export", "done", `${segments.length} parts joined`);
    this.step("checks", "active", "Reading the finished video back");
    const checks = await this.verify(part);
    fs.renameSync(part, out);
    for (const c of checks.list) this.send("check", c);
    this.step("checks", "done", `${checks.list.filter((c) => c.ok).length} of ${checks.list.length} passed`);
    const sum = A.summarise(this.atoms, this.edit);
    this.result = { file: out, name: path.basename(out), folder: this.dir, raw: this.total, edit: checks.info.duration, saved: this.total - checks.info.duration, summary: sum, checks: checks.list, url: "result" };
    writeJson(path.join(this.dir, "work", "result.json"), this.result);
  }

  async verify(file) {
    const info = await inspectExport(file), list = [];
    const want = this.edit.duration;
    list.push({ id: "length", label: "Right length", ok: Math.abs(info.duration - want) < 0.3, detail: `${info.duration.toFixed(1)} s (planned ${want.toFixed(1)} s)` });
    list.push({ id: "loud", label: "Voice level even, no clipping", ok: info.lufs != null && Math.abs(info.lufs + 14) <= 1.2 && (info.truePeak ?? 0) <= -0.5, detail: info.lufs != null ? `${info.lufs.toFixed(1)} LUFS · peak ${info.truePeak?.toFixed(1)} dB` : "could not measure" });
    const kept = this.atoms.filter((a) => A.isKept(a)).map((a) => [A.rawToEdit(this.edit.segments, this.fpsNum, a.t0 + 0.001), A.rawToEdit(this.edit.segments, this.fpsNum, a.t1 - 0.001)]).filter((x) => x[0] != null && x[1] != null);
    let gap = 0; for (let i = 1; i < kept.length; i++) gap = Math.max(gap, kept[i][0] - kept[i - 1][1]);
    const limit = (A.PACING[this.pacing] ?? A.PACING.tight).keepPause + 0.1;
    list.push({ id: "pauses", label: "No dead air left", ok: gap <= limit, detail: `longest pause ${gap.toFixed(2)} s` });
    const twice = A.repeatsLeft(this.atoms, this.words);
    list.push({ id: "repeats", label: "No line said twice", ok: twice.length === 0, detail: twice.length ? `${twice.length} line${twice.length > 1 ? "s" : ""} may still be said twice (first at ${A.fmt(twice[0].t0)})` : "every kept line is said once" });
    try {
      const wav = this.w("audio", "readback.wav");
      await run(FFMPEG, ["-nostdin", "-v", "error", "-y", "-i", file, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", wav]);
      const r = await transcribe({ wav, outBase: this.w("audio", "readback"), fine: false, onChild: this.track });
      const heard = A.tokensToWords(r.tokens).map((w) => A.key(w.w)).filter(Boolean);
      const plan = this.atoms.filter((a) => A.isKept(a)).flatMap((a) => a.words.map((wi) => A.key(this.words[wi].w))).filter(Boolean);
      const share = plan.length ? lcsLen(plan, heard) / plan.length : 0;
      list.push({ id: "readback", label: "No word clipped", ok: share >= 0.9, detail: `${Math.round(share * 100)}% of ${plan.length} words heard back in the finished video` });
      fs.rmSync(wav, { force: true });
    } catch (e) { list.push({ id: "readback", label: "No word clipped", ok: false, detail: "could not read it back: " + e.message }); }
    return { info, list };
  }
}

function lcsLen(a, b) {
  const n = b.length; let prev = new Uint32Array(n + 1), cur = new Uint32Array(n + 1);
  for (let i = 1; i <= a.length; i++) { for (let j = 1; j <= n; j++) cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]); [prev, cur] = [cur, prev]; }
  return prev[n];
}
