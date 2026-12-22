// node --test skills/start/ui/test/
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const STUDIO = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "studio.mjs");
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "studio-wait-"));
const runWait = (root, page, extra = []) => new Promise((res) => {
  const p = spawn(process.execPath, [STUDIO, "wait", page, "--project", "Projects/demo", "--root", root, ...extra]);
  let out = "";
  p.stdout.on("data", (d) => (out += d));
  p.on("exit", (code) => res({ code, out }));
});
const answer = (root, page, body) => {
  const d = path.join(root, "Projects/demo/answers");
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, `${page}.json`), JSON.stringify(body));
};

test("an answer ends the wait with a summary", async () => {
  const root = tmp();
  const w = runWait(root, "script", ["--timeout", "0.2"]);
  setTimeout(() => answer(root, "script", { decision: "approve", edits: [{ beat: 2, field: "onScreen", from: "a", to: "b" }] }), 600);
  const { code, out } = await w;
  assert.equal(code, 0);
  assert.match(out, /APPROVED/);
  assert.match(out, /Scene 2 on-screen words: "a" -> "b"/);
  const events = fs.readFileSync(path.join(root, "Projects/demo/events.jsonl"), "utf8");
  assert.match(events, /"kind":"wait"/);
});

test("no answer: exit 2", async () => {
  const root = tmp();
  const { code } = await runWait(root, "brand", ["--timeout", "0.02"]);
  assert.equal(code, 2);
});

test("an answer sent between a timeout and the rerun is picked up at once", async () => {
  const root = tmp();
  assert.equal((await runWait(root, "feedback", ["--timeout", "0.02"])).code, 2);
  answer(root, "feedback", { action: "final", comments: [] });
  const t0 = Date.now();
  const { code, out } = await runWait(root, "feedback", ["--timeout", "0.1"]);
  assert.equal(code, 0);
  assert.ok(Date.now() - t0 < 3000);
  assert.match(out, /Make the final video/);
});

test("an answer sent before the first wait counts; once handed over it doesn't count again", async () => {
  const root = tmp();
  answer(root, "brief", { brief: { what: "A launch film" } });
  assert.equal((await runWait(root, "brief", ["--timeout", "0.1"])).code, 0);
  assert.equal((await runWait(root, "brief", ["--timeout", "0.02"])).code, 2);
});

test("use chat instead", async () => {
  const root = tmp();
  answer(root, "brand", { mode: "chat" });
  const { code, out } = await runWait(root, "brand", ["--timeout", "0.1"]);
  assert.equal(code, 0);
  assert.match(out, /chose chat/);
});

test("music request: wait brand returns it at once (not an approval), once per request id, and re-arms", async () => {
  const root = tmp();
  const d = path.join(root, "Projects/demo/answers");
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, "music-request.json"), JSON.stringify({ id: "m1", query: "slow lo-fi piano", ts: new Date().toISOString() }));
  const t0 = Date.now();
  const a = await runWait(root, "brand", ["--timeout", "0.1"]);
  assert.equal(a.code, 0);
  assert.ok(Date.now() - t0 < 3000);
  const [first, second] = a.out.split("\n");
  assert.match(first, /^MUSIC REQUEST \(not an approval/);
  assert.deepEqual(JSON.parse(second), { event: "music-request", id: "m1", query: "slow lo-fi piano" });
  assert.doesNotMatch(a.out, /APPROVED/);
  // Handed over once: the same wait now just waits.
  assert.equal((await runWait(root, "brand", ["--timeout", "0.02"])).code, 2);
  // A newer request (sent while a wait is pending) ends that wait.
  const w = runWait(root, "brand", ["--timeout", "0.2"]);
  setTimeout(() => fs.writeFileSync(path.join(d, "music-request.json"), JSON.stringify({ id: "m2", query: "calmer, strings", ts: new Date().toISOString() })), 700);
  const b = await w;
  assert.equal(b.code, 0);
  assert.equal(JSON.parse(b.out.split("\n")[1]).id, "m2");
  // Other pages never return it.
  assert.equal((await runWait(root, "script", ["--timeout", "0.02"])).code, 2);
});

test("questions: ask writes an open question, the endpoint answers it, wait question returns it", async () => {
  const { askQuestion } = await import("../serve.mjs");
  const root = tmp();
  fs.mkdirSync(path.join(root, "Projects/demo"), { recursive: true });
  const q = askQuestion({ root, project: "Projects/demo", text: "Which opening?", options: ["a", "b"], about: { comment_id: "c1", shot: 2 }, id: "q1" });
  assert.deepEqual({ ...q, ts: undefined }, { id: "q1", about: { comment_id: "c1", shot: 2 }, text: "Which opening?", options: ["a", "b"], multi: false, status: "open", ts: undefined });
  assert.throws(() => askQuestion({ root, project: "Projects/demo", text: "again", id: "q1" }), /already/);
  assert.throws(() => askQuestion({ root, project: "Projects/demo", text: "  " }), /plain text/);
  // Nobody answered yet: wait question times out with exit 2.
  assert.equal((await runWait(root, "question", ["--id", "q1", "--timeout", "0.02"])).code, 2);
  const file = path.join(root, "Projects/demo/answers/questions.json");
  // The page's answer ends the wait with { id, answer, option? }.
  const w = runWait(root, "question", ["--id", "q1", "--timeout", "0.2"]);
  setTimeout(() => { const l = JSON.parse(fs.readFileSync(file, "utf8")); Object.assign(l[0], { status: "answered", answer: "b", option: "b" }); fs.writeFileSync(file, JSON.stringify(l)); }, 700);
  const r = await w;
  assert.equal(r.code, 0);
  assert.deepEqual(JSON.parse(r.out), { id: "q1", answer: "b", option: "b" });
});

test("while the video builds, the script wait says nothing on the page; the feedback wait still does", async () => {
  const root = tmp();
  const P = path.join(root, "Projects/demo");
  fs.mkdirSync(P, { recursive: true });
  fs.writeFileSync(path.join(P, "state.json"), JSON.stringify({ stage: "build" }));
  answer(root, "script", { decision: "approve", edits: [] });
  assert.equal((await runWait(root, "script", ["--timeout", "0.1"])).code, 0);
  const events = () => { try { return fs.readFileSync(path.join(P, "events.jsonl"), "utf8"); } catch { return ""; } };
  assert.doesNotMatch(events(), /script is ready/);
  await runWait(root, "feedback", ["--timeout", "0.02"]);
  assert.match(events(), /ready for your notes/);
});
