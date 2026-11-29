// The cursor swarm: labelled cursors with echo trails, drawn on one canvas above the whole window.
// It only draws. What each cursor does (and that it stands for a real result) is decided in app.js.
// Two rules from the reels: a cursor (and its name tag) never crosses the face in the preview, it curves round it;
// and the screen is never still: a cursor with nothing to do drifts a little where it is.
(function (root) {
  "use strict";
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const ARROW = [[2, 2], [2, 16], [5.8, 12.4], [8.6, 18.2], [11, 17.1], [8.4, 11.4], [13.8, 11.2]];
  const TRAIL_MS = 260, TRAIL_PX = 110, ECHOES = 4;
  const UI = '"Inter", "SF Pro Text", -apple-system, "Segoe UI", "Helvetica Neue", Arial, sans-serif';

  class EdithSwarm {
    constructor(canvas) {
      this.cv = canvas; this.ctx = canvas.getContext("2d");
      this.agents = new Map(); this.pings = []; this.avoid = () => [];
      this.calm = root.matchMedia ? root.matchMedia("(prefers-reduced-motion: reduce)").matches : false;
      this.tick = this.tick.bind(this);
      root.addEventListener("resize", () => this.resize()); this.resize();
      requestAnimationFrame(this.tick);                    // always running: idle drift keeps the screen alive
    }
    resize() {
      const dpr = Math.min(2, root.devicePixelRatio || 1), w = root.innerWidth, h = root.innerHeight;
      this.cv.width = Math.round(w * dpr); this.cv.height = Math.round(h * dpr); this.dpr = dpr; this.W = w; this.H = h;
    }
    /** One cursor per name. Asking again for the same name gives the same cursor back. */
    agent(label, color) {
      if (!this.agents.has(label)) this.agents.set(label, { label, color, x: this.W / 2, y: this.H + 40, on: false, alpha: 0, trail: [], m: null, seed: Math.random() * 1000, focus: 0, bx: null, by: null });
      return this.agents.get(label);
    }
    /** Where a cursor and its label pill would sit, as sample points (tip, arrow, pill). */
    static body(x, y, a) { const w = a.pillW || 70; return [[0, 0], [7, 12], [12, 20], [12 + w * 0.33, 20], [12 + w * 0.66, 20], [12 + w, 20], [12 + w, 12]].map(([ox, oy]) => [x + ox, y + oy]); }
    /** Push a point out of every no-go ellipse (the face), measured on the whole cursor and its label. */
    clear(x, y, a) {
      const zones = this.avoid();
      if (!zones.length) return [x, y];
      for (let it = 0; it < 5; it++) {
        let best = 0, vx = 0, vy = 0;
        for (const z of zones) for (const [px, py] of EdithSwarm.body(x, y, a)) {
          const dx = (px - z.cx) / z.rx, dy = (py - z.cy) / z.ry, d = Math.hypot(dx, dy);
          if (d >= 1) continue;
          const k = 1 / Math.max(d, 1e-3), qx = z.cx + (px - z.cx) * k, qy = z.cy + (py - z.cy) * k, need = Math.hypot(qx - px, qy - py);
          if (need > best) { best = need; vx = qx - px; vy = qy - py; }
        }
        if (!best) break;
        x += vx * 1.04; y += vy * 1.04;
      }
      return [x, y];
    }
    place(a, x, y) { this.stop(a); [a.x, a.y] = this.clear(x, y, a); a.bx = a.x; a.by = a.y; a.on = true; a.trail.length = 0; }
    /** Glue a cursor to a moving point (called every frame by the caller). */
    follow(a, x, y) { this.stop(a); if (!a.on) { a.trail.length = 0; a.on = true; } [a.x, a.y] = this.clear(x, y, a); a.bx = a.x; a.by = a.y; this.mark(a); }
    /** Fly to a point along a curve. Resolves on arrival. */
    move(a, x, y, ms = 220) {
      this.stop(a);
      if (!a.on) { a.on = true; a.trail.length = 0; if (a.alpha < 0.05) { a.x = x + (Math.random() - 0.5) * 220; a.y = y + 120; } }
      if (this.calm || ms <= 0) { [a.x, a.y] = this.clear(x, y, a); a.bx = a.x; a.by = a.y; return sleep(Math.max(0, ms)); }
      const dx = x - a.x, dy = y - a.y, d = Math.hypot(dx, dy) || 1;
      a.bend = -(a.bend || 1); const bend = a.bend * Math.min(80, d * 0.18);
      return new Promise((resolve) => { a.m = { x0: a.x, y0: a.y, x1: x, y1: y, cx: (a.x + x) / 2 - (dy / d) * bend, cy: (a.y + y) / 2 + (dx / d) * bend, t0: performance.now(), dur: ms, resolve }; });
    }
    stop(a) { if (a.m) { const r = a.m.resolve; a.m = null; r(); } }
    hide(list) { for (const a of [].concat(list)) { this.stop(a); a.on = false; } }
    hideAll() { this.hide([...this.agents.values()]); }
    ping(x, y, color) { if (!this.calm) this.pings.push({ x, y, color, t: performance.now() }); }
    mark(a) { const now = performance.now(), last = a.trail[a.trail.length - 1]; if (!last || now - last.t > 10) a.trail.push({ x: a.x, y: a.y, t: now }); }
    /** Light a cursor's label for a moment (the "neon focus" from the reels). */
    flash(a, ms = 700) { a.focus = performance.now() + ms; }

    /**
     * Share a list of jobs between cursors. A job is a list of stops { at: () => ({x, y}) or null, act: () => void }:
     * the cursor flies to the stop, the stop's real result is shown, then it flies on. `budget` is about how long it all takes.
     */
    async run(agents, jobs, { budget = 2000, min = 90, max = 420 } = {}) {
      if (!jobs.length || !agents.length) return;
      const n = this.calm ? 1 : Math.min(agents.length, jobs.length);
      const per = clamp((budget * n) / jobs.length, min, max);
      let next = 0;
      const work = async (a, k) => {
        if (k) await sleep((k * per) / n);
        while (next < jobs.length) {
          const stops = jobs[next++], each = per / stops.length;
          for (const s of stops) {
            const p = s.at ? s.at() : null;
            if (p) { await this.move(a, p.x, p.y, each * 0.6); this.ping(a.x, a.y, a.color); }
            if (s.act) s.act();
            await sleep(each * 0.4);
          }
        }
      };
      await Promise.all(agents.slice(0, n).map(work));
    }

    tick(now) {
      const c = this.ctx, dpr = this.dpr;
      c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, this.W, this.H);
      this.pings = this.pings.filter((p) => now - p.t < 460);
      for (const p of this.pings) { const q = (now - p.t) / 460; c.globalAlpha = (1 - q) * 0.8; c.strokeStyle = p.color; c.lineWidth = 2.2 - q * 1.5; c.shadowColor = p.color; c.shadowBlur = 10; c.beginPath(); c.arc(p.x, p.y, 4 + q * 18, 0, 6.2832); c.stroke(); }
      c.shadowBlur = 0;
      for (const a of this.agents.values()) {
        if (a.m) {
          const m = a.m, q = clamp((now - m.t0) / m.dur, 0, 1), e = q < 0.5 ? 4 * q * q * q : 1 - Math.pow(-2 * q + 2, 3) / 2, u = 1 - e;
          [a.x, a.y] = this.clear(u * u * m.x0 + 2 * u * e * m.cx + e * e * m.x1, u * u * m.y0 + 2 * u * e * m.cy + e * e * m.y1, a);
          a.bx = a.x; a.by = a.y; this.mark(a);
          if (q >= 1) { a.m = null; m.resolve(); }
        } else if (a.on && a.bx != null && !this.calm) {
          // nothing to do right now: drift gently round where it stopped, so nothing on screen is ever frozen
          const s = a.seed, t = now / 1000;
          [a.x, a.y] = this.clear(a.bx + Math.sin(t * 1.3 + s) * 5 + Math.sin(t * 0.7 + s * 2) * 3, a.by + Math.cos(t * 1.1 + s) * 4, a);
          this.mark(a);
        }
        while (a.trail.length && now - a.trail[0].t > TRAIL_MS) a.trail.shift();
        let len = 0; for (let i = a.trail.length - 1; i > 0; i--) { len += Math.hypot(a.trail[i].x - a.trail[i - 1].x, a.trail[i].y - a.trail[i - 1].y); if (len > TRAIL_PX) { a.trail.splice(0, i); break; } }
        a.alpha += ((a.on ? 1 : 0) - a.alpha) * (a.on ? 0.25 : 0.15); if (a.alpha < 0.02 && !a.on) a.alpha = 0;
      }
      c.font = `800 11px ${UI}`; c.textBaseline = "middle";
      // the echo trail: a thin neon line along the path, with fading copies of the cursor strung along it
      for (const a of this.agents.values()) {
        const t = a.trail; if (t.length < 3 || !a.alpha) continue;
        c.globalCompositeOperation = "lighter"; c.lineCap = "round"; c.strokeStyle = a.color; c.shadowColor = a.color; c.shadowBlur = 8;
        c.globalAlpha = 0.55 * a.alpha; c.lineWidth = 1.6; c.beginPath(); c.moveTo(t[0].x, t[0].y); for (let i = 1; i < t.length; i++) c.lineTo(t[i].x, t[i].y); c.stroke();
        c.shadowBlur = 0; c.globalCompositeOperation = "source-over";
        const travelled = Math.hypot(t[t.length - 1].x - t[0].x, t[t.length - 1].y - t[0].y);
        if (travelled < 24) continue;
        for (let k = 1; k <= ECHOES; k++) {
          const idx = Math.max(0, t.length - 1 - Math.round((k * (t.length - 1)) / (ECHOES + 0.5)));
          this.drawCursor(c, a, t[idx].x, t[idx].y, a.alpha * (0.42 - k * 0.085), false);
        }
      }
      for (const a of this.agents.values()) if (a.alpha) this.drawCursor(c, a, a.x, a.y, a.alpha, now < a.focus);
      c.globalAlpha = 1;
      requestAnimationFrame(this.tick);
    }
    drawCursor(c, a, x, y, alpha, focus) {
      if (alpha <= 0.01) return;
      c.globalAlpha = alpha; c.save(); c.translate(Math.round(x) - 2, Math.round(y) - 2);
      c.shadowColor = a.color; c.shadowBlur = focus ? 14 : 6;
      c.beginPath(); ARROW.forEach(([px, py], i) => (i ? c.lineTo(px, py) : c.moveTo(px, py))); c.closePath();
      c.fillStyle = a.color; c.fill(); c.shadowBlur = 0; c.lineWidth = 1.1; c.strokeStyle = "#0b0c0e"; c.stroke();
      const w = (a.pillW = c.measureText(a.label).width + 14), px = 12, py = 13;
      c.shadowColor = a.color; c.shadowBlur = focus ? 22 : 9;
      c.fillStyle = a.color; c.beginPath(); c.roundRect(px, py, w, 18, 8); c.fill(); c.shadowBlur = 0;
      if (focus) { c.lineWidth = 1.5; c.strokeStyle = "#fff"; c.stroke(); }
      c.fillStyle = "#0b0c0e"; c.fillText(a.label, px + 7, py + 9.5);
      c.restore();
    }
  }
  root.EdithSwarm = EdithSwarm;
})(window);
