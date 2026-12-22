// Scene progress read from the files, the stills around cuts and their emptiness test, and the helpers/timing output.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmpDir, rm } from './helpers.mjs';
import { sceneStatesFromFiles, syncScenesFromFiles, buildStart, buildScenes, buildScene, readState, openWork, buildStep, percent, SETTLE_MS } from '../lib/state.mjs';
import { heartbeat } from '../events.mjs';
import { readTiming } from '../lib/timing.mjs';
import { cutFrames, stillFrames, stillPath, checkRenderArgs } from '../lib/render-args.mjs';
import { emptyStill } from '../checks.mjs';
import { emptyCutLines } from '../look.mjs';
import { waitLines } from '../helpers.mjs';
import { tableRows } from '../timing.mjs';

const sc = (id, status = 'pending') => ({ id: String(id), status });
const f = (mtime, size = 10) => ({ mtime, size });

test('scene state from files: seen, then settled; never backwards, old and empty files ignored', () => {
  const now = 1e6;
  const at = (files, opts, scenes = [sc(1), sc(2)]) => sceneStatesFromFiles(scenes, files, { now, ...opts });
  assert.deepEqual(at({ 1: f(now - 1000) }), [{ id: '1', to: 'writing' }]);
  assert.deepEqual(at({ 1: f(now - SETTLE_MS - 5) }), [{ id: '1', to: 'writing' }], 'rested, but nothing newer and no look');
  assert.deepEqual(at({ 1: f(now - 60000), 2: f(now - 1000) }), [{ id: '1', to: 'compiled' }, { id: '2', to: 'writing' }]);
  assert.deepEqual(at({ 1: f(now - 60000) }, { looked: true }), [{ id: '1', to: 'compiled' }]);
  assert.deepEqual(at({ 1: f(now - 60000) }, { looked: now - 90000 }), [{ id: '1', to: 'writing' }], 'a look from before the file');
  assert.deepEqual(at({ 1: f(now - 60000, 0) }), []);
  assert.deepEqual(at({ 1: f(now - 60000) }, { since: now - 1000 }), [], 'left from an earlier build');
  assert.deepEqual(at({ 1: f(now - 1000), 2: f(now - 1000) }, {}, [sc(1, 'compiled'), sc(2, 'rendered')]), []);
  assert.deepEqual(at({ 1: f(now - 1000) }, {}, [{ ...sc(1, 'writing'), by: 'files' }]), []);
  assert.deepEqual(at({ 1: f(now - 60000) }, { looked: true }, [{ ...sc(1, 'writing'), fixing: true }]), []);
});

function project() {
  const d = tmpDir('progress');
  fs.writeFileSync(path.join(d, 'state.json'), '{}');
  fs.writeFileSync(path.join(d, 'shots.json'), JSON.stringify({ shots: [{ id: 1, scene: 's01' }, { id: 2, scene: 's02' }] }));
  fs.mkdirSync(path.join(d, 'custom', 'scenes'), { recursive: true });
  buildStart(d, 'first');
  buildScenes(d, [{ id: 1 }, { id: 2 }]);
  return d;
}
const write = (d, name) => fs.writeFileSync(path.join(d, 'custom', 'scenes', `${name}.tsx`), 'export default () => null;\n');
const scenes = (d) => readState(d).build.scenes.map((x) => x.status);

test('files move build.scenes, log scene-file times, and late author marks never pull back or block', () => {
  const d = project();
  try {
    write(d, 's01'); write(d, 's02');
    const t = fs.statSync(path.join(d, 'custom', 'scenes', 's02.tsx')).mtimeMs;
    fs.utimesSync(path.join(d, 'custom', 'scenes', 's01.tsx'), new Date(t + 1), new Date(t + 1));
    syncScenesFromFiles(d, { now: t + 1000 });
    assert.deepEqual(scenes(d), ['writing', 'writing']);
    const stamp = fs.statSync(path.join(d, 'state.json')).mtimeMs;
    syncScenesFromFiles(d, { now: t + 2000 });
    assert.equal(fs.statSync(path.join(d, 'state.json')).mtimeMs, stamp, 'nothing new: state.json untouched');
    syncScenesFromFiles(d, { now: t + SETTLE_MS + 100 });
    assert.deepEqual(scenes(d), ['writing', 'compiled'], 's01 is the newest and no look yet');
    const b = readState(d).build;
    assert.equal(b.steps.find((s) => s.id === 'scenes').n, 1);
    assert.deepEqual(openWork(d), []);
    for (const id of [1, 2]) buildScene(d, id, 'writing'); // the author reports everything at the end
    assert.deepEqual(scenes(d), ['writing', 'compiled']);
    for (const id of [1, 2]) buildScene(d, id, 'compiled');
    assert.deepEqual(scenes(d), ['compiled', 'compiled']);
    assert.deepEqual(openWork(d), []);
    const marks = readTiming(d).filter((e) => e.what === 'scene-file').map((e) => `${e.id} ${e.phase}`);
    assert.deepEqual(marks.sort(), ['1 end', '1 start', '2 end', '2 start']);
    assert.ok(!readTiming(d).some((e) => e.what === 'fix'));
    buildStep(d, 'check', 'done');
    assert.deepEqual(syncScenesFromFiles(d), []);
  } finally { rm(d); }
});

test('scene-file times come from the file, also when the author had already said writing', async () => {
  const d = project();
  try {
    buildScene(d, 1, 'writing');
    write(d, 's01');
    await new Promise((r) => setTimeout(r, 60));
    syncScenesFromFiles(d, { now: Date.now() + SETTLE_MS + 100 });
    syncScenesFromFiles(d, { now: Date.now() + SETTLE_MS + 100 });
    buildStep(d, 'check', 'active');
    syncScenesFromFiles(d, { now: Date.now() + SETTLE_MS + 100 });
    buildScene(d, 1, 'compiled');
    assert.deepEqual(openWork(d), []);
    const end = readTiming(d).find((e) => e.what === 'scene-file' && e.phase === 'end');
    assert.ok(end.ms >= 50, `ms ${end.ms}`);
  } finally { rm(d); }
});

test('a new build does not count the files left from the last one', () => {
  const d = project();
  try {
    write(d, 's01');
    const old = new Date(Date.now() - 3600e3);
    fs.utimesSync(path.join(d, 'custom', 'scenes', 's01.tsx'), old, old);
    assert.deepEqual(syncScenesFromFiles(d), []);
    assert.deepEqual(scenes(d), ['pending', 'pending']);
  } finally { rm(d); }
});

const video = { fps: 30, width: 1920, height: 1080, duration: 300, scenes: [{ id: 1, from: 0, dur: 100 }, { id: 2, from: 100, dur: 100 }, { id: 3, from: 200, dur: 100 }] };

test('cut frames: 4 before and 2 after each cut, only those touching the looked-at shots', () => {
  assert.deepEqual(cutFrames(video).map((c) => `${c.name}@${c.frame}`), ['cut-2-a@96', 'cut-2-c@102', 'cut-3-a@196', 'cut-3-c@202']);
  assert.deepEqual([...new Set(cutFrames(video, { scenes: new Set(['1']) }).map((c) => c.shot))], ['2']);
  assert.equal(stillFrames(video, { at: ['cuts'], every: 1 }).filter((x) => x.name.startsWith('cut-')).length, 4);
  assert.ok(!stillFrames(video, { every: 1 }).some((x) => x.name.startsWith('cut-')));
  assert.equal(stillPath('/p/out/stills', '/p/out', 'cut-2-a'), path.join('/p/out', 'look', 'cuts', 'cut-2-a.png'));
  assert.ok(checkRenderArgs(['/p', '--stills', '--every', '1', '--at', 'cuts'], { usage: 'u' }).args);
});

test('a still is empty when only the background is there, whatever the burned-in number covers', () => {
  const buf = Buffer.alloc(160 * 90 * 3);
  const box = (x0, y0, w, h, v) => { for (let y = y0; y < y0 + h; y++) buf.fill(v, 3 * (y * 160 + x0), 3 * (y * 160 + x0 + w)); };
  box(0, 0, 160, 90, 180);
  box(2, 2, 10, 7, 0); // the label
  assert.equal(emptyStill(buf), false);
  assert.equal(emptyStill(buf, { w: 14, h: 11 }), true);
  box(70, 40, 20, 12, 20);
  assert.equal(emptyStill(buf, { w: 14, h: 11 }), false);
  const cuts = cutFrames(video);
  assert.deepEqual(emptyCutLines(cuts, (c) => c.shot === '3' && c.frame < 200), ['empty at the cut into shot 3 (6.53 s): only the background is on screen']);
});

const steps = (d) => readState(d).build.steps.map((s) => `${s.id}:${s.status}`);

test('prep: starts when the script is done, ends at the first scene written or found', () => {
  const d = project();
  try {
    buildStep(d, 'script', 'done');
    assert.deepEqual(steps(d).slice(0, 3), ['script:done', 'prep:active', 'scenes:pending']);
    assert.match(heartbeat(d, -1), /^Still building the pieces from the site \(/);
    buildScene(d, 1, 'reading');
    assert.equal(steps(d)[1], 'prep:active');
    write(d, 's02');
    syncScenesFromFiles(d);
    assert.deepEqual(steps(d).slice(1, 3), ['prep:done', 'scenes:active']);
  } finally { rm(d); }
  const e = project();
  try {
    buildStep(e, 'prep', 'active');
    buildScene(e, 1, 'writing');
    assert.deepEqual(steps(e).slice(1, 3), ['prep:done', 'scenes:active']);
  } finally { rm(e); }
});

test('builds without prep keep their weights', () => {
  const s = (ids) => ids.map((id) => ({ id, status: id === 'script' || id === 'scenes' ? 'done' : 'pending' }));
  assert.equal(percent(s(['script', 'scenes', 'check', 'preview'])), 70);
  assert.equal(percent(s(['script', 'prep', 'scenes', 'check', 'preview'])), 36);
});

test('helpers wait and timing table', () => {
  assert.equal(waitLines([], false), null);
  assert.deepEqual(waitLines([], true), ['done: the author is finished']);
  assert.deepEqual(waitLines([{ id: 'a' }], true), ['requests: a', '{"id":"a"}']);
  const rows = tableRows([{ what: 'stage', id: 'build', ms: 9e5 }, { what: 'worker', id: 'w', ms: 5e5 }, { what: 'draft', id: 'script', ms: 58 }]);
  assert.deepEqual(rows.map((r) => [r.what, !!r.markOnly]), [['worker', false], ['stage', false], ['draft', true]]);
});

test('look limit: style and mid twice, two looks after the whole-film look, two per round of notes, a new build starts again', async () => {
  const { lookAllowed } = await import('../look.mjs');
  let c = {};
  const go = (kind, o = { round: 'r1' }) => { const r = lookAllowed(kind, c, o); if (r.ok) c = r.next; return r.ok; };
  assert.deepEqual([go('style'), go('style'), go('style')], [true, true, false]);
  assert.deepEqual([go('mid'), go('full')], [true, true]);
  assert.deepEqual([go('shots'), go('full'), go('shots'), go('style')], [true, true, false, false]);
  assert.match(lookAllowed('shots', c, { round: 'r1' }).why, /2 looks after the whole-film look/);
  assert.equal(go('style', { round: 'r2' }), true); // a new build
  c = {};
  const rev = { round: 'n1', revision: true };
  assert.deepEqual([go('shots', rev), go('shots', rev), go('shots', rev)], [true, true, false]);
  assert.equal(go('shots', { round: 'n2', revision: true }), true);
});
