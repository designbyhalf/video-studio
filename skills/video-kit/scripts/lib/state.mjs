// state.json and review.json for the studio page: the stage, the build's named steps and Claude's review notes.
// The director writes these through events.mjs (stage | build | state | review); the page only reads them.
import fs from 'node:fs';
import path from 'node:path';
import { projectDir } from './paths.mjs';
import { readJson, writeJson } from './json.mjs';
import { withLock } from './events.mjs';
import { mark, readTiming } from './timing.mjs';

export const STAGES = ['brief', 'brand', 'build', 'feedback', 'final'];
export const STATUSES = ['pending', 'active', 'done'];
export const KINDS = ['first', 'revision'];
/** The build's steps in order: id, label for the page, weight in the overall percent. One author writes the film:
 *  script (the director's storyboard), prep (the author reads it, the site's section pictures and writes its shared
 *  files: until the first scene file), scenes (n/of from the author's progress), check (the author's look at the
 *  whole film), preview (the director's one render). */
export const STEPS = [
  { id: 'script', label: 'Storyboard', w: 8 },
  { id: 'prep', label: 'Building the pieces', w: 36 },
  { id: 'scenes', label: 'Scenes', w: 28 },
  { id: 'check', label: "Claude's look", w: 14 },
  { id: 'preview', label: 'Preview', w: 14 },
];
/** The optional storyboard flow (board, kit, animators, dailies; `build P start --steps ...`) and the footage-led
 *  path (script, scenes, dailies, fixes, preview): accepted, never the default. */
export const BOARD_STEPS = [
  { id: 'board', label: 'Storyboard', w: 10 },
  { id: 'kit', label: 'Kit', w: 14 },
  { id: 'dailies', label: "Claude's look", w: 12 },
  { id: 'fixes', label: 'Fixes', w: 16 },
];
/** Steps of builds made before the storyboard (still accepted, so an older project carries on). Not in a new build. */
export const LEGACY_STEPS = [
  { id: 'world', label: 'World', w: 14 },
  { id: 'shots', label: 'Shot list', w: 7 },
  { id: 'cut', label: 'First cut', w: 12 },
  { id: 'review', label: "Claude's review", w: 10 },
];
const ALL_STEPS = [...STEPS, ...BOARD_STEPS, ...LEGACY_STEPS];
/** A scene's status and how far along that is. */
export const SCENE_PCT = { pending: 0, reading: 25, writing: 70, compiled: 90, rendered: 100 };
const REVISION = { ids: ['board', 'scenes', 'preview'], labels: { board: 'Your notes', shots: 'Your notes', cut: 'New cut', preview: 'New cut' } };
const NO_PREP_W = { scenes: 62, check: 16 }; // builds without a prep step keep the weights they had
const weight = (id, prep) => (!prep && NO_PREP_W[id]) || (ALL_STEPS.find((s) => s.id === id)?.w ?? 0);
const file = (project) => path.join(projectDir(project), 'state.json');

export const readState = (project) => readJson(file(project), {});
function save(project, state) {
  state.updated = new Date().toISOString();
  writeJson(file(project), state);
  return state;
}
/** Read, change and write state.json under a lock: parallel workers report their scenes at the same time. */
const update = (project, fn) => withLock(file(project), () => { const state = readState(project); const out = fn(state); return save(project, out ?? state); });

/** Overall percent from the steps and the scenes: a done step counts whole; the scenes step by the mean of the
 *  scenes' pct (reading 25, writing 70, compiled 90, rendered 100) or n/of; another active step by its `pct`
 *  (render.mjs reports it), else a tenth, so the bar moves as soon as work starts. */
export function percent(steps, scenes = []) {
  const prep = steps.some((s) => s.id === 'prep');
  const total = steps.reduce((a, s) => a + weight(s.id, prep), 0);
  if (!total) return 0;
  const mean = scenes.length ? scenes.reduce((a, x) => a + (x.pct ?? 0), 0) / scenes.length / 100 : null;
  let got = 0;
  for (const s of steps) {
    let f = 0;
    if (s.status === 'done') f = 1;
    else if (s.id === 'scenes' && mean != null) f = Math.min(mean, s.status === 'active' ? 1 : 0.9);
    else if (s.status === 'active') f = s.of > 0 ? Math.min(1, (s.n ?? 0) / s.of) : s.pct != null ? Math.min(1, s.pct / 100) : 0.1;
    got += weight(s.id, prep) * f;
  }
  const p = Math.round((got / total) * 100);
  return Math.max(p, steps.some((s) => s.status !== 'pending') ? 1 : 0);
}
/** Recompute build.percent (it never runs backwards inside one build) and the scenes step's n/of from build.scenes. */
function settle(build) {
  const sc = build.scenes ?? [];
  const step = build.steps.find((s) => s.id === 'scenes');
  if (step && sc.length) { step.of = sc.length; step.n = step.status === 'done' ? sc.length : sc.filter((x) => (x.pct ?? 0) >= SCENE_PCT.compiled).length; }
  build.percent = Math.max(build.percent ?? 0, percent(build.steps, sc));
  return build;
}
const fresh = (kind, ids) => ({ kind, percent: 0,
  steps: ids.map((id) => ALL_STEPS.find((s) => s.id === id)).filter(Boolean).map((s) => ({ id: s.id, label: (kind === 'revision' && REVISION.labels[s.id]) || (s.id === 'script' && ids.includes('board') ? 'Script' : s.label), status: 'pending' })) });

/** Start a build: every step pending. kind "first" has the author's four steps; "revision" (after the user's notes)
 *  has board ("Your notes"), scenes, preview ("New cut") unless `steps` names others. `scenes`: [{ id, label }] for the per-scene progress. */
export function buildStart(project, kind = 'first', steps, scenes) {
  if (!KINDS.includes(kind)) throw new Error(`bad kind "${kind}" (use ${KINDS.join(', ')})`);
  const ids = steps?.length ? steps : kind === 'revision' ? REVISION.ids : STEPS.map((s) => s.id);
  for (const id of ids) if (!ALL_STEPS.some((s) => s.id === id)) throw new Error(`bad step "${id}" (use ${STEPS.map((s) => s.id).join(', ')}; optional ${BOARD_STEPS.map((s) => s.id).join(', ')})`);
  mark(project, 'build', `${kind}`, 'start');
  return update(project, (state) => {
    state.build = fresh(kind, ids);
    state.build.started = new Date().toISOString(); // scene files older than this are not this build's work
    if (scenes?.length) state.build.scenes = scenes.map((x) => ({ id: String(x.id), label: x.label ?? `Scene ${x.id}`, status: 'pending', pct: 0 }));
  });
}

/** Set one step's status (and n/of, pct). Steps before an active or done step become done, so the bar never runs backwards. */
export function buildStep(project, id, status, { n, of, pct, model } = {}) {
  if (!STATUSES.includes(status)) throw new Error(`bad status "${status}" (use ${STATUSES.join(', ')})`);
  const marks = [];
  const out = update(project, (state) => {
    if (!state.build?.steps?.length) state.build = fresh('first', STEPS.map((s) => s.id));
    const steps = state.build.steps;
    const i = steps.findIndex((s) => s.id === id);
    if (i < 0) throw new Error(`step "${id}" is not in this ${state.build.kind} build (${steps.map((s) => s.id).join(', ')})`);
    const num = (v) => (v === undefined || v === null || v === '' ? undefined : Number(v));
    if (num(of) !== undefined) steps[i].of = num(of);
    if (num(n) !== undefined) steps[i].n = num(n);
    if (num(pct) !== undefined) steps[i].pct = Math.max(0, Math.min(100, num(pct)));
    if (status === 'done' && steps[i].of != null) steps[i].n = steps[i].of;
    const set = (s, to) => { if (s.status === to) return; if (to === 'active') marks.push([s.id, 'start']); else if (to === 'done') { if (s.status === 'pending') marks.push([s.id, 'start']); marks.push([s.id, 'end']); } s.status = to; if (to === 'done') delete s.pct; };
    if (status !== 'pending') for (let k = 0; k < i; k++) { set(steps[k], 'done'); if (steps[k].of != null) steps[k].n = steps[k].of; }
    set(steps[i], status);
    // the storyboard is written: the author is reading it and the site, unless something else is already at work
    const prep = steps.find((s) => s.id === 'prep');
    if (id === 'script' && status === 'done' && prep?.status === 'pending' && !steps.some((s) => s.status === 'active')) set(prep, 'active');
    settle(state.build);
  });
  // the model that does a step is logged on its start (who did the work: compare cost and quality per step)
  for (const [sid, phase] of marks) mark(project, 'build', sid, phase, model && sid === id ? { model: String(model) } : {});
  return out;
}

/** The scenes of this build, for the per-scene progress: [{ id, label }]. Known scenes keep their status. */
export function buildScenes(project, scenes) {
  return update(project, (state) => {
    if (!state.build?.steps?.length) state.build = fresh('first', STEPS.map((s) => s.id));
    const old = new Map((state.build.scenes ?? []).map((x) => [String(x.id), x]));
    state.build.scenes = scenes.map((x) => ({ ...old.get(String(x.id)), id: String(x.id), label: x.label ?? old.get(String(x.id))?.label ?? `Scene ${x.id}`, status: old.get(String(x.id))?.status ?? 'pending', pct: old.get(String(x.id))?.pct ?? 0 }));
    settle(state.build);
  });
}

/** One scene's status: pending | reading | writing | compiled | rendered (pct 0, 25, 70, 90, 100). Workers call it. */
export function buildScene(project, id, status, { label, model } = {}) {
  if (!(status in SCENE_PCT)) throw new Error(`bad scene status "${status}" (use ${Object.keys(SCENE_PCT).join(', ')})`);
  let was, fix = false, fileEnd = false;
  const out = update(project, (state) => {
    if (!state.build?.steps?.length) state.build = fresh('first', STEPS.map((s) => s.id));
    const list = (state.build.scenes ??= []);
    let sc = list.find((x) => x.id === String(id));
    if (!sc) list.push((sc = { id: String(id), label: label ?? `Scene ${id}`, status: 'pending', pct: 0 }));
    // by "files": the page's status came from the scene file (sceneFiles), not from the author. `said` is what the
    // author itself last reported, so a late "writing" neither lowers the scene nor counts as a fix.
    const byFiles = sc.by === 'files';
    was = byFiles ? sc.said ?? 'pending' : sc.status;
    // a scene that was already compiled and is being written again is a fix: logged apart, so it is not a repeat
    if ((status === 'reading' || status === 'writing') && (was === 'compiled' || was === 'rendered')) sc.fixing = true;
    fix = !!sc.fixing || state.build.kind === 'revision'; // a revision's scene work is a fix, not a second first build
    if (status === 'compiled') delete sc.fixing;
    if (label) sc.label = label;
    const behind = byFiles && SCENE_PCT[status] < sc.pct;
    if (byFiles && (status === 'reading' || status === 'writing')) sc.said = status;
    else {
      fileEnd = byFiles && sc.status === 'writing'; // the files' own start is still open
      delete sc.by; delete sc.said;
    }
    if (!behind) { sc.status = status; sc.pct = SCENE_PCT[status]; }
    settle(state.build);
  });
  if (fileEnd) mark(project, 'scene-file', id, 'end');
  const what = fix ? 'fix' : 'scene';
  if ((status === 'reading' && was !== 'reading') || (status === 'writing' && was !== 'reading' && was !== 'writing')) mark(project, what, id, 'start', model ? { model: String(model) } : {});
  else if (status === 'compiled' && (was === 'reading' || was === 'writing')) mark(project, what, id, 'end');
  // the author's build: the first scene started starts the scenes step (and marks what is before it done: script, prep,
  // an older build's world step). With a prep step, "reading" is still prep, and a scene compiled unannounced counts.
  const steps = out.build?.steps ?? [];
  const seen = steps.some((s) => s.id === 'prep') ? status === 'writing' || status === 'compiled' || status === 'rendered' : status === 'reading' || status === 'writing';
  if (seen && !steps.some((s) => s.id === 'board' || s.id === 'kit') && steps.find((s) => s.id === 'scenes')?.status === 'pending') return buildStep(project, 'scenes', 'active', { model });
  return out;
}

/** How long a scene file must rest before it counts as written. */
export const SETTLE_MS = 20000;
/** Scene progress read off the files, so it does not depend on the author reporting. Pure.
 *  scenes: build.scenes; files: { <scene id>: { mtime, size } }; looked: true once the author's check step ran,
 *  or the time (ms) of the last look sheet. Only ever moves forward: a file that exists is "writing"; one that has
 *  rested SETTLE_MS while a newer scene file exists (or a look has seen it) is "compiled" (the page's Done).
 *  Files from before `since` and scenes being fixed are left alone. -> [{ id, to }] */
export function sceneStatesFromFiles(scenes = [], files = {}, { now = Date.now(), since = 0, looked = false } = {}) {
  const live = Object.entries(files).filter(([, f]) => f.size > 0 && f.mtime >= since);
  const newest = Math.max(0, ...live.map(([, f]) => f.mtime));
  const out = [];
  for (const sc of scenes) {
    const f = live.find(([id]) => id === String(sc.id))?.[1];
    if (!f || sc.fixing || SCENE_PCT[sc.status] >= SCENE_PCT.compiled) continue;
    const seen = looked === true || (typeof looked === 'number' && looked > f.mtime);
    if (now - f.mtime >= SETTLE_MS && (newest > f.mtime || seen)) out.push({ id: String(sc.id), to: 'compiled' });
    else if (sc.status !== 'writing' || sc.by !== 'files') out.push({ id: String(sc.id), to: 'writing' });
  }
  return out;
}

/** Look at P/custom/scenes and move build.scenes along (the heartbeat calls it each tick). state.json is written only
 *  when something changed. Timing: `scene-file <id>` start when first seen, end when settled; openWork ignores these,
 *  so only the author's own marks ever hold back a render. -> the changes */
export function syncScenesFromFiles(project, { now = Date.now() } = {}) {
  const dir = projectDir(project);
  const read = () => {
    const state = readState(project);
    const build = state.build;
    if (!build?.scenes?.length || build.steps?.find((s) => s.id === 'scenes')?.status === 'done') return null;
    const files = {};
    for (const shot of readJson(path.join(dir, 'shots.json'), {}).shots ?? []) {
      for (const e of ['.tsx', '.ts', '.jsx', '.js']) {
        try { const s = fs.statSync(path.join(dir, 'custom', 'scenes', `${shot.scene}${e}`)); files[String(shot.id)] = { mtime: s.mtimeMs, birth: s.birthtimeMs, size: s.size }; break; } catch {}
      }
    }
    let looked = build.steps.some((s) => s.id === 'check' && s.status !== 'pending');
    if (!looked) try { looked = fs.statSync(path.join(dir, 'out', 'look.jpg')).mtimeMs; } catch {}
    // when each file appeared: the scene's real start, however late the heartbeat first saw it
    const born = Object.fromEntries(Object.entries(files).map(([id, f]) => [id, new Date(f.birth > 0 && f.birth < f.mtime ? f.birth : f.mtime).toISOString()]));
    return { born, changes: sceneStatesFromFiles(build.scenes, files, { now, looked, since: Date.parse(build.started) || 0 }) };
  };
  if (!read()?.changes.length) return [];
  let changes = [];
  let born = {};
  const out = update(project, (state) => {
    changes = read()?.changes ?? [];
    born = read()?.born ?? {};
    for (const c of changes) {
      const sc = state.build.scenes.find((x) => String(x.id) === c.id);
      c.first = sc.by !== 'files';
      if (c.first) { sc.said = sc.status === 'pending' ? undefined : sc.status; sc.by = 'files'; }
      sc.status = c.to;
      sc.pct = SCENE_PCT[c.to];
    }
    settle(state.build);
  });
  for (const c of changes) {
    if (c.first) mark(project, 'scene-file', c.id, 'start', { ts: born[c.id] });
    if (c.to === 'compiled') mark(project, 'scene-file', c.id, 'end');
  }
  const steps = out.build.steps;
  if (changes.length && !steps.some((s) => s.id === 'board' || s.id === 'kit') && steps.find((s) => s.id === 'scenes')?.status === 'pending') buildStep(project, 'scenes', 'active');
  return changes;
}

/** render.mjs reports its progress here: pct of the step that is rendering (cut, fixes or preview), and scenes rendered. */
export function buildProgress(project, pct, renderedIds = []) {
  try {
    if (!fs.existsSync(file(project)) || !readState(project).build?.steps) return null;
    return update(project, (state) => {
      const b = state.build;
      const step = b.steps.find((s) => s.status === 'active' && ['kit', 'dailies', 'cut', 'fixes', 'check', 'preview'].includes(s.id));
      if (step && pct != null) step.pct = Math.max(step.pct ?? 0, Math.min(100, Math.round(pct)));
      for (const id of renderedIds) { const sc = (b.scenes ?? []).find((x) => x.id === String(id)); if (sc && sc.status === 'compiled') { sc.status = 'rendered'; sc.pct = 100; } }
      settle(b);
    });
  } catch { return null; }
}

/** Set the stage. It only moves forward (a late worker or a stale call can't send the page back a step) unless
 *  `force`. "feedback" is refused while a build has a step that is not done or the first review has not run:
 *  the user never sees an unreviewed cut. Returns { state, kept } (kept: the stage was ahead already). */
export function setStage(project, stage, { force = false } = {}) {
  if (!STAGES.includes(stage)) throw new Error(`bad stage "${stage}" (use ${STAGES.join(', ')})`);
  let prev, kept = false;
  const state = update(project, (state) => {
    prev = state.stage;
    if (!force && prev && STAGES.indexOf(stage) < STAGES.indexOf(prev)) { kept = true; return state; }
    if (stage === 'feedback' && !force) {
      const open = (state.build?.steps ?? []).filter((s) => s.status !== 'done').map((s) => s.id);
      if (!state.build?.steps?.length) throw new Error('feedback needs a finished build: no build steps in state.json');
      if (open.length) throw new Error(`feedback needs a finished build: ${open.join(', ')} not done`);
      // the storyboard flow's separate look writes review.json; the author's build has its own look as the `check` step
      if (state.build.kind === 'first' && state.build.steps.some((s) => s.id === 'dailies') && !(readReview(project).round >= 1)) throw new Error('feedback needs the review round: review.json has no round');
    }
    state.stage = stage;
    state.step = stage; // the old key, kept for older pages and for carrying on after a context reset
    if (stage === 'build' && !state.build) state.build = fresh('first', STEPS.map((s) => s.id));
  });
  if (!kept && prev !== stage) { if (prev) mark(project, 'stage', prev, 'end'); mark(project, 'stage', stage, 'start'); }
  return { state, kept };
}

/** Merge plain keys into state.json (dotted keys nest; true/false/numbers are typed). */
export function setKeys(project, pairs) {
  return update(project, (state) => {
  for (const pair of pairs) {
    const eq = pair.indexOf('=');
    if (eq < 1) throw new Error(`bad pair "${pair}" (use key=value)`);
    const key = pair.slice(0, eq), raw = pair.slice(eq + 1);
    if (/^(stage|step|build)(\.|$)/.test(key)) throw new Error(`set ${key.split('.')[0]} with the stage and build commands`);
    const val = raw === 'true' ? true : raw === 'false' ? false : raw !== '' && !Number.isNaN(Number(raw)) && !/^0\d/.test(raw) ? Number(raw) : raw;
    const parts = key.split('.');
    let o = state;
    for (const p of parts.slice(0, -1)) o = o[p] && typeof o[p] === 'object' ? o[p] : (o[p] = {});
    o[parts.at(-1)] = val;
  }
  });
}

const reviewFile = (project) => path.join(projectDir(project), 'review.json');
export const readReview = (project) => readJson(reviewFile(project), {});

/** Bring a review.json to the contract: round, and for every note id, t0, t1, shot, text, status (open unless fixed).
 *  Older keys (t, t2) are read. */
export function normalizeReview(r = {}) {
  const notes = (r.notes ?? []).map((x, i) => {
    const t0 = Number(x.t0 ?? x.t ?? 0);
    const t1 = Number(x.t1 ?? x.t2 ?? t0);
    const { t, t2, ...rest } = x;
    return { ...rest, id: String(x.id ?? `n${i + 1}`), t0, t1: Math.max(t0, t1), shot: x.shot ?? null, text: String(x.text ?? ''), status: x.status === 'fixed' ? 'fixed' : 'open' };
  });
  return { ...r, round: Number(r.round) > 0 ? Number(r.round) : 1, notes };
}

/** Rewrite review.json in the contract shape. */
export function reviewNormalize(project) {
  if (!fs.existsSync(reviewFile(project))) throw new Error('no review.json yet');
  const r = normalizeReview(readReview(project));
  writeJson(reviewFile(project), r);
  return r;
}

/** Add (or replace by id) one open note to review.json without starting a review round: what the build had to set
 *  aside (a kit part drawn as a stand-in, a look that could not be rendered). The review round keeps these. */
export function addNote(project, note) {
  const f = reviewFile(project);
  const r = readReview(project);
  r.notes = [...(r.notes ?? []).filter((x) => x.id !== note.id), { t0: 0, t1: 0, shot: null, must_fix: false, kind: 'technical', status: 'open', ...note }];
  writeJson(f, r);
  return r;
}

/** The look at the dailies could not run: close the review round (round 1 at least) with one open note saying why,
 *  keeping any note already there, so the feedback gate opens and the user sees what was not checked. */
export function reviewSkip(project, why = 'the stills could not be rendered') {
  const r = readReview(project);
  const notes = [...(r.notes ?? []).filter((x) => x.id !== 'look-skipped'), { id: 'look-skipped', t0: 0, t1: 0, shot: null, must_fix: false, kind: 'technical', status: 'open', text: `Claude could not look at this build before showing it (${why}). Watch it with that in mind and note anything that looks wrong.` }];
  const out = normalizeReview({ ...r, round: Math.max(1, Number(r.round) || 0), version: r.version ?? 'dailies', notes });
  out.pass = out.notes.every((x) => x.status === 'fixed' || !x.must_fix);
  writeJson(reviewFile(project), out);
  return out;
}

/** Mark notes fixed (ids, or "must" for every must-fix) or open again; writes review.json in the contract shape. */
export function reviewMark(project, status, ids) {
  if (!['fixed', 'open'].includes(status)) throw new Error(`bad status "${status}" (use fixed, open)`);
  if (!fs.existsSync(reviewFile(project))) throw new Error('no review.json yet');
  const r = normalizeReview(readReview(project));
  const want = new Set(ids);
  const known = new Set(r.notes.map((x) => x.id));
  for (const id of want) if (id !== 'must' && id !== 'all' && !known.has(id)) throw new Error(`no note "${id}" in review.json`);
  let c = 0;
  for (const x of r.notes) if (want.has('all') || want.has(x.id) || (want.has('must') && x.must_fix)) { x.status = status; c++; }
  r.pass = r.notes.every((x) => x.status === 'fixed' || !x.must_fix);
  writeJson(reviewFile(project), r);
  return { review: r, changed: c };
}

/** Scene and fix workers still at work: a start in logs/timing.jsonl without its end (a scene whose file was set aside
 *  as logs/<scene>.broken.* counts as finished). -> [{ what: 'scene'|'fix', id, since }] */
export function openWork(project) {
  const dir = projectDir(project);
  const open = new Map();
  for (const e of readTiming(dir)) {
    if (e.what !== 'scene' && e.what !== 'fix') continue;
    const k = `${e.what}:${e.id}`;
    if (e.phase === 'start') open.set(k, { what: e.what, id: e.id, since: e.ts });
    else open.delete(k);
  }
  if (!open.size) return [];
  const shots = readJson(path.join(dir, 'shots.json'), {}).shots ?? [];
  let logs = [];
  try { logs = fs.readdirSync(path.join(dir, 'logs')); } catch {}
  const broken = (id) => { const sc = shots.find((s) => String(s.id) === String(id))?.scene; return !!sc && logs.some((f) => f.startsWith(`${sc}.broken.`)); };
  return [...open.values()].filter((w) => !broken(w.id));
}
/** Throws while scene or fix workers are still at work: the fix round ends and a cut renders only once all are back. */
export function assertNoOpenWork(project, doing) {
  const w = openWork(project);
  if (w.length) throw new Error(`${doing} refused: ${w.map((x) => `${x.what} ${x.id}`).join(', ')} still at work (started, not compiled). Wait for every worker of this round, then do it once; --force only if a worker died`);
}

export const MUSIC_SEARCH = ['searching', 'done', 'none', 'failed'];
/** The user's own music request on the brand page: state.json music_search { id, query, status, added: [track ids], note? }.
 *  A new id starts fresh; the same id keeps its query and adds to `added`. */
export function setMusicSearch(project, id, status, { query, added = [], note } = {}) {
  if (!MUSIC_SEARCH.includes(status)) throw new Error(`bad music search status "${status}" (use ${MUSIC_SEARCH.join(', ')})`);
  let first = false;
  const out = update(project, (state) => {
    const was = state.music_search?.id === String(id) ? state.music_search : null;
    first = !was;
    state.music_search = { id: String(id), query: query ?? was?.query ?? '', status, added: [...new Set([...(was?.added ?? []), ...added.map(String)])], ...(note != null ? { note } : was?.note ? { note: was.note } : {}), at: new Date().toISOString() };
  });
  if (first) mark(project, 'music', `search-${id}`, 'start');
  if (status !== 'searching') mark(project, 'music', `search-${id}`, 'end', { status, added: out.music_search.added.length });
  return out;
}

export const SCRIPT_REQUEST = ['sent', 'working', 'done', 'failed'];
/** The user's script changes asked for in words on the build page: state.json script_requests [{ id, text, status, note?, shots?, ts }].
 *  Upsert by id; text and ts are kept from the first write. Timing marks script-request <id> (working = start, done|failed = end). */
export function setScriptRequest(project, id, status, { text, note, shots } = {}) {
  if (!SCRIPT_REQUEST.includes(status)) throw new Error(`bad script request status "${status}" (use ${SCRIPT_REQUEST.join(', ')})`);
  let was;
  const out = update(project, (state) => {
    const list = Array.isArray(state.script_requests) ? state.script_requests : (state.script_requests = []);
    let r = list.find((x) => x.id === String(id));
    if (!r) list.push((r = { id: String(id), text: text ?? '', status: 'sent', ts: new Date().toISOString() }));
    was = r.status;
    r.status = status;
    if (text != null && !r.text) r.text = text;
    if (note != null) r.note = note;
    if (shots != null) r.shots = shots.map(String);
    r.at = new Date().toISOString();
  });
  if (status === 'working' && was !== 'working') mark(project, 'script-request', id, 'start');
  else if ((status === 'done' || status === 'failed') && was !== status) mark(project, 'script-request', id, 'end', status === 'failed' ? { error: true } : {});
  return out;
}
