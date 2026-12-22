#!/usr/bin/env node
// resume.mjs <project> [--json] : where a run stopped and what to do next, from state.json and the files on disk.
// A session can die mid-build (a usage limit, a crash); /start on an existing project runs this first and carries on
// from the first step not finished, never from the brief. It changes nothing.
//   ok resume: next kit; done script,board; skip directions,music; todo build Phone,PlantCard; stale scene 3
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs, readJson, cli } from './lib/json.mjs';
import { isMain, projectDir } from './lib/paths.mjs';
import { openWork } from './lib/state.mjs';
import { corpus, density, footageLed } from './lib/board.mjs';

const HELP = `usage: resume.mjs <project> [--json]
  prints "ok resume: next <step>; done <steps>; skip <work>; todo <work>; stale <workers>". Steps: brief, brand,
  script, scenes, check, preview, feedback, revision, final, done (the storyboard flow: board, kit, dailies, fixes).
  "prep" is listed as done once the author has written a file in custom/.`;

const mtime = (f) => { try { return fs.statSync(f).mtimeMs; } catch { return 0; } };

/** -> { next, done: [steps], skip: [what not to redo], todo: [what is left in the next step], stale: [workers that died] } */
export function resumePlan(dir) {
  const f = (x) => path.join(dir, x);
  const has = (x) => fs.existsSync(f(x));
  const state = readJson(f('state.json'), {});
  const stage = state.stage ?? state.step ?? null;
  const steps = state.build?.steps ?? [];
  const stepDone = (id) => steps.some((s) => s.id === id && s.status === 'done');
  const done = [], skip = [], todo = [];
  const stale = openWork(dir).map((w) => `${w.what} ${w.id}`);
  const out = (next) => ({ next, stage, done, skip, todo, stale });

  if (!has('brief.json')) return out('brief');
  if (has('directions.json') && readJson(f('directions.json'), []).length >= 3) skip.push('directions');
  if (has('music/track.json')) skip.push('music');
  if (has('brand.json')) skip.push('brand-scout');
  if (has('look.md')) skip.push('look-scout');
  if (has('kit-spec.json')) skip.push('kit-spec');
  const approved = has('answers/brand.json') || ['build', 'feedback', 'final'].includes(stage);
  if (!approved) return out('brand');

  if (stage === 'final') { let outs = []; try { outs = fs.readdirSync(f('out')); } catch {} return out(outs.some((x) => x.startsWith('final-')) ? 'done' : 'final'); }
  if (stage === 'feedback') {
    if (state.build?.kind === 'revision' && steps.some((s) => s.status !== 'done')) { todo.push(...steps.filter((s) => s.status !== 'done').map((s) => s.id)); return out('revision'); }
    return out('feedback');
  }
  // a footage-led video: script, its shot list, the scenes, the look, fixes, preview (no storyboard, no kit)
  if (footageLed(readJson(f('brief.json'), {}))) {
    if (!readJson(f('script.json'), null)) return out('script');
    done.push('script');
    const sh = readJson(f('shots.json'), null);
    const sc = new Map((state.build?.scenes ?? []).map((x) => [String(x.id), x.status]));
    const left = (sh?.shots ?? []).filter((s) => !['compiled', 'rendered'].includes(sc.get(String(s.id)))).map((s) => s.id);
    if (!sh?.shots?.length) { todo.push('the shot list (story-writer mode shots)'); return out('scenes'); }
    if (!stepDone('scenes') && left.length) { todo.push(`shots ${left.join(',')}`); return out('scenes'); }
    done.push('scenes');
    if (!(readJson(f('review.json'), {}).round >= 1)) return out('dailies');
    done.push('dailies');
    if (!stepDone('fixes')) return out('fixes');
    done.push('fixes');
    return out(stepDone('preview') ? 'feedback' : 'preview');
  }
  // the author's build (the default): script, scenes, check, preview; the storyboard flow only when the build
  // says so (its steps) or an older project has a board and no steps
  const ids = steps.map((s) => s.id);
  const boardFlow = ids.includes('board') || ids.includes('kit') || (!ids.length && has('board.json'));
  if (!boardFlow) return authorPlan(dir, { f, has, steps, stepDone, done, skip, todo, out });
  // the build, step by step, from what is on disk (state.json may lag behind a worker that wrote its file and died)
  const script = readJson(f('script.json'), null);
  const scriptOk = !!script && (stepDone('script') || density(script, corpus(dir)).ok);
  if (!scriptOk) return out('script');
  done.push('script');
  const board = readJson(f('board.json'), null);
  const lint = readJson(f('board-lint.json'), null);
  const boardOk = !!board && (stepDone('board') || (lint?.pass && mtime(f('board-lint.json')) >= mtime(f('board.json'))));
  if (!boardOk) { if (board) todo.push('lint the board'); return out('board'); }
  done.push('board');
  // the kit: every planned part built and in kit.json; the sheet looked at
  const spec = readJson(f('kit-spec.json'), { parts: [] });
  const built = new Set((readJson(f('kit.json'), { parts: [] }).parts ?? []).map((p) => p.name));
  const given = new Set(fs.existsSync(f('logs')) ? fs.readdirSync(f('logs')).filter((x) => /^kit-.*\.broken\./.test(x)).map((x) => x.replace(/^kit-/, '').replace(/\.broken\..*$/, '')) : []);
  const missing = (spec.parts ?? []).map((p) => p.name).filter((n) => !built.has(n) && !given.has(n));
  if (built.size) skip.push(`kit parts ${[...built].join(',')}`);
  if (missing.length) { todo.push(`build ${missing.join(',')}`); return out('kit'); }
  if (!stepDone('kit')) { todo.push(has('out/kit-sheet.png') && mtime(f('out/kit-sheet.png')) >= mtime(f('kit.json')) ? 'look at the kit sheet' : 'render the kit sheet'); return out('kit'); }
  done.push('kit');
  // shots: data shots refined by animators (compiled on the page), custom shots written and compiled
  const shots = readJson(f('shots.json'), null);
  if (!shots?.from_board || mtime(f('shots.json')) < mtime(f('board.json'))) todo.push('board-to-shots');
  const sc = new Map((state.build?.scenes ?? []).map((x) => [String(x.id), x.status]));
  const left = (board.shots ?? []).filter((s) => !['compiled', 'rendered'].includes(sc.get(String(s.id)))).map((s) => s.id);
  const ready = (board.shots ?? []).filter((s) => !left.includes(s.id)).map((s) => s.id);
  if (ready.length) skip.push(`shots ${ready.join(',')}`);
  if (!stepDone('scenes') && (left.length || todo.length)) { if (left.length) todo.push(`shots ${left.join(',')}`); return out('scenes'); }
  done.push('scenes');
  const review = readJson(f('review.json'), {});
  if (!(review.round >= 1)) { todo.push(has('out/dailies.jpg') && mtime(f('out/dailies.jpg')) >= mtime(f('board.json')) ? 'look at the dailies' : 'render the dailies'); return out('dailies'); }
  done.push('dailies');
  if (!stepDone('fixes')) { const open = (review.notes ?? []).filter((n) => n.must_fix && n.status !== 'fixed').map((n) => n.shot); if (open.length) todo.push(`fix shots ${[...new Set(open)].join(',')}`); return out('fixes'); }
  done.push('fixes');
  if (!stepDone('preview')) return out('preview');
  done.push('preview');
  return out('feedback');
}

/** The author's build, from the files on disk: the shot list, the scenes the
 *  author finished (check-scene marks them compiled), the check, the preview. */
function authorPlan(dir, { f, has, steps, stepDone, done, skip, todo, out }) {
  const script = readJson(f('script.json'), null);
  if (!script || !(stepDone('script') || density(script, corpus(dir)).ok)) return out('script');
  done.push('script');
  if (has('author-pack.md')) skip.push('author pack');
  if (has('public/recordings/recordings.json')) skip.push('site recordings');
  const shots = readJson(f('shots.json'), null)?.shots ?? [];
  if (!shots.length) { todo.push('script-shots.mjs (seed the shot list)', 'author-pack.mjs', 'start the author'); return out('scenes'); }
  const custom = f('custom');
  const shared = (() => { try { return fs.readdirSync(custom, { withFileTypes: true }).filter((e) => e.isFile() && !e.name.startsWith('.') && !/^index\.tsx?$/.test(e.name) && /\.(tsx?|jsx?)$/.test(e.name)).map((e) => e.name); } catch { return []; } })();
  const sc = new Map((readJson(f('state.json'), {}).build?.scenes ?? []).map((x) => [String(x.id), x.status]));
  const left = shots.filter((s) => !['compiled', 'rendered'].includes(sc.get(String(s.id)))).map((s) => s.id);
  const ready = shots.filter((s) => !left.includes(s.id)).map((s) => s.id);
  if (shared.length) skip.push(`shared ${shared.join(',')}`);
  if (ready.length) skip.push(`scenes ${ready.join(',')}`);
  // prep (reading the site) is over once the author has written anything: a shared file or a scene
  const written = (() => { try { return fs.readdirSync(path.join(custom, 'scenes')).some((n) => !n.startsWith('_') && /\.(tsx?|jsx?)$/.test(n)); } catch { return false; } })();
  if (steps.some((s) => s.id === 'prep') && (stepDone('prep') || shared.length || written)) done.push('prep');
  if (!stepDone('scenes') && !shared.length && left.length === shots.length) { todo.push('start the author'); return out('scenes'); }
  if (!stepDone('scenes') && left.length) { todo.push(`scenes ${left.join(',')}`); return out('scenes'); }
  done.push('scenes');
  if (!stepDone('check')) { todo.push('the author\'s look at the whole film (look.mjs full)'); return out('check'); }
  done.push('check');
  if (!stepDone('preview')) return out('preview');
  done.push('preview');
  return out('feedback');
}

if (isMain(import.meta.url)) cli(async (argv) => {
  const a = parseArgs(argv, { bool: ['json'] });
  const dir = projectDir(a._[0]);
  if (!fs.existsSync(dir)) throw new Error(`resume: no project at ${dir}`);
  const r = resumePlan(dir);
  if (a.json) { console.log(JSON.stringify(r)); return; }
  const part = (k, v) => (v.length ? `; ${k} ${v.join(', ')}` : '');
  console.log(`ok resume: next ${r.next}${part('done', r.done)}${part('skip', r.skip)}${part('todo', r.todo)}${part('stale', r.stale)}`);
}, HELP);
