// Colour. Cameras with a flat "log" profile (DJI D-Log, S-Log, Apple Log) record a grey, washed-out picture that is
// meant to be corrected afterwards. Many of them label the file as ordinary video, so the label cannot be trusted:
// the picture itself is measured instead. Normal footage is left exactly as filmed.
import { run } from "./util.mjs";
import { FFMPEG } from "./media.mjs";

const LOCAL = ["-protocol_whitelist", "file"];              // same guard as media.mjs: an input may only be a plain local file

// What "flat" means, in 8-bit video levels (16 = black, 235 = white). All of these must be true.
// Calibrated on four DJI D-Log takes in different rooms and one normal phone clip.
export const FLAT = {
  floor: 26,        // darkest point of the picture never gets near black (log takes measured 31 to 34, the phone clip 17)
  ceiling: 48,      // ... but it is still a black: a picture with nothing dark in it at all (a white wall, fog) is not judged
  satHigh: 13,      // even the most colourful tenth of the picture is faint (log 4 to 9, the phone clip 32, a muted studio shot 16)
  spread: 110,      // dark tenth to bright tenth sit close together (log 53 to 83)
};
// The correction and its hard caps. Gentle on purpose: no look, no hue change, never darker.
const FIX = {
  spread: 125,      // contrast is opened towards this dark-to-bright distance ...
  gain: [1.1, 1.6], // ... but never by more than this
  mid: 104,         // if the average would still sit below this, the middle is lifted ...
  gamma: 1.25,      // ... by at most this much (1 = no lift); each "lift" step from the measured check adds 0.07, up to 1.45
  knee: 0.8,        // above this the brights are rolled off smoothly instead of clipping
  colour: 1.25,     // colour is raised with the contrast, and this much more (log profiles record it faint)
  sat: [1.2, 2],    // caps on the colour gain (with the limit above, the colourful tenth can never pass 26, where normal footage sits)
};

const median = (a) => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const mean = (a) => a.reduce((n, x) => n + x, 0) / a.length;
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const r1 = (x) => Math.round(x * 10) / 10;

/**
 * Measure single frames of a file at the given times (each is one quick seek; the frame is made small first).
 * filter: measure through a correction. pre: a framing filter to apply first. exact: land on the exact moment
 * (slower) instead of the nearest frame the file can open at once. Returns one row of numbers per frame that could be read.
 */
export async function measureFrames(file, times, { filter = "", pre = "", exact = false, onChild } = {}) {
  // a correction is measured exactly as it is applied: on the 10-bit picture, before it becomes 8-bit
  const vf = [...(pre ? [pre] : []), "scale=320:-2:flags=bilinear", ...(filter ? ["format=yuv420p10le", filter] : []), "format=yuv420p", "signalstats", "metadata=mode=print:file=-"].join(",");
  const one = async (t) => {
    const { stdout } = await run(FFMPEG, ["-nostdin", "-v", "error", ...(exact ? [] : ["-noaccurate_seek"]), "-ss", Math.max(0, t).toFixed(3), ...LOCAL, "-i", file, "-map", "0:v:0", "-an", "-frames:v", "1", "-vf", vf, "-f", "null", "-"], { allowFail: true, onSpawn: onChild });
    const text = stdout.toString(), row = {};
    for (const k of ["YMIN", "YLOW", "YAVG", "YHIGH", "YMAX", "SATAVG", "SATHIGH", "SATMAX", "UAVG", "VAVG"]) {
      const m = text.match(new RegExp(`lavfi\\.signalstats\\.${k}=([\\d.]+)`)); if (!m) return null;
      row[k] = Number(m[1]);
    }
    return row;
  };
  return (await Promise.all(times.map(one))).filter(Boolean);
}

/** PURE. Rows from measureFrames -> { frames, yMin, yLow, yAvg, yHigh, yMax, sat, satHigh, satMax, u, v } in 8-bit video levels, or null. */
export function lookStats(rows, need = 3) {
  if (!Array.isArray(rows) || rows.length < need) return null;
  // the middle value of each, so one odd frame (a hand over the lens, a fade) cannot decide; the average is a true average
  const mid = (k) => r1(median(rows.map((r) => r[k]))), avg = (k) => r1(mean(rows.map((r) => r[k])));
  return { frames: rows.length, yMin: mid("YMIN"), yLow: mid("YLOW"), yAvg: avg("YAVG"), yHigh: mid("YHIGH"), yMax: mid("YMAX"),
    sat: mid("SATAVG"), satHigh: mid("SATHIGH"), satMax: mid("SATMAX"), u: avg("UAVG"), v: avg("VAVG") };
}

/**
 * Look at about six frames spread through the clip and measure them.
 * `filter` measures the same frames through a correction, which is how "never darker" is checked for real.
 */
export async function measureLook(file, duration, { filter = "", frames = 6, onChild } = {}) {
  const d = Number(duration) > 0 ? Number(duration) : 0;
  const times = d > 0 ? Array.from({ length: frames }, (_, i) => (d * (i + 0.5)) / frames) : [0];
  return lookStats(await measureFrames(file, times, { filter, onChild }), Math.min(3, times.length));
}

/**
 * PURE. From the measured numbers: is this flat footage, and if so the one ffmpeg filter that corrects it.
 * `lift` (0, 1, 2 ...) brightens the middle a step more; it is raised only when the measured result came out darker.
 * Returns { flat, filter, why }. Every number that reaches the filter is made here from checked, capped values.
 */
export function decideLook(stats, lift = 0) {
  const no = (why) => ({ flat: false, filter: "", why });
  const s = stats || {};
  if (["yMin", "yLow", "yAvg", "yHigh", "sat", "satHigh"].some((k) => typeof s[k] !== "number" || !Number.isFinite(s[k]) || s[k] < 0 || s[k] > 255)) return no("The colour could not be measured, so it is left as filmed.");
  const spread = s.yHigh - s.yLow;
  if (s.yMin < FLAT.floor) return no("Normal colour: the dark parts are properly dark. Left as filmed.");
  if (s.yMin > FLAT.ceiling) return no("Nothing dark in the picture to judge by, so it is left as filmed.");
  if (s.satHigh > FLAT.satHigh) return no("Normal colour: the colours are already full. Left as filmed.");
  if (spread > FLAT.spread || spread < 4) return no(spread < 4 ? "The picture is one even tone, so there is nothing to correct." : "Normal contrast. Left as filmed.");

  // black: the darkest thing in the picture goes to true black (2 levels of room so nothing real is crushed)
  let black = clamp((s.yMin - 2 - 16) / 219, 0, 0.2);
  const gain = clamp(FIX.spread / spread, FIX.gain[0], FIX.gain[1]);
  // where the average lands after the stretch; if that is darker than a normal picture (or than the source), lift the middle
  const steps = clamp(Math.round(Number(lift) || 0), 0, 3);
  const before = clamp((s.yAvg - 16) / 219, 0.02, 0.98), after = clamp((before - black) * gain, 0.02, 0.98);
  const want = clamp((Math.max(FIX.mid, s.yAvg + 4) - 16) / 219, 0.05, 0.6);
  const gamma = clamp(after < want ? Math.log(after) / Math.log(want) : 1, 1, FIX.gamma) + 0.07 * steps;
  // never darker, by construction: when the lift cannot make up for deeper blacks, the blacks are deepened less
  black = clamp(Math.min(black, before - Math.pow(before + 0.01, gamma) / gain), 0, 0.2);
  // colour follows the contrast (so it is not left behind) plus a little, inside the caps
  const sat = clamp(gain * FIX.colour, FIX.sat[0], FIX.sat[1]);

  const n = (x) => String(Number(x.toFixed(4))), k = FIX.knee, room = 1 - k;
  // Brightness only moves on the brightness channel and both colour channels are scaled by the same amount around grey,
  // so the hue of every pixel (skin included) stays exactly where it was. minval / maxval are black and white for
  // whatever the footage is (8 or 10 bit), so one filter fits all.
  const y = `st(0,pow(max(((val-minval)/(maxval-minval)-${n(black)})*${n(gain)},0),${n(1 / gamma)}))`;
  const curve = `if(lte(${y},${n(k)}),ld(0),${n(k)}+${n(room)}*(1-exp((${n(k)}-ld(0))/${n(room)})))`;
  // +0.5: ffmpeg cuts the result down to a whole number; without it both colour channels would lean a touch one way (measured: 0.9 degrees of hue)
  const chroma = `clip((val-(minval+maxval)/2)*${n(sat)}+(minval+maxval)/2+0.5,minval,maxval)`;
  const filter = `lutyuv=y='clip(minval+(maxval-minval)*${curve}+0.5,minval,maxval)':u='${chroma}':v='${chroma}'`;
  const why = `Flat (log) colour: the darkest point sat at ${Math.round(s.yMin)} where black is 16, and the colours were faint. Blacks deepened, contrast opened ${gain.toFixed(2)}x${gamma > 1.005 ? `, middle lifted ${gamma.toFixed(2)}` : ""}, colour raised ${sat.toFixed(2)}x. Hue is not touched.`;
  return { flat: true, filter, why, gain: Number(gain.toFixed(3)), gamma: Number(gamma.toFixed(3)), sat: Number(sat.toFixed(3)) };
}

/**
 * Measure a clip, decide, then measure the same frames again THROUGH the correction. If the corrected picture is not
 * at least as bright as the source the middle is lifted and it is checked again; if it still is not, the clip is left alone.
 * Returns { flat, filter, why, stats, lift, after } and is what gets saved on the source as "look".
 */
export async function findLook(file, duration, opts = {}) {
  const stats = await measureLook(file, duration, opts);
  let lift = 0, look = decideLook(stats, lift), after = null;
  while (look.flat) {
    after = await measureLook(file, duration, { ...opts, filter: look.filter });
    if (after && after.yAvg >= stats.yAvg) break;
    if (!after || lift >= 3) { look = { flat: false, filter: "", why: "Flat colour was found, but it could not be corrected without darkening the picture, so it is left as filmed." }; after = null; break; }
    look = decideLook(stats, ++lift);
  }
  return { ...look, stats, lift, after };
}

/**
 * The filter to use for a saved "look". It is rebuilt from the saved NUMBERS, never taken as text from project.json,
 * so nothing written into that file by hand can reach ffmpeg as a filter.
 */
export function lookFilter(look) {
  return look && look.flat === true ? decideLook(look.stats, look.lift).filter : "";
}
