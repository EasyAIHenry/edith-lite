// Speech to text with whisper.cpp, on this computer. Nothing is uploaded.
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { run, lineReader, which, exists, readJson } from "./util.mjs";

const MODEL_NAMES = ["ggml-large-v3-turbo.bin", "ggml-medium.en.bin", "ggml-small.en.bin", "ggml-small.en-q5_1.bin", "ggml-small.bin", "ggml-base.en.bin", "ggml-base.bin"];

export function findWhisper() {
  const bin = process.env.EDITH_WHISPER_BIN || which("whisper-cli") || which("whisper-cpp") || which("whisper-cli.exe");
  let model = process.env.EDITH_WHISPER_MODEL || null;
  if (!model) {
    const dirs = [path.join(os.homedir(), ".edith-lite", "models"), path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "models"), path.join(os.homedir(), "models"), "/opt/homebrew/share/whisper-cpp"];
    outer: for (const n of MODEL_NAMES) for (const d of dirs) { const p = path.join(d, n); if (exists(p)) { model = p; break outer; } }
  }
  return { bin, model, ok: !!(bin && model && exists(model)) };
}

/** "ggml-small.en.bin" -> "small.en" (the name whisper wants for fine word timing). */
function dtwPreset(model) {
  const m = path.basename(model).match(/^ggml-(.+?)(?:-q\d.*)?\.bin$/);
  if (!m) return null;
  const name = m[1].replace("large-v3-turbo", "large.v3.turbo").replace(/large-v(\d)/, "large.v$1");
  return ["tiny", "tiny.en", "base", "base.en", "small", "small.en", "medium", "medium.en", "large.v1", "large.v2", "large.v3", "large.v3.turbo"].includes(name) ? name : null;
}

/** The hint given to speech-to-text: just the names, as a list. Exported so echoes of it can be recognised. */
// A few plain words first, so it writes full stops and capitals (without them a take comes back as one long unpunctuated
// run and sentences cannot be told apart). If it ever parrots these back, isEcho() in analysis.mjs throws them out.
export const promptFor = (names = "") => { const n = String(names).split(/[,;\n]+/).map((x) => x.trim()).filter(Boolean).slice(0, 40); return `Okay. Here we go, take one.${n.length ? ` ${n.join(", ")}.` : ""}`; };

/**
 * Transcribes a 16 kHz mono WAV. Calls onSegment({ t0, t1, text }) while it works.
 * Returns tokens [{ text, t, p }] with t = start of the token in seconds of that WAV.
 */
export async function transcribe({ wav, outBase, onSegment, onProgress, onChild, language = "en", names = "", fine = true, context = "" }) {
  const { bin, model, ok } = findWhisper();
  if (!ok) throw new Error("Speech-to-text is not installed (whisper-cli and a model file).");
  const preset = dtwPreset(model);
  const args = ["-m", model, "-f", wav, "-ojf", "-of", outBase, "-np", "-sns", "-l", language];
  if (preset && fine) args.push("-dtw", preset, "-nfa");
  if (process.env.EDITH_WHISPER_ARGS) args.push(...process.env.EDITH_WHISPER_ARGS.split(" ").filter(Boolean));
  // Only the user's own names go in as a hint ("Claude Code, Codex"). A chatty primer sentence gets parroted back as
  // if it had been spoken whenever the sound is unclear, so there is none.
  const glossary = promptFor(names);
  if (glossary) args.push("--prompt", glossary, "--carry-initial-prompt");
  // The tool only hands over its words in a burst at the end (and repeats lines it had second thoughts about), so the
  // words are read from its result file afterwards. What it does report honestly while working is how far it has got.
  if (onProgress) args.push("-pp");
  await run(bin, args, {
    collect: false, onSpawn: onChild,
    onStderr: lineReader((line) => { const m = line.match(/progress\s*=\s*(\d+)%/); if (m && onProgress) onProgress(Number(m[1]) / 100); }),
  });
  const json = readJson(outBase + ".json");
  if (!json) throw new Error("Speech-to-text gave no result.");
  const tokens = [];
  if (onSegment) for (const s of json.transcription ?? []) { const text = (s.text || "").trim(); if (text && !/^[\[(]/.test(text)) onSegment({ t0: s.offsets.from / 1000, t1: s.offsets.to / 1000, text }); }
  for (const s of json.transcription ?? []) for (const t of s.tokens ?? []) {
    if (t.text.startsWith("[_")) continue;
    const dtw = typeof t.t_dtw === "number" && t.t_dtw >= 0 ? t.t_dtw / 100 : null;
    tokens.push({ text: t.text, t: dtw ?? t.offsets.from / 1000, p: t.p });
  }
  return { tokens, model: path.basename(model), fineTiming: !!(preset && fine) };
}
