#!/usr/bin/env node
// site-record.mjs <url> [--project P] [--brand-dir DIR] : 1 to 3 short, perfectly smooth clips of the real site, for
// the film to use as footage. Real-time screen capture stutters, so the page runs on a virtual clock: a script
// injected before any of the page's own code replaces performance.now, Date, setTimeout/setInterval and
// requestAnimationFrame, and pauses every CSS animation and transition and seeks it by hand. The recorder then steps
// the clock exactly 1/fps s, screenshots the frame, and repeats; ffmpeg encodes the frames.
//   hero      the page from the moment it loads (its load animations), held on the first screen; a loader or splash
//             makes it last until the loader is gone and 1 s more (6 s at most), and the clip gets "loader": true
//   scroll    a slow eased scroll down the home page and a beat of rest at the end
//   sections  up to 5 sections of the page (from site-sections.mjs: --sections <index.json>), each a 2.5 s clip of the
//             section scrolling into view from just below the screen, so its scroll reveal plays, then a hold
//   interact  one interaction on an element (--interact hover:<selector> or click:<selector>), then its result
// Uses the engine's headless browser (else Chrome), --budget seconds in all (default 60). If the site cannot be
// recorded (blocked, no browser, no ffmpeg), it prints "ok site-record: skipped (<why>)" and exits 0: the film
// carries on with screenshots and the saved source.
// Clips: <out>/<clip>.mp4 and <out>/recordings.json { url, clips: [{ id, file, what, seconds, fps, size }] }, where
// <out> is --out, else <brand-dir>/recordings (assets.mjs copies it into P/public/recordings), and with --project
// also P/public/recordings.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs, readJson, writeJson, cli } from './lib/json.mjs';
import { isMain, projectDir } from './lib/paths.mjs';
import { run as ffrun } from './lib/ffmpeg.mjs';
import { findChrome, openBrowser } from './site-source.mjs';
import { loaderInPage } from './site-sections.mjs';
import { withLock } from './lib/events.mjs';

const HELP = `usage: site-record.mjs <url> [--project P] [--brand-dir DIR] [--out DIR] [--clips hero,scroll,sections,interact]
                       [--sections <sections index.json>]
                       [--seconds 3] [--fps 30] [--size 1440x900] [--scale 1] [--interact hover:<sel>|click:<sel>]
                       [--budget 90] [--chrome path]
  records the site on a virtual clock, one exact frame at a time. Default clips: hero and scroll (interact when
  --interact is given; sections when --sections is given or <brand-dir>/refs/sections/index.json exists: one 2.5 s
  clip <section id>.mp4 for up to 5 sections, never the hero or footer, and each section's "clip" is set in the index). Prints "ok site-record: 2 clips (hero 3 s, scroll 4 s) -> <dir>" or "ok site-record: skipped (why)".`;
const CLIPS = ['hero', 'scroll', 'sections', 'interact'];
const SECTION_ORDER = ['problem', 'solution', 'process', 'features', 'proof', 'testimonials', 'pricing'];
const SECTION_SECONDS = 2.5;
const LOADER_CAP = 6;
const WHAT = { hero: 'the home page as it loads, its first screen', scroll: 'a slow scroll down the home page', interact: 'one interaction on the page and its result' };

/** The clock shim, injected into the page before its own scripts (also run in tests with fake globals).
 *  win.__vclock.step(ms): advance virtual time, fire due timers in order, run the frame callbacks once, seek animations. */
export function vclock(win, startMs) {
  if (win.__vclock) return win.__vclock;
  const RealDate = win.Date;
  const start = Number.isFinite(startMs) ? startMs : RealDate.now();
  let now = 0, seq = 0, rafSeq = 0;
  const timers = new Map();
  let rafs = new Map();
  const define = (o, k, v) => { try { Object.defineProperty(o, k, { value: v, configurable: true, writable: true }); } catch { try { o[k] = v; } catch {} } };
  if (win.performance) define(win.performance, 'now', () => now);
  class VDate extends RealDate {
    constructor(...a) { if (a.length === 0) super(start + now); else super(...a); }
    static now() { return start + now; }
  }
  win.Date = VDate;
  win.setTimeout = (fn, ms = 0, ...args) => { const id = ++seq; timers.set(id, { id, at: now + Math.max(0, Number(ms) || 0), fn, args, every: 0, seq: id }); return id; };
  win.setInterval = (fn, ms = 0, ...args) => { const id = ++seq; const every = Math.max(1, Number(ms) || 0); timers.set(id, { id, at: now + every, fn, args, every, seq: id }); return id; };
  win.clearTimeout = (id) => { timers.delete(id); };
  win.clearInterval = (id) => { timers.delete(id); };
  win.requestAnimationFrame = (fn) => { const id = ++rafSeq; rafs.set(id, fn); return id; };
  win.cancelAnimationFrame = (id) => { rafs.delete(id); };
  const seen = new WeakMap();
  const ended = new WeakSet();
  let seeked = false;
  const seek = () => {
    const doc = win.document;
    if (!doc || typeof doc.getAnimations !== 'function') return;
    for (const a of doc.getAnimations()) {
      // an animation already running at the first frame starts at the clock's zero (the page's load animations are
      // recorded from their start); one met later keeps the time it had; from then on each moves only with the clock
      if (!seen.has(a)) { seen.set(a, seeked ? now - (Number(a.currentTime) || 0) : 0); try { a.pause(); } catch {} }
      try {
        a.currentTime = now - seen.get(a);
        // a paused animation never says it ended, and a loader waits for that to leave
        const end = a.effect?.getComputedTiming?.().endTime;
        if (!ended.has(a) && Number.isFinite(end) && now - seen.get(a) >= end && typeof a.finish === 'function') { ended.add(a); a.finish(); }
      } catch {}
    }
    seeked = true;
  };
  const step = (ms) => {
    const until = now + Math.max(0, Number(ms) || 0);
    for (let guard = 0; guard < 100000; guard++) {
      let next = null;
      for (const t of timers.values()) if (t.at <= until && (!next || t.at < next.at || (t.at === next.at && t.seq < next.seq))) next = t;
      if (!next) break;
      now = Math.max(now, next.at);
      if (next.every) { next.at += next.every; next.seq = ++seq; } else timers.delete(next.id);
      try { if (typeof next.fn === 'function') next.fn(...next.args); } catch {}
    }
    now = until;
    const cbs = [...rafs.values()];
    rafs = new Map();
    for (const fn of cbs) { try { fn(now); } catch {} }
    seek();
    return now;
  };
  win.__vclock = { step, now: () => now, timers: () => timers.size, frames: () => rafs.size };
  return win.__vclock;
}

/** Which sections get a clip: by kind in the order problem, solution, process, features, proof, testimonials, pricing,
 *  then the others (never loader, hero or footer); at most `max`. Returned in page order (the page is recorded top to bottom). */
export function pickSectionClips(list = [], max = 5) {
  const rank = (k) => { const i = SECTION_ORDER.indexOf(k); return i < 0 ? SECTION_ORDER.length : i; };
  return list.filter((s) => s && !['hero', 'footer', 'loader'].includes(s.kind) && s.id)
    .map((s, i) => ({ s, i })).sort((a, b) => rank(a.s.kind) - rank(b.s.kind) || (a.s.n ?? a.i) - (b.s.n ?? b.i)).slice(0, max)
    .map((x) => x.s).sort((a, b) => (a.n ?? 0) - (b.n ?? 0));
}
/** Whether the hero clip is done before frame i: at its normal length when no loader was seen; with one, 1 s after the
 *  loader left; 6 s at most. */
export function heroDone(i, { fps, seconds, sawLoader = false, goneAt = null }) {
  if (!sawLoader) return i >= Math.round(seconds * fps);
  return i >= LOADER_CAP * fps || (goneAt != null && i >= goneAt + fps);
}
/** Scroll position at t of a section clip: rest 0.25 s with the section just below the screen, ease in and out until its
 *  top is `inset` px below the top, hold. y0 = top of the section minus the viewport height. */
export function sectionScrollAt(t, T, y0, y1) {
  const a = 0.25, b = Math.min(T - 0.5, a + 1.5);
  const k = Math.min(1, Math.max(0, (t - a) / (b - a)));
  return Math.round(y0 + (y1 - y0) * (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2));
}
const listOf = (j) => (Array.isArray(j) ? j : Array.isArray(j?.sections) ? j.sections : []);

/** The scroll position at t of a T-second clip over maxY px: rest 0.4 s, ease in and out, rest at the end. */
export function scrollAt(t, T, maxY) {
  const a = 0.4, b = Math.max(a + 0.1, T - 0.5);
  const k = Math.min(1, Math.max(0, (t - a) / (b - a)));
  return Math.round(maxY * (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2));
}

/** Arguments, checked: { url, clips, seconds, fps, width, height, scale, budget, interact, project, brandDir, out, chrome } */
export function recordArgs(argv) {
  const a = parseArgs(argv);
  const url = a._[0];
  if (!url || !/^(https?|file):\/\//i.test(url)) throw new Error('site-record: give the site\'s URL (http, https or file)');
  const known = ['_', 'project', 'brand-dir', 'out', 'clips', 'seconds', 'fps', 'size', 'scale', 'interact', 'budget', 'chrome', 'sections'];
  for (const k of Object.keys(a)) if (!known.includes(k)) throw new Error(`site-record: unknown flag --${k}`);
  let interact = null;
  if (a.interact) {
    const m = /^(hover|click):(.+)$/.exec(String(a.interact));
    if (!m) throw new Error('site-record: --interact takes hover:<selector> or click:<selector>');
    interact = { kind: m[1], selector: m[2] };
  }
  const brandDir0 = a['brand-dir'] ? path.resolve(a['brand-dir']) : null;
  const sectionsFile = a.sections ? path.resolve(a.sections) : [brandDir0 && path.join(brandDir0, 'refs', 'sections', 'index.json'), a.project && path.join(projectDir(a.project), 'site-sections.json')].filter(Boolean).find((f) => listOf(readJson(f, [])).length) ?? null;
  const clips = a.clips ? String(a.clips).split(',').map((x) => x.trim()).filter(Boolean) : ['hero', 'scroll', ...(sectionsFile ? ['sections'] : []), ...(interact ? ['interact'] : [])];
  for (const c of clips) if (!CLIPS.includes(c)) throw new Error(`site-record: unknown clip "${c}" (${CLIPS.join(', ')})`);
  if (clips.length > 4) throw new Error('site-record: 4 kinds of clip at most');
  if (clips.includes('sections') && !sectionsFile) throw new Error('site-record: the sections clip needs --sections <index.json> (from site-sections.mjs)');
  if (clips.includes('interact') && !interact) throw new Error('site-record: the interact clip needs --interact hover:<selector> or click:<selector>');
  const num = (k, d, lo, hi) => { const v = a[k] == null ? d : Number(a[k]); if (!Number.isFinite(v) || v < lo || v > hi) throw new Error(`site-record: --${k} must be between ${lo} and ${hi}`); return v; };
  const size = /^(\d{3,4})x(\d{3,4})$/.exec(String(a.size ?? '1440x900'));
  if (!size) throw new Error('site-record: --size is WIDTHxHEIGHT, e.g. 1440x900');
  if (!a.out && !a['brand-dir'] && !a.project) throw new Error('site-record: say where the clips go (--brand-dir, --project or --out)');
  return { url, clips, interact, seconds: num('seconds', 3, 1, 8), fps: num('fps', 30, 12, 60), width: +size[1], height: +size[2], scale: num('scale', 1, 1, 3),
    budget: num('budget', 90, 5, 300), sectionsFile, project: a.project ? projectDir(a.project) : null, brandDir: a['brand-dir'] ? path.resolve(a['brand-dir']) : null,
    out: a.out ? path.resolve(a.out) : null, chrome: a.chrome ?? null };
}
/** How long each clip runs: the scroll a second longer than the others. */
export const clipSeconds = (clip, s) => (clip === 'scroll' ? s + 1 : s);

const encode = (dir, file, fps) => ffrun(['-framerate', String(fps), '-i', path.join(dir, 'f-%05d.jpg'), '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', '-movflags', '+faststart', file]);

const loaderState = (ev) => ev(`(${loaderInPage})()`).catch(() => ({ blocking: false, present: false }));
/** Step the clock one second, then on while a loader is still up (8 virtual seconds in all at most); after a loader,
 *  2 s more for the page to reveal itself. No frames kept. */
async function passLoader(ev, step, fps) {
  let saw = (await loaderState(ev)).blocking;
  for (let i = 0; i < 8 * fps; i++) {
    await ev(`window.__vclock.step(${step})`);
    if (i % 6 !== 5) continue;
    const l = await loaderState(ev);
    saw ||= l.blocking;
    if (i >= fps - 1 && !l.present) break; // gone, its exit animation too
  }
  if (saw) for (let i = 0; i < 2 * fps; i++) await ev(`window.__vclock.step(${step})`);
}

/** One page load, then each picked section in page order: jump to just before it, scroll it in, hold. */
async function recordSections(b, o, deadline, tmp, made) {
  const picks = pickSectionClips(listOf(readJson(o.sectionsFile, [])), 5);
  if (!picks.length) return;
  const { targetId } = await b.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId: sid } = await b.send('Target.attachToTarget', { targetId, flatten: true });
  await b.send('Page.enable', {}, sid);
  await b.send('Emulation.setDeviceMetricsOverride', { width: o.width, height: o.height, deviceScaleFactor: o.scale, mobile: false }, sid);
  await b.send('Page.addScriptToEvaluateOnNewDocument', { source: `(${vclock})(window, Date.now());` }, sid);
  const loaded = b.once('Page.loadEventFired', Math.max(1000, Math.min(15000, deadline - Date.now() - 5000)));
  await b.send('Page.navigate', { url: o.url }, sid);
  await loaded;
  const ev = async (expr) => { const r = await b.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }, sid); if (r.exceptionDetails) throw new Error(`in the page: ${r.exceptionDetails.text}`); return r.result.value; };
  if (!(await ev('!!window.__vclock'))) throw new Error('the virtual clock did not install');
  await ev('document.fonts ? document.fonts.ready.then(() => true) : true').catch(() => {});
  const step = 1000 / o.fps;
  await passLoader(ev, step, o.fps);
  const T = SECTION_SECONDS;
  for (const sec of picks) {
    if (Date.now() > deadline - 8000) break; // keep the clips already made
    const top = await ev(`(() => { let el = null; try { el = document.querySelector(${JSON.stringify(sec.selector || '')}); } catch {} const t = el ? el.getBoundingClientRect().top + scrollY : ${Number(sec.top) || 0}; return Math.round(t); })()`);
    const vh = o.height;
    const y0 = Math.max(0, top - vh), y1 = Math.max(0, top - 80);
    await ev(`window.scrollTo(0, ${y0})`);
    for (let i = 0; i < 4; i++) await ev(`window.__vclock.step(${step})`); // settle, no frames kept
    const dir = path.join(tmp, sec.id);
    fs.mkdirSync(dir);
    const n = Math.round(T * o.fps);
    let kept = 0;
    for (let i = 0; i < n; i++) {
      if (Date.now() > deadline - 2000) break;
      await ev(`window.scrollTo(0, ${sectionScrollAt(i / o.fps, T, y0, y1)})`);
      await ev(`window.__vclock.step(${step})`);
      const shot = await b.send('Page.captureScreenshot', { format: 'jpeg', quality: 90 }, sid);
      fs.writeFileSync(path.join(dir, `f-${String(i).padStart(5, '0')}.jpg`), Buffer.from(shot.data, 'base64'));
      kept++;
    }
    if (kept < o.fps) continue;
    const file = path.join(tmp, `${sec.id}.mp4`);
    encode(dir, file, o.fps);
    made.push({ id: sec.id, file: `${sec.id}.mp4`, what: `the ${sec.kind} section scrolling in: ${sec.heading ?? ''}`, seconds: +(kept / o.fps).toFixed(2), fps: o.fps, size: [o.width * o.scale, o.height * o.scale], section: sec.id, path: file });
  }
  await b.send('Target.closeTarget', { targetId }).catch(() => {});
}

/** Set each recorded section's clip in the index files and the brand.json lists (`recordingsPath` is relative to the
 *  folder that holds recordings/). */
export function setClips(file, ids) {
  if (!fs.existsSync(file)) return false;
  const apply = (j) => { const list = listOf(j); for (const e of list) if (ids.has(e.id)) e.clip = `recordings/${e.id}.mp4`; return j; };
  withLock(file, () => { const j = readJson(file, null); if (j) writeJson(file, apply(j)); });
  return true;
}

async function record(o) {
  const deadline = Date.now() + o.budget * 1000;
  const exe = findChrome(o.chrome);
  if (!exe) throw new Error('no headless browser (install the engine first)');
  const b = await openBrowser(exe, deadline, { width: o.width, height: o.height });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vs-site-record-'));
  const made = [];
  try {
    for (const clip of o.clips) {
      if (Date.now() > deadline - 3000) break;
      if (clip === 'sections') { try { await recordSections(b, o, deadline, tmp, made); } catch (e) { if (!made.length) throw e; } continue; }
      const { targetId } = await b.send('Target.createTarget', { url: 'about:blank' });
      const { sessionId: sid } = await b.send('Target.attachToTarget', { targetId, flatten: true });
      await b.send('Page.enable', {}, sid);
      await b.send('Emulation.setDeviceMetricsOverride', { width: o.width, height: o.height, deviceScaleFactor: o.scale, mobile: false }, sid);
      await b.send('Page.addScriptToEvaluateOnNewDocument', { source: `(${vclock})(window, Date.now());` }, sid);
      const loaded = b.once('Page.loadEventFired', Math.max(1000, Math.min(15000, deadline - Date.now() - 5000)));
      await b.send('Page.navigate', { url: o.url }, sid);
      await loaded;
      const ev = async (expr) => { const r = await b.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }, sid); if (r.exceptionDetails) throw new Error(`in the page: ${r.exceptionDetails.text}`); return r.result.value; };
      if (!(await ev('!!window.__vclock'))) throw new Error('the virtual clock did not install');
      await ev('document.fonts ? document.fonts.ready.then(() => true) : true').catch(() => {});
      const step = 1000 / o.fps;
      const T = clipSeconds(clip, o.seconds);
      // hero starts at load; the others let the page settle first (one virtual second and past any loader, no frames kept)
      if (clip !== 'hero') await passLoader(ev, step, o.fps);
      const maxY = clip === 'scroll' ? await ev(`Math.max(0, Math.min(document.documentElement.scrollHeight - innerHeight, innerHeight * 3))`) : 0;
      let target = null;
      if (clip === 'interact') {
        target = await ev(`(() => { const el = document.querySelector(${JSON.stringify(o.interact.selector)}); if (!el) return null; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
        if (!target) throw new Error(`no element matches ${o.interact.selector}`);
      }
      const dir = path.join(tmp, clip);
      fs.mkdirSync(dir);
      const n = Math.round(T * o.fps);
      let kept = 0, sawLoader = false, goneAt = null;
      for (let i = 0; clip === 'hero' ? !heroDone(i, { fps: o.fps, seconds: T, sawLoader, goneAt }) : i < n; i++) {
        if (Date.now() > deadline - 2000) break;
        if (clip === 'hero' && goneAt == null) {
          const l = await loaderState(ev);
          if (l.blocking) sawLoader = true;
          else if (sawLoader && !l.present) goneAt = i;
        }
        const t = i / o.fps;
        if (clip === 'scroll') await ev(`window.scrollTo(0, ${scrollAt(t, T, maxY)})`);
        if (clip === 'interact' && i === Math.round(0.5 * o.fps)) {
          await b.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: target.x, y: target.y }, sid);
          if (o.interact.kind === 'click') {
            await b.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: target.x, y: target.y, button: 'left', clickCount: 1 }, sid);
            await b.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: target.x, y: target.y, button: 'left', clickCount: 1 }, sid);
          }
        }
        await ev(`window.__vclock.step(${i > 0 ? step : 0})`); // frame 0 too: the animations are paused on the clock
        const shot = await b.send('Page.captureScreenshot', { format: 'jpeg', quality: 90 }, sid);
        fs.writeFileSync(path.join(dir, `f-${String(i).padStart(5, '0')}.jpg`), Buffer.from(shot.data, 'base64'));
        kept++;
      }
      await b.send('Target.closeTarget', { targetId }).catch(() => {});
      if (kept < o.fps) continue; // under a second is not worth a clip
      const file = path.join(tmp, `${clip}.mp4`);
      encode(dir, file, o.fps);
      made.push({ id: clip, file: `${clip}.mp4`, what: clip === 'interact' ? `${o.interact.kind} on ${o.interact.selector}` : WHAT[clip], seconds: +(kept / o.fps).toFixed(2), fps: o.fps, size: [o.width * o.scale, o.height * o.scale], ...(goneAt != null ? { loader: true } : {}), path: file });
    }
    if (!made.length) throw new Error('no clip could be recorded in the time');
    const outs = [o.out ?? (o.brandDir ? path.join(o.brandDir, 'recordings') : null), o.project ? path.join(o.project, 'public', 'recordings') : null].filter(Boolean);
    for (const d of [...new Set(outs)]) {
      fs.mkdirSync(d, { recursive: true });
      for (const c of made) fs.copyFileSync(c.path, path.join(d, c.file));
      // clips an earlier run made (the hero, or other sections) stay when their file is still there
      const old = listOf({ sections: readJson(path.join(d, 'recordings.json'), {}).clips }).filter((c) => c.file && fs.existsSync(path.join(d, c.file)) && !made.some((m) => m.id === c.id));
      fs.writeFileSync(path.join(d, 'recordings.json'), JSON.stringify({ url: o.url, recorded: new Date().toISOString(), clips: [...old, ...made.map(({ path: _p, ...c }) => c)] }, null, 2));
    }
    const ids = new Set(made.filter((c) => c.section).map((c) => c.id));
    if (ids.size) for (const f of [o.sectionsFile, o.brandDir && path.join(o.brandDir, 'refs', 'sections', 'index.json'), o.brandDir && path.join(o.brandDir, 'brand.json'), o.project && path.join(o.project, 'brand.json'), o.project && path.join(o.project, 'site-sections.json')].filter(Boolean)) {
      try { setClips(f, ids); } catch {}
    }
    return { made, dirs: [...new Set(outs)] };
  } finally { b.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
}

if (isMain(import.meta.url)) cli(async (argv) => {
  const o = recordArgs(argv);
  let r;
  try { r = await record(o); } catch (e) {
    console.log(`ok site-record: skipped (${String(e.message || e).split('\n')[0].slice(0, 160)})`);
    return;
  }
  console.log(`ok site-record: ${r.made.length} clip${r.made.length === 1 ? '' : 's'} (${r.made.map((c) => `${c.id} ${c.seconds} s`).join(', ')}) -> ${r.dirs.join(', ')}`);
}, HELP).then(() => {
  // a Chrome helper can hold the browser's pipe for 20 s after everything is done: do not wait for it
  setTimeout(() => process.exit(), 1500).unref();
});
