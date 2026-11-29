// Everything that touches ffmpeg / ffprobe. All calls use argument lists, never a shell string built from file names.
import fs from "node:fs";
import path from "node:path";
import { run, lineReader, which, WIN } from "./util.mjs";

export const FFMPEG = process.env.EDITH_FFMPEG || which("ffmpeg");
export const FFPROBE = process.env.EDITH_FFPROBE || which("ffprobe");

// ffmpeg decides what a file is by its contents, not its name. A playlist renamed ".mp4" could pull in other files,
// so inputs may only use the plain "file" protocol and must be a real video container.
const LOCAL = ["-protocol_whitelist", "file"];
const CONTAINERS = /\b(mov|mp4|matroska|webm|avi|mpegts)\b/;
let major = null;
export async function ffmpegMajor() {
  if (major == null) { const { stdout } = await run(FFMPEG, ["-version"], { allowFail: true }); const m = stdout.toString().match(/ffmpeg version n?(\d+)/); major = m ? Number(m[1]) : 7; }
  return major;
}

const STANDARD = [[24000, 1001], [24, 1], [25, 1], [30000, 1001], [30, 1], [50, 1], [60000, 1001], [60, 1]];
const ratio = (s) => { const [a, b] = String(s || "0/1").split("/").map(Number); return b ? a / b : 0; };
const sarOf = (v) => { const r = ratio(v.sample_aspect_ratio && v.sample_aspect_ratio !== "0:1" ? v.sample_aspect_ratio.replace(":", "/") : "1/1"); return r > 0.2 && r < 5 ? r : 1; };
export const CAN_TONEMAP = process.platform === "darwin";      // Apple's own HDR to SDR conversion (scale_vt), Mac only
/** Input flags for one source: HDR clips are decoded on the Mac's video chip so it can tone-map them. */
const hwIn = (s) => (s.hdr && CAN_TONEMAP ? ["-hwaccel", "videotoolbox", "-hwaccel_output_format", "videotoolbox_vld"] : []);
/** First filters for one source: tone-map HDR to normal video, square the pixels. */
const prep = (s) => [s.hdr && CAN_TONEMAP ? "scale_vt=color_matrix=bt709:color_primaries=bt709:color_transfer=bt709,hwdownload,format=p010le" : "", s.sar && Math.abs(s.sar - 1) > 0.01 ? "scale=trunc(iw*sar/2)*2:ih,setsar=1" : ""].filter(Boolean).map((f) => f + ",").join("");

/** What is this file? Display size (rotation applied), frame rate, audio. */
export async function probe(file) {
  const { stdout } = await run(FFPROBE, ["-v", "error", ...LOCAL, "-print_format", "json", "-show_format", "-show_streams", file]);
  const j = JSON.parse(stdout.toString());
  if (!CONTAINERS.test(j.format?.format_name || "")) return { ok: false, reason: "This is not a video file Edith Lite can read." };
  const v = (j.streams || []).find((s) => s.codec_type === "video" && !(s.disposition && s.disposition.attached_pic) && ratio(s.avg_frame_rate) > 0);
  const audio = (j.streams || []).filter((s) => s.codec_type === "audio");
  if (!v) return { ok: false, reason: "No video in this file." };
  let rot = 0;
  for (const sd of v.side_data_list || []) if (typeof sd.rotation === "number") rot = sd.rotation;
  if (v.tags && v.tags.rotate) rot = Number(v.tags.rotate) || rot;
  const turned = Math.abs(rot) % 180 === 90;
  const srcFps = ratio(v.avg_frame_rate) || ratio(v.r_frame_rate) || 30;
  let best = STANDARD[0];
  for (const s of STANDARD) if (Math.abs(s[0] / s[1] - srcFps) < Math.abs(best[0] / best[1] - srcFps)) best = s;
  const duration = Number(v.duration) || Number(j.format?.duration) || 0;
  return {
    ok: true, duration, rotation: rot,
    // the shape it is shown at: non-square pixels (some cameras) are stretched back out
    width: Math.round((turned ? v.height : v.width) * (turned ? 1 : sarOf(v))), height: Math.round((turned ? v.width : v.height) * (turned ? sarOf(v) : 1)),
    srcFps, fpsStd: best, vcodec: v.codec_name, pixFmt: v.pix_fmt, hasAudio: audio.length > 0,
    hdr: ["arib-std-b67", "smpte2084"].includes(v.color_transfer),            // iPhone HDR (HLG) or PQ: needs tone mapping to look right
    sar: ratio(v.sample_aspect_ratio && v.sample_aspect_ratio !== "0:1" ? v.sample_aspect_ratio.replace(":", "/") : "1/1") || 1,
    created: j.format?.tags?.creation_time || v.tags?.creation_time || null, size: Number(j.format?.size) || 0,
  };
}

/** 50 and 60 fps are halved (a talking clip does not need them), the rest kept. Returns [num, den]. */
export function outputFps(std) {
  const f = std[0] / std[1];
  if (f > 40) return std[1] === 1001 ? [std[0] / 2, 1001] : [std[0] / 2, 1];
  return std;
}

/** Output size: the clip's own shape, at most 1080 on the short side, even numbers. */
export function outputSize(w, h) {
  const k = Math.min(1, 1080 / Math.min(w, h)), ev = (x) => Math.max(2, Math.round((x * k) / 2) * 2);
  return { W: ev(w), H: ev(h) };
}

/** The voice as 16 kHz mono samples (rumble below 90 Hz removed so the room hum does not count as sound). */
export async function readVoice(file, track = 0) {
  const { stdout } = await run(FFMPEG, ["-nostdin", "-v", "error", ...LOCAL, "-i", file, "-map", `0:a:${track}`, "-vn", "-ac", "1", "-ar", "16000", "-af", "aresample=async=1:first_pts=0,highpass=f=90", "-f", "s16le", "-"]);
  const copy = new Int16Array(stdout.length >> 1);
  for (let i = 0; i < copy.length; i++) copy[i] = stdout.readInt16LE(i * 2);
  return copy;
}

const scaled = (s, W, H, fast = false) => fast ? `scale=${W}:${H}:flags=fast_bilinear,setsar=1${s.colour ? `,format=yuv420p,${s.colour}` : ""}` : `scale=${W}:${H}:flags=lanczos,setsar=1${s.colour ? `,format=yuv420p10le,${s.colour}` : ""}`;

function progressReader(totalSec, onProgress) {
  return lineReader((line) => {
    const m = line.match(/^out_time_us=(\d+)/); if (m && onProgress && totalSec > 0) onProgress(Math.min(1, Number(m[1]) / 1e6 / totalSec));
  });
}

/** One still from the middle of the first clip, for the preview before the light copy is ready. */
export async function poster(file, at, out, W = 540, colour = "", src = {}) {
  await run(FFMPEG, ["-nostdin", "-v", "error", "-y", ...hwIn(src), "-ss", String(Math.max(0, at)), ...LOCAL, "-i", file, "-frames:v", "1", "-vf", `${prep(src)}scale=${W}:-2${colour ? `,format=yuv420p10le,${colour}` : ""},format=yuvj420p`, "-q:v", "4", out]);
  return out;
}

/** A light copy of the whole raw sequence for the preview player (small, quick to seek, no sound needed). */
export async function makeProxy({ sources, fps, out, size, onProgress, onChild }) {
  const F = "15", total = sources.reduce((n, s) => n + s.frames, 0) / (fps[0] / fps[1]), fpsNum = fps[0] / fps[1];
  const build = (hw) => {
    const args = ["-nostdin", "-v", "error", "-progress", "pipe:1", "-y"];
    for (const s of sources) { if (s.hdr && CAN_TONEMAP) args.push(...hwIn(s)); else if (hw) args.push("-hwaccel", "videotoolbox"); args.push(...LOCAL, "-i", s.path); }
    // light on purpose (15 fps, small): it only has to keep the window moving, and it is made while speech-to-text runs
    const parts = sources.map((s, i) => `[${i}:v:0]${prep(s)}fps=${F},tpad=stop_mode=clone:stop=4,trim=end=${(s.frames / fpsNum).toFixed(3)},setpts=PTS-STARTPTS,${scaled(s, size.W, size.H, true)},format=yuv420p[v${i}]`);
    const cat = sources.map((_, i) => `[v${i}]`).join("") + `concat=n=${sources.length}:v=1:a=0[v]`;
    args.push("-filter_complex", parts.join(";") + ";" + cat, "-map", "[v]", "-an");
    if (hw) args.push("-c:v", "h264_videotoolbox", "-b:v", "900k"); else args.push("-c:v", "libx264", "-preset", "ultrafast", "-crf", "30");
    args.push("-g", "12", "-movflags", "+faststart", out);
    return args;
  };
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const go = (hw) => run(FFMPEG, build(hw), { collect: false, onStdout: progressReader(total, onProgress), onSpawn: onChild });
  if (process.platform === "darwin") { try { await go(true); return out; } catch {} }
  await go(false);
  return out;
}

// one kept segment = one seek into its source file, so only the kept parts are ever decoded
function segmentInputs(segments, fpsNum, audioOnly = false) {
  const args = [];
  for (const s of segments) {
    const a = s.local0 / fpsNum, d = (s.local1 - s.local0) / fpsNum;
    args.push(...(audioOnly ? [] : hwIn(s)), "-ss", a.toFixed(6), "-t", (d + 0.25).toFixed(6), ...LOCAL, ...(audioOnly ? ["-vn"] : []), "-i", s.path);
  }
  return args;
}
function audioChain(segments, fpsNum) {
  return segments.map((s, i) => {
    const d = (s.local1 - s.local0) / fpsNum, fade = Math.min(0.008, d / 4);
    const src = s.hasAudio ? `[${i}:a:0]aresample=48000:async=1:first_pts=0,aformat=channel_layouts=stereo` : `anullsrc=r=48000:cl=stereo`;
    return `${src},apad,atrim=end=${d.toFixed(6)},asetpts=PTS-STARTPTS,afade=t=in:d=${fade.toFixed(4)},afade=t=out:st=${(d - fade).toFixed(4)}:d=${fade.toFixed(4)}[a${i}]`;
  });
}

// Many inputs of one file need more open-file slots than macOS gives by default. The script text is fixed;
// every value still travels as its own argument.
function ffmpegMany(args, opts) {
  if (WIN) return run(FFMPEG, args, opts);
  return run("/bin/sh", ["-c", 'ulimit -n 4096 2>/dev/null; exec "$0" "$@"', FFMPEG, ...args], opts);
}

/** First pass of loudness: measure the cut's voice so the second pass can set it to the target exactly. */
export async function measureLoudness({ segments, fps, target = -14 }) {
  const fpsNum = fps[0] / fps[1];
  const cat = segments.map((_, i) => `[a${i}]`).join("") + `concat=n=${segments.length}:v=0:a=1,highpass=f=80,loudnorm=I=${target}:TP=-1.5:LRA=11:print_format=json[o]`;
  const args = ["-nostdin", "-hide_banner", "-nostats", "-v", "info", ...segmentInputs(segments, fpsNum, true),
    "-filter_complex", audioChain(segments, fpsNum).join(";") + ";" + cat, "-map", "[o]", "-f", "null", "-"];
  const { stderr } = await ffmpegMany(args, { collectErr: true });
  const m = stderr.match(/\{\s*"input_i"[\s\S]*?\}/);
  if (!m) return null;
  const j = JSON.parse(m[0]);
  const num = (k) => { const v = Number(j[k]); return Number.isFinite(v) ? v : null; };
  return { i: num("input_i"), tp: num("input_tp"), lra: num("input_lra"), thresh: num("input_thresh"), offset: num("target_offset") };
}

/**
 * The real render: kept segments joined in the clip's own shape, jump cuts punched in a little, voice levelled.
 * segments: [{ path, hasAudio, local0, local1, zoom, colour }] with local frames in OUTPUT fps.
 */
export async function renderCut({ segments, fps, out, size, loud, target = -14, onProgress, onChild, encoder = "libx264" }) {
  const fpsNum = fps[0] / fps[1], F = `${fps[0]}/${fps[1]}`, { W, H } = size;
  const total = segments.reduce((n, s) => n + (s.local1 - s.local0), 0) / fpsNum;
  const args = ["-nostdin", "-v", "error", "-progress", "pipe:1", "-y", ...segmentInputs(segments, fpsNum)];
  const video = segments.map((s, i) => {
    const n = s.local1 - s.local0, z = s.zoom || 1;
    const punch = z > 1.001 ? `,crop=iw/${z}:ih/${z}:(iw-iw/${z})/2:(ih-ih/${z})*0.38` : "";
    return `[${i}:v:0]${prep(s)}fps=${F},tpad=stop_mode=clone:stop=4,trim=end_frame=${n},setpts=PTS-STARTPTS${punch},${scaled(s, W, H)},format=yuv420p[v${i}]`;
  });
  const loudnorm = loud && loud.i != null && loud.i > -70
    ? `loudnorm=I=${target}:TP=-1.5:LRA=11:measured_I=${loud.i}:measured_TP=${loud.tp}:measured_LRA=${loud.lra}:measured_thresh=${loud.thresh}:offset=${loud.offset ?? 0}:linear=true`
    : `loudnorm=I=${target}:TP=-1.5:LRA=11`;
  const cat = segments.map((_, i) => `[v${i}][a${i}]`).join("") + `concat=n=${segments.length}:v=1:a=1[vc][ac]`;
  const graph = [...video, ...audioChain(segments, fpsNum), cat, `[ac]highpass=f=80,${loudnorm},aresample=48000[ao]`].join(";");
  const graphFile = out + ".graph.txt";
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(graphFile, graph);
  args.push((await ffmpegMajor()) >= 7 ? "-/filter_complex" : "-filter_complex_script", graphFile, "-map", "[vc]", "-map", "[ao]");
  if (encoder === "libx264") args.push("-c:v", "libx264", "-preset", "medium", "-crf", "19", "-profile:v", "high");
  else args.push("-c:v", "h264_videotoolbox", "-b:v", "12M", "-profile:v", "high");
  args.push("-pix_fmt", "yuv420p", "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", "-r", F,
    "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2", "-movflags", "+faststart", out);
  try { await ffmpegMany(args, { collect: false, onStdout: progressReader(total, onProgress), onSpawn: onChild }); }
  finally { fs.rmSync(graphFile, { force: true }); }
  return { out, duration: total };
}

/** Read the finished file back: size, frame rate, length, loudness. */
export async function inspectExport(file) {
  const p = await probe(file);
  const { stderr } = await run(FFMPEG, ["-nostdin", "-hide_banner", "-nostats", "-i", file, "-vn", "-af", "ebur128=peak=true", "-f", "null", "-"], { collectErr: true, allowFail: true });
  const tail = stderr.slice(stderr.lastIndexOf("Summary:"));
  const I = tail.match(/I:\s+(-?[\d.]+) LUFS/), TP = tail.match(/Peak:\s+(-?[\d.]+) dBFS/);
  return { ...p, lufs: I ? Number(I[1]) : null, truePeak: TP ? Number(TP[1]) : null };
}

export async function encoders() {
  const { stdout } = await run(FFMPEG, ["-hide_banner", "-encoders"], { allowFail: true });
  const s = stdout.toString();
  return { x264: /\blibx264\b/.test(s), videotoolbox: /\bh264_videotoolbox\b/.test(s) };
}
