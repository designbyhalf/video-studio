#!/usr/bin/env node
// helpers.mjs <project> <list|wait|start|done> : the film author's mechanical side jobs (a saved site element turned
// into a component, repetitive variants, a re-layout for another ratio), each done by a Sonnet helper.
//   The author writes P/helpers.json: { "requests": [ { "id": "pricing-card", "brief": "exact spec", "reads": [paths],
//   "writes": [paths] } ] } (append; never rename an id). Whoever starts a helper (the author when it has the Agent
//   tool, else the director) runs `start <id>` first and starts the helper only when it prints ok: a second start of
//   the same id is refused, so a helper never runs twice. The helper runs `done <id>` (or `--failed "why"`) last.
//   Statuses are appended to P/logs/helpers.jsonl, so the author and the director never write the same file.
//   list   every request with its status: pending, started, done, failed (the author checks it at each look)
//   wait   blocks until a request nobody has started exists (first line "requests: <ids>", then one JSON per line,
//          exit 0), the author is finished (first line "done: the author is finished", exit 0) or --timeout minutes
//          pass (exit 2: run it again)
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs, readJson, cli } from './lib/json.mjs';
import { isMain, projectDir } from './lib/paths.mjs';
import { mark } from './lib/timing.mjs';
import { readState } from './lib/state.mjs';
import { withLock } from './lib/events.mjs';

const HELP = `usage: helpers.mjs <project> list | wait [--timeout 30] | start <id> [--model sonnet] | done <id> [--failed "why"]
  list: "ok helpers: 3 requests: pricing-card done, logo-row started, store-4x5 pending"
  wait: exit 0 with first line "requests: <ids>" then each request nobody has started (JSON lines), or with first
  line "done: the author is finished" once the author's check step is done or active; exit 2 after --timeout minutes
  (default 30).`;

const log = (dir) => path.join(dir, 'logs', 'helpers.jsonl');
export const requests = (dir) => (readJson(path.join(dir, 'helpers.json'), {}).requests ?? []).filter((r) => r?.id);
/** { <id>: { status, why?, ts } } from the append-only log. */
export function statuses(dir) {
  const out = {};
  let lines = [];
  try { lines = fs.readFileSync(log(dir), 'utf8').split('\n').filter(Boolean); } catch {}
  for (const l of lines) { try { const e = JSON.parse(l); out[e.id] = { status: e.status, ...(e.why ? { why: e.why } : {}), ts: e.ts }; } catch {} }
  return out;
}
export function setStatus(dir, id, status, extra = {}) {
  if (!requests(dir).some((r) => r.id === id)) throw new Error(`no helper request "${id}" in helpers.json`);
  fs.mkdirSync(path.dirname(log(dir)), { recursive: true });
  // start is a claim: the author and the director may both see a new request; only the first start wins
  withLock(log(dir), () => {
    if (status === 'started' && statuses(dir)[id]) throw new Error(`helper "${id}" already started (${statuses(dir)[id].status}): do not start it again`);
    fs.appendFileSync(log(dir), JSON.stringify({ ts: new Date().toISOString(), id, status, ...extra }) + '\n');
  });
  if (status === 'started') mark(dir, 'helper', id, 'start', extra.model ? { model: extra.model } : {});
  else mark(dir, 'helper', id, 'end', status === 'failed' ? { error: true } : {});
}
/** What `wait` prints (exit 0) when there is something to say, else null: keep waiting. Pure. */
export function waitLines(todo, finished) {
  if (todo.length) return [`requests: ${todo.map((r) => r.id).join(', ')}`, ...todo.map((r) => JSON.stringify(r))];
  return finished ? ['done: the author is finished'] : null;
}
/** Requests nobody has started yet. */
export const unstarted = (dir) => { const st = statuses(dir); return requests(dir).filter((r) => !st[r.id]); };
const authorFinished = (dir) => (readState(dir).build?.steps ?? []).some((s) => s.id === 'check' && s.status !== 'pending');

if (isMain(import.meta.url)) cli(async (argv) => {
  const a = parseArgs(argv);
  const [p, cmd, id] = a._;
  if (!p || !cmd) throw new Error(HELP.split('\n')[0]);
  const dir = projectDir(p);
  if (cmd === 'list') {
    const st = statuses(dir);
    const rs = requests(dir);
    console.log(`ok helpers: ${rs.length} request${rs.length === 1 ? '' : 's'}${rs.length ? ': ' + rs.map((r) => `${r.id} ${st[r.id]?.status ?? 'pending'}${st[r.id]?.why ? ` (${st[r.id].why})` : ''}`).join(', ') : ''}`);
  } else if (cmd === 'start' || cmd === 'done') {
    if (!id) throw new Error(`usage: helpers.mjs <project> ${cmd} <id>`);
    if (cmd === 'start') setStatus(dir, id, 'started', a.model ? { model: String(a.model) } : {});
    else setStatus(dir, id, a.failed ? 'failed' : 'done', a.failed ? { why: String(a.failed) } : {});
    console.log(`ok helpers: ${id} ${cmd === 'start' ? 'started' : a.failed ? 'failed' : 'done'}`);
  } else if (cmd === 'wait') {
    const until = Date.now() + (Number(a.timeout) || 30) * 60e3;
    for (;;) {
      const lines = waitLines(unstarted(dir), authorFinished(dir));
      if (lines) { console.log(lines.join('\n')); return; }
      if (Date.now() > until) { console.log('ok helpers: nothing yet (timed out; run it again)'); process.exit(2); }
      await new Promise((r) => setTimeout(r, 5000));
    }
  } else throw new Error(`unknown command "${cmd}" (list, wait, start, done)`);
}, HELP);
