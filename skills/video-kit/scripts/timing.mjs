#!/usr/bin/env node
// timing.mjs <project> [--json] [--no-save] : where the time went in a run, from <project>/logs/timing.jsonl.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs, readJson, cli } from './lib/json.mjs';
import { readTiming, summary, saveRun } from './lib/timing.mjs';
import { isMain, projectDir } from './lib/paths.mjs';

const HELP = `usage: timing.mjs <project> [--json] [--no-save]
  prints the total, the machine's time and the user's time (the stops, marked who "user"), the time per stage, then
  the workers, then every other task, sorted by time (build steps, workers, scenes, scripts, bundle, render) with how often it ran, and a
  "repeat:" line for anything run twice (a build step, worker or scene started twice, the same code bundled twice,
  more than 3 renders), and a "no reason:" line for every bundle built and every render or stills run that render.mjs
  logged without --reason. Also writes one line for this run to ~/.video-studio/timings.jsonl (no names: a hash of the project,
  shots, seconds of video, time per stage, step, script and worker), so runs can be compared. --no-save skips that.
  The log is written by events.mjs (stages, build steps, stops, workers, scenes) and by every kit script itself.`;
const fmt = (ms) => (ms >= 60000 ? `${Math.floor(ms / 60000)}m ${String(Math.round((ms % 60000) / 1000)).padStart(2, '0')}s` : `${(ms / 1000).toFixed(1)}s`);

/** The printed table's order: the workers first, then the rest (both by time, as given). A `draft` started and ended
 *  within a second is only a mark (the work was a worker's). Pure. */
export function tableRows(tasks) {
  const rows = [...tasks.filter((r) => r.what === 'worker'), ...tasks.filter((r) => r.what !== 'worker')];
  return rows.map((r) => (r.what === 'draft' && !r.open && r.ms < 1000 ? { ...r, markOnly: true } : r));
}

if (isMain(import.meta.url)) cli(async (argv) => {
  const a = parseArgs(argv, { bool: ['json', 'no-save'] });
  if (!a._[0]) throw new Error('usage: timing.mjs <project>');
  const dir = projectDir(a._[0]);
  const lines = readTiming(dir);
  if (!lines.length) throw new Error('no logs/timing.jsonl in this project yet');
  const s = summary(lines);
  const video = readJson(path.join(dir, 'video.json'), {});
  const facts = { shots: video.scenes?.length ?? readJson(path.join(dir, 'shots.json'), {}).shots?.length ?? null, video_s: video.duration && video.fps ? +(video.duration / video.fps).toFixed(1) : null };
  if (!a['no-save']) saveRun(dir, s, facts);
  if (a.json) { console.log(JSON.stringify({ ...facts, ...s }, null, 2)); return; }
  console.log(`total ${fmt(s.total_ms)}: machine ${fmt(s.machine_ms)}, user ${fmt(s.user_ms)}${facts.video_s ? `, for ${facts.video_s} s of video in ${facts.shots} shots` : ''}`);
  if (Object.keys(s.stages).length) console.log(`stages: ${Object.entries(s.stages).map(([k, v]) => `${k} ${fmt(v)}`).join(', ')}`);
  const w = Math.max(...s.tasks.map((r) => `${r.what} ${r.id}`.length), 10);
  console.log(`${'task'.padEnd(w)}  started   runs  time`);
  for (const r of tableRows(s.tasks)) console.log(`${`${r.what} ${r.id}`.padEnd(w)}  ${String(r.first).slice(11, 19)}  ${String(r.runs).padStart(4)}  ${r.open ? 'running' : fmt(r.ms)}${r.markOnly ? '  (mark only)' : ''}${r.who === 'user' ? '  (user)' : ''}${r.cached ? `  (${r.cached} from cache)` : ''}${r.models ? `  [${r.models.join(', ')}]` : ''}`);
  for (const r of s.repeats) console.log(`repeat: ${r}`);
  for (const u of s.unexplained) console.log(`no reason: ${u.what === 'bundle' ? 'a bundle' : `a ${u.id}`} at ${String(u.ts).slice(11, 19)} (pass --reason to render.mjs)`);
  console.log(`ok timing: ${s.tasks.length} tasks, ${fmt(s.total_ms)}, ${s.repeats.length} repeat${s.repeats.length === 1 ? '' : 's'}${s.unexplained.length ? `, ${s.unexplained.length} without a reason` : ''}`);
}, HELP);
