// The page's own logic (live.js): when Feedback opens, the build's named steps, Claude's review, the script.
// Plus the fake project's still states and the alignment rules in the stylesheet.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { currentStep, feedbackOpen, revisionActive, noteStatus, buildProgress, stepLabel, reviewNotes, reviewRunning, scriptTimeline, storyboardRows, scriptText, running, norm, quietEvent, chatWait, creeper, sceneList, sceneBoundary, textFields } from "../live.js";
import { activityLines } from "../page-preview.js";
import { findBin } from "../serve.mjs";

const UI = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const iso = (msAgo = 0) => new Date(Date.now() - msAgo).toISOString();
const answered = { brief: { at: iso(9e5) }, brand: { decision: "approve", at: iso(8e5) } };
const first = (statuses, extra = {}) => ["script", "shots", "scenes", "cut", "review", "fixes", "preview"].map((id, i) => ({ id, status: statuses[i] || "pending", ...(extra[id] || {}) }));
const ev = (step, kind, msg = "", extra = {}) => norm({ step, kind, msg, ts: iso(), ...extra });

test("Feedback stays shut while the stage is build, even with a preview file and a waiting request", () => {
  const snap = { answers: answered, pending: ["feedback"], preview: { file: "out/preview-v1.mp4", mtime: Date.now() },
    state: { stage: "build", step: "build", updated: iso(1000), build: { kind: "first", percent: 80, steps: first(["done", "done", "done", "done", "done", "active"]) } } };
  assert.equal(feedbackOpen(snap), false);
  assert.equal(currentStep(snap), "preview");
});

test("Feedback opens the moment the stage is feedback", () => {
  const snap = { answers: answered, pending: ["feedback"], preview: { mtime: Date.now() },
    state: { stage: "feedback", updated: iso(1000), build: { kind: "first", percent: 100, steps: first(Array(7).fill("done")) } } };
  assert.equal(currentStep(snap), "feedback");
});

test("notes sent: the page stays on Feedback while the revision is built, before and after the director starts it", () => {
  const done = { kind: "first", percent: 100, steps: first(Array(7).fill("done")) };
  const sent = { answers: { ...answered, feedback: { action: "notes", at: iso(1000) } }, pending: [], preview: { mtime: Date.now() - 5e4 }, state: { stage: "feedback", updated: iso(60000), build: done } };
  assert.equal(currentStep(sent), "feedback");
  const early = buildProgress(sent, []);
  assert.equal(early.kind, "revision");
  assert.equal(early.title, "Applying your notes");
  assert.equal(early.done, false);
  assert.deepEqual(early.steps.map((s) => s.status), ["active", "pending", "pending", "pending"]);

  const rev = { ...sent, state: { stage: "feedback", updated: iso(0), build: { kind: "revision", percent: 40, steps: [
    { id: "shots", label: "Your notes", status: "done" }, { id: "scenes", label: "Scenes", status: "active", n: 1, of: 3 }, { id: "cut", label: "New cut", status: "pending" }, { id: "preview", label: "Preview", status: "pending" }] } } };
  assert.equal(currentStep(rev), "feedback");
  assert.equal(revisionActive(rev), true);
  const bp = buildProgress(rev, []);
  assert.equal(bp.title, "Applying your notes");
  assert.equal(bp.percent, 40);
  assert.equal(bp.done, false);
  assert.deepEqual(bp.steps.map(stepLabel), ["Your notes", "Scenes 1 of 3", "New cut", "Preview"]);
  // No first-build step (script, review, fixes) is replayed.
  assert.ok(!bp.steps.some((s) => ["script", "review", "fixes"].includes(s.id)));

  const back = { ...rev, pending: ["feedback"], state: { stage: "feedback", updated: iso(0), build: { ...rev.state.build, percent: 100, steps: rev.state.build.steps.map((s) => ({ ...s, status: "done" })) } } };
  assert.equal(currentStep(back), "feedback");
});

test("asking for the final video goes to Final", () => {
  const snap = { answers: { ...answered, feedback: { action: "final", at: iso(0) } }, pending: [], state: { stage: "feedback", updated: iso(5000) } };
  assert.equal(currentStep(snap), "final");
});

test("build steps come from state.json: labels, scenes n of N, percent", () => {
  const snap = { state: { stage: "build", build: { kind: "first", percent: 31, steps: first(["done", "done", "active"], { scenes: { n: 4, of: 9 } }) } } };
  const bp = buildProgress(snap, []);
  assert.equal(bp.title, "Building your video");
  // The real percent: script 5 + shot list 10 + 4 of 9 scenes of 40, never less than what state.json says.
  assert.ok(Math.abs(bp.percent - (15 + (40 * 4) / 9)) < 0.01);
  assert.ok(bp.boundary > bp.percent && bp.boundary <= 15 + (40 * 5) / 9 + 0.01);
  assert.ok(bp.tau > 0);
  assert.equal(bp.done, false);
  assert.deepEqual(bp.steps.map(stepLabel), ["Script", "Shot list", "Scenes 4 of 9", "First cut", "Claude's review", "Fixes", "Preview"]);
  assert.equal(bp.active.id, "scenes");
});

test("a finished build is done: no active step, bar full, whatever the last event said", () => {
  const events = [ev("render", "start", "Joining scenes"), ev("render", "progress", "Joining scenes", { pct: 96 })];
  for (const state of [
    { stage: "feedback", build: { kind: "first", percent: 100, steps: first(Array(7).fill("done")) } },
    { stage: "feedback", build: { kind: "first", percent: 96, steps: first(["done", "done", "done", "done", "done", "done", "active"]) } },
  ]) {
    const bp = buildProgress({ state }, events);
    assert.equal(bp.done, true);
    assert.equal(bp.active, null);
    assert.equal(bp.percent, 100);
    assert.ok(bp.steps.every((s) => s.status === "done"));
  }
  // Looking back at Build from a later step is always the finished state.
  assert.equal(buildProgress({ state: { stage: "build", build: { percent: 50, steps: first(["done", "active"]) } } }, events, { readOnly: true }).done, true);
});

test("older projects without build.steps: steps are derived, nothing throws", () => {
  const none = buildProgress({ state: { step: "build" } }, []);
  // a brand-new project before the director's first build mark: the real steps, waiting (never an older set ticked off)
  assert.deepEqual(none.steps.map((s) => s.id), ["script", "prep", "scenes", "check", "preview"]);
  assert.deepEqual(buildProgress({ state: { step: "build" } }, [ev("look", "done", "Style brief ready")]).steps.map((s) => s.status), ["active", "pending", "pending", "pending", "pending"]);
  assert.equal(none.steps[0].status, "active");
  const mid = buildProgress({ state: { step: "build" }, script: { beats: [{ id: 1, onScreen: "Hi" }] }, shots: { shots: Array(9).fill({}) }, stills: Array(4).fill({}) },
    [ev("render", "start", "Building"), ev("render", "progress", "Building scene 4 of 9")]);
  assert.deepEqual(mid.steps.map((s) => s.status), ["done", "done", "active", "pending", "pending", "pending"]);
  assert.equal(stepLabel(mid.steps[2]), "Scenes 4 of 9");
  assert.ok(mid.percent > 0 && mid.percent < 100);
  assert.equal(buildProgress({}, []).done, false);
  // No state.json at all keeps the old rule: a new preview opens Feedback.
  assert.equal(currentStep({ answers: answered, preview: { mtime: Date.now() } }), "feedback");
  // A `step` without `stage` or `build` opens Feedback only on that step or when Claude waits for notes.
  assert.equal(currentStep({ answers: answered, preview: { mtime: Date.now() }, state: { step: "build", updated: iso(0) } }), "preview");
  assert.equal(currentStep({ answers: answered, preview: { mtime: Date.now() }, pending: ["feedback"], state: { step: "build", updated: iso(0) } }), "feedback");
});

test("review.json: the contract's notes, fixed and open; older shapes still read", () => {
  const notes = reviewNotes({ reviewNotes: { round: 1, pass: true, notes: [
    { id: "r1", t0: 1, t1: 2, shot: 1, text: "Fixed thing", status: "fixed", must_fix: true, kind: "creative" },
    { id: "r2", t0: 6.2, t1: 6.2, shot: 5, text: "Open thing", status: "open" }] } });
  assert.deepEqual(notes, [
    { id: "r1", t0: 1, t1: 2, shot: 1, text: "Fixed thing", status: "fixed" },
    { id: "r2", t0: 6.2, t1: null, shot: 5, text: "Open thing", status: "open" }]);
  const old = reviewNotes({ reviewNotes: [{ t: 2.5, t2: 3.5, shot: 2, must_fix: true, text: "Too close to the edge" }] });
  assert.deepEqual(old, [{ id: "1", t0: 2.5, t1: 3.5, shot: 2, text: "Too close to the edge", status: "open" }]);
  assert.deepEqual(reviewNotes({}), []);
});

test("Claude is reviewing while the review step is active", () => {
  assert.equal(reviewRunning({ state: { build: { steps: first(["done", "done", "done", "done", "active"]) } } }), true);
  assert.equal(reviewRunning({ state: { build: { steps: first(Array(7).fill("done")) } } }, [ev("review", "start")]), false);
  assert.equal(reviewRunning({}, [ev("review", "start", "Reviewing")]), true);
  assert.equal(reviewRunning({}, [ev("review", "start"), ev("review", "done")]), false);
});

test("review events show as work now; single notes stay quiet", () => {
  assert.equal(quietEvent(ev("checks", "start", "Reviewing the first cut")), false);
  assert.equal(quietEvent(ev("review", "note", "Logo late")), true);
  assert.equal(running([ev("review", "start", "Reviewing")]).step, "review");
});

test("script: story with shots[].titles, and beats[] as the fallback", () => {
  const script = { story: "It opens on a pile of laptops.", shots: [{ id: 1, titles: [{ text: "AI made software", t_s: 0.4 }, { text: "easy to make", t_s: 0.9 }] }, { id: 2, titles: [] }, { id: 3, titles: [{ text: "Preamb", t_s: 3.2 }] }] };
  assert.deepEqual(scriptTimeline(script), [
    { shot: 1, titles: [{ text: "AI made software", t_s: 0.4 }, { text: "easy to make", t_s: 0.9 }] },
    { shot: 3, titles: [{ text: "Preamb", t_s: 3.2 }] }]);
  assert.equal(scriptText(script), "AI made software\neasy to make\nPreamb");
  const old = { beats: [{ id: 1, start: 0, end: 6, onScreen: "Hello" }, { id: 2, start: 6, end: 12, onScreen: "" }, { id: 3, start: 12, end: 18, onScreen: "World" }] };
  assert.deepEqual(scriptTimeline(old), [{ shot: 1, titles: [{ text: "Hello", t_s: 0 }] }, { shot: 3, titles: [{ text: "World", t_s: 12 }] }]);
  assert.equal(scriptText(old), "Hello\nWorld");
  assert.equal(scriptText(null), "");
});

test("stylesheet and pages: cap-height trimming with a fallback, no Preview ready, Claude's notes off the user's list", () => {
  const css = fs.readFileSync(path.join(UI, "studio.css"), "utf8");
  assert.match(css, /@supports \(text-box-trim: trim-both\)/);
  assert.match(css, /text-box-edge: cap alphabetic/);
  assert.match(css, /\.cap \{[^}]*padding-bottom: 0\.14em/);
  assert.match(css, /\.progress-panel\.done \.loader[^{]*\{ display: none; \}/);
  assert.doesNotMatch(css, /gradient\(/);
  const src = (f) => fs.readFileSync(path.join(UI, f), "utf8");
  for (const f of ["app.js", "live.js", "page-preview.js", "page-feedback.js", "feedback.js", "serve.mjs", "test/fake-project.mjs"]) assert.doesNotMatch(src(f), /preview ready/i, f);
  assert.doesNotMatch(src("feedback.js"), /addClaudeNotes|by: "claude"/);
  assert.match(src("feedback.js"), /Claude is reviewing/);
});

test("fake project: each still state lands on the right page", { skip: !findBin("ffmpeg") && "ffmpeg not found" }, () => {
  const read = (P, rel) => { try { return JSON.parse(fs.readFileSync(path.join(P, rel), "utf8")); } catch { return null; } };
  const mt = (f) => { try { return fs.statSync(f).mtimeMs; } catch { return 0; } };
  const snapOf = (P) => {
    const answers = {};
    for (const p of ["brief", "brand", "script", "feedback", "final"]) { const a = read(P, `answers/${p}.json`); if (a) answers[p] = a; }
    const pending = ["brief", "brand", "script", "feedback", "final"].filter((p) => mt(path.join(P, "answers", `${p}.request`)) > mt(path.join(P, "answers", `${p}.json`)));
    const out = fs.existsSync(path.join(P, "out")) ? fs.readdirSync(path.join(P, "out")).filter((f) => /^preview.*\.mp4$/.test(f)) : [];
    const stills = fs.existsSync(path.join(P, "out/stills")) ? fs.readdirSync(path.join(P, "out/stills")) : [];
    return { answers, pending, state: read(P, "state.json"), script: read(P, "script.json"), reviewNotes: read(P, "review.json"), brand: read(P, "brand.json"), directions: read(P, "directions.json"), track: read(P, "music/track.json"),
      preview: out.length ? { file: out[0], mtime: mt(path.join(P, "out", out[0])) } : null, stills: stills.map((name) => ({ name })) };
  };
  const expect = { "brand-loading": "brand", build: "preview", "build-done": "preview", revision: "feedback", feedback: "feedback" };
  for (const [state, page] of Object.entries(expect)) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "studio-fake-"));
    execFileSync(process.execPath, [path.join(UI, "test/fake-project.mjs"), root, "--state", state], { stdio: "pipe" });
    const snap = snapOf(path.join(root, "Projects/demo"));
    assert.equal(currentStep(snap), page, state);
    const bp = buildProgress(snap, []);
    if (state === "build") { assert.equal(sceneList(snap).length, 9); assert.equal(bp.done, false); assert.equal(stepLabel(bp.steps[2]), "Scenes 4 of 9"); assert.ok(snap.script.story); assert.equal(snap.stills.length, 4); }
    if (state === "build-done") { assert.equal(bp.done, false); assert.equal(bp.opening, true); assert.ok(bp.percent <= 97); }
    if (state === "revision") { assert.equal(bp.title, "Applying your notes"); assert.equal(bp.done, false); assert.equal(bp.steps.length, 4); }
    if (state === "feedback") { assert.equal(textFields({ shots: read(path.join(root, "Projects/demo"), "shots.json"), video: read(path.join(root, "Projects/demo"), "video.json") }).length, 8); assert.equal(bp.done, true); assert.deepEqual(reviewNotes(snap).map((n) => n.status), ["fixed", "fixed", "open"]); }
    if (state === "brand-loading") { assert.equal(snap.brand.partial, true); assert.equal(snap.track.id, "groove"); assert.equal(snap.directions.length, 1); }
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the page follows the stage and the answers, and never steps back when Claude writes state.json again", () => {
  // The user's run: brand approved at T, then `state direction_id=...` rewrote state.json while the stage was still brand.
  const snap = { answers: { brief: { at: iso(9e5) }, brand: { decision: "approve", at: iso(5000) } }, pending: [], state: { stage: "brand", step: "brand", updated: iso(0) } };
  assert.equal(currentStep(snap), "preview");
  // Changes asked on the brand keep the brand page; a brief answered moves on to brand at once.
  assert.equal(currentStep({ ...snap, answers: { ...snap.answers, brand: { decision: "changes", at: iso(0) } } }), "brand");
  assert.equal(currentStep({ answers: { brief: { at: iso(0) } }, state: { stage: "brief", updated: iso(0) } }), "brand");
  assert.equal(currentStep({ answers: {}, state: { stage: "brief" } }), "brief");
  // An event's step never decides the page: there is no events argument at all.
  assert.equal(currentStep.length, 1);
});

test("the banner: only a real prompt, and any newer event lowers it", () => {
  const prompt = norm({ step: "build", kind: "notification", who: "chat", msg: "Claude needs your permission to use Bash", type: "permission_prompt", ts: iso() });
  assert.equal(chatWait([ev("build", "progress", "Working"), prompt]), prompt);
  assert.equal(chatWait([prompt, ev("build", "progress", "Scene 2 of 9 written")]), null);
  assert.equal(chatWait([prompt, ev("build", "clear")]), null);
  assert.equal(chatWait([ev("build", "start", "Building")]), null);
  assert.equal(chatWait([norm({ kind: "notification", msg: "Claude is waiting for your input", type: "idle_prompt", ts: iso() })]), null);
  assert.equal(chatWait([]), null);
  // Not a permission prompt: no banner, even from the chat.
  assert.equal(chatWait([norm({ kind: "notification", msg: "Pick one", type: "elicitation_dialog", ts: iso() })]), null);
  assert.equal(chatWait([norm({ kind: "ask", who: "chat", msg: "Which one?", ts: iso() })]), null);
  assert.equal(chatWait([norm({ kind: "wait", who: "chat", msg: "Waiting", ts: iso() })]), null);
  const src = fs.readFileSync(path.join(UI, "app.js"), "utf8");
  assert.match(src, /banner-close/);
  assert.match(src, /e\.key === "Escape" && !banner\.hidden/);
  assert.match(src, /wait\.t === bannerClosedAt/);
  assert.doesNotMatch(src, /Claude may need you|QUIET_AFTER|nothing moves/i);
});

test("the bar creeps toward the next boundary, never past it, never backwards", () => {
  const c = creeper();
  const a = c.next(15, 19.4, 60, 0, "b1");
  const b = c.next(15, 19.4, 60, 30, "b1");
  const far = c.next(15, 19.4, 60, 36000, "b1");
  assert.equal(a, 15);
  assert.ok(b > a && b < 19.4);
  assert.ok(far > b && far < 19.4);
  // The real update arrives lower than the creep (elapsed starts again): the bar holds, it does not drop.
  assert.equal(c.next(16, 21, 60, 0, "b1"), far);
  assert.ok(c.next(40, 44, 60, 0, "b1") === 40);
  // A new build starts from its own value.
  assert.equal(c.next(0, 5, 60, 0, "b2"), 0);
});

test("a build that has only just started still moves: 0% real, a boundary to creep to", () => {
  const bp = buildProgress({ state: { stage: "build", updated: iso(60000), build: { kind: "first", percent: 0, steps: first(["active"]) } } }, []);
  assert.equal(bp.percent, 0);
  assert.equal(bp.boundary, 5);
  assert.ok(creeper().next(bp.percent, bp.boundary, bp.tau, 60, bp.key) > 1);
});

test("scenes: build.scenes drives a bar per scene and the overall percent; events are the fallback", () => {
  const scenes = [{ id: 1, label: "Scene 1", status: "rendered", pct: 100 }, { id: 2, status: "compiled" }, { id: 3, status: "writing", pct: 40 }, { id: 4, status: "reading" }];
  const snap = { state: { stage: "build", build: { kind: "first", percent: 15, scenes, steps: first(["done", "done", "active"], { scenes: { n: 0, of: 4 } }) } } };
  assert.deepEqual(sceneList(snap).map((c) => [c.label, c.status, c.pct]), [["Scene 1", "rendered", 100], ["Scene 2", "compiled", 75], ["Scene 3", "writing", 40], ["Scene 4", "reading", 15]]);
  const bp = buildProgress(snap, []);
  // n says 0 of 4, but the scenes are 57.5% done between them: the bar follows the work.
  assert.ok(Math.abs(bp.percent - (15 + 40 * 0.575)) < 0.01);
  assert.equal(bp.scenes.length, 4);
  assert.equal(sceneBoundary(15), 45);
  assert.equal(sceneBoundary(75), 100);
  // The user's run, from its events alone.
  const events = [ev("brand", "answered"), ev("build", "progress", "Writing 11 scenes by hand, four groups in parallel. This is the slow part"),
    ev("build", "progress", "Scenes 9, 10, 11: reading the brand and the craft notes"), ev("build", "progress", "Scenes 4, 5: reading the brand and the craft notes"),
    ev("build", "progress", "Scene 6 of 11 written"), ev("build", "progress", "Scene 4 of 11 written"), ev("build", "progress", "Scenes 4, 5 ready")];
  assert.equal(events[1].msg, "Writing 11 scenes by hand, four groups in parallel. This might take a while");
  const list = sceneList({}, events);
  assert.equal(list.length, 11);
  assert.deepEqual([list[3].status, list[4].status, list[5].status, list[8].status, list[0].status], ["ready", "ready", "written", "reading", "waiting"]);
  const lagging = buildProgress({ state: { stage: "build", build: { kind: "first", percent: 15, steps: first(["done", "done", "active"], { scenes: { n: 0, of: 11 } }) } } }, events);
  assert.ok(lagging.percent > 20, "state.json still says n 0 of 11, yet the bar has moved");
});

test("activity: the same line several times in a row shows once, newest first", () => {
  const lines = activityLines([ev("build", "progress", "Scene 5 of 11 written"), ...[1, 2, 3, 4].map(() => ev("render", "progress", "Preparing the engine")), ev("build", "progress", "Scenes 4, 5 ready"), ev("render", "progress", "Preparing the engine")]);
  assert.deepEqual(lines.map((l) => l.msg), ["Preparing the engine", "Scenes 4, 5 ready", "Preparing the engine", "Scene 5 of 11 written"]);
});

test("brand page: Direction, Music, Brand in that order; every playable track has a play button", () => {
  const src = fs.readFileSync(path.join(UI, "page-brand.js"), "utf8");
  assert.match(src, /finding\.el, h\("div", \{ class: "brand-grid" \}, h\("div", \{ class: "brand-main" \}, dirBox, musicBox\), h\("div", \{ class: "brand-side" \}, brandBox\)\)/);
  const css = fs.readFileSync(path.join(UI, "studio.css"), "utf8");
  assert.match(css, /@media \(min-width: 68\.75rem\) \{[^@]*\.brand-grid \{ grid-template-columns: minmax\(0, 1\.6fr\) minmax\(0, 1fr\)[^@]*\.brand-side \{ position: sticky/);
  assert.match(src, /"Directions"[\s\S]*"Music"[\s\S]*"Brand"/);
  assert.match(src, /preview_url/);
  assert.doesNotMatch(src, /Not downloaded yet|Change track/);
  for (const f of ["app.js", "live.js", "page-preview.js", "page-brand.js", "test/fake-project.mjs"]) assert.doesNotMatch(fs.readFileSync(path.join(UI, f), "utf8").replace(/replace\(\/This is the slow part\/gi/, ""), /This is the slow part/, f);
});

test("build page: no empty stills placeholder; loader bars take brand colours", () => {
  const css = fs.readFileSync(path.join(UI, "studio.css"), "utf8");
  assert.doesNotMatch(css, /still-stack\.empty::after/);
  assert.match(fs.readFileSync(path.join(UI, "page-preview.js"), "utf8"), /stack\.hidden = !list\.length/);
  assert.match(fs.readFileSync(path.join(UI, "page-preview.js"), "utf8"), /paintLoader\(loader, snap\?\.brand\)/);
  assert.match(fs.readFileSync(path.join(UI, "common.js"), "utf8"), /export function paintLoader/);
});

test("studio header is one bar: steps left, status and theme switcher right, no STUDIO title row", () => {
  const app = fs.readFileSync(path.join(UI, "app.js"), "utf8");
  assert.match(app, /h\("header", \{ class: "bar" \}, rail, h\("div", \{ class: "bar-right" \}, activity, themeToggle\(\)\)\)/);
  assert.doesNotMatch(app, /type-label" \}, "Studio"/);
  assert.match(app, /activity\.title =/);
});

test("a render's 'done' never finishes the build: steps and stage decide, the bar stops at 97% until feedback", () => {
  const steps = (st) => first(st);
  const run = (st, evs, stage = "build") => buildProgress({ state: { stage, build: { kind: "first", percent: 100, steps: steps(st) } }, preview: { mtime: Date.now() } }, evs);
  const renderDone = ev("render", "done", "Cut rendered", { pct: 100 });
  // First cut rendered while the director is still on the review step.
  let evs = [ev("render", "start", "Rendering"), renderDone];
  let bp = run(["done", "done", "done", "done", "active", "pending", "pending"], evs);
  assert.equal(bp.done, false);
  assert.equal(bp.active.id, "review");
  assert.ok(bp.percent < 97);
  assert.equal(bp.steps.filter((s) => s.status === "done").length, 4);
  // Fix workers run, a second render ends too: still on the fixes step.
  evs = [...evs, ev("fix", "progress", "Fixing scene 3"), ev("render", "start", "Rendering"), ev("render", "done", "Cut rendered", { pct: 100 })];
  bp = run(["done", "done", "done", "done", "done", "active", "pending"], evs);
  assert.equal(bp.done, false);
  assert.equal(bp.active.id, "fixes");
  assert.equal(bp.opening, false);
  // Every step ticked but the stage is still build: capped, not finished, says it is opening feedback.
  bp = run(Array(7).fill("done"), evs);
  assert.equal(bp.done, false);
  assert.equal(bp.opening, true);
  assert.equal(bp.active.id, "preview");
  assert.ok(bp.percent <= 97 && bp.boundary <= 97);
  // The stage becomes feedback: finished at once.
  bp = run(Array(7).fill("done"), evs, "feedback");
  assert.equal(bp.done, true);
  assert.equal(bp.percent, 100);
});

test("sent notes: each shows queued, working on its shot, or done from the revision's scenes", () => {
  const mk = (scenes, stepStatus) => buildProgress({ answers: answered, preview: { mtime: 1 }, state: { stage: "feedback", updated: iso(0), build: { kind: "revision", scenes,
    steps: [{ id: "shots", status: "done" }, { id: "scenes", status: stepStatus, n: 1, of: 2 }, { id: "cut", status: "pending" }, { id: "preview", status: "pending" }] } } }, []);
  const bp = mk([{ id: 2, status: "writing" }, { id: 5, status: "waiting" }], "active");
  assert.deepEqual(noteStatus({ shot_id: 2 }, bp), { state: "working", label: "Working on shot 2" });
  assert.equal(noteStatus({ shot_id: 5 }, bp).state, "queued");
  assert.equal(noteStatus({ t: null }, bp).label, "Working");
  assert.equal(noteStatus({ shot_id: 2 }, mk([], "done")).state, "done");
});

test("brief page: prefill from answers/brief-prefill.json (keys, touched fields kept, served in the snapshot)", () => {
  const src = fs.readFileSync(path.join(UI, "page-brief.js"), "utf8");
  for (const k of ["idea", "url", "brand", "type", "format", "length_s", "sound", "references", "footage"]) assert.match(src, new RegExp(`p\\.${k}\\b`), k);
  assert.match(src, /applyPrefill\(n\.snap\?\.briefPrefill\)/);
  assert.match(src, /touched\.has\(k\)/);
  assert.match(fs.readFileSync(path.join(UI, "serve.mjs"), "utf8"), /briefPrefill: readJson\("answers\/brief-prefill\.json"\)/);
});

test("script chat: requests carry id and ts, are kept in answers/script-requests.json, and read script_requests", () => {
  const src = fs.readFileSync(path.join(UI, "page-preview.js"), "utf8");
  assert.match(src, /decision: "note", general: v, id: r\.id, ts: r\.ts/);
  assert.match(src, /snap\.state\?\.script_requests/);
  assert.match(src, /Claude is updating the script/);
  assert.doesNotMatch(src, /Add note|Anything Claude should change/);
  assert.match(fs.readFileSync(path.join(UI, "serve.mjs"), "utf8"), /script-requests\.json/);
});

test("build page: the stills box becomes a player for the first cut only once the cut step is done and a preview exists", () => {
  const src = fs.readFileSync(path.join(UI, "page-preview.js"), "utf8");
  assert.match(src, /st\("cut"\) === "done" \|\| st\("fixes"\) === "active"/);
  assert.match(src, /const pick = null;/); // no picture of work in progress on the Build page
  assert.match(src, /openLightbox\(src, pick\.kind\)/);
  assert.match(src, /!readOnly && !!snap\?\.preview && \(current \|\| \(!!bp && !bp\.done/);
  assert.match(src, /"First cut"/);
  assert.match(fs.readFileSync(path.join(UI, "studio.css"), "utf8"), /\.cut-player video/);
});

test("feedback during a revision: the current cut plays in the card's box and drives the transport; questions stay in the rail", () => {
  const fb = fs.readFileSync(path.join(UI, "feedback.js"), "utf8");
  assert.match(fb, /progressPanel\(\{ stills: true, build: true, video, current: true, chip: "Current cut" \}\)/);
  assert.match(fb, /Next round/);
  assert.match(fb, /\/api\/question/);
  assert.match(fb, /transport\.hidden = true/);
  assert.doesNotMatch(fb, /These go in the next round/);
  const app = fs.readFileSync(path.join(UI, "app.js"), "utf8");
  assert.match(app, /Claude has a question/);
  assert.match(app, /"● "/);
});

test("build page: the author's look sheet shows during scenes and check, and the snapshot carries it", () => {
  const src = fs.readFileSync(path.join(UI, "page-preview.js"), "utf8");
  assert.match(src, /const pick = null;/); // no picture of work in progress on the Build page
  assert.match(fs.readFileSync(path.join(UI, "serve.mjs"), "utf8"), /out", "look\.jpg"/);
});

test("the storyboard: one row per shot with a picture, a still for a section or image, a kind tile otherwise", () => {
  const script = { shots: [
    { id: 1, start: 0, end: 2, story: "The headline arrives.", titles: [{ text: "Hi", t_s: 0 }], picture: { uses: [{ kind: "type" }], layout: "centred", out: "lifts away" } },
    { id: 2, start: 2, end: 5, story: "Cards.", picture: { uses: [{ kind: "logo" }, { kind: "section", ref: "s2-problem" }], layout: "row", out: "" } },
    { id: 3, start_s: 5, end_s: 6, picture: { uses: [{ kind: "image", ref: "poster.png" }] } }] };
  const rows = storyboardRows(script);
  assert.deepEqual(rows.map((r) => [r.shot, r.start, r.end, r.tile, r.thumb]), [[1, 0, 2, "type", null], [2, 2, 5, "logo", { kind: "section", ref: "s2-problem" }], [3, 5, 6, "image", { kind: "image", ref: "poster.png" }]]);
  assert.deepEqual([rows[0].story, rows[0].titles, rows[0].layout, rows[0].out], ["The headline arrives.", ["Hi"], "centred", "lifts away"]);
  assert.deepEqual(storyboardRows({ shots: [{ id: 1, titles: ["x"] }] }), [], "no picture anywhere: the old Timeline");
  assert.deepEqual(storyboardRows(null), []);
});

test("build page: THE STORYBOARD heading, then: lines, thumbnails served read-only from the project, narrow and themed", () => {
  const src = fs.readFileSync(path.join(UI, "page-preview.js"), "utf8");
  assert.match(src, /rows\.length \? "The storyboard" : "The script"/);
  assert.match(src, /then: \$\{r\.out\}/);
  assert.match(src, /\/asset\?p=/);
  const css = fs.readFileSync(path.join(UI, "studio.css"), "utf8");
  assert.match(css, /\.sb-thumb/);
  assert.match(css, /@media \(max-width: 30rem\)/);
  assert.doesNotMatch(css.slice(css.indexOf(".sb-thumb")), /#[0-9a-f]{3,6}\b(?=[^}]*}\s*\.tl-place)/i, "no new colours");
});

test("fake project build-storyboard: the script carries pictures and the section still is served by /asset", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studio-fake-"));
  try {
    execFileSync(process.execPath, [path.join(UI, "test/fake-project.mjs"), root, "--state", "build-storyboard"], { stdio: "pipe" });
    const P = path.join(root, "Projects/demo");
    const script = JSON.parse(fs.readFileSync(path.join(P, "script.json"), "utf8"));
    assert.equal(storyboardRows(script).length, 5);
    assert.ok(script.world);
    assert.ok(fs.existsSync(path.join(P, "public/sections/s2-problem.png")));
    const { serve } = await import("../serve.mjs");
    const log = console.log; console.log = () => {};
    const srv = await serve({ root, project: "Projects/demo", port: 4900 + Math.floor(Math.random() * 90), noOpen: true, exitOnStop: false });
    console.log = log;
    try {
      const get = (q) => fetch(`http://127.0.0.1:${srv.port}/asset?p=${encodeURIComponent(q)}`);
      assert.equal((await get("sections/s2-problem.png")).status, 200);
      assert.equal((await get("sections/../../../../../../etc/hosts")).status, 404);
      assert.equal((await get("/etc/hosts")).status, 404);
    } finally { await srv.close(); }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
