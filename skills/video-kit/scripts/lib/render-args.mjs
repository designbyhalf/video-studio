// Shared argument rules for render.mjs and render-hf.mjs: unknown flags, missing values and bad choices are errors,
// so a typo never starts a full render. Also the frame list for --stills.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from './json.mjs';

/** checkRenderArgs(argv, {usage, bool, value}) -> {args} or {error}. */
export function checkRenderArgs(argv, { usage, bool = [], value = [] }) {
  const B = ['fresh', 'warm', 'stills', 'help', 'labels', ...bool];
  const V = ['quality', 'scenes', 'ratio', 'at', 'video', 'dir', 'reason', 'every', 'segments', ...value];
  const args = parseArgs(argv, { bool: B });
  for (const k of Object.keys(args)) {
    if (k === '_') continue;
    if (!B.includes(k) && !V.includes(k)) return { error: `unknown flag --${k}. ${usage}` };
    if (V.includes(k) && (args[k] === undefined || String(args[k]).startsWith('--'))) return { error: `--${k} needs a value` };
  }
  if (args.quality && !['preview', 'final'].includes(args.quality)) return { error: '--quality must be preview or final' };
  if (args.at) for (const a of String(args.at).split(',')) if (!['start', 'mid', 'end', 'transitions', 'cuts'].includes(a)) return { error: `--at takes start, mid, end and/or transitions (or cuts), not "${a}"` };
  for (const k of ['at', 'dir', 'labels', 'every']) if (args[k] && !args.stills) return { error: `--${k} only goes with --stills` };
  if (args.every != null && !(Number(args.every) > 0)) return { error: '--every takes seconds between stills, e.g. 1' };
  if (args.segments && (args.stills || args.warm || args.frames || args.quality === 'final')) return { error: '--segments renders preview segments into the cache only: not with --stills, --warm, --frames or --quality final' };
  if (args.warm && args.stills) return { error: 'use --warm or --stills, not both' };
  if (!args.help && !args._[0] && !args.warm) return { error: usage };
  return { args };
}

/** Stills around the cuts: 6 and 2 frames before and 2 after each. With `scenes`, only the cuts into or out of
 *  them. Names cut-<shot cut into>-<a|b|c>. -> [{ frame, name, shot, t }] */
export function cutFrames(video, { scenes = null } = {}) {
  const fps = video.fps || 30;
  const list = [...video.scenes].sort((a, b) => a.from - b.from);
  return list.flatMap((s, i) => {
    if (!i || (scenes && !scenes.has(String(s.id)) && !scenes.has(String(list[i - 1].id)))) return [];
    return [['a', -4], ['c', 2]].map(([k, d]) => { // two stills a cut: just before it and just after
      const frame = Math.max(0, Math.min(video.duration - 1, s.from + d));
      return { frame, name: `cut-${s.id}-${k}`, shot: String(s.id), t: +(frame / fps).toFixed(2) };
    });
  });
}

/** Where a still is written: cut stills apart (out/look/cuts), so the page's filmstrip never shows them. */
export const stillPath = (dir, outDir, name) => path.join(name.startsWith('cut-') ? path.join(outDir, 'look', 'cuts') : dir, `${name}.png`);

/** Frames for --stills: each scene's middle ("mid") and each entry transition's midpoint ("transitions").
 *  Names start with the scene id (scene-<id>-mid, scene-<id>-in-<type>): the studio page reads the first number as the scene.
 *  `every` (seconds): one still every that many seconds over the whole film instead (the contact sheet), named
 *  t-<seconds, 4 digits and one decimal>, e.g. t-0012.0. */
export function stillFrames(video, { at = ['mid', 'transitions'], scenes = null, every = null } = {}) {
  const cuts = at.includes('cuts') ? cutFrames(video, { scenes }) : [];
  const fps = video.fps || 30;
  const out = [];
  if (every > 0) {
    const step = Math.max(1, Math.round(every * fps));
    // the first still a few frames in (frame 0 can be mid-entrance), the last a few frames before the end
    for (let f = Math.min(3, video.duration - 1); f < video.duration; f += step) out.push({ frame: f, name: `t-${(f / fps).toFixed(1).padStart(6, '0')}` });
    const lastF = Math.max(0, video.duration - 4);
    if (out.length && lastF - out.at(-1).frame > step / 2) out.push({ frame: lastF, name: `t-${(lastF / fps).toFixed(1).padStart(6, '0')}` });
    return [...out, ...cuts];
  }
  for (const s of [...video.scenes].sort((a, b) => a.from - b.from)) {
    if (scenes && !scenes.has(String(s.id))) continue;
    // dailies: start (just after the entry transition), middle, end (a few frames before the cut)
    const enter = s.in?.type && s.in.type !== 'cut' ? s.in.dur ?? (s.in.ms ? Math.round((s.in.ms * fps) / 1000) : 0) : 0;
    const last = Math.max(0, (s.dur || 1) - 1);
    if (at.includes('start')) out.push({ frame: Math.min(video.duration - 1, s.from + Math.min(last, enter + 1)), name: `scene-${s.id}-a-start` });
    if (at.includes('transitions') && s.in?.type && s.in.type !== 'cut' && s.from > 0) {
      const d = s.in.dur ?? (s.in.ms ? Math.round((s.in.ms * fps) / 1000) : 0);
      if (d > 0) out.push({ frame: Math.min(video.duration - 1, s.from + Math.floor(d / 2)), name: `scene-${s.id}-in-${s.in.type}` });
    }
    if (at.includes('mid')) out.push({ frame: Math.min(video.duration - 1, s.from + Math.floor((s.dur || 1) / 2)), name: at.includes('start') ? `scene-${s.id}-b-mid` : `scene-${s.id}-mid` });
    if (at.includes('end')) out.push({ frame: Math.min(video.duration - 1, s.from + Math.max(0, last - 3)), name: `scene-${s.id}-c-end` });
  }
  return [...out, ...cuts];
}

/** Clear out/stills before a --stills run: everything, or with --scenes only those scenes' stills, so separate
 *  --scenes runs add up. */
export function clearStills(dir, only, outDir = path.dirname(dir)) {
  fs.rmSync(path.join(outDir, 'look', 'cuts'), { recursive: true, force: true });
  if (!only) fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  if (only) for (const f of fs.readdirSync(dir)) if ([...only].some((id) => f.startsWith(`scene-${id}-`))) fs.rmSync(path.join(dir, f), { force: true });
}
