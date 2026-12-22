#!/usr/bin/env node
// Render a project's video.json with the HyperFrames fallback engine (same project folder as render.mjs).
//   node render-hf.mjs <project> [--quality preview|final] [--scenes 3,4] [--ratio 16x9] [--out file.mp4] [--keep]
//   node render-hf.mjs [<project>] --warm                       fetch the pinned HyperFrames CLI once (npx cache)
//   node render-hf.mjs <project> --stills [--at mid,transitions] PNG stills via `hyperframes snapshot` -> out/stills/
// render.mjs hands its arguments here when ~/.video-studio/settings.json says engine "hyperframes".
// Used when Remotion can't be (install or render failure, or a company of 4+ without a Remotion licence).
// Builds an HTML/GSAP composition from video.json (skills/video-kit/hyperframes/build.mjs) in a temp folder, renders
// it silent with `npx hyperframes render`, then muxes the project's audio (video.json audio.src) with ffmpeg.
// Preview: 720p, crf 26. Final: full size, crf 17. Writes out/preview-v<N>.mp4 or out/final-<ratio>-v<N>.mp4 like render.mjs,
// appends to out/renders.jsonl (engine: "hyperframes") and keeps the last run's warnings in out/hf-render.json.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { kitDir, projectDir, ensureDir } from './lib/paths.mjs';
import { readJson, writeJson } from './lib/json.mjs';
import { checkRenderArgs, stillFrames, clearStills, stillPath } from './lib/render-args.mjs';
import { run as ffrun, probe, ffmpegPath, runAac } from './lib/ffmpeg.mjs';
import { emit } from './lib/events.mjs';
import { scriptTimer } from './lib/timing.mjs';

export const HF_VERSION = process.env.VIDEO_STUDIO_HF_VERSION || '0.9.107';

const USAGE = 'usage: render-hf.mjs <project> [--quality preview|final] [--scenes 3,4] [--ratio 16x9] [--out file.mp4] [--keep] | [<project>] --warm | <project> --stills [--at mid,transitions]';
const fail = (msg) => {
  console.log(`error: ${msg}`);
  process.exit(1);
};
// --no-bench is accepted (and ignored) so render.mjs can pass its own arguments through unchanged
const checked = checkRenderArgs(process.argv.slice(2), { usage: USAGE, bool: ['keep', 'no-bench', 'force'], value: ['out', 'frames'] });
if (checked.error) fail(checked.error);
const args = checked.args;
if (args.help) {
  console.log(USAGE);
  process.exit(0);
}
if (args.frames) fail('--frames is Remotion only; use --scenes with HyperFrames');
// HyperFrames has no segment cache: pre-rendering has nothing to keep
if (args.segments) { console.log('ok render: segments skipped (HyperFrames has no segment cache)'); process.exit(0); }
const MODE = args.warm ? 'warm' : args.stills ? 'stills' : 'render';
const proj = args._[0] ? projectDir(args._[0]) : null;
const quality = args.quality === 'final' ? 'final' : 'preview';
const STEP = 'render';
const T0 = Date.now();
const say = (kind, msg, extra) => {
  if (MODE !== 'render') return;
  try {
    emit(proj, STEP, kind, msg, extra);
  } catch {}
};
const RATIOS = { '16x9': [1920, 1080], '9x16': [1080, 1920], '4x5': [1080, 1350], '1x1': [1080, 1080] };
const ratioOf = (w, h) => Object.entries(RATIOS).find(([, [a, b]]) => Math.abs(a / b - w / h) < 0.02)?.[0] ?? `${w}x${h}`;

const timer = proj ? scriptTimer(MODE === 'render' ? 'render' : `render-${MODE}`, [], proj) : null;
try {
  await main();
  timer?.done({ mode: MODE, engine: 'hyperframes', ...(args.reason ? { reason: String(args.reason) } : {}) });
} catch (e) {
  const msg = String(e.message || e).split('\n')[0];
  timer?.done({ mode: MODE, engine: 'hyperframes', ...(args.reason ? { reason: String(args.reason) } : {}), error: msg.slice(0, 160) });
  say('error', msg);
  fail(msg);
}

async function main() {
  const [maj] = process.versions.node.split('.').map(Number);
  if (maj < 22) fail(`HyperFrames needs Node 22 or newer (this is ${process.versions.node})`);
  const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  const env = { ...process.env, HYPERFRAMES_NO_TELEMETRY: '1', DO_NOT_TRACK: '1' };
  try {
    env.PATH = `${path.dirname(ffmpegPath())}${path.delimiter}${env.PATH}`; // HyperFrames needs ffmpeg on PATH
  } catch {}

  // ---------- --warm: get the pinned CLI into the npx cache, nothing else ----------
  if (MODE === 'warm') {
    const r = await runNpx(npx, ['--yes', `hyperframes@${HF_VERSION}`, '--version'], { env, cwd: os.tmpdir() });
    if (r.code !== 0) fail(`could not fetch hyperframes@${HF_VERSION}: ${r.out.trim().split('\n').pop()}`);
    console.log(`ok render-hf: warm (hyperframes ${HF_VERSION} ready, ${((Date.now() - T0) / 1000).toFixed(0)} s)`);
    return;
  }

  // ---------- inputs (same rules as render.mjs) ----------
  const want = args.ratio;
  const alt = want ? path.join(proj, `video-${want}.json`) : null;
  const file = alt && fs.existsSync(alt) ? alt : path.join(proj, 'video.json');
  if (!fs.existsSync(file)) fail(`no video.json in ${proj}`);
  const video = readJson(file);
  if (want && ratioOf(video.width, video.height) !== want) {
    if (!RATIOS[want]) fail(`unknown ratio ${want}`);
    [video.width, video.height] = RATIOS[want];
  }
  const ratio = ratioOf(video.width, video.height);
  video.quality = quality;
  const fps = video.fps ?? 30;
  if (quality === 'preview') {
    const k = 720 / Math.min(video.width, video.height);
    if (k < 1) {
      video.width = Math.round((video.width * k) / 2) * 2;
      video.height = Math.round((video.height * k) / 2) * 2;
    }
  }
  // --scenes: render.mjs re-renders just those scenes and joins them with its cached others. HyperFrames keeps no scene
  // cache, so it renders the whole video again: the preview is always the full film, never a fragment.
  const offset = 0;
  if (args.scenes && MODE === 'render') console.log(`note: HyperFrames has no scene cache; rendering the whole video for scenes ${args.scenes}`);
  const publicDir = ensureDir(path.join(proj, 'public'));
  const outDir = ensureDir(path.join(proj, 'out'));

  // ---------- build the HyperFrames project in a temp folder (never inside the project) ----------
  say('progress', 'Building the HyperFrames scenes', { pct: 1 });
  const { buildHf } = await import(pathToFileURL(path.join(kitDir(), 'hyperframes', 'build.mjs')).href);
  const work = path.join(os.tmpdir(), `vk-hf-${crypto.createHash('sha1').update(proj).digest('hex').slice(0, 10)}-${MODE}-${process.pid}`);
  fs.rmSync(work, { recursive: true, force: true });
  ensureDir(work);
  const built = buildHf(video, { publicDir, dir: work });

  // ---------- --stills: `hyperframes snapshot` at each scene's middle and each transition's midpoint ----------
  if (MODE === 'stills') {
    const at = String(args.at || 'mid,transitions').split(',');
    const only = args.scenes ? new Set(String(args.scenes).split(',').map((x) => x.trim())) : null;
    const frames = stillFrames(video, { at, scenes: only, every: args.every != null ? Number(args.every) : null });
    const dir = path.join(outDir, 'stills');
    clearStills(dir, only, outDir);
    const files = [];
    if (frames.length) {
      const times = frames.map((f) => +(f.frame / fps).toFixed(3));
      const r = await runNpx(npx, ['--yes', `hyperframes@${HF_VERSION}`, 'snapshot', work, '--at', times.join(','), '--no-end', '--keep', '-o', dir], { env: { ...env, HYPERFRAMES_EXTRACT_CACHE_DIR: path.join(work, 'extract') }, cwd: work });
      if (r.code !== 0) {
        if (!args.keep) fs.rmSync(work, { recursive: true, force: true });
        fail(`HyperFrames snapshot failed: ${r.out.trim().split('\n').filter((l) => /error|Error|✗/.test(l)).slice(-2).join(' | ').slice(0, 300) || `exit ${r.code}`}`);
      }
      // snapshot names stills at-<seconds>s.png; give them the same names render.mjs uses
      const shots = fs.readdirSync(dir).filter((f) => /^at-[\d.]+s\.png$/.test(f));
      frames.forEach((f, i) => {
        const hit = shots.find((x) => Math.abs(parseFloat(x.slice(3)) - times[i]) < 0.002);
        if (!hit) return;
        const file = stillPath(dir, outDir, f.name);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.copyFileSync(path.join(dir, hit), file);
        files.push(file);
      });
      for (const x of shots) fs.rmSync(path.join(dir, x), { force: true });
    }
    if (!args.keep) fs.rmSync(work, { recursive: true, force: true });
    console.log(`ok render-hf: ${files.length} stills in ${dir} (${((Date.now() - T0) / 1000).toFixed(0)} s)`);
    for (const f of files) console.log(f);
    return;
  }

  // ---------- render (silent) ----------
  const silent = path.join(work, 'silent.mp4');
  const hfArgs = ['--yes', `hyperframes@${HF_VERSION}`, 'render', work, '-o', silent, '--fps', String(fps), '--quality', quality === 'final' ? 'standard' : 'draft', '--crf', quality === 'final' ? '17' : '26'];
  // extracted video frames go into the work folder (deleted afterwards), not HyperFrames' shared temp cache, which
  // grows by gigabytes with a cut-out presenter and is never cleaned
  env.HYPERFRAMES_EXTRACT_CACHE_DIR = path.join(work, 'extract');
  const tr = Date.now();
  let lastPct = -1;
  const log = [];
  const code = await new Promise((resolve) => {
    const child = spawn(npx, hfArgs, { cwd: work, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
    const onData = (buf) => {
      const s = buf.toString();
      log.push(s);
      if (log.length > 400) log.splice(0, 200);
      const ms = [...s.matchAll(/(\d{1,3})%/g)];
      if (ms.length) {
        const pct = Math.min(95, 3 + Math.round(Number(ms[ms.length - 1][1]) * 0.9));
        if (pct >= lastPct + 5) {
          lastPct = pct;
          const el = (Date.now() - tr) / 1000;
          say('progress', 'Rendering with HyperFrames', { pct, eta: pct > 8 ? Math.round((el / pct) * (100 - pct)) : undefined });
        }
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', () => resolve(-1));
    child.on('close', resolve);
  });
  const renderS = (Date.now() - tr) / 1000;
  if (code !== 0 || !fs.existsSync(silent)) {
    const tail = log.join('').split('\n').filter((l) => /✗|error|Error|Fix:/.test(l)).slice(-3).join(' | ') || `npx hyperframes exited ${code}`;
    if (!args.keep) fs.rmSync(work, { recursive: true, force: true });
    fail(`HyperFrames render failed: ${tail.slice(0, 300)}`);
  }

  // ---------- audio last ----------
  say('progress', 'Adding the sound', { pct: 97 });
  // same names as render.mjs (preview-v<N>.mp4, final-<ratio>-v<N>.mp4, never overwritten), so the studio page and
  // /review find the file whichever engine made it; --out for a fixed name
  let name;
  if (args.out) name = path.resolve(args.out);
  else {
    const prefix = quality === 'final' ? `final-${ratio}-v` : 'preview-v';
    const n = Math.max(0, ...fs.readdirSync(outDir).map((f) => (f.startsWith(prefix) && f.endsWith('.mp4') ? parseInt(f.slice(prefix.length), 10) || 0 : 0))) + 1;
    name = path.join(outDir, `${prefix}${n}.mp4`);
  }
  const secs = (video.duration ?? 0) / fps;
  const audio = video.audio?.src ? path.join(publicDir, String(video.audio.src).replace(/^public\//, '')) : null;
  if (audio && fs.existsSync(audio)) {
    runAac(['-i', silent, '-ss', (offset / fps).toFixed(3), '-i', audio, '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '__AAC__', '-t', secs.toFixed(3), '-movflags', '+faststart', name], quality === 'final' ? '256k' : '160k');
  } else {
    fs.copyFileSync(silent, name);
  }
  const info = probe(name);
  const du = (d) => { let n = 0; try { for (const e of fs.readdirSync(d, { withFileTypes: true })) n += e.isDirectory() ? du(path.join(d, e.name)) : fs.statSync(path.join(d, e.name)).size; } catch {} return n; };
  const extractMb = Math.round(du(path.join(work, 'extract')) / 1e6);
  const total = (Date.now() - T0) / 1000;
  const entry = {
    t: new Date().toISOString(), file: path.basename(name), engine: 'hyperframes', version: HF_VERSION, quality, ratio, secs: +total.toFixed(1), render_s: +renderS.toFixed(1),
    size: `${info.width}x${info.height}`, duration: info.duration, bytes: fs.statSync(name).size, temp_extract_mb: extractMb, warnings: built.warnings,
  };
  if (!args.out || path.dirname(name) === outDir) fs.appendFileSync(path.join(outDir, 'renders.jsonl'), JSON.stringify(entry) + '\n');
  writeJson(path.join(outDir, 'hf-render.json'), entry);
  if (!args.keep) fs.rmSync(work, { recursive: true, force: true });
  say('done', `HyperFrames ${quality} ready`, { pct: 100 });
  const w = built.warnings.length ? `, ${built.warnings.length} warning${built.warnings.length > 1 ? 's' : ''} in out/hf-render.json` : '';
  console.log(`ok render-hf: ${path.relative(process.cwd(), name) || name} (${info.width}x${info.height}, ${info.duration.toFixed(1)} s, ${total.toFixed(0)} s${w})`);
}

function runNpx(cmd, argv, { env, cwd }) {
  return new Promise((resolve) => {
    let out = '';
    const child = spawn(cmd, argv, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
    child.stdout.on('data', (b) => (out = (out + b).slice(-20000)));
    child.stderr.on('data', (b) => (out = (out + b).slice(-20000)));
    child.on('error', (e) => resolve({ code: -1, out: String(e.message) }));
    child.on('close', (code) => resolve({ code, out }));
  });
}
