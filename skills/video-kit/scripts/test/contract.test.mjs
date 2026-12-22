// The contract dry run: no model, no render. A consumer-app fixture goes through every scripted step of a build in
// order and the files and state the page and the director expect are checked, so the page, the director and the
// engine cannot drift apart unnoticed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { tmpDir, rm } from './helpers.mjs';
import { writeProject, boardOf } from './fixtures-board.mjs';
import { writeKitParts, PARTS } from './fixtures-kit.mjs';
import { resumePlan } from '../resume.mjs';
import { writeAuthorProject } from './fixtures-author.mjs';

const S = path.resolve(import.meta.dirname, '..');
const KIT = path.resolve(S, '..');
const run = (s, ...a) => { const r = spawnSync(process.execPath, [s.includes('/') ? s : path.join(S, s), ...a], { encoding: 'utf8' }); return r; };
const ok = (r, re) => { assert.equal(r.status, 0, r.stdout + r.stderr); if (re) assert.match(r.stdout, re); return r.stdout; };
const J = (d, f) => JSON.parse(fs.readFileSync(path.join(d, f), 'utf8'));

test('contract (the optional storyboard flow): brief to dailies-ready, every scripted step in order, with resume at three points', () => {
  const d = tmpDir('contract');
  try {
    writeProject(d, 'phone', { kit: false });
    fs.rmSync(path.join(d, 'board.json'));
    fs.writeFileSync(path.join(d, 'directions.json'), JSON.stringify([{ id: 'd1', name: 'Snap', world: 'a window sill, then the app', recommended: true }, { id: 'd2' }, { id: 'd3' }]));
    fs.mkdirSync(path.join(d, 'answers'));
    fs.writeFileSync(path.join(d, 'answers', 'brand.json'), JSON.stringify({ approved: true, direction: 'd1' }));
    ok(run('events.mjs', 'stage', d, 'build'));
    ok(run('events.mjs', 'build', d, 'start', '--steps', 'script,board,kit,scenes,dailies,fixes,preview'));
    ok(run('events.mjs', 'build', d, 'script', 'active', '--model', 'opus'));
    // the script: a drafted script is used only when it passes the density bar
    const b = boardOf('phone');
    fs.writeFileSync(path.join(d, 'script.json'), JSON.stringify({ length_s: b.length_s, facts: b.facts, shots: b.shots.map((s) => ({ id: s.id, start: s.start_s, end: s.end_s, facts: s.facts })) }));
    ok(run('board-lint.mjs', d, '--script'), /^ok board-lint: script, 3\/3 facts/);
    ok(run('events.mjs', 'build', d, 'script', 'done'));
    // resume point 1: script done, no storyboard yet
    assert.equal(resumePlan(d).next, 'board');
    ok(run('board-lint.mjs', d, '--kit-spec'), /^ok board-lint: kit-spec/);
    fs.writeFileSync(path.join(d, 'board.json'), JSON.stringify(b));
    ok(run('events.mjs', 'build', d, 'board', 'active', '--model', 'opus'));
    // kit-builders finish one by one; resume point 2: one part still missing
    writeKitParts(d);
    fs.rmSync(path.join(d, 'custom', 'kit', 'PlantCard.tsx'));
    for (const p of ['Sill', 'Phone']) ok(run('check-kit.mjs', d, p), /^ok check-kit/);
    ok(run('board-lint.mjs', d), /^ok board-lint: board, 2 shots \(2 data, 0 custom\), 2 places, 3\/3 facts/);
    ok(run('events.mjs', 'build', d, 'board', 'done'));
    let r = resumePlan(d);
    assert.equal(r.next, 'kit');
    assert.deepEqual(r.todo, ['build PlantCard']);
    assert.ok(r.skip.includes('kit parts Phone,Sill') && r.skip.includes('kit-spec') && r.skip.includes('directions'));
    writeKitParts(d);
    ok(run('check-kit.mjs', d, 'PlantCard'));
    ok(run('kit-sheet.mjs', d, '--plan'), /3 parts, 5 cells/);
    ok(run('events.mjs', 'build', d, 'kit', 'done'));
    // assembly
    ok(run('board-to-shots.mjs', d), /^ok board-to-shots: 2 shots/);
    ok(run('shots-lint.mjs', d), /^ok shots-lint/);
    ok(run('scene-pack.mjs', d), /^ok scene-pack: 2 shots/);
    assert.ok(fs.readFileSync(path.join(d, 'pack', 'shot-2.md'), 'utf8').includes('Carried on'), 'the shot file names what carries on');
    assert.ok(fs.readFileSync(path.join(d, 'scene-pack.md'), 'utf8').includes('### `PlantCard` (ui)'));
    ok(run('events.mjs', 'build', d, 'scenes', 'active', '--model', 'sonnet'));
    for (const s of b.shots) {
      ok(run('events.mjs', 'build', d, 'scene', String(s.id), 'reading', '--model', 'sonnet'));
      const mine = JSON.parse(JSON.stringify(s));
      for (const L of mine.layers) L.behaviours = [...(L.behaviours ?? []), { kind: 'drift', amp: 4 }];
      fs.writeFileSync(path.join(d, 'drafts', 'anim', `shot-${s.id}.json`), JSON.stringify(mine));
      ok(run('board-shot.mjs', d, String(s.id), path.join(d, 'drafts', 'anim', `shot-${s.id}.json`)), /^ok board-shot/);
    }
    // an animator that moves the words out of the safe area is refused; the board is unchanged
    const bad = JSON.parse(JSON.stringify(b.shots[0])); bad.layers[1].keyframes[0].y = 60;
    fs.writeFileSync(path.join(d, 'bad.json'), JSON.stringify(bad));
    assert.equal(run('board-shot.mjs', d, '1', path.join(d, 'bad.json'), '--no-mark').status, 1);
    assert.ok(J(d, 'board.json').shots[0].layers[0].behaviours.some((x) => x.kind === 'drift'));
    ok(run('board-to-shots.mjs', d));
    ok(run('events.mjs', 'build', d, 'scenes', 'done'));
    ok(run(path.join(KIT, 'remotion', 'shots-to-video.mjs'), d), /^ok video.json: 2 scenes/);
    // resume point 3: every shot compiled, no look yet
    r = resumePlan(d);
    assert.equal(r.next, 'dailies');
    assert.deepEqual(r.done, ['script', 'board', 'kit', 'scenes']);
    assert.deepEqual(r.todo, ['render the dailies']);
    ok(run('events.mjs', 'build', d, 'dailies', 'active', '--model', 'opus'));
    fs.writeFileSync(path.join(d, 'review.json'), JSON.stringify({ round: 1, version: 'dailies', pass: true, notes: [] }));
    ok(run('events.mjs', 'review', d, 'normalize'));
    ok(run('events.mjs', 'build', d, 'fixes', 'done'));
    assert.match(run('events.mjs', 'stage', d, 'feedback').stdout, /^error: feedback needs a finished build: preview not done/);
    ok(run('events.mjs', 'build', d, 'preview', 'done'));
    ok(run('events.mjs', 'stage', d, 'feedback'));
    // what the page reads
    const st = J(d, 'state.json');
    assert.equal(st.stage, 'feedback');
    assert.deepEqual(st.build.steps.map((s) => [s.id, s.label, s.status]), [['script', 'Script', 'done'], ['board', 'Storyboard', 'done'], ['kit', 'Kit', 'done'], ['scenes', 'Scenes', 'done'], ['dailies', "Claude's look", 'done'], ['fixes', 'Fixes', 'done'], ['preview', 'Preview', 'done']]);
    assert.equal(st.build.percent, 100);
    assert.deepEqual(st.build.scenes.map((x) => [x.id, x.status]), [['1', 'compiled'], ['2', 'compiled']]);
    // the timing log: every step with its model, every script run
    const t = fs.readFileSync(path.join(d, 'logs', 'timing.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    for (const [id, model] of [['script', 'opus'], ['board', 'opus'], ['scenes', 'sonnet'], ['dailies', 'opus']]) assert.equal(t.find((x) => x.what === 'build' && x.id === id && x.phase === 'start')?.model, model, id);
    for (const sc of ['board-lint', 'board-to-shots', 'check-kit', 'board-shot', 'scene-pack', 'kit-sheet']) assert.ok(t.some((x) => x.what === 'script' && x.id === sc), sc);
    ok(run('timing.mjs', d, '--no-save'));
    assert.equal(resumePlan(d).next, 'feedback');
  } finally { rm(d); }
});

test('contract (the author\'s build, the default): script, scenes, check, preview; resume at every step; the page\'s state', () => {
  const d = tmpDir('contract-author');
  const home = tmpDir('contract-author-home');
  const env = { ...process.env, VIDEO_STUDIO_HOME: home };
  const go = (s, ...a) => spawnSync(process.execPath, [s.includes('/') ? s : path.join(S, s), ...a], { encoding: 'utf8', env });
  try {
    writeAuthorProject(d);
    fs.mkdirSync(path.join(d, 'answers'));
    fs.writeFileSync(path.join(d, 'answers', 'brand.json'), JSON.stringify({ approved: true, direction: 'd1' }));
    ok(go('events.mjs', 'stage', d, 'build'));
    assert.deepEqual(J(d, 'state.json').build.steps.map((s) => s.id), ['script', 'prep', 'scenes', 'check', 'preview']);
    ok(go('events.mjs', 'build', d, 'script', 'active', '--model', 'opus'));
    ok(go('events.mjs', 'build', d, 'script', 'done'));
    let r = resumePlan(d);
    assert.equal(r.next, 'scenes');
    assert.deepEqual(r.todo, ['script-shots.mjs (seed the shot list)', 'author-pack.mjs', 'start the author']);
    // the author pack and the shot list, by script, before the author starts
    ok(go('script-shots.mjs', d), /^ok script-shots: seeded 3 shots/);
    ok(go('author-pack.mjs', d), /^ok author-pack: /);
    r = resumePlan(d);
    assert.equal(r.next, 'scenes');
    assert.deepEqual(r.todo, ['start the author']);
    assert.ok(r.skip.includes('author pack') && r.skip.includes('site recordings'));
    // the author: shared files first, then the scenes in story order, each checked by itself; an old `build world` call is accepted and ignored
    assert.match(ok(go('events.mjs', 'build', d, 'world', 'active', '--model', 'opus')), /^ok build: world/);
    fs.mkdirSync(path.join(d, 'custom', 'scenes'), { recursive: true });
    fs.writeFileSync(path.join(d, 'custom', 'world.tsx'), 'import React from "react";\nexport const Ground = ({ children }: { children?: any }) => <div>{children}</div>;\n');
    const scene = (fields) => `import React from "react";\nimport { FitText } from "@kit/toolkit";\nimport { Ground } from "../world";\nexport const text = { ${fields.map(([f, px]) => `${f}: { max_chars: 30, hard_max_chars: 40, max_lines: 2, size_px: ${px} }`).join(', ')} };\nexport default function S() { return <Ground>${fields.map(([f]) => `<FitText field="${f}" />`).join('')}</Ground>; }\n`;
    const fields = { 1: [['t1', 110]], 2: [['t1', 110], ['t2', 60]], 3: [['t1', 60]] };
    for (const id of [1, 2, 3]) {
      ok(go('events.mjs', 'build', d, 'scene', String(id), 'writing', '--model', 'opus'));
      if (id === 2) { // resume while scene 2 is being written: scene 1 is kept, 2 is stale, 2 and 3 are left
        r = resumePlan(d);
        assert.equal(r.next, 'scenes');
        assert.deepEqual(r.todo, ['scenes 2,3']);
        assert.ok(r.skip.includes('scenes 1') && r.skip.includes('shared world.tsx'));
        assert.deepEqual(r.stale, ['scene 2']);
        assert.match(go('events.mjs', 'build', d, 'scenes', 'done').stdout, /^error: build scenes done refused: scene 2 still at work/);
      }
      fs.writeFileSync(path.join(d, 'custom', 'scenes', `s0${id}.tsx`), scene(fields[id]));
      ok(go('check-scene.mjs', d, `s0${id}`), /^ok check-scene/);
    }
    assert.equal(J(d, 'shots.json').shots[1].text.t2.max_chars, 30, 'the check writes the limits the Text tab uses');
    assert.equal(J(d, 'state.json').build.steps.find((s) => s.id === 'script').status, 'done');
    assert.ok(!J(d, 'state.json').build.steps.some((s) => s.id === 'world'));
    ok(go(path.join(KIT, 'remotion', 'shots-to-video.mjs'), d), /^ok video.json: 3 scenes/);
    // the look at the whole film: one stills call with its reason (no render in this test)
    const plan = JSON.parse(ok(go('look.mjs', d, 'full', '--plan')));
    assert.deepEqual(plan.render.slice(-2), ['--reason', 'look: full']);
    ok(go('events.mjs', 'build', d, 'scenes', 'done'));
    r = resumePlan(d);
    assert.equal(r.next, 'check');
    ok(go('events.mjs', 'build', d, 'check', 'active', '--model', 'opus'));
    fs.writeFileSync(path.join(d, 'review.json'), JSON.stringify({ round: 1, version: 'author', notes: [{ id: 'a1', t0: 2, t1: 6, shot: 2, text: 'The card lands a beat late', status: 'fixed' }] }));
    ok(go('events.mjs', 'review', d, 'normalize'));
    ok(go('events.mjs', 'build', d, 'check', 'done'));
    assert.equal(resumePlan(d).next, 'preview');
    assert.match(go('events.mjs', 'stage', d, 'feedback').stdout, /^error: feedback needs a finished build: preview not done/);
    ok(go('events.mjs', 'build', d, 'preview', 'active', '--model', 'none'));
    ok(go('events.mjs', 'build', d, 'preview', 'done'));
    ok(go('events.mjs', 'stage', d, 'feedback'));
    assert.equal(resumePlan(d).next, 'feedback');
    const st = J(d, 'state.json');
    assert.deepEqual(st.build.steps.map((s) => [s.id, s.label, s.status]), [['script', 'Storyboard', 'done'], ['prep', 'Building the pieces', 'done'], ['scenes', 'Scenes', 'done'], ['check', "Claude's look", 'done'], ['preview', 'Preview', 'done']]);
    assert.deepEqual(st.build.steps.find((s) => s.id === 'scenes').n, 3);
    assert.equal(st.build.percent, 100);
    assert.deepEqual(st.build.scenes.map((x) => [x.id, x.status]), [['1', 'compiled'], ['2', 'compiled'], ['3', 'compiled']]);
    const t = fs.readFileSync(path.join(d, 'logs', 'timing.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    for (const [id, model] of [['script', 'opus'], ['check', 'opus']]) assert.equal(t.find((x) => x.what === 'build' && x.id === id && x.phase === 'start')?.model, model, id);
    assert.equal(t.filter((x) => x.what === 'scene' && x.phase === 'start' && x.model === 'opus').length, 3, 'every scene logged with its author');
    for (const sc of ['script-shots', 'author-pack', 'shots-to-video']) assert.ok(t.some((x) => x.what === 'script' && x.id === sc), sc);
    ok(go('timing.mjs', d, '--no-save'));
    // a revision keeps the page's steps (Your notes, scenes, New cut)
    ok(go('events.mjs', 'build', d, 'start', '--kind', 'revision'));
    assert.deepEqual(J(d, 'state.json').build.steps.map((s) => s.id), ['board', 'scenes', 'preview']);
    assert.equal(resumePlan(d).next, 'revision');
  } finally { rm(d); rm(home); }
});

test('resume: before the build it never restarts a finished stop; a dead worker shows as stale', () => {
  const d = tmpDir('resume');
  try {
    assert.equal(resumePlan(d).next, 'brief');
    fs.writeFileSync(path.join(d, 'brief.json'), '{}');
    assert.equal(resumePlan(d).next, 'brand');
    writeProject(d, 'type', { kit: false });
    fs.mkdirSync(path.join(d, 'answers'), { recursive: true });
    fs.writeFileSync(path.join(d, 'answers', 'brand.json'), '{}');
    assert.equal(resumePlan(d).next, 'script', 'no script yet');
    ok(run('events.mjs', 'build', d, 'scene', '2', 'reading'));
    assert.deepEqual(resumePlan(d).stale, ['scene 2']);
    const cli = ok(run('resume.mjs', d), /^ok resume: next script; skip brand-scout, kit-spec; stale scene 2/);
    assert.ok(cli);
  } finally { rm(d); }
});

test('resume: a footage-led video (talking head) never goes to the storyboard or the kit', () => {
  const d = tmpDir('resume-th');
  try {
    fs.writeFileSync(path.join(d, 'brief.json'), JSON.stringify({ type: 'talking-head', footage: ['clip.mp4'] }));
    fs.mkdirSync(path.join(d, 'answers'));
    fs.writeFileSync(path.join(d, 'answers', 'brand.json'), '{}');
    ok(run('events.mjs', 'stage', d, 'build'));
    ok(run('events.mjs', 'build', d, 'start', '--steps', 'script,scenes,dailies,fixes,preview'));
    assert.equal(resumePlan(d).next, 'script');
    fs.writeFileSync(path.join(d, 'script.json'), JSON.stringify({ shots: [{ id: 1 }] }));
    fs.writeFileSync(path.join(d, 'shots.json'), JSON.stringify({ shots: [{ id: 1, scene: 'th-open' }] }));
    let r = resumePlan(d);
    assert.equal(r.next, 'scenes');
    assert.deepEqual(r.todo, ['shots 1']);
    ok(run('events.mjs', 'build', d, 'scene', '1', 'compiled'));
    assert.equal(resumePlan(d).next, 'dailies');
    // the look could not run: the round closes with an open note and the build can finish
    ok(run('events.mjs', 'review', d, 'skip', '--why', 'the stills failed to render'), /^ok review: round 1 closed without a look, 1 open/);
    ok(run('events.mjs', 'build', d, 'preview', 'done'));
    ok(run('events.mjs', 'stage', d, 'feedback'));
    assert.deepEqual(J(d, 'state.json').build.steps.map((s) => s.id), ['script', 'scenes', 'dailies', 'fixes', 'preview']);
    assert.equal(J(d, 'review.json').notes[0].id, 'look-skipped');
  } finally { rm(d); }
});
