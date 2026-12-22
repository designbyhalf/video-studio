#!/usr/bin/env node
// look.mjs <project> <style|mid|full|shots> [--scenes ids] [--plan] [--no-prerender] : the film's author looks at its
// own frames. One command per look: it refreshes the scene registry (shots-to-video.mjs), renders the stills in ONE
// render.mjs call (at most one bundle, reused while the code is unchanged), tiles them into one sheet and prints its path.
//   style   three stills (start, middle, end) of the given scenes (the first two scenes): the style check
//   mid     three stills of every finished scene; then the finished scenes' segments are pre-rendered in the background
//           (render.mjs --segments, under the render lock), so the preview later finds them cached
//   full    one still a second over the whole film, shot numbers burned in: the contact sheet (marks the check step)
//   shots   three stills of the scenes a feedback note touched
// full and shots also render two stills around every cut in range (a second "cuts" strip on the sheet) and print
// each cut where only the background is on screen.
// Stills of scenes go to out/stills/ (the page shows them as they come); the sheet is out/look-<kind>.jpg and
// out/look.jpg (the latest look).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { parseArgs, readJson, cli } from './lib/json.mjs';
import { isMain, projectDir, kitDir, studioHome } from './lib/paths.mjs';
import { run as ffrun } from './lib/ffmpeg.mjs';
import { emit } from './lib/events.mjs';
import { buildStep, readState } from './lib/state.mjs';
import { bundleKey, bundleReady } from './lib/bundle.mjs';
import { dailiesGrid, dailiesOrder } from './dailies.mjs';
import { emptyStillFile } from './checks.mjs';
import { cutFrames } from './lib/render-args.mjs';

const KINDS = ['style', 'mid', 'full', 'shots'];
const HELP = `usage: look.mjs <project> <${KINDS.join('|')}> [--scenes 1,2] [--plan] [--no-prerender]
  style: three stills of --scenes (default: the first two finished scenes); mid: of every finished scene, then the finished
  scenes are pre-rendered in the background; full: one still a second over the film (marks the check step); shots:
  three stills of --scenes. --plan prints what it would do (scenes, the render call, whether the bundle is reused).
  Prints "ok look: <kind>, N scenes, M stills, bundle reused|new -> out/look-<kind>.jpg".`;
const SAY = { style: 'Claude is looking at the first frames of the film', mid: 'Claude is looking at the finished scenes', full: 'Claude is looking at the whole film, one frame a second', shots: 'Claude is looking again at the shots it changed' };

/** How many looks a round may take. A look is a check, not a way of working: the author fixes in one pass and looks
 *  once. First build: style and mid twice each at most, then after the whole-film look two more looks of any kind.
 *  A round of notes: two looks. Counted per build (state.build.started), in out/.looks.json. */
export const LOOK_LIMITS = { style: 2, mid: 2, after_full: 2, revision: 2 };
/** -> { ok, why?, next } where next is the counter to save when the look runs. Pure, tested. */
export function lookAllowed(kind, counter = {}, { round = '', revision = false } = {}) {
  const c = counter.round === round ? { ...counter } : { round, style: 0, mid: 0, full: 0, after_full: 0, revision: 0 };
  const no = (why) => ({ ok: false, why, next: c });
  if (revision) {
    if ((c.revision ?? 0) >= LOOK_LIMITS.revision) return no(`${LOOK_LIMITS.revision} looks in this round of notes`);
    c.revision = (c.revision ?? 0) + 1;
  } else if (c.full > 0) {
    if (c.after_full >= LOOK_LIMITS.after_full) return no(`${LOOK_LIMITS.after_full} looks after the whole-film look`);
    c.after_full += 1;
  } else if (kind === 'full') c.full = 1;
  else if (kind === 'style' || kind === 'mid') {
    if (c[kind] >= LOOK_LIMITS[kind]) return no(`${LOOK_LIMITS[kind]} ${kind} looks`);
    c[kind] += 1;
  }
  return { ok: true, next: c };
}

/** The scenes a look covers: --scenes, else the finished ones (compiled or rendered on the page), else every shot
 *  whose scene file exists; style takes only the first two of them. */
export function lookScenes(dir, kind, given) {
  const shots = readJson(path.join(dir, 'shots.json'), {}).shots ?? [];
  if (given) return String(given).split(',').map((x) => x.trim()).filter(Boolean);
  // (a scene only seen in its file may not compile: it counts below, by its file, when nothing is checked yet)
  const done = new Set((readState(dir).build?.scenes ?? []).filter((x) => x.by !== 'files' && ['compiled', 'rendered'].includes(x.status)).map((x) => String(x.id)));
  let ids = shots.filter((s) => done.has(String(s.id))).map((s) => String(s.id));
  if (!ids.length) ids = shots.filter((s) => ['.tsx', '.ts', '.jsx', '.js'].some((e) => fs.existsSync(path.join(dir, 'custom', 'scenes', `${s.scene}${e}`)))).map((s) => String(s.id));
  return kind === 'style' ? ids.slice(0, 2) : ids;
}

/** What a look does: { kind, scenes, render: [args for render.mjs], sheet, bundle: 'reused' | 'new', key }. */
export function lookPlan(dir, kind, { scenes } = {}) {
  if (!KINDS.includes(kind)) throw new Error(`look: kind must be ${KINDS.join(', ')}`);
  const ids = kind === 'full' ? [] : lookScenes(dir, kind, scenes);
  if (kind !== 'full' && !ids.length) throw new Error('look: no finished scene to look at yet (check-scene.mjs marks a scene finished)');
  const render = kind === 'full'
    ? [dir, '--stills', '--every', '1', '--at', 'cuts', '--dir', path.join('look', 'full'), '--labels', '--reason', 'look: full']
    : [dir, '--stills', '--at', kind === 'shots' ? 'start,mid,end,cuts' : 'start,mid,end', '--scenes', ids.join(','), '--labels', '--reason', `look: ${kind}`];
  const key = bundleKey(path.join(kitDir(), 'remotion'), path.join(dir, 'custom'));
  return { kind, scenes: ids, render, sheet: path.join(dir, 'out', `look-${kind}.jpg`), bundle: bundleReady(studioHome(), key) ? 'reused' : 'new', key };
}

/** Tile stills into one sheet with ffmpeg (white gutters). */
function tile(files, out, { cols, rows, cellW, cellH }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vk-look-'));
  try {
    files.forEach((f, i) => fs.copyFileSync(f, path.join(tmp, `l-${String(i + 1).padStart(4, '0')}.png`)));
    ffrun(['-start_number', '1', '-i', path.join(tmp, 'l-%04d.png'), '-vf', `scale=${cellW}:${cellH},tile=${cols}x${rows}:padding=6:margin=6:color=white`, '-frames:v', '1', '-q:v', '3', out]);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
/** The cuts strip's title, drawn with boxes (no font needed): "CUTS" in 5x7 blocks. */
const GLYPHS = { C: ['01111', '10000', '10000', '10000', '10000', '10000', '01111'], U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'], S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'] };
const titleBoxes = (word, u) => [...word].flatMap((ch, i) => GLYPHS[ch].flatMap((row, y) => [...row].flatMap((bit, x) => (bit === '1' ? [`drawbox=x=${10 + (i * 6 + x) * u}:y=${u * 2 + y * u}:w=${u}:h=${u}:color=black:t=fill`] : []))));

/** Put a second, titled strip of the cut stills (three per cut: 6 and 2 frames before, 2 after) under the sheet. */
function addCutStrip(sheet, files, grid) {
  const cols = Math.max(3, grid.cols - (grid.cols % 3));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vk-cuts-'));
  try {
    const strip = path.join(tmp, 'strip.png'), out = path.join(tmp, 'out.jpg');
    tile(files, strip, { ...grid, cols, rows: Math.ceil(files.length / cols) });
    const W = grid.cols * grid.cellW + 6 * (grid.cols - 1) + 12;
    const u = 5, head = u * 11;
    ffrun(['-i', sheet, '-i', strip, '-filter_complex', `[1:v]scale=${W}:-2,pad=${W}:ih+${head}:0:${head}:white,${titleBoxes('CUTS', u).join(',')},format=yuvj420p[s];[0:v]format=yuvj420p[m];[m][s]vstack`, '-frames:v', '1', '-q:v', '3', out]);
    fs.copyFileSync(out, sheet);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

/** The empty cuts among the rendered cut stills: one line per cut, at the first empty still. */
export function emptyCutLines(cuts, isEmpty) {
  const lines = new Map();
  for (const c of cuts) if (!lines.has(c.shot) && isEmpty(c)) lines.set(c.shot, `empty at the cut into shot ${c.shot} (${c.t} s): only the background is on screen`);
  return [...lines.values()];
}

/** The box the burned-in shot number covers (Video.tsx ShotLabel), in the 160x90 the emptiness test reads. */
const labelMask = (video, id) => {
  const px = Math.round(video.height * 0.06);
  return { w: Math.ceil((px * (1 + 0.62 * String(id).length) * 160) / video.width) + 1, h: Math.ceil((px * 1.7 * 90) / video.height) + 1 };
};

/** The contact sheet's grid for n stills of a w x h film. */
export function contactGrid(n, w, h) {
  const cols = h > w ? (n > 24 ? 10 : 8) : n > 48 ? 8 : n > 20 ? 6 : 4;
  const rows = Math.max(1, Math.ceil(n / cols));
  const cellW = h > w ? 216 : 384;
  return { cols, rows, cellW, cellH: Math.round((cellW * h) / w / 2) * 2 };
}

if (isMain(import.meta.url)) cli(async (argv) => {
  const a = parseArgs(argv, { bool: ['plan', 'no-prerender'] });
  const [p, kind] = a._;
  if (!p || !kind) throw new Error(HELP.split('\n')[0]);
  const dir = projectDir(p);
  const KIT = kitDir();
  // the registry and video.json from the current code (cheap; the render needs them)
  const s2v = spawnSync(process.execPath, [path.join(KIT, 'remotion', 'shots-to-video.mjs'), dir], { encoding: 'utf8' });
  if (s2v.status !== 0) throw new Error(`look: shots-to-video failed: ${(s2v.stdout + s2v.stderr).split('\n').find((l) => /error/i.test(l)) ?? 'no output'}`);
  const warnings = (s2v.stdout + s2v.stderr).split('\n').filter((l) => /^warning: custom scene/.test(l));
  const plan = lookPlan(dir, kind, { scenes: a.scenes });
  if (a.plan) { console.log(JSON.stringify(plan)); return; }
  // the look limit: refused looks render nothing and exit 0, so the author closes instead of trying again
  const st = readState(dir);
  const looksFile = path.join(dir, 'out', '.looks.json');
  // a round of notes in a project whose state has no start time cannot be told from the next round: no limit there
  const noClock = st.build?.kind === 'revision' && !st.build?.started;
  const gate = noClock ? { ok: true, next: null } : lookAllowed(kind, readJson(looksFile, {}), { round: String(st.build?.started ?? st.build?.kind ?? ''), revision: st.build?.kind === 'revision' });
  if (!gate.ok) {
    console.log(`look: no more looks (${gate.why}). Nothing was rendered. Close now: finish your fixes, write review.json, and put anything you could not check in as an open note; the preview is checked again after it renders.`);
    return;
  }
  // notes the director left for the author since its last look (script changes asked for in words)
  const mt = (f) => { try { return fs.statSync(f).mtimeMs; } catch { return 0; } };
  const notesFile = path.join(dir, 'notes-for-author.md');
  const newNotes = mt(notesFile) > mt(path.join(dir, 'out', 'look.jpg'));
  if (kind === 'full') { try { buildStep(dir, 'check', 'active', { model: 'opus' }); } catch {} }
  try { emit(dir, 'build', 'progress', SAY[kind]); } catch {}
  const r = spawnSync(process.execPath, [path.join(KIT, 'scripts', 'render.mjs'), ...plan.render], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`look: the stills failed (${(r.stdout + r.stderr).split('\n').find((l) => /error/i.test(l)) ?? 'no output'})`);
  // only a look that rendered counts against the limit
  if (gate.next) { try { fs.mkdirSync(path.dirname(looksFile), { recursive: true }); fs.writeFileSync(looksFile, JSON.stringify(gate.next)); } catch {} }
  const video = readJson(path.join(dir, 'video.json'));
  let files, grid;
  if (kind === 'full') {
    const d = path.join(dir, 'out', 'look', 'full');
    files = fs.readdirSync(d).filter((f) => /^t-.*\.png$/.test(f)).sort().map((f) => path.join(d, f));
    grid = contactGrid(files.length, video.width, video.height);
  } else {
    const d = path.join(dir, 'out', 'stills');
    const want = new Set(plan.scenes);
    files = dailiesOrder(fs.readdirSync(d).filter((f) => want.has(/^scene-(.+)-[abc]-(start|mid|end)\.png$/.exec(f)?.[1])).map((f) => path.join(d, f)), video);
    const g = dailiesGrid(plan.scenes.length, video.width, video.height);
    grid = { cols: g.cols, rows: g.rows, cellW: g.cellW, cellH: g.cellH };
  }
  if (!files.length) throw new Error('look: no stills came back');
  tile(files, plan.sheet, grid);
  let cutReport = null, missing = 0;
  if (kind === 'full' || kind === 'shots') {
    const at = (c) => path.join(dir, 'out', 'look', 'cuts', `${c.name}.png`);
    const wanted = cutFrames(video, { scenes: kind === 'shots' ? new Set(plan.scenes) : null });
    const cuts = wanted.filter((c) => fs.existsSync(at(c)));
    missing = wanted.length - cuts.length;
    if (cuts.length) addCutStrip(plan.sheet, cuts.map(at), grid);
    // the shot on screen at a still's frame is the one its burned-in number names
    const shown = (f) => [...video.scenes].sort((a, b) => b.from - a.from).find((s) => f >= s.from)?.id ?? '';
    cutReport = emptyCutLines(cuts, (c) => emptyStillFile(at(c), labelMask(video, shown(c.frame))));
  }
  fs.copyFileSync(plan.sheet, path.join(dir, 'out', 'look.jpg'));
  let pre = '';
  if (kind === 'mid' && !a['no-prerender'] && readJson(path.join(dir, 'shots.json'), {}).shots?.length) {
    // the finished scenes' segments, rendered in the background while the author writes the rest (same bundle while
    // nothing changed; the render lock keeps it to one render at a time; a scene edited later renders again at the preview)
    fs.mkdirSync(path.join(dir, 'logs'), { recursive: true });
    const log = fs.openSync(path.join(dir, 'logs', 'prerender.log'), 'a');
    const child = spawn(process.execPath, [path.join(KIT, 'scripts', 'render.mjs'), dir, '--segments', plan.scenes.join(','), '--reason', 'pre-render: scenes finished at the midpoint look'], { detached: true, stdio: ['ignore', log, log] });
    child.unref();
    pre = `; pre-rendering scenes ${plan.scenes.join(',')} in the background`;
  }
  console.log(`ok look: ${kind}, ${kind === 'full' ? `${files.length} s of film` : `${plan.scenes.length} scene${plan.scenes.length === 1 ? '' : 's'}`}, ${files.length} stills, bundle ${plan.bundle}${pre} -> ${plan.sheet}`);
  if (cutReport) {
    for (const l of cutReport) console.log(l);
    if (missing) console.log(`look: ${missing} cut stills did not render, those cuts are not checked`);
    if (cutReport.length) console.log(`look: ${cutReport.length} empty cut${cutReport.length === 1 ? '' : 's'}`);
    else if (!missing) console.log('look: cuts ok');
  }
  for (const w of warnings) console.log(w);
  if (newNotes) console.log(`notes from the director: ${notesFile}`);
  const hs = (readJson(path.join(dir, 'helpers.json'), {}).requests ?? []).length;
  if (hs) console.log(`helpers: run helpers.mjs ${dir} list`);
}, HELP);
