#!/usr/bin/env node
// events.mjs: emit | start | end write Projects/<slug>/events.jsonl and timeline.json;
// stage | build | state | review write state.json and review.json (what the studio page reads). Also exports the functions.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs, cli } from './lib/json.mjs';
import { emit, start, end, readEvents } from './lib/events.mjs';
import { isMain, projectDir } from './lib/paths.mjs';
import { setStage, buildStart, buildStep, buildScene, buildScenes, setKeys, reviewMark, reviewNormalize, reviewSkip, readState, assertNoOpenWork, openWork, setMusicSearch, setScriptRequest, syncScenesFromFiles } from './lib/state.mjs';
import { mark, readTiming } from './lib/timing.mjs';

export { emit, start, end, readEvents, setStage, buildStart, buildStep, buildScene, buildScenes, setKeys, reviewMark, readState, openWork };

const HELP = `usage:
  events.mjs emit <project> <step> <kind> "<msg>" [--pct n] [--eta s] [--who claude|user|chat]
                  kind: start|progress|done|error|wait|ask
  events.mjs start <project> <step> [--who user]    open a timeline entry; --who user marks a user stop (brief, brand, script, feedback, final)
  events.mjs end <project> <step>
  Each event line: {ts, step, kind, msg, pct?, eta?, who?}

  state.json (the page reads it; never write it by hand):
  events.mjs stage <project> <brief|brand|build|feedback|final> [--force]
                  only moves forward (a stage behind the current one is ignored, "kept", unless --force);
                  feedback is refused until every build step is done and review.json has a round
  events.mjs build <project> start [--kind first|revision] [--steps board,scenes,preview]
                  first: script (the storyboard), prep (reading the site), scenes, check, preview (one author
                  writes the film; prep starts when script is done and ends at the first scene written). revision: board, scenes, preview
                  (the optional storyboard flow's board, kit, dailies, fixes and older builds' shots, cut, review are accepted)
  events.mjs build <project> <script|prep|scenes|check|preview|...> <pending|active|done> [--n 3] [--of 9] [--pct 40] [--model opus]
                  ("world" or "prep" on a project without that step is accepted and ignored.)
                  earlier steps become done; build.percent is recomputed and never runs backwards.
                  Refused (exit 1) while a scene is still being written (a start in logs/timing.jsonl without its end):
                  scenes done, check done, fixes done, dailies active, preview active|done. --force only if a worker died.
                  --model marks who does the step (logged on its start in logs/timing.jsonl).
  events.mjs build <project> scene <id> <reading|writing|compiled|rendered> [--label "The comb opens"] [--model sonnet]
                  one scene's progress (25, 70, 90, 100 %) in build.scenes; safe to call from parallel workers
  events.mjs script-request <project> <id> <sent|working|done|failed> [--text "..."] [--note "..."] [--shots 3,4]
                  state.json script_requests [{ id, text, status, note?, shots?, ts }]: a script change the user asked for in words
  events.mjs music-search <project> <request id> <searching|done|none|failed> [--query "..."] [--added id,id] [--note "..."]
                  state.json music_search { id, query, status, added, note? } for the user's own music request (brand page)
  events.mjs state <project> key=value ...        other keys (engine, brand, direction_id, track_id, files.preview ...)
  logs/timing.jsonl (stages, build steps, stops, scenes and every kit script log themselves; workers add):
  events.mjs time <project> <what> <id> <start|end> [--model sonnet]   e.g. time P worker brand-scout start --model sonnet
                  (--model on a start records which model the worker ran on, to compare cost and quality)
  events.mjs heartbeat <project> [--quiet 60] [--watch [--grace 120]]   while scenes are being written or a build step is
                  active and the page has been silent for --quiet s, emit "Still writing scene 3 (1 min 20 s)" or the
                  active step ("Still writing the scenes (2 min 5 s)"); --watch repeats every 15 s until the
                  build is over (every step done) or nothing is at work, 60 min at most.
                  Each tick also reads custom/scenes/: a file that appears marks its scene writing, one left alone
                  20 s (with a newer scene file, or after a look) marks it done; nobody has to report it
  review.json:
  events.mjs review <project> <fixed|open> <ids,comma | must | all>   set note statuses
  events.mjs review <project> skip --why "..."     the look could not run: round 1 with one open note saying why (so the build can finish)
  events.mjs review <project> normalize           bring a hand-written review.json to { round, notes: [{ id, t0, t1, shot, text, status }] }`;

const STEP_SAY = { script: 'writing the storyboard', prep: 'reading the site and the storyboard', world: "building the film's world", scenes: 'writing the scenes', check: 'looking over the whole film', preview: 'rendering the preview', board: 'working on your notes', kit: 'building the kit', dailies: 'looking at the dailies', fixes: 'fixing what the look found' };
const ago = (ms) => { const m = Math.max(0, Math.round(ms / 1000)); return m >= 60 ? `${Math.floor(m / 60)} min ${m % 60} s` : `${m} s`; };
/** The build step that is active now, with when it started (from logs/timing.jsonl), or null. */
export function activeStep(project) {
  const steps = readState(project).build?.steps ?? [];
  const s = steps.find((x) => x.status === 'active');
  if (!s) return null;
  const marks = readTiming(project).filter((e) => e.what === 'build' && e.id === s.id && e.phase === 'start');
  return { id: s.id, since: marks.at(-1)?.ts ?? null };
}
/** When scenes are being written (or fixed), or a build step is active, and the page has heard nothing for `quiet`
 *  seconds, say what is still at work. Returns the message emitted, or null. */
export function heartbeat(project, quiet = 60) {
  try { syncScenesFromFiles(project); } catch {} // progress comes from the scene files, reported or not
  const open = openWork(project);
  const step = open.length ? null : activeStep(project);
  if (!open.length && !step) return null;
  // the page hears from events.jsonl and from state.json (per-scene status): silent since the later of the two
  const last = readEvents(project).at(-1);
  let stateAt = 0;
  try { stateAt = fs.statSync(path.join(projectDir(project), 'state.json')).mtimeMs; } catch {}
  const silent = (Date.now() - Math.max(last ? Date.parse(last.ts) : 0, stateAt)) / 1000;
  if (silent < quiet) return null;
  let msg;
  if (open.length) {
    const since = Math.min(...open.map((w) => Date.parse(w.since)));
    msg = `Still writing ${open.length > 1 ? 'scenes' : 'scene'} ${open.map((w) => w.id).join(', ')} (${ago(Date.now() - since)})`;
  } else {
    const what = STEP_SAY[step.id] ?? `on ${step.id}`;
    msg = `Still ${what}${step.since ? ` (${ago(Date.now() - Date.parse(step.since))})` : ''}`;
  }
  emit(project, 'build', 'progress', msg);
  return msg;
}
/** The build is over: every step done (or no build at all). */
const buildOver = (project) => { const st = readState(project).build?.steps ?? []; return !st.length || st.every((x) => x.status === 'done'); };

if (isMain(import.meta.url)) {
  cli(async (argv) => {
    const a = parseArgs(argv, { bool: ['force', 'watch'] });
    const [cmd, project, step, kind, msg] = a._;
    if (cmd === 'emit') {
      if (!project || !step || !kind) throw new Error('usage: events.mjs emit <project> <step> <kind> "<msg>"');
      emit(project, step, kind, msg || '', { pct: a.pct, eta: a.eta, who: a.who });
    } else if (cmd === 'start') {
      if (!project || !step) throw new Error('usage: events.mjs start <project> <step>');
      start(project, step, a.who || 'claude');
    } else if (cmd === 'end') {
      if (!project || !step) throw new Error('usage: events.mjs end <project> <step>');
      end(project, step);
    } else if (cmd === 'stage') {
      if (!project || !step) throw new Error('usage: events.mjs stage <project> <brief|brand|build|feedback|final>');
      const r = setStage(project, step, { force: a.force === true });
      if (r.kept) { console.log(`ok stage: kept ${r.state.stage} (${step} is behind it; --force to go back)`); return; }
    } else if (cmd === 'build') {
      if (!project || !step) throw new Error('usage: events.mjs build <project> start | <step> <status>');
      let st;
      const had = readState(project).build?.steps ?? [];
      if (step === 'world' && !had.some((x) => x.id === 'world')) { console.log('ok build: world (no such step any more, nothing to do)'); return; }
      if (step === 'prep' && had.length && !had.some((x) => x.id === 'prep')) { console.log('ok build: prep (not a step of this build, nothing to do)'); return; }
      if (step === 'scene') {
        const [, , , id, status] = a._;
        if (!id || !status) throw new Error('usage: events.mjs build <project> scene <id> <reading|writing|compiled|rendered>');
        st = buildScene(project, id, status, { label: a.label, model: a.model });
        console.log(`ok build: scene ${id} ${status}, ${st.build.percent}%`);
        return;
      }
      if (step === 'start') st = buildStart(project, a.kind || 'first', a.steps ? String(a.steps).split(',').filter(Boolean) : undefined);
      else {
        if (!kind) throw new Error('usage: events.mjs build <project> <step> <pending|active|done> [--n 3] [--of 9]');
        // a round ends only when all its workers are back: no "fixes done", "scenes done" or preview while one still writes
        if (!a.force && ((['fixes', 'scenes', 'check'].includes(step) && kind === 'done') || (step === 'preview' && kind !== 'pending') || (['cut', 'dailies'].includes(step) && kind === 'active'))) assertNoOpenWork(project, `build ${step} ${kind}`);
        st = buildStep(project, step, kind, { n: a.n, of: a.of, pct: a.pct, model: a.model });
      }
      console.log(`ok build: ${step}${kind && step !== 'start' ? ' ' + kind : ''}, ${st.build.kind}, ${st.build.percent}%`);
      return;
    } else if (cmd === 'script-request') {
      const [, , id, status] = a._;
      if (!project || !id || !status) throw new Error('usage: events.mjs script-request <project> <id> <sent|working|done|failed> [--text "..."] [--note "..."] [--shots 3,4]');
      const st = setScriptRequest(project, id, status, { text: a.text, note: a.note, shots: a.shots ? String(a.shots).split(',').filter(Boolean) : undefined });
      console.log(`ok script-request: ${id} ${status}, ${st.script_requests.filter((x) => x.status === 'sent' || x.status === 'working').length} open`);
      return;
    } else if (cmd === 'music-search') {
      const [, , id, status] = a._;
      if (!project || !id || !status) throw new Error('usage: events.mjs music-search <project> <request id> <searching|done|none|failed> [--query "..."] [--added id,id] [--note "..."]');
      const st = setMusicSearch(project, id, status, { query: a.query, added: a.added ? String(a.added).split(',').filter(Boolean) : [], note: a.note });
      console.log(`ok music-search: ${id} ${status}, ${st.music_search.added.length} added`);
      return;
    } else if (cmd === 'heartbeat') {
      if (!project) throw new Error('usage: events.mjs heartbeat <project> [--quiet 60] [--watch]');
      const quiet = Number(a.quiet) || 60;
      if (!a.watch) { const r = heartbeat(project, quiet); console.log(`ok heartbeat: ${r ?? 'nothing to say'}`); return; }
      // --watch: every 15 s while scenes are being written or a build step is active (60 min at most); ends once
      // nothing is at work and the build is over (or after the grace period when nothing ever started)
      const t0 = Date.now();
      let seen = false;
      for (;;) {
        const open = openWork(project);
        const busy = open.length > 0 || (!buildOver(project) && !!activeStep(project));
        if (busy) seen = true;
        if ((!busy && (seen || Date.now() - t0 >= (a.grace != null ? Number(a.grace) : 120) * 1000)) || Date.now() - t0 > 60 * 60000) break;
        heartbeat(project, quiet);
        await new Promise((r) => setTimeout(r, 15000));
      }
      console.log('ok heartbeat: every worker is back');
      return;
    } else if (cmd === 'time') {
      const phase = a._[4];
      if (!project || !step || !kind || !['start', 'end'].includes(phase)) throw new Error('usage: events.mjs time <project> <what> <id> <start|end>');
      mark(project, step, kind, phase, a.model ? { model: String(a.model) } : {});
      console.log(`ok time: ${step} ${kind} ${phase}`);
      return;
    } else if (cmd === 'state') {
      if (!project || a._.length < 3) throw new Error('usage: events.mjs state <project> key=value ...');
      setKeys(project, a._.slice(2));
      console.log(`ok state: ${a._.slice(2).map((p) => p.split('=')[0]).join(', ')}`);
      return;
    } else if (cmd === 'review') {
      if (!project || !step) throw new Error('usage: events.mjs review <project> <fixed|open> <ids | must | all> | normalize');
      if (step === 'skip') {
        // the look could not run (the dailies render failed): close the round with one open note for the user
        const r = reviewSkip(project, a.why);
        console.log(`ok review: round ${r.round} closed without a look, ${r.notes.filter((x) => x.status === 'open').length} open`);
        return;
      }
      if (step === 'normalize') {
        const r = reviewNormalize(project);
        console.log(`ok review: round ${r.round}, ${r.notes.length} notes, ${r.notes.filter((x) => x.status === 'open').length} open`);
        return;
      }
      if (!kind) throw new Error('usage: events.mjs review <project> <fixed|open> <ids | must | all>');
      const { review, changed } = reviewMark(project, step, String(kind).split(',').filter(Boolean));
      console.log(`ok review: ${changed} ${step}, ${review.notes.filter((x) => x.status === 'open').length} open`);
      return;
    } else throw new Error('unknown command (emit|start|end|stage|build|state|review|time|heartbeat|music-search|script-request)');
    console.log(`ok ${cmd}: ${step}`);
  }, HELP);
}
