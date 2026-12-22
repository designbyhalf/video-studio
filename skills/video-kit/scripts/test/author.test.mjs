// The author's build: the shot list from the script, the author pack, the look (one bundle at most, reused while
// the code is unchanged), the render lock, helpers, and reasons on every bundle and render.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { tmpDir, rm } from './helpers.mjs';
import { writeAuthorProject, SCRIPT, BEATS } from './fixtures-author.mjs';
import { seed, sync, snapTime, roleOf } from '../script-shots.mjs';
import { buildAuthorPack, beatTable, pictureLine, sectionLines } from '../author-pack.mjs';
import { bundleKey, hashDir } from '../lib/bundle.mjs';
import { acquireRenderLock, lockHolder } from '../lib/render-lock.mjs';
import { stillFrames, checkRenderArgs } from '../lib/render-args.mjs';
import { summary, unexplainedRuns } from '../lib/timing.mjs';

const S = path.resolve(import.meta.dirname, '..');
const KIT = path.resolve(S, '..');
const sh = (env, s, ...a) => spawnSync(process.execPath, [path.join(S, s), ...a], { encoding: 'utf8', env: { ...process.env, ...env } });
const J = (d, f) => JSON.parse(fs.readFileSync(path.join(d, f), 'utf8'));

test('script-shots: one scene per script shot, cuts moved onto the music, words as fields t1.., roles guessed', () => {
  assert.deepEqual(snapTime(2.1, BEATS), { t: 2, on: 'bar' });
  assert.deepEqual(snapTime(5.9, BEATS), { t: 6, on: 'bar' });
  assert.deepEqual(snapTime(3.3, BEATS), { t: 3.5, on: 'beat' });
  assert.deepEqual(snapTime(3.3, {}), { t: 3.3, on: null });
  assert.equal(roleOf('sprout.app', 0), 'url');
  assert.equal(roleOf('4,200', 1), 'number');
  assert.equal(roleOf('Snap a photo', 0), 'headline');
  assert.equal(roleOf('Water in 3 days', 1), 'sub');
  const { doc, onBeat } = seed(SCRIPT, BEATS, { brand: 'sprout' });
  assert.equal(onBeat, 2);
  assert.deepEqual(doc.shots.map((s) => [s.id, s.scene, s.start_s, s.end_s]), [[1, 's01', 0, 2], [2, 's02', 2, 6], [3, 's03', 6, 8]]);
  assert.deepEqual(doc.shots[1].text, { t1: { value: 'Monstera deliciosa', role: 'headline' }, t2: { value: 'Water in 3 days', role: 'sub' } });
  assert.equal(doc.from_script, true);
  assert.equal(doc.shots[0].fallback, 'statement');
  // the author changed things and the user edited one word; the script changes two shots
  doc.shots[1].scene = 'result-card'; doc.shots[1].start_s = 2.5; doc.shots[1].text.ui1 = { value: 'Care', role: 'ui' };
  doc.shots[0].text.t1.edited = true; doc.shots[0].text.t1.value = 'Snap any plant';
  const next = JSON.parse(JSON.stringify(SCRIPT));
  next.shots[0].titles[0].text = 'Take a photo';
  next.shots[1].titles = [{ text: 'Monstera' }];
  next.shots.push({ id: 4, start: 8, end: 9, titles: [] });
  const r = sync(doc, next);
  assert.deepEqual(r.changed, ['2']);
  assert.deepEqual(r.structure, ['4']);
  assert.equal(r.doc.shots[0].text.t1.value, 'Snap any plant', 'the user\'s words are kept');
  assert.deepEqual(r.doc.shots[1].text, { t1: { value: 'Monstera', role: 'headline' }, ui1: { value: 'Care', role: 'ui' } });
  assert.equal(r.doc.shots[1].scene, 'result-card');
  assert.equal(r.doc.shots[1].start_s, 2.5, 'the author\'s times are kept');
});

test('author pack: one file with the brief, brand, taste, script fields, bar times, material and the engine cheat-sheet', () => {
  const d = tmpDir('author-pack');
  try {
    const brandDir = writeAuthorProject(d);
    fs.writeFileSync(path.join(d, 'taste.md'), '# Taste\n\n## Motion\n- HARD: no periods on screen\n- calm, premium\n');
    assert.match(sh({}, 'script-shots.mjs', d).stdout, /^ok script-shots: seeded 3 shots, 2 of 2 cuts on the music/);
    assert.deepEqual(J(d, 'state.json').build.scenes.map((x) => x.id), ['1', '2', '3'], 'the page gets one bar per scene');
    const out = sh({}, 'author-pack.mjs', d, '--taste', path.join(d, 'taste.md'));
    assert.match(out.stdout, /^ok author-pack: \d+ lines, 3 shots, 1 sources, 1 recordings/);
    const md = fs.readFileSync(path.join(d, 'author-pack.md'), 'utf8');
    for (const want of ['## The brief', 'a launch film for Sprout', '## The brand', '"Leaf"', 'HARD: no periods on screen', '**Shot 2** (2.00 to 6.00 s, scene `s02`)',
      '`t1` headline: "Monstera deliciosa"', '**Bars (number: seconds):** 1: 0.00, 2: 2.00, 3: 4.00, 4: 6.00', '**End hit:** 7.50 s',
      path.join(brandDir, 'refs/source/result-card'), 'Its words: "Monstera deliciosa"', 'leaf-unfold', path.join(brandDir, 'refs', 'text', 'sprout.app.md'),
      '`screens/home.png`', '`recordings/scroll.mp4`: a slow scroll down the home page, 4 s', 'P/custom/scenes/<scene>.tsx', 'export const text = {',
      'look.mjs P style', 'build P check done', 'Text sizes']) assert.ok(md.includes(want), `pack has: ${want}`);
    assert.ok(md.split('\n').length < 220, 'one file the author reads once');
    assert.match(beatTable({}), /No music grid/);
  } finally { rm(d); }
});

test('look: one render call with a reason; the bundle is reused while custom/ is unchanged and new after an edit', () => {
  const d = tmpDir('look');
  const home = tmpDir('look-home');
  try {
    writeAuthorProject(d);
    sh({}, 'script-shots.mjs', d);
    fs.mkdirSync(path.join(d, 'custom', 'scenes'), { recursive: true });
    fs.writeFileSync(path.join(d, 'custom', 'world.tsx'), 'export const Ground = () => null;\n');
    fs.writeFileSync(path.join(d, 'custom', 'scenes', 's01.tsx'), 'import { Ground } from "../world";\nexport default function S() { return <Ground />; }\n');
    fs.mkdirSync(path.join(d, 'custom', '.backup'), { recursive: true });
    const env = { VIDEO_STUDIO_HOME: home };
    let plan = JSON.parse(sh(env, 'look.mjs', d, 'style', '--plan').stdout);
    assert.deepEqual(plan.scenes, ['1'], 'style looks at the first scene that has a file');
    assert.deepEqual(plan.render.slice(1), ['--stills', '--at', 'start,mid,end', '--scenes', '1', '--labels', '--reason', 'look: style']);
    assert.equal(plan.bundle, 'new');
    // the render would build that bundle; with it on disk the same code reuses it
    fs.mkdirSync(path.join(home, 'bundles', plan.key), { recursive: true });
    fs.writeFileSync(path.join(home, 'bundles', plan.key, 'index.html'), '');
    plan = JSON.parse(sh(env, 'look.mjs', d, 'style', '--plan').stdout);
    assert.equal(plan.bundle, 'reused');
    fs.writeFileSync(path.join(d, 'custom', '.backup', 'old.tsx'), 'x'); // dot folders are not the film
    assert.equal(JSON.parse(sh(env, 'look.mjs', d, 'mid', '--plan').stdout).bundle, 'reused');
    fs.appendFileSync(path.join(d, 'custom', 'scenes', 's01.tsx'), '// a change\n');
    const after = JSON.parse(sh(env, 'look.mjs', d, 'full', '--plan').stdout);
    assert.equal(after.bundle, 'new');
    assert.notEqual(after.key, plan.key);
    assert.deepEqual(after.render.slice(1), ['--stills', '--every', '1', '--at', 'cuts', '--dir', path.join('look', 'full'), '--labels', '--reason', 'look: full']);
    assert.equal(bundleKey(path.join(KIT, 'remotion'), path.join(d, 'custom')), after.key);
    assert.equal(hashDir(path.join(d, 'nope')), hashDir(path.join(d, 'nope2')), 'a missing folder hashes the same');
    // a scene with no file and nothing finished: nothing to look at
    fs.rmSync(path.join(d, 'custom', 'scenes', 's01.tsx'));
    assert.match(sh(env, 'look.mjs', d, 'mid', '--plan').stdout, /^error: look: no finished scene/);
  } finally { rm(d); rm(home); }
});

test('render args: --every for the contact sheet, --segments alone, --reason everywhere', () => {
  const U = { usage: 'u' };
  assert.ok(checkRenderArgs(['/p', '--stills', '--every', '1', '--reason', 'look: full'], U).args);
  assert.match(checkRenderArgs(['/p', '--every', '1'], U).error, /--every only goes with --stills/);
  assert.match(checkRenderArgs(['/p', '--stills', '--every', '0'], U).error, /--every takes seconds/);
  assert.ok(checkRenderArgs(['/p', '--segments', '1,2', '--reason', 'pre-render'], U).args);
  assert.match(checkRenderArgs(['/p', '--segments', '1', '--quality', 'final'], U).error, /--segments renders preview segments/);
  const video = { fps: 30, duration: 240, scenes: [{ id: 1, from: 0, dur: 120 }, { id: 2, from: 120, dur: 120 }] };
  const f = stillFrames(video, { every: 1 });
  assert.equal(f.length, 9, 'one a second plus the last frames');
  assert.deepEqual(f.slice(0, 2).map((x) => [x.frame, x.name]), [[3, 't-0000.1'], [33, 't-0001.1']]);
  assert.equal(f.at(-1).frame, 236);
});

test('render lock: one render at a time; a second waits, a dead holder is taken over', async () => {
  const d = tmpDir('lock');
  try {
    const release = await acquireRenderLock(d, { reason: 'preview' });
    assert.equal(lockHolder(d).reason, 'preview');
    await assert.rejects(acquireRenderLock(d, { timeoutMs: 0 }), /already holds the render lock/);
    release();
    assert.equal(lockHolder(d), null);
    // a lock left by a process that is gone is stale
    fs.writeFileSync(path.join(d, 'out', '.render.lock'), JSON.stringify({ pid: 999999, reason: 'old', since: new Date().toISOString() }));
    assert.equal(lockHolder(d), null);
    const again = await acquireRenderLock(d, { timeoutMs: 0 });
    again();
    // another live process holding it: we wait, then give up after the timeout
    const { spawn } = await import('node:child_process');
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 5000)']);
    fs.writeFileSync(path.join(d, 'out', '.render.lock'), JSON.stringify({ pid: child.pid, reason: 'the page re-renders shot 2', since: new Date().toISOString() }));
    let waited = null;
    await assert.rejects(acquireRenderLock(d, { timeoutMs: 300, pollMs: 50, onWait: (h) => { waited = h.reason; } }), /another render is still running \(the page re-renders shot 2/);
    assert.equal(waited, 'the page re-renders shot 2');
    child.kill();
  } finally { rm(d); }
});

test('segments: refused only while one of their own scenes is being written', () => {
  const d = tmpDir('segments');
  try {
    fs.writeFileSync(path.join(d, 'state.json'), '{}');
    sh({}, 'events.mjs', 'build', d, 'scene', '3', 'writing');
    const r = sh({}, 'render.mjs', d, '--segments', '1,3', '--reason', 'pre-render');
    assert.match(r.stdout, /^error: render refused: scene 3 still being written/);
    const ok = sh({}, 'render.mjs', d, '--segments', '1,2', '--reason', 'pre-render');
    assert.doesNotMatch(ok.stdout, /refused/, 'scene 3 being written does not block scenes 1 and 2');
    assert.match(sh({}, 'render.mjs', d, '--quality', 'preview').stdout, /^error: render refused: scene 3 still at work/, 'a whole cut waits for every scene');
  } finally { rm(d); }
});

test('timing: every bundle built and every render or stills run carries a reason, or timing.mjs says so', () => {
  const L = (what, id, phase, extra = {}) => ({ ts: '2026-12-19T06:00:00.000Z', what, id, phase, ...extra });
  const lines = [
    L('script', 'render-warm', 'end', { reason: 'warm-up' }), L('bundle', 'engine', 'end', { ms: 9000, key: 'a', reason: 'look: style' }),
    L('script', 'render-stills', 'end', { reason: 'look: style' }), L('bundle', 'engine', 'end', { ms: 0, cached: true, key: 'a' }),
    L('script', 'render', 'end', { mode: 'render' }), L('bundle', 'engine', 'end', { ms: 8000, key: 'b' }), L('script', 'shots-to-video', 'end'),
  ];
  assert.deepEqual(unexplainedRuns(lines).map((x) => `${x.what} ${x.id}`), ['render render', 'bundle engine']);
  assert.equal(summary(lines).unexplained.length, 2);
  const d = tmpDir('timing-reason');
  const home = tmpDir('timing-reason-home');
  try {
    fs.mkdirSync(path.join(d, 'logs'));
    fs.writeFileSync(path.join(d, 'state.json'), '{}');
    fs.writeFileSync(path.join(d, 'logs', 'timing.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    const out = sh({ VIDEO_STUDIO_HOME: home }, 'timing.mjs', d).stdout;
    assert.match(out, /^no reason: a render at 06:00:00/m);
    assert.match(out, /^no reason: a bundle at 06:00:00/m);
    assert.match(out, /^ok timing: .*, 2 without a reason$/m);
  } finally { rm(d); rm(home); }
});

test('helpers: requests from the author, started by whoever can, done by the helper, listed at each look', () => {
  const d = tmpDir('helpers');
  try {
    fs.writeFileSync(path.join(d, 'state.json'), '{}');
    fs.writeFileSync(path.join(d, 'helpers.json'), JSON.stringify({ requests: [{ id: 'pricing-card', brief: 'rebuild refs/source/pricing as PricingCard.tsx', writes: ['custom/pricing-card.tsx'] }, { id: 'store-4x5', brief: 're-layout' }] }));
    const w = sh({}, 'helpers.mjs', d, 'wait', '--timeout', '0.01');
    assert.equal(w.status, 0);
    const [first, ...rest] = w.stdout.trim().split('\n');
    assert.equal(first, 'requests: pricing-card, store-4x5');
    assert.deepEqual(rest.map((l) => JSON.parse(l).id), ['pricing-card', 'store-4x5']);
    assert.match(sh({}, 'helpers.mjs', d, 'start', 'pricing-card', '--model', 'sonnet').stdout, /^ok helpers: pricing-card started/);
    assert.match(sh({}, 'helpers.mjs', d, 'start', 'pricing-card').stdout, /^error: helper "pricing-card" already started/, 'the author and the director never both start one');
    sh({}, 'helpers.mjs', d, 'start', 'store-4x5');
    assert.match(sh({}, 'helpers.mjs', d, 'done', 'pricing-card').stdout, /^ok helpers: pricing-card done/);
    sh({}, 'helpers.mjs', d, 'done', 'store-4x5', '--failed', 'no 4:5 layout in the source');
    assert.match(sh({}, 'helpers.mjs', d, 'list').stdout, /^ok helpers: 2 requests: pricing-card done, store-4x5 failed \(no 4:5 layout in the source\)/);
    assert.equal(sh({}, 'helpers.mjs', d, 'wait', '--timeout', '0.001').status, 2, 'nothing new: times out');
    assert.match(sh({}, 'helpers.mjs', d, 'done', 'nope').stdout, /^error: no helper request "nope"/);
    sh({}, 'events.mjs', 'build', d, 'check', 'active');
    const end = sh({}, 'helpers.mjs', d, 'wait');
    assert.equal(end.status, 0, 'the author is finished: not a failure');
    assert.equal(end.stdout.split('\n')[0], 'done: the author is finished');
    const t = fs.readFileSync(path.join(d, 'logs', 'timing.jsonl'), 'utf8');
    assert.match(t, /"what":"helper","id":"pricing-card","phase":"start","model":"sonnet"/);
  } finally { rm(d); }
});

test('author pack: the brand read, the world line, the picture of each shot and the site section by section', () => {
  const d = tmpDir('author-pack-sections');
  try {
    writeAuthorProject(d);
    const script = J(d, 'script.json');
    script.world = 'a desktop where every idea is a window';
    script.shots[0].picture = { uses: [{ kind: 'section', ref: 's3-how-it-works', how: 'rebuilt as live cards' }], frame: 'wide', layout: 'left column', ground: '#2d0d58', moves: ['push', 'stagger'], in: 'cut', out: 'push', from_site: ['kf-marquee-scroll'] };
    fs.writeFileSync(path.join(d, 'script.json'), JSON.stringify(script));
    fs.writeFileSync(path.join(d, 'brand-read.md'), 'The brand is a desktop.\nEverything is a window.\n');
    fs.writeFileSync(path.join(d, 'sections.json'), JSON.stringify([{ id: 's3-how-it-works', kind: 'process', size: [1440, 820], ground: '#2d0d58', heading: 'How it works', words: 75, images: ['sections/s3-how-it-works/a.png'], cards: 3, shot: 'sections/s3-how-it-works.png', clip: 'recordings/s3-how-it-works.mp4', source_dir: '/b/refs/sections/s3-how-it-works' }]));
    buildAuthorPack(d, {});
    const md = fs.readFileSync(path.join(d, 'author-pack.md'), 'utf8');
    assert.ok(md.indexOf('## The brand, read') > 0 && md.indexOf('## The brand, read') < md.indexOf('## The script'));
    for (const want of ['The brand is a desktop.\nEverything is a window.', '**The world (the brand itself):** a desktop where every idea is a window', '**The site, section by section**',
      '- `s3-how-it-works` (process, 1440 x 820, ground #2d0d58): "How it works", 75 words, 1 images, 3 cards → still `sections/s3-how-it-works.png`, clip `recordings/s3-how-it-works.mp4`, source `/b/refs/sections/s3-how-it-works`',
      'uses: section s3-how-it-works (rebuilt as live cards); frame: wide; layout: left column; ground: #2d0d58; moves: push, stagger; in: cut; out: push; from the site: kf-marquee-scroll',
      'There is no world step', 'look.mjs P style --scenes <first two scene ids>']) assert.ok(md.includes(want), `pack has: ${want}`);
    assert.ok(!md.includes('build P world'), 'the world step is gone');
    assert.equal(pictureLine(null), '');
    assert.equal(sectionLines([{ id: 'x', shot: 's.png', source_dir: '/s' }]).length, 1);
  } finally { rm(d); }
});
