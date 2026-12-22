#!/usr/bin/env node
// checks.mjs <video> [--expect-duration 30] [--expect-size 1920x1080] --out checks.json
// True black frames, empty (uniform) stretches, frozen stretches, single-frame glitches, audio present and not silent, loudness, specs, contact sheet.
import fs from 'node:fs';
import path from 'node:path';
import { isMain } from './lib/paths.mjs';
import { parseArgs, writeJson, cli } from './lib/json.mjs';
import { run, probe, ffmpegInfo } from './lib/ffmpeg.mjs';

const HELP = `usage: checks.mjs <video> [--expect-duration 30] [--expect-size 1920x1080] [--lufs -14] [--allow-freeze] [--allow-black] [--allow-empty] [--static-threshold 1] [--out checks.json]
  writes checks.json {pass, issues:[{kind, severity, t, msg}], metrics} and contact.jpg (1 frame per second, tiled) next to it
  near-static: a warning when the picture changes less than --static-threshold (mean grey levels on a 64x36 frame,
  compared one second apart) for more than 2 s, outside the last 3 s (the end-card hold). Slow pushes on a still count.`;
const GW = 64, GH = 36;
const r2 = (v) => Math.round(v * 100) / 100;

export function findGlitches(frames, fps, { threshold = 12, ratio = 0.35 } = {}) {
  // frames: array of Uint8Array(GW*GH). A glitch frame differs a lot from both neighbours while the neighbours match each other.
  const d = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]); return s / a.length; };
  const out = [];
  for (let i = 1; i < frames.length - 1; i++) {
    const p = d(frames[i - 1], frames[i]), n = d(frames[i], frames[i + 1]);
    if (p > threshold && n > threshold) {
      const pn = d(frames[i - 1], frames[i + 1]);
      if (pn < ratio * Math.min(p, n)) out.push({ frame: i, t: r2(i / fps) });
    }
  }
  return out;
}


/** Near-static stretches: the frame one second later differs by less than `threshold` (mean grey levels, 64x36).
 *  Catches slow pushes and drifts over a still layout, which freezedetect misses. The last `tail` seconds are ignored. */
export function findNearStatic(frames, fps, { threshold = 1, minLen = 2, tail = 3 } = {}) {
  const d = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]); return s / a.length; };
  const step = Math.max(1, Math.round(fps));
  const n = frames.length, dur = n / fps, out = [];
  const still = [];
  for (let i = 0; i + step < n; i++) still.push(d(frames[i], frames[i + step]) < threshold);
  let i = 0;
  while (i < still.length) {
    if (!still[i]) { i++; continue; }
    let j = i;
    while (j + 1 < still.length && still[j + 1]) j++;
    const start = i / fps, end = Math.min((j + step) / fps, dur - tail);
    if (end - start > minLen) out.push({ start: r2(start), end: r2(end), len: r2(end - start) });
    i = j + 1;
  }
  return out;
}

const EW = 160, EH = 90;
/** Per-frame stats on an rgb24 EWxEH frame: mean luma and the largest stddev of luma / chroma. */
export function frameStats(buf, off = 0) {
  const n = EW * EH;
  let sy = 0, syy = 0, sb = 0, sbb = 0, sr = 0, srr = 0;
  for (let i = 0; i < n; i++) {
    const r = buf[off + 3 * i], g = buf[off + 3 * i + 1], b = buf[off + 3 * i + 2];
    const y = 0.299 * r + 0.587 * g + 0.114 * b, cb = b - y, cr = r - y;
    sy += y; syy += y * y; sb += cb; sbb += cb * cb; sr += cr; srr += cr * cr;
  }
  const sd = (s, ss) => Math.sqrt(Math.max(0, ss / n - (s / n) ** 2));
  return { mean: sy / n, sdY: sd(sy, syy), sdC: Math.max(sd(sb, sbb), sd(sr, srr)) };
}
const uniform = (s) => s.sdY < 2.5 && s.sdC < 2.5;
/** Is this still only a background (any one colour, black too)? `buf`: rgb24 EWxEH, as ffmpeg scales it. `mask`
 *  { w, h }: a top-left box to ignore (the burned-in shot number), painted over with the pixel to its right. */
export function emptyStill(buf, mask) {
  const b = Buffer.from(buf);
  if (mask) for (let y = 0; y < Math.min(mask.h, EH); y++) {
    const from = 3 * (y * EW + Math.min(mask.w, EW - 1));
    for (let x = 0; x < Math.min(mask.w, EW); x++) b.copy(b, 3 * (y * EW + x), from, from + 3);
  }
  return uniform(frameStats(b));
}
/** emptyStill for an image file. */
export const emptyStillFile = (file, mask) => emptyStill(run(['-i', file, '-vf', `scale=${EW}:${EH}`, '-frames:v', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'], { buffer: true }), mask);
/** Runs of true-black and empty frames from per-frame stats. Empty = nearly uniform in any colour but not black. */
export function findRuns(stats, fps, duration, { edge = 0.5, minEmpty = 0.15 } = {}) {
  const out = [];
  const scan = (kind, test, minLen, clip) => {
    let i = 0;
    while (i < stats.length) {
      if (!test(stats[i])) { i++; continue; }
      let j = i;
      while (j + 1 < stats.length && test(stats[j + 1])) j++;
      let s = i / fps, e = (j + 1) / fps;
      if (clip) { s = Math.max(s, edge); e = Math.min(e, duration - edge); }
      if (e - s >= minLen - 1e-9) out.push({ kind, start: s, end: e, edge: !clip && (s < 0.05 || e >= duration - 0.05) });
      i = j + 1;
    }
  };
  scan('black', (s) => uniform(s) && s.mean < 14, 0, false);
  scan('empty', (s) => uniform(s) && s.mean >= 14, minEmpty, true);
  return out;
}

async function main(argv) {
  const a = parseArgs(argv, { bool: ['allow-freeze', 'allow-black', 'allow-empty'] });
  const video = a._[0];
  if (!video || !fs.existsSync(video)) throw new Error(`missing video file${video ? ` (${video})` : ''}`);
  if (!ffmpegInfo().full) throw new Error('this needs a full ffmpeg. Run: node skills/video-kit/scripts/tools.mjs install');
  const outFile = a.out || 'checks.json';
  const outDir = path.dirname(path.resolve(outFile));
  fs.mkdirSync(outDir, { recursive: true });
  const issues = [];
  const add = (kind, severity, msg, t) => issues.push({ kind, severity, ...(t !== undefined ? { t: r2(t) } : {}), msg });
  const info = probe(video);
  const metrics = { duration: r2(info.duration), width: info.width, height: info.height, fps: info.fps ? r2(info.fps) : null, audio: info.audio };

  // specs
  if (a['expect-duration'] !== undefined && Math.abs(info.duration - Number(a['expect-duration'])) > 0.2) add('specs', 'error', `duration ${r2(info.duration)} s, expected ${a['expect-duration']} s`);
  if (a['expect-size']) {
    const [w, h] = String(a['expect-size']).split('x').map(Number);
    if (info.width !== w || info.height !== h) add('specs', 'error', `size ${info.width}x${info.height}, expected ${a['expect-size']}`);
  }
  if (!info.video) add('specs', 'error', 'no video stream');

  // one pass: black + freeze on the video, loudness + silence on the audio
  const vf = `scale=320:-2,freezedetect=n=-55dB:d=0.7`;
  const args = ['-i', video, '-vf', vf];
  if (info.audio) args.push('-af', 'ebur128=peak=true,silencedetect=n=-50dB:d=1');
  args.push('-f', 'null', '-');
  const { stderr } = run(args, { quiet: false, stderr: true });
  // true black and empty (uniform) stretches on 160x90 rgb, decoded in 20 s chunks
  if (info.video) {
    const fps0 = info.fps || 30, stats = [];
    for (let c0 = 0; c0 < info.duration - 0.01; c0 += 20) {
      const buf = run(['-ss', String(c0), '-t', '20', '-i', video, '-an', '-vf', `scale=${EW}:${EH}`, '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'], { buffer: true });
      const fsz = EW * EH * 3;
      for (let i = 0; i + fsz <= buf.length; i += fsz) stats.push(frameStats(buf, i));
    }
    for (const r of findRuns(stats, fps0, info.duration)) {
      const span = `${r2(r.start)} to ${r2(r.end)} s`;
      if (r.kind === 'black') { if (!a['allow-black']) add('black', r.edge ? 'warning' : 'error', `black frames from ${span}${r.edge ? ' (at the edge of the video)' : ''}`, r.start); }
      else if (!a['allow-empty']) add('empty', 'error', `empty frame (only the background) from ${span}`, r.start);
    }
  }
  for (const m of stderr.matchAll(/freeze_start: ([\d.]+)[\s\S]*?freeze_duration: ([\d.]+)/g)) {
    const st = parseFloat(m[1]), du = parseFloat(m[2]);
    // The closing end-card hold is wanted (the ending lands on the music hit and rests): info, not a warning.
    const closing = info.duration > 8 && st >= info.duration - 4;
    add('freeze', a['allow-freeze'] || closing ? 'info' : 'warning', `still image for ${r2(du)} s from ${r2(st)} s${closing ? ' (closing end-card hold)' : ''}`, st);
  }
  // freezedetect leaves an open freeze at the very end without duration; ignore
  if (info.audio) {
    const sum = stderr.split('Summary:')[1] || '';
    const I = /I:\s+(-?[\d.]+)\s+LUFS/.exec(sum), P = /Peak:\s+(-?[\d.]+)\s+dBFS/.exec(sum);
    metrics.lufs = I ? parseFloat(I[1]) : null;
    metrics.true_peak = P ? parseFloat(P[1]) : null;
    if (metrics.lufs === null || metrics.lufs < -50) add('audio', 'error', 'audio is silent');
    else {
      const want = Number(a.lufs ?? -14);
      if (Math.abs(metrics.lufs - want) > 1.5) add('loudness', 'warning', `loudness ${metrics.lufs} LUFS, target ${want}`);
      if (metrics.true_peak !== null && metrics.true_peak > -0.9) add('loudness', 'warning', `true peak ${metrics.true_peak} dBTP, above -1`);
    }
    for (const m of stderr.matchAll(/silence_start: ([\d.]+)[\s\S]*?silence_duration: ([\d.]+)/g)) {
      const s = parseFloat(m[1]), d = parseFloat(m[2]);
      if (!(metrics.lufs !== null && metrics.lufs < -50)) add('silence', 'warning', `silent for ${r2(d)} s from ${r2(s)} s`, s);
    }
  } else add('audio', 'error', 'no audio stream');

  // single-frame glitches on 64x36 gray
  if (info.video) {
    const buf = run(['-i', video, '-an', '-vf', `scale=${GW}:${GH},format=gray`, '-f', 'rawvideo', '-'], { buffer: true });
    const fs_ = GW * GH, n = Math.floor(buf.length / fs_), frames = [];
    for (let i = 0; i < n; i++) frames.push(buf.subarray(i * fs_, (i + 1) * fs_));
    const fps = info.fps || 30;
    const g = findGlitches(frames, fps);
    metrics.frames = n;
    for (const x of g) add('glitch', 'error', `one-frame glitch at frame ${x.frame} (${x.t} s)`, x.t);
    for (const x of findNearStatic(frames, fps, { threshold: Number(a['static-threshold'] ?? 1) })) add('static', 'warning', `near-static for ${x.len} s from ${x.start} s: give it motion (a move, a carry, a reveal)`, x.start);
  }

  // contact sheet: 1 frame per second (at most 60 tiles)
  if (info.video) {
    const secs = Math.max(1, Math.ceil(info.duration));
    const tiles = Math.min(secs, 60), cols = tiles <= 12 ? 4 : 6, rows = Math.ceil(tiles / cols);
    const rate = tiles < secs ? `${tiles}/${info.duration.toFixed(3)}` : '1';
    const contact = path.join(outDir, 'contact.jpg');
    run(['-i', video, '-vf', `fps=${rate},scale=320:-2,tile=${cols}x${rows}:padding=4:margin=4:color=black`, '-frames:v', '1', '-q:v', '4', contact]);
    metrics.contact = contact;
  }
  const pass = !issues.some((i) => i.severity === 'error');
  writeJson(outFile, { pass, video: path.resolve(video), issues, metrics });
  const errs = issues.filter((i) => i.severity === 'error').length, warns = issues.filter((i) => i.severity === 'warning').length;
  console.log(`${pass ? 'ok' : 'FAIL'} checks: ${errs} errors, ${warns} warnings, ${r2(info.duration)}s ${info.width}x${info.height}${metrics.lufs != null ? `, ${metrics.lufs} LUFS` : ''} -> ${outFile}`);
  if (!pass) process.exitCode = 1;
}
if (isMain(import.meta.url)) cli(main, HELP);
