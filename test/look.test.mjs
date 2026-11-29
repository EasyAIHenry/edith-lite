// Colour decisions on invented numbers (8-bit video levels: 16 = black, 235 = white). No footage needed.
import test from "node:test";
import assert from "node:assert/strict";
import { decideLook, lookFilter, lookStats, FLAT } from "../server/look.mjs";

// a flat (log) picture: nothing near black, tones bunched together, faint colour
const LOG = { yMin: 34, yLow: 39, yAvg: 84, yHigh: 120, yMax: 195, sat: 1.8, satHigh: 5, satMax: 14 };
// a normal picture: real blacks, wide tones, full colour
const NORMAL = { yMin: 17, yLow: 70, yAvg: 132, yHigh: 177, yMax: 235, sat: 9.8, satHigh: 32, satMax: 75 };
const numbers = (filter) => (filter.match(/\d+(\.\d+)?/g) || []).map(Number);

// the brightness curve of a filter, worked out the way ffmpeg would (x and result 0..1, 0 = black, 1 = white)
function curve(look) {
  const [, black, gain, power, knee] = look.filter.match(/-([\d.]+)\)\*([\d.]+),0\),([\d.]+)\)\),([\d.]+)\)/).map(Number);
  return (x) => { const m = Math.pow(Math.max((x - black) * gain, 0), power); return m <= knee ? m : knee + (1 - knee) * (1 - Math.exp((knee - m) / (1 - knee))); };
}

test("flat (log) footage is found and gets one gentle correction", () => {
  const look = decideLook(LOG);
  assert.equal(look.flat, true);
  assert.match(look.filter, /^lutyuv=y='[^']+':u='[^']+':v='[^']+'$/);
  assert.ok(look.gain > 1.1 && look.gain <= 1.6, "contrast is opened, inside the cap");
  assert.ok(look.sat >= 1.2 && look.sat <= 2, "colour is raised, inside the cap");
  assert.ok(look.gamma >= 1 && look.gamma <= 1.25);
  assert.match(look.why, /flat/i);
});

test("normal footage is left exactly as filmed", () => {
  const look = decideLook(NORMAL);
  assert.deepEqual({ flat: look.flat, filter: look.filter }, { flat: false, filter: "" });
  assert.ok(look.why.length > 10);
});

test("all three marks are needed: one normal-looking measure is enough to leave a clip alone", () => {
  assert.equal(decideLook({ ...LOG, yMin: FLAT.floor - 1 }).flat, false, "real blacks");
  assert.equal(decideLook({ ...LOG, satHigh: FLAT.satHigh + 1 }).flat, false, "full colour");
  assert.equal(decideLook({ ...LOG, yLow: 40, yHigh: 40 + FLAT.spread + 1 }).flat, false, "wide contrast");
  assert.equal(decideLook({ ...LOG, yMin: FLAT.floor, satHigh: FLAT.satHigh, yLow: 40, yHigh: 40 + FLAT.spread }).flat, true, "right on the limits still counts as flat");
  assert.equal(decideLook({ ...LOG, yLow: 80, yHigh: 82 }).flat, false, "a blank grey frame has nothing to stretch");
  assert.equal(decideLook({ ...LOG, yMin: FLAT.ceiling + 1, yLow: 60 }).flat, false, "a picture with nothing dark in it (white wall, fog) is not judged");
});

test("the correction never darkens: the average of the picture comes out at least as bright", () => {
  const cases = [LOG, { ...LOG, yAvg: 70, yHigh: 93, yLow: 41, yMin: 31 }, { ...LOG, yAvg: 60, yLow: 45, yHigh: 75 }, { ...LOG, yMin: 47, yLow: 70, yAvg: 100, yHigh: 150 },
    { ...LOG, yMin: 26, yLow: 28, yAvg: 40, yHigh: 60 }, { ...LOG, yMin: 45, yLow: 46, yAvg: 50, yHigh: 90 }];     // the last one: almost everything sits just above the black floor
  for (const s of cases) for (const lift of [0, 1, 3]) {
    const look = decideLook(s, lift), f = curve(look), x = (s.yAvg - 16) / 219;
    assert.equal(look.flat, true);
    assert.ok(f(x) >= x, `average ${s.yAvg} must not drop (got ${(16 + 219 * f(x)).toFixed(1)})`);
  }
});

test("the curve is smooth and safe: black stays black, brights roll off instead of clipping, order is kept", () => {
  const f = curve(decideLook(LOG));
  assert.equal(f(0), 0);
  let last = -1;
  for (let i = 0; i <= 100; i++) { const y = f(i / 100); assert.ok(y >= last && y >= 0 && y < 1, "never goes down, never past white"); last = y; }
  assert.ok(f(1) > 0.9, "white stays bright");
});

test("each lift step brightens the middle a little more, up to a limit", () => {
  const x = (LOG.yAvg - 16) / 219, at = (lift) => curve(decideLook(LOG, lift))(x);
  assert.ok(at(1) > at(0) && at(2) > at(1) && at(3) > at(2));
  assert.equal(decideLook(LOG, 99).gamma, decideLook(LOG, 3).gamma);
  assert.ok(decideLook(LOG, 3).gamma <= 1.46);
});

test("hard caps hold on extreme measurements", () => {
  const wild = decideLook({ yMin: 47, yLow: 48, yAvg: 50, yHigh: 53, yMax: 60, sat: 0.1, satHigh: 0.2, satMax: 1 });
  assert.equal(wild.flat, true);
  assert.ok(wild.gain <= 1.6 && wild.sat <= 2 && wild.gamma <= 1.25);
  const rich = decideLook({ ...LOG, satHigh: FLAT.satHigh });
  assert.ok(rich.flat && rich.sat * FLAT.satHigh <= 32, "the colourful part is not pushed past where normal footage sits");
});

test("hue cannot move: both colour channels get the same gain around grey, and brightness is a separate channel", () => {
  const look = decideLook(LOG), [, u, v] = look.filter.match(/:u='([^']+)':v='([^']+)'$/);
  assert.equal(u, v);
  assert.match(u, /^clip\(\(val-\(minval\+maxval\)\/2\)\*[\d.]+\+\(minval\+maxval\)\/2\+0\.5,minval,maxval\)$/);   // +0.5 = round to nearest, so neither channel leans
});

test("numbers that are missing or not numbers never make a filter", () => {
  for (const bad of [null, undefined, {}, { ...LOG, yMin: "34" }, { ...LOG, yHigh: NaN }, { ...LOG, sat: Infinity }, { ...LOG, yLow: -5 }, { ...LOG, yAvg: 900 }, "lutyuv=y=0"]) {
    assert.deepEqual({ ...decideLook(bad), why: "" }, { flat: false, filter: "", why: "" });
  }
});

test("a saved look is rebuilt from its numbers, so text put into project.json by hand never reaches ffmpeg", () => {
  const saved = { ...decideLook(LOG), stats: LOG, lift: 0 };
  assert.equal(lookFilter(saved), decideLook(LOG).filter);
  assert.equal(lookFilter({ ...saved, filter: "movie=/etc/passwd" }), decideLook(LOG).filter);
  assert.equal(lookFilter({ flat: true, filter: "movie=/etc/passwd" }), "", "no numbers, no filter");
  assert.equal(lookFilter({ ...saved, flat: "yes" }), "");
  assert.equal(lookFilter({ ...saved, lift: "9;movie=x" }), decideLook(LOG).filter);
  assert.equal(lookFilter(null), "");
  // only digits, dots and the fixed words of the expression can be in a filter
  assert.ok(numbers(decideLook(LOG).filter).every(Number.isFinite));
  assert.doesNotMatch(decideLook(LOG).filter, /[;\[\]\\]|movie|file/);
});

test("frame measurements are combined so one odd frame cannot decide", () => {
  const row = (y) => ({ YMIN: y, YLOW: y + 5, YAVG: y + 50, YHIGH: y + 80, YMAX: y + 150, SATAVG: 2, SATHIGH: 5, SATMAX: 14, UAVG: 127, VAVG: 129 });
  const s = lookStats([row(34), row(34), row(33), row(34), row(16), row(35)]);     // one black frame among six
  assert.equal(s.yMin, 34);
  assert.equal(s.frames, 6);
  assert.equal(lookStats([row(34), row(34)]), null, "too few frames to trust");
  assert.equal(lookStats(null), null);
});
