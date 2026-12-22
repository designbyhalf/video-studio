import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { spawnSync, spawn } from 'node:child_process';
import { tmpDir, rm } from './helpers.mjs';
import { percent, normalizeReview } from '../lib/state.mjs';

const script = path.resolve(import.meta.dirname, '..', 'events.mjs');
const sh = (...a) => spawnSync(process.execPath, [script, ...a], { encoding: 'utf8' });
const state = (d) => JSON.parse(fs.readFileSync(path.join(d, 'state.json'), 'utf8'));
const review = (d) => JSON.parse(fs.readFileSync(path.join(d, 'review.json'), 'utf8'));

const BOARD = 'script,board,kit,scenes,dailies,fixes,preview';

test('build steps: a first build has the author\'s five steps, statuses and percent move forward, other keys survive', () => {
  const d = tmpDir('state');
  try {
    assert.match(sh('state', d, 'engine=remotion', 'files.brief=brief.json', 'choices.music=true').stdout, /^ok state: engine, files\.brief, choices\.music/);
    assert.match(sh('stage', d, 'build').stdout, /^ok stage: build/);
    let s = state(d);
    assert.equal(s.stage, 'build');
    assert.equal(s.step, 'build');
    assert.equal(s.engine, 'remotion');
    assert.equal(s.choices.music, true);
    assert.deepEqual(s.build.steps.map((x) => x.id), ['script', 'prep', 'scenes', 'check', 'preview']);
    assert.deepEqual(s.build.steps.map((x) => x.label), ['Storyboard', 'Building the pieces', 'Scenes', "Claude's look", 'Preview']);
    assert.deepEqual(s.build.steps[3], { id: 'check', label: "Claude's look", status: 'pending' });
    assert.equal(s.build.kind, 'first');
    assert.equal(s.build.percent, 0);
    assert.match(sh('build', d, 'scenes', 'active', '--n', '3', '--of', '6', '--model', 'opus').stdout, /^ok build: scenes active, first, 58%/);
    s = state(d);
    assert.deepEqual(s.build.steps.slice(0, 3).map((x) => x.status), ['done', 'done', 'active']);
    assert.deepEqual([s.build.steps[2].n, s.build.steps[2].of], [3, 6]);
    assert.equal(timing(d).find((x) => x.what === 'build' && x.id === 'scenes' && x.phase === 'start').model, 'opus', 'the step\'s model is logged');
    assert.equal(s.files.brief, 'brief.json');
    assert.ok(!Number.isNaN(Date.parse(s.updated)));
    sh('build', d, 'scenes', 'done');
    assert.equal(state(d).build.steps[2].n, 6);
    assert.match(sh('build', d, 'nope', 'done').stdout, /^error: step "nope"/);
    assert.match(sh('build', d, 'board', 'done').stdout, /^error: step "board" is not in this first build/, 'the storyboard flow\'s steps only with --steps');
    assert.match(sh('build', d, 'check', 'half').stdout, /^error: bad status/);
    assert.match(sh('state', d, 'stage=feedback').stdout, /^error: set stage with the stage and build commands/);
    assert.match(sh('stage', d, 'party').stdout, /^error: bad stage/);
  } finally { rm(d); }
});

test('feedback opens after every step of the author\'s build; the storyboard flow also needs its review round', () => {
  const a = tmpDir('stategate-author');
  try {
    sh('build', a, 'start');
    sh('build', a, 'check', 'done');
    assert.match(sh('stage', a, 'feedback').stdout, /^error: feedback needs a finished build: preview not done/);
    sh('build', a, 'preview', 'done');
    assert.match(sh('stage', a, 'feedback').stdout, /^ok stage: feedback/, 'the author\'s own look is the check step: no separate review round');
  } finally { rm(a); }
  const d = tmpDir('stategate');
  try {
    assert.match(sh('stage', d, 'feedback').stdout, /^error: feedback needs a finished build/);
    sh('build', d, 'start', '--steps', BOARD);
    sh('build', d, 'dailies', 'done');
    let r = sh('stage', d, 'feedback');
    assert.equal(r.status, 1);
    assert.match(r.stdout, /^error: feedback needs a finished build: fixes, preview not done/);
    sh('build', d, 'preview', 'done');
    assert.equal(state(d).build.percent, 100);
    assert.match(sh('stage', d, 'feedback').stdout, /^error: feedback needs the review round/);
    assert.notEqual(state(d).stage, 'feedback');
    fs.writeFileSync(path.join(d, 'review.json'), JSON.stringify({ round: 1, notes: [] }));
    assert.match(sh('stage', d, 'feedback').stdout, /^ok stage: feedback/);
    assert.equal(state(d).stage, 'feedback');
  } finally { rm(d); }
});

test('a revision has its own steps and kind, and returns to feedback without a new review round', () => {
  const d = tmpDir('staterev');
  try {
    assert.match(sh('build', d, 'start', '--kind', 'revision').stdout, /^ok build: start, revision, 0%/);
    let s = state(d);
    assert.equal(s.build.kind, 'revision');
    assert.deepEqual(s.build.steps.map((x) => x.id), ['board', 'scenes', 'preview']);
    assert.equal(s.build.steps[0].label, 'Your notes');
    assert.equal(s.build.steps[2].label, 'New cut');
    assert.match(sh('build', d, 'dailies', 'active').stdout, /^error: step "dailies" is not in this revision build/);
    sh('build', d, 'preview', 'done');
    assert.match(sh('stage', d, 'feedback').stdout, /^ok stage: feedback/);
    assert.deepEqual(state(d).build.steps.map((x) => x.status), ['done', 'done', 'done']);
    sh('build', d, 'start', '--kind', 'revision', '--steps', 'scenes,cut,review,preview');
    assert.deepEqual(state(d).build.steps.map((x) => x.id), ['scenes', 'cut', 'review', 'preview']);
    assert.match(sh('build', d, 'start', '--kind', 'third').stdout, /^error: bad kind/);
  } finally { rm(d); }
});

test('percent counts done steps whole and an active step by n/of', () => {
  assert.equal(percent([{ id: 'script', status: 'done' }, { id: 'scenes', status: 'active', n: 1, of: 4 }, { id: 'dailies', status: 'pending' }]), 29);
  assert.equal(percent([{ id: 'script', status: 'done' }, { id: 'scenes', status: 'active', n: 2, of: 4 }, { id: 'check', status: 'pending' }, { id: 'preview', status: 'pending' }]), 39);
  assert.equal(percent([{ id: 'script', status: 'done' }, { id: 'world', status: 'done' }, { id: 'scenes', status: 'active', n: 2, of: 4 }, { id: 'check', status: 'pending' }, { id: 'preview', status: 'pending' }]), 46, 'an older build with its world step still counts');
  assert.equal(percent([{ id: 'script', status: 'active' }, { id: 'shots', status: 'pending' }]), 5, 'an active step counts a tenth, never 0');
  assert.equal(percent([{ id: 'scenes', status: 'active' }, { id: 'cut', status: 'pending' }], [{ pct: 70 }, { pct: 90 }]), 67);
  assert.equal(percent([]), 0);
});

test('review.json: old keys are read, notes get ids and a status, and notes are marked fixed', () => {
  const d = tmpDir('review');
  try {
    assert.match(sh('review', d, 'fixed', 'must').stdout, /^error: no review\.json yet/);
    fs.writeFileSync(path.join(d, 'review.json'), JSON.stringify({ version: 'preview-v1', notes: [
      { t: 3.9, t2: 5.2, shot: 2, must_fix: true, kind: 'creative', text: 'Reads as a slide' },
      { id: 'n7', t0: 8, shot: 4, must_fix: false, text: 'Motif missing' },
      { id: 'n9', t0: 12, t1: 13, shot: 5, must_fix: true, text: 'Cut does not join' },
    ] }));
    assert.match(sh('review', d, 'normalize').stdout, /^ok review: round 1, 3 notes, 3 open/);
    let r = review(d);
    assert.deepEqual(r.notes[0], { shot: 2, must_fix: true, kind: 'creative', text: 'Reads as a slide', id: 'n1', t0: 3.9, t1: 5.2, status: 'open' });
    assert.deepEqual([r.notes[1].t0, r.notes[1].t1], [8, 8]);
    assert.match(sh('review', d, 'fixed', 'n1').stdout, /^ok review: 1 fixed, 2 open/);
    assert.equal(review(d).pass, false, 'a must-fix is still open');
    assert.match(sh('review', d, 'fixed', 'must').stdout, /^ok review: 2 fixed, 1 open/);
    r = review(d);
    assert.deepEqual(r.notes.map((x) => x.status), ['fixed', 'open', 'fixed']);
    assert.equal(r.pass, true);
    assert.equal(r.round, 1);
    assert.match(sh('review', d, 'fixed', 'zz').stdout, /^error: no note "zz"/);
  } finally { rm(d); }
  assert.equal(normalizeReview({ round: 2, notes: [{ text: 'x', status: 'fixed' }] }).notes[0].status, 'fixed');
});

const timing = (d) => fs.readFileSync(path.join(d, 'logs', 'timing.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

test('per-scene progress: statuses give pct, the scenes step counts them, percent never runs backwards', () => {
  const d = tmpDir('scenes');
  try {
    sh('stage', d, 'build');
    sh('build', d, 'start', '--steps', BOARD);
    sh('build', d, 'board', 'done');
    assert.equal(state(d).build.percent, 13);
    assert.match(sh('build', d, 'scene', '1', 'reading', '--label', 'The comb opens').stdout, /^ok build: scene 1 reading, \d+%/);
    sh('build', d, 'scene', '2', 'writing');
    sh('build', d, 'scenes', 'active');
    let b = state(d).build;
    assert.deepEqual(b.scenes, [{ id: '1', label: 'The comb opens', status: 'reading', pct: 25 }, { id: '2', label: 'Scene 2', status: 'writing', pct: 70 }]);
    assert.equal(b.percent, Math.round((32 + 62 * 0.475) / 136 * 100), 'script, board and kit done (scenes active), scenes by their pct');
    sh('build', d, 'scene', '1', 'compiled');
    sh('build', d, 'scene', '2', 'compiled');
    b = state(d).build;
    assert.deepEqual([b.steps[3].n, b.steps[3].of], [2, 2]);
    const high = b.percent;
    sh('build', d, 'scene', '2', 'writing'); // a fix: the scene goes back, the bar does not
    assert.equal(state(d).build.scenes[1].status, 'writing');
    assert.equal(state(d).build.percent, high);
    assert.match(sh('build', d, 'dailies', 'active', '--pct', '50').stdout, /^error: build dailies active refused: fix 2 still at work/);
    assert.match(sh('build', d, 'dailies', 'active', '--pct', '50', '--force').stdout, /^ok build: dailies active, first, 74%/);
    assert.match(sh('build', d, 'scene', '2', 'dancing').stdout, /^error: bad scene status/);
    const t = timing(d).filter((x) => x.what === 'scene' && x.id === '1');
    assert.deepEqual(t.map((x) => x.phase), ['start', 'end']);
    assert.ok(t[1].ms >= 0);
  } finally { rm(d); }
});

test('a round ends only when its workers are back: fixes done, cut and preview are refused while a fix is open', () => {
  const d = tmpDir('openwork');
  try {
    sh('stage', d, 'build');
    sh('build', d, 'start', '--steps', BOARD);
    for (const id of ['3', '4']) { sh('build', d, 'scene', id, 'reading'); sh('build', d, 'scene', id, 'compiled'); }
    sh('build', d, 'fixes', 'active');
    sh('build', d, 'scene', '3', 'writing');
    sh('build', d, 'scene', '4', 'writing');
    sh('build', d, 'scene', '3', 'compiled');
    assert.match(sh('build', d, 'fixes', 'done').stdout, /^error: build fixes done refused: fix 4 still at work/);
    assert.match(sh('build', d, 'preview', 'active').stdout, /^error: build preview active refused: fix 4/);
    // render.mjs refuses the same way (checked before it reads video.json)
    const r = spawnSync(process.execPath, [path.join(path.dirname(script), 'render.mjs'), d, '--quality', 'preview'], { encoding: 'utf8' });
    assert.match(r.stdout, /^error: render refused: fix 4 still at work/);
    // a re-check of a rendered scene is not a new run, and a scene set aside as broken is finished
    sh('build', d, 'scene', '4', 'compiled');
    assert.match(sh('build', d, 'fixes', 'done').stdout, /^ok build: fixes done/);
    fs.writeFileSync(path.join(d, 'shots.json'), JSON.stringify({ shots: [{ id: 5, scene: 's05' }] }));
    sh('build', d, 'scene', '5', 'reading');
    assert.match(sh('build', d, 'preview', 'active').stdout, /^error: .*scene 5/);
    fs.mkdirSync(path.join(d, 'logs'), { recursive: true });
    fs.writeFileSync(path.join(d, 'logs', 's05.broken.tsx'), '');
    assert.match(sh('build', d, 'preview', 'active').stdout, /^ok build: preview active/);
    const ends = timing(d).filter((x) => x.what === 'scene' && x.id === '3' && x.phase === 'end');
    sh('build', d, 'scene', '3', 'rendered');
    sh('build', d, 'scene', '3', 'compiled');
    assert.equal(timing(d).filter((x) => x.what === 'scene' && x.id === '3' && x.phase === 'end').length, ends.length, 'no bogus second run');
  } finally { rm(d); }
});

test('parallel workers reporting scenes at once lose nothing', async () => {
  const d = tmpDir('scenespar');
  try {
    sh('stage', d, 'build');
    await Promise.all(Array.from({ length: 8 }, (_, i) => new Promise((res) => spawn(process.execPath, [script, 'build', d, 'scene', String(i + 1), 'writing']).on('close', res))));
    const b = state(d).build;
    assert.equal(b.scenes.length, 8);
    assert.ok(b.scenes.every((x) => x.pct === 70));
  } finally { rm(d); }
});

test('the stage only moves forward unless forced', () => {
  const d = tmpDir('stagemono');
  try {
    sh('stage', d, 'brief');
    sh('stage', d, 'brand');
    sh('stage', d, 'build');
    const r = sh('stage', d, 'brand');
    assert.equal(r.status, 0);
    assert.match(r.stdout, /^ok stage: kept build/);
    assert.equal(state(d).stage, 'build');
    assert.equal(state(d).step, 'build');
    assert.match(sh('stage', d, 'brand', '--force').stdout, /^ok stage: brand/);
    assert.equal(state(d).stage, 'brand');
    const st = timing(d).filter((x) => x.what === 'stage');
    assert.deepEqual(st.slice(0, 5).map((x) => `${x.id} ${x.phase}`), ['brief start', 'brief end', 'brand start', 'brand end', 'build start']);
  } finally { rm(d); }
});

test('timing log: stops are the user\'s time, workers and scripts log, timing.mjs sums and flags repeats', () => {
  const d = tmpDir('timing');
  const home = tmpDir('timinghome');
  const env = { ...process.env, VIDEO_STUDIO_HOME: home };
  const run = (...a) => spawnSync(process.execPath, a, { encoding: 'utf8', env });
  try {
    sh('stage', d, 'brief');
    sh('start', d, 'brief', '--who', 'user');
    sh('end', d, 'brief');
    assert.match(sh('time', d, 'worker', 'brand-scout', 'start').stdout, /^ok time: worker brand-scout start/);
    sh('time', d, 'worker', 'brand-scout', 'end');
    sh('time', d, 'worker', 'brand-scout', 'start');
    sh('time', d, 'worker', 'brand-scout', 'end');
    sh('stage', d, 'build');
    sh('build', d, 'script', 'active');
    sh('build', d, 'script', 'done');
    // a kit script logs its own run when its arguments name a project
    fs.writeFileSync(path.join(d, 'shots.json'), JSON.stringify({ shots: [] }));
    run(path.resolve(import.meta.dirname, '..', 'shots-lint.mjs'), d, '--history', path.join(d, 'none'));
    const lines = timing(d);
    const stop = lines.filter((x) => x.what === 'stop');
    assert.deepEqual(stop.map((x) => [x.id, x.phase, x.who]), [['brief', 'start', 'user'], ['brief', 'end', 'user']]);
    const lint = lines.filter((x) => x.what === 'script' && x.id === 'shots-lint');
    assert.deepEqual(lint.map((x) => x.phase), ['start', 'end']);
    assert.ok(lint[1].ms >= 0 && lint[1].error, 'a failed run is logged with its error');
    assert.ok(lines.some((x) => x.what === 'build' && x.id === 'script' && x.phase === 'end' && x.ms >= 0));
    const t = run(path.resolve(import.meta.dirname, '..', 'timing.mjs'), d);
    assert.match(t.stdout, /^total .*: machine .*, user /);
    assert.match(t.stdout, /^stages: brief /m);
    assert.match(t.stdout, /^stop brief .*\(user\)$/m);
    assert.match(t.stdout, /^repeat: worker brand-scout started 2 times/m);
    assert.match(t.stdout, /^ok timing: \d+ tasks, .*, 1 repeat$/m);
    run(path.resolve(import.meta.dirname, '..', 'timing.mjs'), d);
    const saved = fs.readFileSync(path.join(home, 'timings.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(saved.length, 1, 'one line per run, rewritten');
    assert.ok(saved[0].stages.brief >= 0 && saved[0].workers['brand-scout'] >= 0 && saved[0].user_ms >= 0);
    assert.ok(!JSON.stringify(saved[0]).includes(path.basename(d)), 'no project name');
  } finally { rm(d); rm(home); }
});

test('heartbeat: says who is still writing once the page has been quiet, nothing when all are back', async () => {
  const { heartbeat } = await import('../events.mjs');
  const d = tmpDir('heartbeat');
  try {
    sh('stage', d, 'build');
    sh('build', d, 'start', '--steps', BOARD);
    sh('build', d, 'scene', '3', 'reading');
    assert.equal(heartbeat(d, 60), null, 'the page just heard from the worker');
    assert.match(heartbeat(d, 0), /^Still writing scene 3 \(\d+ s\)$/);
    assert.match(fs.readFileSync(path.join(d, 'events.jsonl'), 'utf8'), /"step":"build","kind":"progress","msg":"Still writing scene 3/);
    sh('build', d, 'scene', '3', 'compiled');
    assert.equal(heartbeat(d, 0), null);
    assert.match(sh('heartbeat', d, '--watch', '--grace', '0').stdout, /^ok heartbeat: every worker is back/);
    // the author's build: between scenes nothing is open, but the active step keeps the page alive
    sh('build', d, 'start');
    sh('build', d, 'script', 'active', '--model', 'opus');
    assert.match(heartbeat(d, 0), /^Still writing the storyboard \(\d+ s\)$/);
    sh('build', d, 'scene', '1', 'writing');
    assert.match(heartbeat(d, 0), /^Still writing scene 1 /);
    sh('build', d, 'scene', '1', 'compiled');
    sh('build', d, 'check', 'active');
    assert.match(heartbeat(d, 0), /^Still looking over the whole film/);
    sh('build', d, 'preview', 'done');
    assert.equal(heartbeat(d, 0), null, 'the build is over');
    assert.match(sh('heartbeat', d, '--watch', '--grace', '0').stdout, /^ok heartbeat: every worker is back/);
  } finally { rm(d); }
});

test('older builds with a world step still work; a world call on a build without it is accepted and ignored', () => {
  const d = tmpDir('oldworld');
  try {
    sh('build', d, 'start', '--steps', 'script,world,scenes,check,preview');
    assert.match(sh('build', d, 'world', 'active').stdout, /^ok build: world active/);
    sh('build', d, 'scene', '1', 'writing');
    assert.deepEqual(state(d).build.steps.map((x) => x.status), ['done', 'done', 'active', 'pending', 'pending']);
    sh('build', d, 'start');
    assert.match(sh('build', d, 'world', 'active', '--model', 'opus').stdout, /^ok build: world/);
    assert.deepEqual(state(d).build.steps.map((x) => x.status), ['pending', 'pending', 'pending', 'pending', 'pending']);
    sh('build', d, 'scene', '1', 'writing');
    assert.deepEqual(state(d).build.steps.map((x) => x.status), ['done', 'done', 'active', 'pending', 'pending']);
  } finally { rm(d); }
});
