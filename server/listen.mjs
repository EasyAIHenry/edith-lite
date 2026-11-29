// Hearing: from raw voice samples to atoms (phrases), words and the automatic cut marks.
import fs from "node:fs";
import path from "node:path";
import * as A from "./analysis.mjs";
import { transcribe, promptFor } from "./whisper.mjs";
import { writeWav } from "./util.mjs";

/**
 * pcm: Int16Array, 16 kHz mono, the whole raw sequence.
 * dir: a folder for working files. names: words the user wants spelt right.
 * Calls on(stage, data) as it goes: "levels", "heard" (a transcript line), "relisten".
 */
export async function hear({ pcm, sr = 16000, dir, names = "", on = () => {}, onChild }) {
  fs.mkdirSync(dir, { recursive: true });
  const total = pcm.length / sr;
  const env = A.envelope(pcm, sr), stats = A.levelStats(env.db);
  let atoms = A.findAtoms(env.db, stats);
  on("levels", { stats, db: env.db, atoms: atoms.map((a) => ({ t0: a.t0, t1: a.t1 })) });
  if (!atoms.length) return { stats, env, atoms: [], words: [], total, model: null, relistened: 0 };

  // 1. one pass over the speech only (silences squeezed out so word times can't drift into them)
  const groups = A.speechGroups(atoms, total);
  const { pcm: cp, map } = A.compactAudio(pcm, sr, groups);
  const wav = path.join(dir, "speech-only.wav");
  writeWav(wav, cp, sr);
  const lines = [];
  const res = await transcribe({ wav, outBase: path.join(dir, "whisper"), names, onChild,
    onProgress: (p) => on("progress", { p, t: A.compactToRaw(map, p * (cp.length / sr)) }),
    onSegment: (s) => lines.push({ t0: A.compactToRaw(map, s.t0), t1: A.compactToRaw(map, s.t1), text: s.text }) });
  // show what was heard, in order, quickly but not all in one blink
  for (const l of lines) { on("heard", l); await new Promise((r) => setTimeout(r, Math.min(40, 1400 / lines.length))); }
  for (const t of res.tokens) t.t = A.compactToRaw(map, t.t);
  let words = A.placeWords(A.tokensToWords(res.tokens), atoms);
  atoms = A.mergeFragments(atoms, words, pcm, sr);
  // Speech-to-text invents words when it hears noise: it parrots the hint it was given, or packs a sentence into half a
  // second. Words like that are thrown out here, so they can never become a caption.
  const hint = promptFor(names);
  const clear = (a) => { words = words.filter((w) => w.atom !== a.id); A.attach(words, atoms); a.flat = A.flatness(pcm, sr, a.t0, a.t1); };
  for (const a of atoms) if (a.words.length && (A.tooFast(a) || A.isEcho(a.text, hint))) clear(a);

  // 2. second look: where there is a lot of sound and hardly any words, listen to that stretch on its own.
  //    Speech-to-text likes to fold "say it, stop, say it again" into one clean sentence; alone, it can't.
  const sus = A.suspects(atoms).sort((x, y) => (y.t1 - y.t0) - (x.t1 - x.t0)).slice(0, 16);
  let relistened = 0;
  for (const a of sus) {
    const s0 = Math.max(0, a.t0 - 0.2), s1 = Math.min(total, a.t1 + 0.2);
    const body = pcm.subarray(Math.round(s0 * sr), Math.round(s1 * sr));
    const clip = new Int16Array(body.length + sr);                         // half a second of quiet each side
    clip.set(body, sr >> 1);
    const cw = path.join(dir, `relisten-${a.id}.wav`);
    writeWav(cw, clip, sr);
    try {
      const r = await transcribe({ wav: cw, outBase: path.join(dir, `relisten-${a.id}`), names, fine: false, onChild });
      let heard = A.tokensToWords(r.tokens);
      if (process.env.EDITH_DEBUG) console.error("relisten", a.id, heard.map((w) => `${w.w}:${w.p.toFixed(2)}`).join(" "));
      while (heard.length > 2 && heard[0].p < 0.25) heard = heard.slice(1);
      while (heard.length > 2 && heard[heard.length - 1].p < 0.25) heard = heard.slice(0, -1);
      const sure = heard.length ? heard.reduce((x, w) => x + w.p, 0) / heard.length : 0;
      // a sound the first pass heard nothing in needs strong evidence before it is given words
      const need = a.words.length ? 0.45 : 0.6, text = heard.map((w) => w.w).join(" ");
      if (heard.length / Math.max(0.2, a.t1 - a.t0) > 6.5 || A.isEcho(text, hint)) continue;
      if (heard.length > a.words.length && sure >= need) {
        words = A.setAtomWords(atoms, words, a.id, heard.map((w) => w.w));
        relistened++;
        on("relisten", { atom: a.id, t0: a.t0, t1: a.t1, text: atoms[a.id].text });
      }
    } catch {}
    for (const f of [cw, path.join(dir, `relisten-${a.id}.json`)]) fs.rmSync(f, { force: true });
  }
  A.markCuts(atoms, words);
  return { stats, env, atoms, words, total, model: res.model, relistened };
}
