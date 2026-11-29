// Edith Lite window. Every animation here is driven by a real event from the engine (server/engine.mjs):
// the clip landing, the voice being heard, each gap and retake found, the gaps closing, the export, each check.
(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const CFG = window.EDITH_CONFIG || {};
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const ease = (q) => (q < 0.5 ? 4 * q * q * q : 1 - Math.pow(-2 * q + 2, 3) / 2);
  const clock = (t) => { t = Math.max(0, t || 0); const m = Math.floor(t / 60), s = Math.floor(t - m * 60); return `${m}:${String(s).padStart(2, "0")}`; };
  const tween = (ms, fn) => new Promise((done) => { const t0 = performance.now(); const f = (now) => { const q = clamp((now - t0) / ms, 0, 1); fn(ease(q), q); q < 1 ? requestAnimationFrame(f) : done(); }; requestAnimationFrame(f); });

  // ---------------------------------------------------------------- cursors
  const sw = new EdithSwarm($("swarm"));
  const AG = {
    watch: sw.agent("watch take", "#22d3ee"), air: sw.agent("dead air", "#34d399"), pause: sw.agent("pauses", "#2dd4bf"),
    bad: sw.agent("bad takes", "#a78bfa"), asm: sw.agent("assemble", "#60a5fa"), asm2: sw.agent("assemble 2", "#818cf8"),
    exp: sw.agent("export", "#fb923c"), verify: sw.agent("verify", "#c6f432"),
  };
  // the face in the preview: an ellipse no cursor or label may enter (paths curve round it)
  sw.avoid = () => {
    const f = $("frame"); if (!f || f.offsetParent === null) return [];
    const r = f.getBoundingClientRect(); if (r.width < 20) return [];
    const wide = r.width > r.height;
    return [wide ? { cx: r.left + r.width * 0.5, cy: r.top + r.height * 0.4, rx: r.width * 0.17, ry: r.height * 0.34 }
                 : { cx: r.left + r.width * 0.5, cy: r.top + r.height * 0.31, rx: r.width * 0.31, ry: r.height * 0.2 }];
  };

  // ---------------------------------------------------------------- state
  const S = {
    phase: "drop", job: null, total: 0, clips: [], peaks: null, perSec: 25, reveal: 0, wave: 0, scanT: null, playT: null,
    lines: [], atoms: [], marks: [], segments: null, removed: [], k: 0, editDur: 0, renderP: null, shownEdit: null, result: null, view: "after",
  };
  const body = document.body;
  const setPhase = (p) => { S.phase = p; body.className = `is-${p}`; };

  // ---------------------------------------------------------------- steps bar
  const STEP_LABELS = { load: "Clip loaded", listen: "Every word heard", deadair: "Dead air cut", retakes: "Retakes cut", export: "Exported", checks: "Checked" };
  $("steps").innerHTML = Object.entries(STEP_LABELS).map(([id, l]) => `<li data-id="${id}"><i></i>${l}</li>`).join("");
  const stepEl = (id) => $("steps").querySelector(`[data-id="${id}"]`);

  // ---------------------------------------------------------------- timeline (one canvas, drawn every frame)
  const tl = $("tl"), tc = tl.getContext("2d");
  const G = { head: 100, top: 30, v1: [40, 34], a1: [86, 70], right: 18 };
  function sizeTl() { const r = tl.getBoundingClientRect(), d = Math.min(2, devicePixelRatio || 1); tl.width = r.width * d; tl.height = r.height * d; G.dpr = d; G.W = r.width; G.H = r.height; }
  addEventListener("resize", sizeTl); sizeTl();
  const removedBefore = (t) => { let n = 0; for (const [a, b] of S.removed) { if (t >= b) n += b - a; else if (t > a) n += t - a; } return n; };
  const removedTotal = () => S.removed.reduce((n, [a, b]) => n + (b - a), 0);
  /** raw seconds -> x on screen (page coordinates of the timeline canvas), with the gaps closed by fraction k */
  const span = () => Math.max(1, S.total - removedTotal() * S.k);
  const xLocal = (t) => G.head + ((t - removedBefore(t) * S.k) / span()) * (G.W - G.head - G.right);
  const tlRect = () => tl.getBoundingClientRect();
  const at = (t, track = "a1", dy = 0) => { const r = tlRect(), [y, h] = G[track]; return { x: r.left + xLocal(t), y: r.top + y + h / 2 + dy }; };
  const editToRaw = (e) => { if (!S.segments) return e; let acc = 0; for (const s of S.segments) { const d = s.t1 - s.t0; if (e < acc + d) return s.t0 + (e - acc); acc += d; } return S.segments.at(-1)?.t1 ?? e; };

  function drawTl(now) {
    const c = tc, W = G.W, H = G.H; c.setTransform(G.dpr, 0, 0, G.dpr, 0, 0); c.clearRect(0, 0, W, H);
    c.font = '700 11px "Inter", -apple-system, sans-serif'; c.textBaseline = "middle";
    // ruler
    const total = S.total || 60, len = S.total ? span() : 60;
    c.fillStyle = "#14171b"; c.fillRect(0, 0, W, G.top - 4);
    const stepS = [1, 2, 5, 10, 15, 30, 60, 120, 300].find((s) => (s / len) * (W - G.head) > 70) || 600;
    c.fillStyle = "#5c626b";
    for (let s = 0; s <= len; s += stepS) { const x = G.head + (s / len) * (W - G.head - G.right); c.fillRect(x, G.top - 10, 1, 6); c.fillText(clock(s), x + 3, 10); }
    // track heads
    c.fillStyle = "#7b808a"; c.fillText("V1  Clip", 14, G.v1[0] + G.v1[1] / 2); c.fillText("A1  Voice", 14, G.a1[0] + G.a1[1] / 2);
    c.fillStyle = "#101215"; c.fillRect(G.head, G.v1[0], W - G.head - G.right, G.v1[1]); c.fillRect(G.head, G.a1[0], W - G.head - G.right, G.a1[1]);
    if (!S.total) {                                        // nothing loaded yet: an empty timeline, with a slow sweep so it is never frozen
      const x = G.head + ((now / 4000) % 1) * (W - G.head - G.right);
      const g = c.createLinearGradient(x - 120, 0, x, 0); g.addColorStop(0, "rgba(198,244,50,0)"); g.addColorStop(1, "rgba(198,244,50,.12)");
      c.fillStyle = g; c.fillRect(x - 120, G.v1[0], 120, G.a1[0] + G.a1[1] - G.v1[0]);
      c.fillStyle = "#3a4048"; c.fillText("Your clip lands here", G.head + 14, G.v1[0] + G.v1[1] / 2);
      return;
    }
    const revealT = S.reveal * total, waveT = S.wave * total;
    // V1: the clip (or the kept parts of it once gaps start closing)
    const keepRanges = S.segments && S.k > 0 ? S.segments.map((s) => [s.t0, s.t1]) : S.clips.map((cl) => [cl.offset, cl.offset + cl.duration]);
    const [vy, vh] = G.v1;
    keepRanges.forEach(([a, b], i) => {
      const x0 = xLocal(a), x1 = xLocal(Math.min(b, revealT)); if (x1 <= x0) return;
      const g = c.createLinearGradient(0, vy, 0, vy + vh); g.addColorStop(0, "#35517a"); g.addColorStop(1, "#263a57");
      c.fillStyle = g; c.beginPath(); c.roundRect(x0 + (S.k > 0 ? 0.5 : 0), vy + 2, Math.max(1, x1 - x0 - (S.k > 0 ? 1 : 0)), vh - 4, 4); c.fill();
      if (S.k > 0.98 && x1 - x0 > 3) { c.fillStyle = i % 2 ? "rgba(255,255,255,.05)" : "rgba(0,0,0,0)"; c.fillRect(x0, vy + 2, x1 - x0, vh - 4); }
    });
    if (S.renderP != null && S.segments) { const x1 = xLocal(editToRaw(S.renderP * S.editDur)); const g = c.createLinearGradient(G.head, 0, x1, 0); g.addColorStop(0, "rgba(251,146,60,.10)"); g.addColorStop(1, "rgba(251,146,60,.55)"); c.fillStyle = g; c.fillRect(G.head, vy + 2, Math.max(0, x1 - G.head), vh - 4); }
    if (!S.segments || S.k === 0) S.clips.forEach((cl) => { const x0 = xLocal(cl.offset); if (cl.offset < revealT) { c.fillStyle = "#cfe1ff"; c.fillText(cl.name, x0 + 8, vy + vh / 2); } });
    // A1: the voice
    const [ay, ah] = G.a1, mid = ay + ah / 2;
    if (S.peaks) {
      const n = S.peaks.length, pxPer = (W - G.head - G.right) / span(), step = Math.max(1, Math.floor(n / (W - G.head)));
      c.fillStyle = "#2f8a6c";
      for (let i = 0; i < n; i += step) {
        const t = i / S.perSec; if (t > waveT) break;
        if (S.k > 0 && S.removed.some(([a, b]) => t > a && t < b) && S.k > 0.97) continue;
        const v = S.peaks[i] / 100, h = Math.max(1, v * (ah - 10));
        c.fillRect(xLocal(t), mid - h / 2, Math.max(1, pxPer / S.perSec * step * 0.7), h);
      }
    }
    // marks: what was found to cut
    for (const m of S.marks) {
      if (m.shown <= 0) continue;
      const x0 = xLocal(m.t0), x1 = xLocal(m.t1), w = Math.max(1.5, x1 - x0);
      if (m.kind === "air") { c.globalAlpha = 0.55 * m.shown; c.fillStyle = "#34d399"; c.fillRect(x0, ay + 3, w, ah - 6); c.globalAlpha = 1; }
      else {
        c.globalAlpha = m.shown; c.fillStyle = "rgba(167,139,250,.32)"; c.fillRect(x0, vy, w, ah + ay - vy);
        c.setLineDash([4, 3]); c.strokeStyle = "#a78bfa"; c.lineWidth = 1.5; c.strokeRect(x0 + 0.5, vy + 0.5, w - 1, ah + ay - vy - 1); c.setLineDash([]);
        if (w > 46) { c.fillStyle = "#efe9ff"; c.fillText(m.label, x0 + 5, vy + 10); }
        c.globalAlpha = 1;
      }
    }
    // the scan line while it listens, and the playhead
    if (S.scanT != null && S.phase === "listen") { const x = xLocal(S.scanT); c.fillStyle = "#22d3ee"; c.shadowColor = "#22d3ee"; c.shadowBlur = 10; c.fillRect(x - 1, G.top - 4, 2, H - G.top); c.shadowBlur = 0; }
    if (S.playT != null) { const x = xLocal(S.playT); c.fillStyle = "#ef4444"; c.shadowColor = "#ef4444"; c.shadowBlur = 8; c.fillRect(x - 1, G.top - 6, 2, H - G.top + 2); c.beginPath(); c.moveTo(x - 6, G.top - 8); c.lineTo(x + 6, G.top - 8); c.lineTo(x, G.top - 1); c.fill(); c.shadowBlur = 0; }
    // the length, bottom right
    c.fillStyle = "#7b808a"; c.textAlign = "right"; c.fillText(S.k > 0 ? `${clock(S.total - removedTotal() * S.k)} after cuts · ${clock(S.total)} raw` : `${clock(S.total)} raw`, W - 18, H - 14); c.textAlign = "left";
  }

  // ---------------------------------------------------------------- the preview (follows the work, never frozen)
  const video = $("video"), poster = $("poster");
  let proxyUrl = null, resultUrl = null;
  function frameShape(w, h) { $("frame").classList.toggle("wide", w > h); }
  // What the preview shows is always a moment of the RAW take: the light preview copy once it is made, the original clip before that
  let src = { kind: null, i: -1 }, clipFail = false;
  const FLAT_CSS = "contrast(1.32) saturate(1.65) brightness(1.03)";     // a quick stand-in for the real colour fix, preview only
  const clipAt = (t) => { let i = 0; S.clips.forEach((c, k) => { if (t >= c.offset) i = k; }); return i; };
  function setSrc(url, at, kind, i = -1) {
    src = { kind, i };
    video.classList.remove("ready"); video.src = url;
    video.addEventListener("loadedmetadata", () => { try { video.currentTime = Math.max(0, at); } catch {} video.classList.add("ready"); video.play().catch(() => {}); }, { once: true });
  }
  video.addEventListener("error", () => { if (src.kind === "clip") { clipFail = true; src = { kind: null, i: -1 }; video.classList.remove("ready"); } });
  /** the raw-take second the preview is on now (null if it is not showing the raw take) */
  function rawNow() { if (src.kind === "proxy") return video.currentTime; if (src.kind === "clip") return (S.clips[src.i]?.offset || 0) + video.currentTime; return null; }
  const inSafe = (t, list) => !list || list.some(([a, b]) => t >= a && t < b - 0.2);
  const nextSafe = (t, list) => { if (!list || inSafe(t, list)) return t; const r = list.find(([a]) => a > t) || list[0]; return r[0] + 0.05; };
  function showRaw(t) {
    t = nextSafe(t, S.demoSafe?.raw);
    if (proxyUrl) {
      if (src.kind !== "proxy") setSrc(proxyUrl, t, "proxy");
      else if (Math.abs(video.currentTime - t) > 0.6) video.currentTime = clamp(t, 0, (video.duration || 1e9) - 0.1);
      video.style.filter = "";
    } else if (S.clips.length && !clipFail) {
      const i = clipAt(t), local = t - S.clips[i].offset;
      if (src.kind !== "clip" || src.i !== i) setSrc(`/api/job/${S.job}/file/clip/${i}`, local, "clip", i);
      else if (Math.abs(video.currentTime - local) > 0.6) video.currentTime = Math.max(0, local);
      video.style.filter = S.clips[i].flat ? FLAT_CSS : "";
    } else return;
    if (video.paused) video.play().catch(() => {});
  }
  const seekPreview = showRaw;

  function loop(now) {
    // the playhead follows whatever the preview shows
    if (S.phase === "done" && resultUrl && video.src.indexOf("result") >= 0 && S.segments) S.playT = editToRaw(video.currentTime);
    else if (S.phase === "export" && S.segments && rawNow() != null && video.readyState >= 2) {
      // the preview plays the edit itself: at the end of each kept part it jumps to the next, so you see the cut as it renders
      const t = rawNow(), segs = S.segments;
      const i = segs.findIndex((g) => t < g.t1 - 0.04);
      if (i < 0) showRaw(segs[0].t0 + 0.01);
      else if (t < segs[i].t0 - 0.02) showRaw(segs[i].t0 + 0.01);
      S.playT = rawNow();
    }
    else if (rawNow() != null && !video.paused && S.phase !== "export" && !(S.phase === "done" && S.view === "after")) S.playT = rawNow();
    if (S.demoSafe && !video.paused && video.readyState >= 2) {
      const r = rawNow();
      if (r != null && !inSafe(r, S.demoSafe.raw)) showRaw(r);
      else if (src.kind === "result" && !inSafe(video.currentTime, S.demoSafe.after)) video.currentTime = nextSafe(video.currentTime, S.demoSafe.after);
    }
    drawTl(now);
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);

  // ---------------------------------------------------------------- the drop screen: cursors wait around the drop box
  async function idle() {
    await sleep(500);
    if (S.phase !== "drop") return;
    const box = () => (!$("signup").hidden ? $("signup") : $("drop"));          // the sign-up card on first run, else the drop box
    const r = box().getBoundingClientRect();
    // on the sign-up card they keep to the edges, clear of the fields and the small print
    const spots = !$("signup").hidden ? [[AG.watch, 0.03, 0.06], [AG.bad, 0.86, 0.12], [AG.asm, 0.86, 0.55], [AG.verify, 0.03, 0.93]]
      : [[AG.watch, 0.12, 0.18], [AG.bad, 0.86, 0.3], [AG.asm, 0.18, 0.82], [AG.verify, 0.8, 0.86]];
    for (const [a, fx, fy] of spots) { sw.place(a, r.left + r.width * fx, r.top + r.height * fy + 80); sw.move(a, r.left + r.width * fx, r.top + r.height * fy, 900); }
    while (S.phase === "drop") {
      await sleep(2600);
      if (S.phase !== "drop") break;
      const [a, fx, fy] = spots[Math.floor(Math.random() * spots.length)], r2 = box().getBoundingClientRect();
      const j = !$("signup").hidden ? 0.05 : 0.16;
      await sw.move(a, r2.left + r2.width * (fx + (Math.random() - 0.5) * j), r2.top + r2.height * (fy + (Math.random() - 0.5) * j), 900);
    }
  }

  // ---------------------------------------------------------------- getting the clip in
  const drop = $("drop");
  ["dragenter", "dragover"].forEach((e) => drop.addEventListener(e, (ev) => { ev.preventDefault(); drop.classList.add("over"); }));
  ["dragleave", "drop"].forEach((e) => drop.addEventListener(e, (ev) => { ev.preventDefault(); drop.classList.remove("over"); }));
  addEventListener("dragover", (e) => e.preventDefault()); addEventListener("drop", (e) => e.preventDefault());
  drop.addEventListener("drop", (ev) => { const f = [...ev.dataTransfer.files].filter((x) => /video|\.(mov|mp4|m4v|mkv)$/i.test(x.type + x.name)); if (f.length) upload(f); });
  $("pick").addEventListener("change", (ev) => { const f = [...ev.target.files]; if (f.length) upload(f); });

  async function upload(files) {
    if (S.phase !== "drop") return;
    setPhase("load"); showWork();
    const totalBytes = files.reduce((n, f) => n + f.size, 0); let sent = 0, batch = null;
    AG.asm.on || sw.place(AG.asm, innerWidth / 2, innerHeight - 40);
    for (const f of files) {
      batch = await new Promise((ok, bad) => {
        const x = new XMLHttpRequest();
        x.open("POST", `/api/upload?name=${encodeURIComponent(f.name)}${batch ? `&batch=${batch}` : ""}`);
        x.upload.onprogress = (e) => { const p = (sent + e.loaded) / totalBytes; $("model").textContent = `Bringing your clip in · ${Math.round(p * 100)}%`; const r = tlRect(); sw.follow(AG.asm, r.left + G.head + p * (G.W - G.head - G.right), r.top + G.v1[0] + G.v1[1] / 2); };
        x.onload = () => { try { const j = JSON.parse(x.responseText); x.status === 200 ? ok(j.batch) : bad(new Error(j.error)); } catch (e) { bad(e); } };
        x.onerror = () => bad(new Error("The clip could not be read."));
        x.send(f);
      }).catch((e) => { fail(e.message); return null; });
      if (!batch) return;
      sent += f.size;
    }
    const r = await fetch(`/api/start?batch=${batch}`, { method: "POST" }).then((x) => x.json());
    if (r.error) return fail(r.error);
    listenTo(r.id);
  }
  function showWork() { $("drop").hidden = true; $("panel").hidden = false; sw.hide([AG.watch, AG.bad, AG.verify]); }

  // ---------------------------------------------------------------- one event at a time, in order
  let chain = Promise.resolve();
  const queue = (fn) => { chain = chain.then(fn).catch((e) => console.error(e)); return chain; };

  let seen = -1;
  function listenTo(id) {
    S.job = id;
    try { history.replaceState(null, "", `#job=${id}`); } catch {}          // a reload picks the same edit back up
    const es = new EventSource(`/api/job/${id}/events`);
    // after a dropped connection the server sends everything again: play each event once
    es.onmessage = (m) => { const e = JSON.parse(m.data); if (e.n != null) { if (e.n <= seen) return; seen = e.n; } handle(e); if (e.type === "done" || e.type === "error") es.close(); };
    es.onerror = () => { if (es.readyState === EventSource.CLOSED && S.phase !== "done") fail("Lost the connection to Edith Lite. Is its terminal window still open?"); };
  }

  function handle(e) {
    switch (e.type) {
      case "step": {
        const el = stepEl(e.id); if (el) { el.className = e.status; el.title = e.detail || ""; }
        if (e.id === "listen" && e.status === "active" && S.phase === "load") setPhase("listen");
        return;
      }
      case "scan": S.scanT = e.t; S.wave = Math.max(S.wave, 1); queue(() => {}); return void scanMove(e);
      case "preview-progress": return;
      case "preview": proxyUrl = `/api/job/${S.job}/file/preview.mp4`; if (S.phase !== "done" && S.view !== "after") { const t = rawNow(); showRaw(t ?? 0); } return;
      case "render": S.renderP = e.p; return void renderMove();
      default: queue(() => beat(e));
    }
  }

  // ---------------------------------------------------------------- the beats
  async function beat(e) {
    if (e.type === "loaded") {
      S.total = e.total; S.clips = e.clips; frameShape(e.width, e.height);
      poster.src = `/api/job/${S.job}/file/poster.jpg`; $("cRaw").textContent = clock(e.total); $("cEdit").textContent = "…";
      showRaw(Math.min(2, e.total / 3));
      $("model").textContent = `${e.clips.length} clip${e.clips.length > 1 ? "s" : ""} · ${clock(e.total)}`;
      // assemble lays the clip on the timeline
      const a = AG.asm; await sw.move(a, at(0, "v1").x, at(0, "v1").y, 380); sw.flash(a);
      await tween(900, (q) => { S.reveal = q; const p = at(q * S.total, "v1"); sw.follow(a, p.x, p.y); });
      sw.ping(a.x, a.y, a.color); $("frame").classList.add("focus"); setTimeout(() => $("frame").classList.remove("focus"), 900);
      return;
    }
    if (e.type === "levels") {
      S.peaks = e.peaks; S.perSec = e.perSec;
      const a = AG.watch; await sw.move(a, at(0).x, at(0).y, 320); sw.flash(a, 1400);
      await tween(1500, (q) => { S.wave = q; const p = at(q * S.total, "a1", Math.sin(q * 40) * 8); sw.follow(a, p.x, p.y); });
      placeholder();
      return;
    }
    if (e.type === "heard") return heardLine(e);
    if (e.type === "relisten") return;
    if (e.type === "lines") return finalLines(e);
    if (e.type === "deadair") return deadAir(e.cuts);
    if (e.type === "retakes") return retakes(e.cuts);
    if (e.type === "edit") return closeGaps(e);
    if (e.type === "check") return check(e);
    if (e.type === "done") return done(e);
    if (e.type === "error") return fail(e.message);
    if (e.type === "skipped") return note(e.kept ? `${e.name}: ${e.reason}` : `${e.name} was skipped: ${e.reason}`);
  }

  // while whisper listens it reports how far it has got; the watch cursor rides that point on the voice track
  let lastScan = 0;
  function scanMove(e) {
    if (S.phase !== "listen" || !S.peaks) return;
    const now = performance.now(); if (now - lastScan < 120) return; lastScan = now;
    const p = at(e.t, "a1", Math.sin(now / 160) * 10); sw.move(AG.watch, p.x, p.y, 240);
    seekPreview(e.t);
    const ph = $("lines").querySelector(".ph"); if (ph) ph.querySelector(".x").textContent = `Listening to every word · ${Math.round(e.p * 100)}%`;
  }
  function placeholder() { if (!$("lines").children.length) $("lines").innerHTML = `<div class="ln ph"><span class="t">…</span><span class="x">Listening to every word</span></div>`; }

  let heardCount = 0;
  async function heardLine(e) {
    $("lines").querySelector(".ph")?.remove();
    const el = document.createElement("div"); el.className = "ln"; el.innerHTML = `<span class="t">${clock(e.t0)}</span><span class="x"></span>`; el.querySelector(".x").textContent = e.text;
    $("lines").appendChild(el); el.scrollIntoView({ block: "nearest" });
    // the first lines are carried up from the voice track by the watch cursor; after that they just stream in
    if (heardCount++ < 6) { const p = at(e.t0); await sw.move(AG.watch, p.x, p.y, 200); const r = el.getBoundingClientRect(); await sw.move(AG.watch, r.left + 40, r.top + r.height / 2, 260); sw.ping(AG.watch.x, AG.watch.y, AG.watch.color); }
    else await sleep(25);
  }

  function finalLines(e) {
    S.lines = e.lines; S.atoms = e.atoms;
    const box = $("lines"); box.innerHTML = "";
    for (const l of e.lines) {
      if (!l.text) continue;
      const el = document.createElement("div"); el.className = "ln"; el.dataset.id = l.id; el.innerHTML = `<span class="t">${clock(l.t0)}</span><span class="x"></span>`; el.querySelector(".x").textContent = l.text;
      box.appendChild(el); l.el = el;
    }
    $("model").textContent = `${e.lines.length} lines heard on this computer`;
    sw.hide(AG.watch); setPhase("cut");
  }

  async function deadAir(cuts) {
    const marks = cuts.map((c) => ({ t0: c.t0, t1: c.t1, kind: "air", shown: 0 }));
    S.marks.push(...marks);
    // big takes have hundreds of gaps: one stop can mark a few neighbours at once
    const per = Math.max(1, Math.ceil(marks.length / 70)), jobs = [];
    for (let i = 0; i < marks.length; i += per) {
      const group = marks.slice(i, i + per);
      jobs.push([{ at: () => at((group[0].t0 + group[0].t1) / 2, "a1", -14), act: () => group.forEach((m) => tween(240, (q) => (m.shown = q))) }]);
    }
    await sw.run([AG.air, AG.pause], jobs, { budget: 3600, min: 60 });
    await sleep(200); sw.hide([AG.air, AG.pause]);
  }

  const KIND = { repeat: "said again later", "false start": "false start", retake: "retake" };
  async function retakes(cuts) {
    if (!cuts.length) { note("No retakes found. Every line was said once."); return; }
    const byAtom = new Map(); S.lines.forEach((l) => l.atoms.forEach((a) => byAtom.set(a, l)));
    const jobs = cuts.map((c) => {
      const lines = [...new Set(c.atoms.map((a) => byAtom.get(a)).filter((l) => l && l.el))];
      const m = { t0: c.t0, t1: c.t1, kind: "take", label: KIND[c.kind] || c.kind, shown: 0 };
      S.marks.push(m);
      const stops = [];
      if (lines.length) stops.push({ at: () => { const el = lines[0].el; el.scrollIntoView({ block: "center" }); const r = el.getBoundingClientRect(); return { x: r.left + Math.min(r.width - 60, 160), y: r.top + r.height / 2 }; },
        act: () => { for (const l of lines) { const cutAll = l.atoms.every((a) => c.atoms.includes(a)); l.el.classList.add(cutAll ? "cut" : "part", "focus"); if (!l.el.querySelector(".tag")) l.el.insertAdjacentHTML("beforeend", `<span class="tag">${cutAll ? m.label : "part cut"}</span>`); setTimeout(() => l.el.classList.remove("focus"), 700); } sw.flash(AG.bad); } });
      stops.push({ at: () => at((c.t0 + c.t1) / 2, "v1"), act: () => tween(300, (q) => (m.shown = q)) });
      return stops;
    });
    await sw.run([AG.bad], jobs, { budget: Math.min(9000, 900 * jobs.length), min: 380, max: 1100 });
    await sleep(250); sw.hide(AG.bad);
  }

  async function closeGaps(e) {
    S.segments = e.segments; S.editDur = e.duration;
    // what is removed = everything between kept segments
    S.removed = []; let cur = 0; for (const s of e.segments) { if (s.t0 > cur) S.removed.push([cur, s.t0]); cur = s.t1; } if (S.total > cur) S.removed.push([cur, S.total]);
    const big = [...S.removed].sort((x, y) => (y[1] - y[0]) - (x[1] - x[0])).slice(0, 2);
    await Promise.all([sw.move(AG.asm, at(big[0]?.[0] ?? 0, "v1").x, at(0, "v1").y, 400), sw.move(AG.asm2, at(big[1]?.[0] ?? S.total / 2, "v1").x, at(0, "v1").y, 400)]);
    sw.flash(AG.asm, 2000); sw.flash(AG.asm2, 2000);
    await tween(2000, (q) => {
      S.k = q;
      big.forEach(([a], i) => { const p = at(a, "v1", Math.sin(q * 9 + i) * 6); sw.follow(i ? AG.asm2 : AG.asm, p.x, p.y); });
      $("cEdit").textContent = clock(S.total - (S.total - e.duration) * q);
    });
    for (const m of S.marks) m.shown = 0;
    $("cEdit").textContent = clock(e.duration); sw.hide([AG.asm, AG.asm2]);
    setPhase("export");
    showRaw(editToRaw(0) + 0.01);
  }

  let lastRender = 0;
  function renderMove() {
    if (S.phase !== "export" || !S.segments) return;
    const now = performance.now(); if (now - lastRender < 140) return; lastRender = now;
    const t = editToRaw(S.renderP * S.editDur), p = at(t, "v1", -4);
    if (!AG.exp.on) sw.place(AG.exp, p.x, p.y);
    sw.move(AG.exp, p.x, p.y, 200);
  }

  let checksShown = false;
  async function check(c) {
    if (!checksShown) { checksShown = true; $("checks").hidden = false; sw.hide(AG.exp); }
    const el = document.createElement("div"); el.className = `ck ${c.ok ? "ok" : "bad"}`; el.innerHTML = `<i>${c.ok ? "✓" : "!"}</i><b></b><span></span>`;
    el.querySelector("b").textContent = c.label; el.querySelector("span").textContent = c.detail; $("checks").appendChild(el);
    const r = el.getBoundingClientRect(); await sw.move(AG.verify, r.left + 8, r.top + r.height / 2, 320); sw.flash(AG.verify); sw.ping(AG.verify.x, AG.verify.y, AG.verify.color);
    el.classList.add("on"); await sleep(260);
  }

  async function done(e) {
    S.result = e; await sleep(500); sw.hideAll(); setPhase("done");
    for (const id of Object.keys(STEP_LABELS)) { const el = stepEl(id); if (el && el.className !== "error") el.className = "done"; }
    resultUrl = `/api/job/${S.job}/file/result`;
    showAfter();
    $("ab").hidden = false; $("badge").textContent = "AFTER"; $("badge").classList.add("after");
    $("cEdit").textContent = clock(e.edit);
    const s = e.summary;
    $("rSaved").textContent = clock(e.saved);
    $("rStats").innerHTML = [[clock(e.raw), "raw"], [clock(e.edit), "after"], [s.deadAir + s.ums, "gaps cut"], [s.repeats + s.retakes + s.falseStarts, "retakes cut"]].map(([b, l]) => `<div><b>${b}</b><span>${l}</span></div>`).join("");
    $("rWhere").textContent = e.file;
    $("panel").hidden = true; $("result").hidden = false;
    await sleep(1400);
    if (S.account) { $("wlForm").hidden = true; $("wlDone").hidden = false; $("wlDone").querySelector("h3").textContent = `You're on the Edith waitlist as ${S.account.email}.`; }
    $("waitlist").hidden = false;
  }
  function showAfter() { video.style.filter = ""; setSrc(resultUrl, 0, "result"); S.view = "after"; }
  $("ab").addEventListener("click", (ev) => {
    const b = ev.target.closest("button"); if (!b) return;
    if (b.id === "sound") { video.muted = !video.muted; b.textContent = video.muted ? "🔇" : "🔊"; return; }
    $("ab").querySelectorAll("[data-v]").forEach((x) => x.classList.toggle("on", x === b));
    if (b.dataset.v === "before") { S.view = "before"; src = { kind: null, i: -1 }; showRaw(0); $("badge").textContent = "RAW"; $("badge").classList.remove("after"); }
    else if (b.dataset.v === "after") { showAfter(); $("badge").textContent = "AFTER"; $("badge").classList.add("after"); }
  });
  $("reveal").addEventListener("click", () => fetch(`/api/job/${S.job}/reveal`, { method: "POST" }));
  $("again").addEventListener("click", () => { location.hash = "new"; location.reload(); });

  // ---------------------------------------------------------------- the waitlist
  const W = CFG.waitlist || {};
  $("igLink").href = CFG.instagram || "https://www.instagram.com/henrychua/";
  $("wlForm").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const email = $("wlEmail").value.trim(), handle = $("wlHandle").value.trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return $("wlEmail").focus();
    if (!$("wlConsent").checked) return $("wlConsent").focus();
    $("wlBtn").disabled = true; $("wlBtn").textContent = "Adding you…";
    try { await joinWaitlist({ email, handle, source: "edith-lite" }); }
    catch { window.open(waitlistPage("edith-lite"), "_blank", "noopener"); }
    $("wlForm").hidden = true; $("wlDone").hidden = false;
    try { localStorage.setItem("edith-joined", "1"); } catch {}
  });
  function waitlistPage(source) { const u = new URL(W.page || "https://easyaihenry.github.io/edith-lite/"); u.searchParams.set("source", source); return u.toString(); }
  async function joinWaitlist(d) {
    if (W.provider === "google-form" && W.action && W.fields) {
      const f = new URLSearchParams(); f.set(W.fields.email, d.email); if (W.fields.consent) f.set(W.fields.consent, W.consentValue); if (W.fields.handle) f.set(W.fields.handle, d.handle); if (W.fields.source) f.set(W.fields.source, d.source);
      await fetch(W.action, { method: "POST", mode: "no-cors", body: f });
      return;
    }
    throw new Error("open the page instead");
  }
  try { if (localStorage.getItem("edith-joined") === "1") { $("wlForm").hidden = true; $("wlDone").hidden = false; } } catch {}

  // ---------------------------------------------------------------- messages
  function fail(msg) { const b = $("error"); b.textContent = msg; b.hidden = false; sw.hideAll(); }
  function note(msg) { const el = document.createElement("div"); el.className = "ln"; el.innerHTML = `<span class="t">✓</span><span class="x"></span>`; el.querySelector(".x").textContent = msg; $("lines").appendChild(el); }

  // ---------------------------------------------------------------- start
  // ---------------------------------------------------------------- the free account (first run)
  function showSignup(folder) {
    $("drop").hidden = true; $("signup").hidden = false; $("suFolder").textContent = folder; S.suFolder = folder;
    setTimeout(() => $("suEmail").focus(), 50);
  }
  $("suPick").addEventListener("click", async () => {
    const r = await fetch("/api/pick-folder", { method: "POST" }).then((x) => x.json()).catch(() => ({}));
    if (r.folder) { S.suFolder = r.folder; $("suFolder").textContent = r.folder; }
  });
  $("suForm").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const email = $("suEmail").value.trim(), err = $("suErr");
    if (!$("suConsent").checked) { err.textContent = "Tick the box to create your free account."; err.hidden = false; return; }
    $("suBtn").disabled = true; $("suBtn").textContent = "Creating your account…"; err.hidden = true;
    const r = await fetch("/api/account", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, handle: $("suHandle").value.trim(), folder: S.suFolder, consent: true }) }).then((x) => x.json()).catch(() => ({ error: "Couldn't reach Edith Lite. Is its terminal window still open?" }));
    $("suBtn").disabled = false; $("suBtn").textContent = "Create my free account";
    if (r.error) { err.textContent = r.error; err.hidden = false; return; }
    S.account = r; $("savedIn").textContent = `Saved in ${r.folder}`;
    $("signup").hidden = true; $("drop").hidden = false;
    if (S.preset) { setPhase("load"); showWork(); const s = await fetch("/api/start-preset", { method: "POST" }).then((x) => x.json()); if (s.error) return fail(s.error); listenTo(s.id); }
  });

  setPhase("drop"); idle();
  fetch("/api/hello").then((r) => r.json()).then(async (h) => {
    S.demoSafe = h.demoSafe || null; S.account = h.account; S.preset = h.preset;
    $("savedIn").textContent = `Saved in ${h.out}`;
    if (!h.account) return showSignup(h.out);
    $("drop").hidden = false;
    const resume = /^#job=([0-9a-f]{12})$/.exec(location.hash);
    if (resume) { setPhase("load"); showWork(); return listenTo(resume[1]); }
    if (!h.preset || location.hash === "#new") return;
    setPhase("load"); showWork();
    const r = await fetch("/api/start-preset", { method: "POST" }).then((x) => x.json());
    if (r.error) return fail(r.error);
    listenTo(r.id);
  });
})();
