#!/usr/bin/env node
// Render a project's video.json with the kit's Remotion engine.
//   node render.mjs <project> [--quality preview|final] [--scenes 3,4] [--ratio 16x9] [--fresh] [--frames a-b]
//   node render.mjs [<project>] --warm                       bundle, browser and the one-time concurrency benchmark; no video.json needed
//   node render.mjs <project> --stills [--at mid,transitions] PNG stills at each scene's middle and each transition's midpoint -> out/stills/
//   node render.mjs <project> --stills --every 1 --dir look/full   one still a second over the whole film (the contact sheet)
//   node render.mjs <project> --segments 1,2                  render those scenes' preview segments into the cache only (no cut):
//                                                             refused only while one of them is being written
// --reason "<why>" on every call: logged with the run and its bundle in logs/timing.jsonl (timing.mjs flags runs without one).
// One render at a time per project (P/out/.render.lock): a second call waits for the first.
// Cached bundle (~/.video-studio/bundles), concurrency from a one-time benchmark (tools.json), scene segments cached by a
// hash of what they show, concatenated, audio muxed last. Preview: 720p crf 26. Final: full size crf 17.
// If ~/.video-studio/settings.json says engine "hyperframes", the same arguments go to render-hf.mjs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { kitDir, projectDir, studioHome, toolsFile, ensureDir, isMain as isMainOf } from './lib/paths.mjs';
import { readJson, writeJson } from './lib/json.mjs';
import { run as ffrun, probe, runAac } from './lib/ffmpeg.mjs';
import { emit } from './lib/events.mjs';
import { scriptTimer, mark } from './lib/timing.mjs';
import { buildProgress, assertNoOpenWork, openWork } from './lib/state.mjs';
import { hashDir, kitHashOf, bundleKey as bundleKeyOf, hasCustomCode, sha } from './lib/bundle.mjs';
import { acquireRenderLock } from './lib/render-lock.mjs';
import { readSettings } from './lib/settings.mjs';
import { syncCustom } from '../remotion/custom-scenes.mjs';
import { checkRenderArgs, stillFrames, clearStills, stillPath } from './lib/render-args.mjs';

const USAGE = 'usage: render.mjs <project> [--quality preview|final] [--scenes 3,4] [--ratio 16x9] [--fresh] [--frames a-b] [--no-bench] [--force] [--reason "why"] | [<project>] --warm | <project> --stills [--at start,mid,end,transitions,cuts | --every 1] [--scenes ids] [--dir out-subfolder] [--labels] [--video file.json] [--reason "why"] | <project> --segments 1,2 [--reason "why"]';
const fail = (msg) => {
  console.log(`error: ${msg}`);
  process.exit(1);
};
export const checkArgs = (argv) => checkRenderArgs(argv, { usage: USAGE, bool: ['no-bench', 'force'], value: ['frames'] });

const isMain = isMainOf(import.meta.url);
const checked = isMain ? checkArgs(process.argv.slice(2)) : { args: { _: [] } };
if (isMain && checked.error) fail(checked.error);
const args = checked.args;
if (isMain && args.help) {
  console.log(USAGE);
  process.exit(0);
}
// one render per cut: never while a scene or fix worker of this round is still writing (both engines);
// --segments is refused only when one of ITS scenes is being written
if (isMain && !args.warm && !args.stills && !args.frames && !args.force && args._[0]) {
  if (args.segments) {
    const want = new Set(String(args.segments).split(',').map((x) => x.trim()).filter(Boolean));
    const busy = openWork(projectDir(args._[0])).filter((w) => want.has(String(w.id)));
    if (busy.length) fail(`render refused: ${busy.map((w) => `scene ${w.id}`).join(', ')} still being written`);
  } else try { assertNoOpenWork(projectDir(args._[0]), 'render'); } catch (e) { fail(e.message); }
}
// engine switch: settings.json engine "hyperframes" sends everything to render-hf.mjs with the same arguments
if (isMain && readSettings().engine === 'hyperframes') {
  const r = spawnSync(process.execPath, [path.join(path.dirname(fileURLToPath(import.meta.url)), 'render-hf.mjs'), ...process.argv.slice(2)], { stdio: 'inherit' });
  process.exit(r.status ?? 1);
}

const MODE = args.warm ? 'warm' : args.stills ? 'stills' : args.segments ? 'segments' : 'render';
const proj = args._[0] ? projectDir(args._[0]) : null;
const quality = args.quality === 'final' ? 'final' : 'preview';
const STEP = 'render';
const LOG = process.env.VIDEO_KIT_LOG || 'error';
const T0 = Date.now();
// only a real render reports to the page; warm-up and stills stay quiet so the page doesn't show a render that isn't happening
const say = (kind, msg, extra) => {
  if (MODE !== 'render' || !proj) return;
  try {
    emit(proj, STEP, kind, msg, extra);
  } catch {}
};

const RATIOS = { '16x9': [1920, 1080], '9x16': [1080, 1920], '4x5': [1080, 1350], '1x1': [1080, 1080] };
const ratioOf = (w, h) => Object.entries(RATIOS).find(([, [a, b]]) => Math.abs(a / b - w / h) < 0.02)?.[0] ?? `${w}x${h}`;

// a tiny built-in video for --warm, so the bundle, the browser and the benchmark can run before any video.json exists
const WARM_VIDEO = {
  fps: 30, width: 1920, height: 1080, duration: 60, template: 'launch',
  brand: { name: 'Warm-up', colors: [{ name: 'Paper', hex: '#f4f1ea', role: 'bg' }, { name: 'Ink', hex: '#161616', role: 'fg' }] },
  scenes: [{ id: 1, scene: 'statement', from: 0, dur: 60, props: { text: 'Warming up' } }],
  audio: null, quality: 'preview',
};

// the development log (logs/timing.jsonl): this run, with what it rendered and what came from the cache
const timer = isMain && proj ? scriptTimer(MODE === 'render' ? 'render' : `render-${MODE}`, [], proj) : null;
const REASON = args.reason ? String(args.reason).slice(0, 160) : MODE === 'warm' ? 'warm-up' : '';
const facts = { mode: MODE, quality, ...(REASON ? { reason: REASON } : {}) };

if (isMain) {
  let release = null;
  try {
    // one render at a time per project; a second one waits (the page's re-renders included)
    if (proj && MODE !== 'warm') release = await acquireRenderLock(proj, { reason: REASON || MODE, onWait: (h) => console.error(`waiting for another render to finish (${h.reason || h.pid})`) });
    await main();
    release?.();
    timer?.done(facts);
  } catch (e) {
    release?.();
    timer?.done({ ...facts, error: String(e.message || e).split('\n')[0].slice(0, 160) });
    say('error', String(e.message || e).split('\n')[0]);
    fail(String(e.message || e).split('\n')[0]);
  }
}

async function main() {
  // ---------- inputs ----------
  let video;
  if (MODE === 'warm') video = structuredClone(WARM_VIDEO);
  else {
    const want = args.ratio;
    const alt = want ? path.join(proj, `video-${want}.json`) : null;
    // --video: another input (the kit sheet's one-frame video); never the film's own video.json
    const file = args.video ? path.resolve(proj, args.video) : alt && fs.existsSync(alt) ? alt : path.join(proj, 'video.json');
    if (!fs.existsSync(file)) fail(`no video.json in ${proj}`);
    video = readJson(file);
    if (want && ratioOf(video.width, video.height) !== want) {
      if (!RATIOS[want]) fail(`unknown ratio ${want}`);
      [video.width, video.height] = RATIOS[want];
    }
  }
  video.quality = quality;
  if (args.labels) video.labels = true;
  const ratio = ratioOf(video.width, video.height);
  const home = studioHome();
  const publicDir = MODE === 'warm' ? ensureDir(path.join(home, 'bundles', '_empty-public')) : ensureDir(path.join(proj, 'public'));
  const outDir = MODE === 'warm' ? null : ensureDir(path.join(proj, 'out'));

  // ---------- engine ----------
  const engine = path.join(home, 'engine', 'remotion');
  const nm = path.join(engine, 'node_modules');
  if (!fs.existsSync(path.join(nm, '@remotion', 'renderer'))) {
    if (MODE === 'warm') {
      console.log('ok render: warm skipped (the engine is not installed yet; tools.mjs install first)');
      return;
    }
    fail('Remotion engine not installed. Run: node skills/video-kit/scripts/tools.mjs install');
  }
  const req = createRequire(path.join(engine, 'package.json'));
  const imp = (m) => import(pathToFileURL(req.resolve(m)).href);
  const { bundle } = await imp('@remotion/bundler');
  const R = await imp('@remotion/renderer');

  const kit = path.join(kitDir(), 'remotion');
  // ---------- bundle (cached by kit source + the project's custom scenes) ----------
  // Scene files edited since shots-to-video last ran: refresh the registry and each scene's source hash, so the
  // changed scenes re-render and nothing stale is reused.
  if (proj && video?.scenes) {
    try {
      const custom = syncCustom(proj);
      if (!custom.handWritten) for (const sc of video.scenes) if (custom.scenes[sc.scene]?.ok) sc.src = custom.scenes[sc.scene].hash;
    } catch (e) { console.warn(`custom scenes not refreshed: ${e.message}`); }
  }
  const customDir = proj ? path.join(proj, 'custom') : null;
  const hasCustom = hasCustomCode(customDir);
  const kitHash = kitHashOf(kit);
  const bundleKey = bundleKeyOf(kit, customDir, kitHash);
  const bundlesDir = ensureDir(path.join(home, 'bundles'));
  const bundleDir = path.join(bundlesDir, bundleKey);
  const emptyPublic = ensureDir(path.join(bundlesDir, '_empty-public'));
  let bundled = 0;
  if (!fs.existsSync(path.join(bundleDir, 'index.html'))) {
    say('progress', 'Preparing the engine', { pct: 1 });
    if (proj) mark(proj, 'bundle', 'engine', 'start');
    const tb = Date.now();
    await bundle({
      entryPoint: path.join(kit, 'src', 'index.ts'),
      outDir: bundleDir,
      publicDir: emptyPublic,
      rootDir: kit,
      enableCaching: false, // the whole bundle is cached in ~/.video-studio/bundles; no webpack cache in the skill folder
      webpackOverride: (c) => ({
        ...c,
        resolve: {
          ...c.resolve,
          modules: [nm, ...(c.resolve?.modules ?? ['node_modules'])],
          alias: { ...(c.resolve?.alias ?? {}), '@project': hasCustom ? customDir : path.join(kit, 'src', 'custom'), '@kit': path.join(kit, 'src') },
        },
        resolveLoader: { ...(c.resolveLoader ?? {}), modules: [nm, ...(c.resolveLoader?.modules ?? ['node_modules'])] },
      }),
    });
    bundled = (Date.now() - tb) / 1000;
    if (proj) mark(proj, 'bundle', 'engine', 'end', { ms: Date.now() - tb, key: bundleKey, ...(REASON ? { reason: REASON } : {}) });
    // keep the three newest bundles
    const old = fs.readdirSync(bundlesDir).filter((d) => !d.startsWith('_') && !d.startsWith('serve-')).map((d) => ({ d, t: fs.statSync(path.join(bundlesDir, d)).mtimeMs })).sort((a, b) => b.t - a.t).slice(3);
    for (const { d } of old) fs.rmSync(path.join(bundlesDir, d), { recursive: true, force: true });
  }
  else if (proj) mark(proj, 'bundle', 'engine', 'end', { ms: 0, cached: true, key: bundleKey, ...(REASON ? { reason: REASON } : {}) });
  // --segments while the author keeps writing: a scene whose file changed between its hash and the bundle is left
  // for the preview (its segment would be cached under the old hash with the new code)
  const changedSinceHash = new Set();
  if (MODE === 'segments' && proj) {
    try {
      const again = syncCustom(proj);
      for (const sc of video.scenes) if (sc.src && again.scenes[sc.scene]?.hash && again.scenes[sc.scene].hash !== sc.src) changedSinceHash.add(String(sc.id));
    } catch {}
  }
  facts.bundle_ms = Math.round(bundled * 1000);
  // A per-project view of the shared bundle: same files, with public/ pointing at the project's public folder.
  // clear serve folders left by runs that crashed (older than a day)
  for (const d of fs.readdirSync(bundlesDir)) {
    if (!d.startsWith('serve-')) continue;
    try { if (Date.now() - fs.statSync(path.join(bundlesDir, d)).mtimeMs > 864e5) fs.rmSync(path.join(bundlesDir, d), { recursive: true, force: true }); } catch {}
  }
  // one folder per run (project, mode and process), so parallel renders of one project don't delete each other's
  const serveDir = path.join(bundlesDir, `serve-${sha(proj ?? 'warm').slice(0, 10)}-${MODE}-${process.pid}`);
  fs.rmSync(serveDir, { recursive: true, force: true });
  ensureDir(serveDir);
  // Remotion's file server refuses symlinked files, so bundle files are hard-linked (copied if that fails);
  // public/ can be a symlinked folder because only the last path part is checked.
  const linkTree = (from, to) => {
    for (const e of fs.readdirSync(from, { withFileTypes: true })) {
      if (e.name === 'public' && from === bundleDir) continue;
      const a = path.join(from, e.name), b = path.join(to, e.name);
      if (e.isDirectory()) linkTree(a, ensureDir(b));
      else try { fs.linkSync(a, b); } catch { fs.copyFileSync(a, b); }
    }
  };
  linkTree(bundleDir, serveDir);
  // a directory junction on Windows (no admin rights needed); a copy if links are not allowed at all
  try {
    fs.symlinkSync(publicDir, path.join(serveDir, 'public'), process.platform === 'win32' ? 'junction' : 'dir');
  } catch {
    fs.cpSync(publicDir, path.join(serveDir, 'public'), { recursive: true });
  }

  // ---------- browser: Remotion's headless shell, Google Chrome if that fails ----------
  const chromeApp = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  // Remotion looks for its headless shell under the current folder and downloads 140 MB there if it is missing,
  // so point it at the one installed with the engine.
  const findShell = () => {
    const root = path.join(nm, '.remotion', 'chrome-headless-shell');
    if (!fs.existsSync(root)) return null;
    for (const v of fs.readdirSync(root)) {
      const vd = path.join(root, v);
      if (!fs.statSync(vd).isDirectory()) continue;
      for (const plat of fs.readdirSync(vd)) {
        const pd = path.join(vd, plat);
        if (!fs.statSync(pd).isDirectory()) continue;
        for (const d of fs.readdirSync(pd)) {
          const exe = path.join(pd, d, process.platform === 'win32' ? 'chrome-headless-shell.exe' : 'chrome-headless-shell');
          if (fs.existsSync(exe)) return exe;
        }
      }
    }
    return null;
  };
  let browser;
  let browserExecutable = findShell();
  try {
    browser = await R.openBrowser('chrome', { browserExecutable, chromiumOptions: { gl: 'angle' }, logLevel: LOG });
  } catch (e) {
    if (!fs.existsSync(chromeApp)) fail(`cannot start the headless browser: ${e.message}`);
    browserExecutable = chromeApp;
    browser = await R.openBrowser('chrome', { browserExecutable, chromiumOptions: { gl: 'angle' }, logLevel: LOG });
  }

  const comp = await R.selectComposition({ serveUrl: serveDir, id: 'Video', inputProps: video, puppeteerInstance: browser, logLevel: LOG });
  const scale = quality === 'preview' ? Math.min(1, 720 / Math.min(video.width, video.height)) : 1;
  const crf = quality === 'preview' ? 26 : 17;
  const base = { composition: comp, serveUrl: serveDir, codec: 'h264', inputProps: video, muted: true, puppeteerInstance: browser, logLevel: LOG, imageFormat: 'jpeg', browserExecutable };

  // ---------- concurrency: benchmark once, remember in tools.json ----------
  let concurrency = readJson(toolsFile(), {}).remotion?.concurrency;
  if (!concurrency && !args['no-bench'] && MODE !== 'stills') {
    say('progress', 'Measuring this computer once', { pct: 2 });
    const cpus = os.cpus().length;
    const tries = [...new Set([2, 4, 6, 8, Math.min(12, cpus)].filter((c) => c <= Math.max(2, cpus)))];
    const frames = [0, Math.min(comp.durationInFrames - 1, 59)];
    let best = null;
    for (const c of tries) {
      const t = Date.now();
      const tmp = path.join(os.tmpdir(), `vs-bench-${process.pid}-${c}.mp4`);
      await R.renderMedia({ ...base, outputLocation: tmp, concurrency: c, frameRange: frames, scale: Math.min(1, 720 / Math.min(video.width, video.height)) });
      const s = (Date.now() - t) / 1000;
      fs.rmSync(tmp, { force: true });
      if (!best || s < best.s * 0.95) best = { c, s };
    }
    concurrency = best.c;
    const cur = readJson(toolsFile(), {});
    cur.remotion = { ...(cur.remotion ?? {}), concurrency, benchmarked: new Date().toISOString(), bench_s: Number(best.s.toFixed(2)), cpus };
    writeJson(toolsFile(), cur);
  }
  concurrency = concurrency || Math.max(2, Math.floor(os.cpus().length / 2));

  // ---------- --warm: everything is ready, stop here ----------
  if (MODE === 'warm') {
    await browser.close({ silent: true }).catch(() => {});
    fs.rmSync(serveDir, { recursive: true, force: true });
    console.log(`ok render: warm (bundle ${bundled ? `built in ${bundled.toFixed(0)} s` : 'cached'}, browser ready, concurrency ${concurrency}, ${((Date.now() - T0) / 1000).toFixed(0)} s)`);
    return;
  }

  // ---------- --stills: PNGs at each scene's middle and each transition's midpoint ----------
  if (MODE === 'stills') {
    const at = String(args.at || 'mid,transitions').split(',');
    const only = args.scenes ? new Set(String(args.scenes).split(',').map((x) => x.trim())) : null;
    const frames = stillFrames(video, { at, scenes: only, every: args.every != null ? Number(args.every) : null });
    const dir = args.dir ? path.resolve(outDir, args.dir) : path.join(outDir, 'stills');
    clearStills(dir, only, outDir);
    const files = [];
    for (const { frame, name } of frames) {
      const file = stillPath(dir, outDir, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      await R.renderStill({ composition: comp, serveUrl: serveDir, inputProps: video, frame, output: file, imageFormat: 'png', scale, overwrite: true, puppeteerInstance: browser, browserExecutable, logLevel: LOG });
      files.push(file);
    }
    await browser.close({ silent: true }).catch(() => {});
    fs.rmSync(serveDir, { recursive: true, force: true });
    Object.assign(facts, { stills: files.length, concurrency: 1 });
    console.log(`ok render: ${files.length} stills in ${dir} (${((Date.now() - T0) / 1000).toFixed(0)} s)`);
    for (const f of files) console.log(f);
    return;
  }

  // ---------- segments: one per scene, cached by what its frames show ----------
  const scenes = [...video.scenes].sort((a, b) => a.from - b.from);
  const overlap = (t) => (!t || !t.dur ? 0 : ['cut', 'match-cut', 'object'].includes(t.type) ? 0 : t.dur);
  // the music and the mix are muxed after the picture: a new mix must not throw away rendered segments
  const publicHash = hashDir(publicDir, false, ['mix.wav', 'music.wav']);
  // Custom scenes only invalidate the segments that draw them: a hero scene landing in P/custom (or changing)
  // re-renders that shot, not the whole film. Until it lands the shot shows its stock fallback.
  const customSrc = hasCustom ? ['index.ts', 'index.tsx'].map((f) => { try { return fs.readFileSync(path.join(customDir, f), 'utf8'); } catch { return ''; } }).join('') : '';
  const customHash = hasCustom ? hashDir(customDir) : '';
  const usesCustom = (sc) => !!sc && hasCustom && new RegExp(`["'\\s{,]${sc.scene.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["']?\\s*:`).test(customSrc);
  const common = sha(JSON.stringify({ kitHash, brand: video.brand, w: video.width, h: video.height, fps: video.fps, template: video.template, beats: video.beats ?? null, text: video.text ?? null, carry: video.carry ?? null, quality, publicHash }));
  const segs = [];
  for (let i = 0; i < scenes.length; i++) {
    const a = i === 0 ? 0 : scenes[i].from;
    const b = (i < scenes.length - 1 ? scenes[i + 1].from : video.duration) - 1;
    if (b < a) continue;
    const prev = scenes[i - 1];
    // what can be seen in these frames: this scene, and the previous one under its entry transition
    const seen = [scenes[i], prev && overlap(scenes[i].in) ? prev : null];
    const custom = seen.some(usesCustom) ? customHash : '';
    const key = sha(common + custom + JSON.stringify(scenes[i]) + (seen[1] ? JSON.stringify(prev) : '') + JSON.stringify(scenes[i + 1]?.in ?? null) + `${a}-${b}`);
    segs.push({ id: scenes[i].id, a, b, key });
  }
  // --frames a-b: render just that range to out/test-a-b.mp4 (no cache, no audio), for timing and spot checks
  if (args.frames) {
    const [fa, fb] = String(args.frames).split('-').map(Number);
    const t1 = Date.now();
    const tf = path.join(outDir, `test-${fa}-${fb}.mp4`);
    await R.renderMedia({ ...base, crf, outputLocation: tf, concurrency, frameRange: [fa, fb], scale, jpegQuality: quality === 'preview' ? 80 : 92, x264Preset: quality === 'preview' ? 'veryfast' : 'fast', pixelFormat: 'yuv420p' });
    await browser.close({ silent: true }).catch(() => {});
    fs.rmSync(serveDir, { recursive: true, force: true });
    console.log(`ok render: ${path.relative(process.cwd(), tf)} (${fb - fa + 1} frames, ${((Date.now() - t1) / 1000).toFixed(1)} s, ${(((Date.now() - t1) / (fb - fa + 1))).toFixed(0)} ms/frame)`);
    return;
  }
  const segDir = ensureDir(path.join(outDir, 'segments', `${quality}-${ratio}`));
  const force = new Set(String(args.scenes ?? '').split(',').filter(Boolean).map(String));
  // --segments: only those scenes, into the cache, nothing else (the preview later finds them cached)
  const only = MODE === 'segments' ? new Set(String(args.segments).split(',').map((x) => x.trim()).filter(Boolean)) : null;
  const todo = segs.filter((s) => (!only || (only.has(String(s.id)) && !changedSinceHash.has(String(s.id)))) && (args.fresh || force.has(String(s.id)) || !fs.existsSync(path.join(segDir, `${s.key}.mp4`))));
  const totalFrames = todo.reduce((n, s) => n + s.b - s.a + 1, 0) || 1;
  let doneFrames = 0;
  let lastPct = -1;
  say('start', `Rendering the ${quality === 'final' ? 'final video' : 'preview'}`);
  // the page's build bar: scenes that come from the cache are rendered already; the rest report as they finish
  const isTodo = new Set(todo.map((s) => s.id));
  const progress = MODE === 'segments' ? () => {} : buildProgress; // pre-rendering is silent on the page
  progress(proj, 3, segs.filter((s) => !isTodo.has(s.id)).map((s) => s.id));
  const sceneMs = {};
  const tr = Date.now();
  for (const s of todo) {
    const ts = Date.now();
    const out = path.join(segDir, `${s.key}.mp4`);
    const tmp = out.replace(/\.mp4$/, '.part.mp4');
    await R.renderMedia({
      ...base, crf, outputLocation: tmp, concurrency, frameRange: [s.a, s.b], scale,
      jpegQuality: quality === 'preview' ? 80 : 92, x264Preset: quality === 'preview' ? 'veryfast' : 'fast', pixelFormat: 'yuv420p',
      onProgress: ({ renderedFrames }) => {
        const pct = Math.round(3 + 92 * ((doneFrames + renderedFrames) / totalFrames));
        if (pct >= lastPct + 5) {
          lastPct = pct;
          const el = (Date.now() - T0) / 1000;
          say('progress', `Scene ${s.id}`, { pct, eta: Math.round((el / Math.max(1, pct)) * (100 - pct)) });
          progress(proj, pct);
        }
      },
    });
    fs.renameSync(tmp, out);
    doneFrames += s.b - s.a + 1;
    sceneMs[s.id] = Date.now() - ts;
    progress(proj, Math.round(3 + 92 * (doneFrames / totalFrames)), [s.id]);
  }
  const renderMs = Date.now() - tr;
  Object.assign(facts, { concurrency, segments: segs.length, cache_hits: segs.length - todo.length, cache_misses: todo.map((s) => s.id), frames: todo.length ? doneFrames : 0,
    render_ms: renderMs, fps: todo.length && renderMs ? +(doneFrames / (renderMs / 1000)).toFixed(1) : null, scene_ms: sceneMs });
  await browser.close({ silent: true }).catch(() => {});
  if (MODE === 'segments') {
    fs.rmSync(serveDir, { recursive: true, force: true });
    const skipped = [...only].filter((id) => changedSinceHash.has(id));
    console.log(`ok render: segments ${todo.map((s) => s.id).join(',') || 'none'} rendered into the cache, ${[...only].length - todo.length - skipped.length} already cached${skipped.length ? `, ${skipped.join(',')} changed while bundling (left for the preview)` : ''} (${((Date.now() - T0) / 1000).toFixed(0)} s)`);
    return;
  }

  // prune segments this render no longer uses
  const keep = new Set(segs.map((s) => `${s.key}.mp4`));
  for (const f of fs.readdirSync(segDir)) if (!keep.has(f)) fs.rmSync(path.join(segDir, f), { force: true });

  // ---------- concat + audio ----------
  say('progress', 'Joining scenes', { pct: 96 });
  const listFile = path.join(segDir, 'list.txt');
  fs.writeFileSync(listFile, segs.map((s) => `file '${path.join(segDir, s.key + '.mp4').replace(/'/g, "'\\''")}'`).join('\n') + '\n');
  const joined = path.join(segDir, 'joined.mp4');
  ffrun(['-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', joined]);
  const prefix = quality === 'final' ? `final-${ratio}-v` : 'preview-v';
  const n = Math.max(0, ...fs.readdirSync(outDir).map((f) => (f.startsWith(prefix) && f.endsWith('.mp4') ? parseInt(f.slice(prefix.length), 10) || 0 : 0))) + 1;
  const outFile = path.join(outDir, `${prefix}${n}.mp4`);
  const audio = video.audio?.src ? path.join(publicDir, video.audio.src.replace(/^public\//, '')) : null;
  const durS = video.duration / video.fps;
  let note = '';
  if (audio && fs.existsSync(audio)) {
    runAac(['-i', joined, '-i', audio, '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '__AAC__', '-t', String(durS), '-movflags', '+faststart', outFile], quality === 'final' ? '256k' : '160k');
  } else {
    note = audio ? ', audio file missing' : ', no audio';
    ffrun(['-i', joined, '-c', 'copy', '-movflags', '+faststart', outFile]);
  }
  fs.rmSync(joined, { force: true });
  fs.rmSync(listFile, { force: true });
  fs.rmSync(serveDir, { recursive: true, force: true });

  const secs = (Date.now() - T0) / 1000;
  const info = probe(outFile);
  fs.appendFileSync(path.join(outDir, 'renders.jsonl'), JSON.stringify({ t: new Date().toISOString(), file: path.basename(outFile), quality, ratio, secs: Number(secs.toFixed(1)), bundle_s: bundled, segments: segs.length, rendered: todo.length, concurrency, size: `${info.width}x${info.height}`, duration: info.duration }) + '\n');
  // a preview is not "ready" for the user here: the director shows it after Claude's review (state.json stage)
  say('done', quality === 'final' ? 'Final video ready' : 'Cut rendered', { pct: 100 });
  console.log(`ok render: ${path.relative(process.cwd(), outFile) || outFile} (${info.duration.toFixed(1)} s, ${info.width}x${info.height}, ${secs.toFixed(0)} s, ${todo.length}/${segs.length} scenes rendered${note})`);
}
