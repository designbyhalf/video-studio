// The live side of the studio page: the SSE stream, events in plain words, which step we're on, time estimates.

/** Events come from several writers; read the fields loosely. */
export function norm(e) {
  const raw = e.ts ?? e.t ?? e.time ?? e.at;
  let t = typeof raw === "number" ? (raw < 1e12 ? raw * 1000 : raw) : Date.parse(raw);
  if (!Number.isFinite(t)) t = Date.now();
  const num = (v) => (v == null || v === "" || Number.isNaN(Number(v)) ? null : Number(v));
  return {
    t,
    step: String(e.step ?? e.stage ?? ""),
    kind: String(e.kind ?? e.type ?? "progress"),
    msg: String(e.msg ?? e.message ?? e.text ?? "").replace(/This is the slow part/gi, "This might take a while"),
    pct: num(e.pct ?? e.progress),
    eta: num(e.eta ?? e.eta_s),
    who: String(e.who ?? ""),
    raw: e,
  };
}

export const STEPS = [
  { id: "brief", label: "Brief" },
  { id: "brand", label: "Brand & direction" },
  { id: "preview", label: "Build" },
  { id: "feedback", label: "Feedback" },
  { id: "final", label: "Final" },
];
const ALIAS = {
  brief: "brief", intake: "brief",
  brand: "brand", "brand-scout": "brand", direction: "brand", directions: "brand", music: "brand", "music-pick": "brand", look: "brand",
  script: "preview", storyboard: "preview", story: "preview", "story-writer": "preview",
  preview: "preview", build: "preview", render: "preview", assets: "preview", mix: "preview", checks: "preview", "scene-builder": "preview",
  review: "preview", "taste-check": "preview", fixes: "preview", cut: "preview", shots: "preview", scenes: "preview",
  feedback: "feedback", text: "feedback",
  final: "final", deliver: "final", qc: "final", "final-render": "final",
};
export const stepOf = (s) => ALIAS[String(s || "").toLowerCase()] || null;

/**
 * Is Feedback open? Only when state.json says the stage is feedback: the build, Claude's review and the fixes are
 * done by then, so the user never lands on an unreviewed cut. While a revision is being built (the stage stays
 * feedback) the page is on Build, showing "Applying your notes". Older projects (a `step` but no `stage` or `build`)
 * also open it when Claude is waiting for notes; a project with no state.json at all goes by the preview file.
 */
/** A revision is being built: build.kind is "revision" and its steps are not all done. `stage` stays "feedback" then. */
export function revisionRunning(snap) {
  const b = snap.state?.build;
  if (!b || b.kind !== "revision") return false;
  const steps = Array.isArray(b.steps) ? b.steps : [];
  if (steps.length) return steps.some((s) => s.status !== "done");
  return !(Number(b.percent) >= 100);
}

/** The user sent notes after Claude last wrote state.json: the revision is about to start. */
export function notesSent(snap) {
  const s = snap.state, a = snap.answers?.feedback;
  if (!s || !a || a.mode === "chat" || a.action === "final") return false;
  const stateAt = Date.parse(s.updated) || snap.stateMtime || 0;
  return (Date.parse(a.at) || 0) > stateAt && !(snap.pending || []).includes("feedback");
}

/**
 * Notes were sent and the revision is under way (or about to start) while the stage is still feedback and the
 * preview they were written on is still there: the page stays on Feedback and shows the work in place.
 */
export function revisionActive(snap) {
  if (stepOf(snap.state?.stage ?? snap.state?.step) !== "feedback" || !snap.preview) return false;
  return revisionRunning(snap) || notesSent(snap);
}

/** Where one sent note is in the revision: { state: "queued" | "working" | "done", label }. `bp` is buildProgress(). */
export function noteStatus(c, bp) {
  const shot = c?.shot_id ?? null;
  const step = (id) => bp.steps.find((x) => x.id === id);
  const scenes = step("scenes");
  const all = (state, label) => ({ state, label });
  if (bp.done || (scenes && scenes.status === "done")) return all("done", "Done");
  const cell = shot != null ? bp.scenes.find((x) => String(x.id) === String(shot)) : null;
  if (cell) {
    if (cell.pct >= 100) return all("done", "Done");
    if (cell.pct > 0) return all("working", `Working on shot ${shot}`);
    return all("queued", "Queued");
  }
  if (shot != null && step("shots")?.status === "active") return all("queued", "Queued");
  return all("working", shot != null ? `Working on shot ${shot}` : "Working");
}

/** The quiet state chip of a note already sent, from the revision's own progress (build.scenes / steps). */
export function commentChip(c, { bp = null, sent = false } = {}) {
  return sent && bp ? { ...noteStatus(c, bp), title: "" } : null;
}

export function feedbackOpen(snap) {
  const s = snap.state;
  const a = snap.answers || {};
  const at = (x) => (x ? Date.parse(x.at) || 0 : 0);
  if (!s) return !!snap.preview && snap.preview.mtime > Math.max(at(a.feedback), a.script?.text != null ? at(a.script) : 0);
  const strict = s.stage != null || s.build != null;
  const open = stepOf(s.stage ?? s.step) === "feedback" || (!strict && (snap.pending || []).includes("feedback"));
  if (!open || revisionRunning(snap)) return false;
  return !notesSent(snap);
}

/**
 * Which page should be in front. It follows state.json's stage and the answers the user has sent, never the step of
 * an event, and never goes back: an approved brand stays approved whatever Claude writes to state.json afterwards.
 * (The one way back is Feedback to Build while a revision is made, which feedbackOpen decides.)
 */
export function currentStep(snap) {
  const order = STEPS.map((s) => s.id);
  const a = snap.answers || {};
  let stage = stepOf(snap.state?.stage ?? snap.state?.step);
  if (stage === "script") stage = "preview";
  let i = Math.max(0, order.indexOf(stage));
  if (a.brief && a.brief.mode !== "chat") i = Math.max(i, 1);
  if (a.brand && a.brand.mode !== "chat" && a.brand.decision !== "changes") i = Math.max(i, 2);
  if (i < 2) return order[i];
  const finalAsked = a.feedback?.action === "final" || !!a.final || !!snap.finals?.length;
  if (finalAsked || stage === "final" || (snap.pending || []).includes("final")) return "final";
  return feedbackOpen(snap) || revisionActive(snap) ? "feedback" : "preview";
}

/** Seconds a step usually takes: ~/.video-studio/timings.json, then this project's timeline.json, then defaults. */
const DEFAULTS = { brand: 90, script: 60, preview: 240, render: 240, build: 240, final: 300, music: 30, assets: 40, mix: 20, checks: 20 };
export function typical(step, timings = {}) {
  const avg = (arr) => (arr.length ? arr.reduce((x, y) => x + y, 0) / arr.length : null);
  const val = (v) => {
    if (v == null) return null;
    if (typeof v === "number") return v;
    if (Array.isArray(v)) return avg(v.map((x) => (typeof x === "number" ? x : x?.s ?? x?.dur ?? x?.seconds)).filter(Number.isFinite));
    return v.avg_s ?? v.avg ?? v.mean ?? v.median ?? v.seconds ?? null;
  };
  const g = timings.global;
  const fromGlobal = g && val(g[step] ?? g.steps?.[step] ?? g.averages?.[step]);
  if (Number.isFinite(fromGlobal)) return fromGlobal;
  const tl = Array.isArray(timings.project) ? timings.project : [];
  const own = avg(tl.filter((x) => x.step === step && x.start && x.end).map((x) => (Date.parse(x.end) - Date.parse(x.start)) / 1000).filter((x) => x > 0));
  if (Number.isFinite(own)) return own;
  return DEFAULTS[step] ?? DEFAULTS[stepOf(step)] ?? 120;
}

/**
 * Lines the user never sees as a status: hook notifications (the banner speaks for those), clears, and Claude's
 * single review notes (they are listed under "Claude review" on the Feedback page).
 */
export const quietEvent = (e) => e.kind === "notification" || e.kind === "clear" || e.kind === "note";

/** The step Claude is busy with right now: the latest start (or progress) that has no done/error after it. */
// The pages are the user's stops: a start on one of them (a timeline mark) is the user's turn, not a worker running,
// unless a worker says so with who:"claude". Anything with who:"user", and any wait, closes the step.
const USER_STOPS = new Set(["brief", "brand", "script", "feedback", "final"]);
export function running(events) {
  const open = new Map();
  for (const e of events) {
    if (!e.step || quietEvent(e)) continue;
    const userTurn = e.who === "user" || e.kind === "wait" || e.kind === "answered";
    // The user just answered: whatever ran before is over, so old progress never lingers on the next round.
    if (e.kind === "answered") { open.clear(); continue; }
    if (userTurn || e.kind === "done" || e.kind === "error") { open.delete(e.step); continue; }
    if (USER_STOPS.has(e.step) && e.who !== "claude") continue;
    if (e.kind === "start") open.set(e.step, { step: e.step, start: e.t, last: e });
    else if (e.kind === "progress") { const o = open.get(e.step) || { step: e.step, start: e.t }; o.last = e; open.set(e.step, o); }
  }
  return [...open.values()].sort((a, b) => b.last.t - a.last.t)[0] || null;
}

/** Progress and time left for a running step: { pct, left } (left in seconds, null when unknown). */
export function estimate(run, events, timings, now = Date.now()) {
  if (!run) return null;
  const mine = events.filter((e) => e.step === run.step && e.t >= run.start);
  const elapsed = (now - run.start) / 1000;
  const lastPct = [...mine].reverse().find((e) => e.pct != null)?.pct ?? null;
  const lastEta = [...mine].reverse().find((e) => e.eta != null);
  let left = null;
  if (lastEta) left = Math.max(0, lastEta.eta - (now - lastEta.t) / 1000);
  else if (lastPct != null && lastPct >= 3) left = Math.max(0, (elapsed * (100 - lastPct)) / lastPct);
  else left = Math.max(0, typical(run.step, timings) - elapsed);
  const pct = lastPct != null ? lastPct : left != null ? Math.min(95, (100 * elapsed) / (elapsed + left || 1)) : null;
  return { pct: Math.max(0, Math.min(100, pct ?? 0)), left, elapsed };
}

export const leftText = (s) => {
  if (s == null) return "";
  if (s < 45) return "less than a minute left";
  const m = Math.round(s / 60);
  return m <= 1 ? "about a minute left" : `about ${m} minutes left`;
};
export const ago = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s ago`;
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
};

/**
 * The banner: Claude is blocked on the user in chat. Only a real prompt raises it: a permission or question
 * notification delivered through /api/notify, or an ask the director marks as being in chat. It is the latest event
 * or nothing: any newer event (progress, done, an answer, a clear) lowers it. No timers, no guessing from silence.
 */
export function chatWait(events) {
  const e = events[events.length - 1];
  if (!e || e.kind !== "notification") return null;
  return /^permission_prompt$/i.test(e.raw?.type || e.raw?.notification_type || "") ? e : null;
}

/** One stream for the page. Calls onSnap(snapshot) and onEvents(allEvents, newOnes). Reconnects by itself. */
export function connect({ onSnap, onEvents, onStatus }) {
  const events = [];
  let es;
  const open = () => {
    es = new EventSource("/api/stream");
    es.addEventListener("open", () => onStatus?.("live"));
    es.addEventListener("error", () => onStatus?.("lost"));
    es.addEventListener("snap", (m) => onSnap(JSON.parse(m.data)));
    es.addEventListener("history", (m) => {
      events.length = 0;
      events.push(...JSON.parse(m.data).map(norm));
      onEvents(events, []);
    });
    es.addEventListener("ev", (m) => {
      const e = norm(JSON.parse(m.data));
      events.push(e);
      onEvents(events, [e]);
    });
  };
  open();
  return { events, close: () => es?.close() };
}

export async function answer(page, body) {
  const r = await fetch(`/api/answer/${page}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(await r.text());
  return r.json();
}

/* ------------------------------------------------------------ the build's named steps */

// A first build: script (the storyboard), prep (reading the site), scenes, check, preview (one author builds the film). Older projects keep their own ids
// (shots, cut, review, fixes; board, kit, dailies) and a revision uses shots = "Your notes", cut = "New cut"; their
// labels still come from state.json, with these as fallbacks.
export const BUILD_STEPS = [
  { id: "script", label: "Script" },
  { id: "prep", label: "Building the pieces" },
  { id: "scenes", label: "Scenes" },
  { id: "check", label: "Claude's look" },
  { id: "preview", label: "Preview" },
];
const LEGACY_STEPS = { world: "World", shots: "Shot list", cut: "First cut", review: "Claude's review", fixes: "Fixes", board: "Storyboard", kit: "Kit", dailies: "Dailies" };
const labelOf = (id) => BUILD_STEPS.find((s) => s.id === id)?.label || LEGACY_STEPS[id] || String(id || "");
const REVIEWISH = /review|taste|director-check|critic|dailies|picture-check|look/i;

/** A step's words on the page: "Scenes 4 of 9" while the scenes are being made. */
export function stepLabel(s) {
  const base = s.label || labelOf(s.id);
  return s.of > 0 && !s.pctOnly && s.status !== "pending" && !/\d+ of \d+/.test(base) ? `${base} ${Math.min(s.n ?? 0, s.of)} of ${s.of}` : base;
}

/** Was the last thing the user sent a round of notes (so this build is a revision)? For projects without build.kind. */
function afterNotes(events) {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e.kind === "answered") return e.step === "feedback" && !/final/i.test(e.msg) ? i : -1;
  }
  return -1;
}

/** Older projects have no build.steps: work the steps out from the files and events, so the bar still ticks. */
function derivedSteps(snap, events) {
  // A new project between the brand approval and the director's first build mark: nothing is built yet, so show the
  // real steps waiting, never an older step set ticked off by unrelated events (the style brief's "done").
  const noShots = !(snap.shots?.shots || (Array.isArray(snap.shots) ? snap.shots : [])).length && !(snap.video?.scenes || []).length;
  if (noShots && !snap.preview && !(snap.stills || []).length && !snap.script?.shots?.length && !snap.script?.beats?.length) return BUILD_STEPS.map((s, i) => ({ ...s, label: i ? s.label : "Storyboard", status: i ? "pending" : "active" }));
  const has = (re, kinds) => events.some((e) => re.test(e.step) && kinds.includes(e.kind));
  const shotCount = (snap.shots?.shots || (Array.isArray(snap.shots) ? snap.shots : [])).length || (snap.video?.scenes || []).length;
  const said = [...events].reverse().map((e) => e.msg.match(/(\d+) of (\d+)/)).find((m, i) => m && /scene/i.test([...events].reverse()[i].msg));
  const of = shotCount || (said ? Number(said[2]) : 0);
  const n = Math.min(of || Infinity, Math.max((snap.stills || []).length, said ? Number(said[1]) : 0));
  const reviewed = has(REVIEWISH, ["done"]) || !!snap.reviewNotes;
  const reached = {
    script: !!(snap.script?.story || snap.script?.beats?.length || snap.script?.shots?.length) && !(snap.script?.partial === true),
    shots: !!snap.shots || !!snap.video || n > 0,
    scenes: (of > 0 && n >= of) || !!snap.preview || has(/^(mix|checks)$/i, ["start", "progress", "done"]),
    cut: !!snap.preview,
    review: reviewed,
    preview: stepOf(snap.state?.stage ?? snap.state?.step) === "feedback",
  };
  const ids = ["script", "shots", "scenes", "cut", "review", "preview"];
  let last = -1;
  ids.forEach((id, i) => { if (reached[id]) last = i; });
  return ids.map((id, i) => ({ id, label: labelOf(id), status: i <= last ? "done" : i === last + 1 ? "active" : "pending", ...(id === "scenes" && of ? { n: i <= last ? of : n, of } : {}) }));
}

/** The director's weights for the overall percent, and how long each step usually takes (seconds) until this
 *  browser has watched a few builds and knows better (learnDuration / expectedSeconds). */
/** The one-author build's weights (script, prep, scenes, check, preview: V5; V4 without prep); builds that still have a world step keep V3, the
 *  storyboard flow and older id sets STEP_WEIGHT below. */
export const STEP_WEIGHT_V5 = { script: 8, prep: 36, scenes: 28, check: 14, preview: 14 };
export const STEP_WEIGHT_V4 = { script: 8, scenes: 62, check: 16, preview: 14 };
export const STEP_WEIGHT_V3 = { script: 8, world: 22, scenes: 45, check: 13, preview: 12 };
export const STEP_WEIGHT = { script: 5, board: 10, kit: 15, scenes: 40, dailies: 8, fixes: 15, preview: 5, shots: 10, cut: 15, review: 10 };
const STEP_SECONDS = { prep: 420, world: 150, check: 100, script: 120, board: 60, kit: 120, dailies: 60, shots: 40, scenes: 300, cut: 90, review: 90, fixes: 180, preview: 45, directions: 60, music: 20, brand: 110, scene: 150 };
const store = () => { try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; } };
const durations = () => { try { return JSON.parse(store()?.getItem("studio-durations") || "{}") || {}; } catch { return {}; } };
export function expectedSeconds(id) {
  const v = Number(durations()[id]);
  return Number.isFinite(v) && v > 0 ? v : STEP_SECONDS[id] || 90;
}
/** Remember how long a step took here (a running average), so the next bar creeps at the right pace. */
export function learnDuration(id, seconds) {
  if (!(seconds > 1) || seconds > 3 * 3600) return;
  const d = durations();
  d[id] = Math.round(d[id] > 0 ? d[id] * 0.6 + seconds * 0.4 : seconds);
  try { store()?.setItem("studio-durations", JSON.stringify(d)); } catch {}
}

/**
 * A bar that never sits still and never lies: between real updates it creeps from the real value toward the next
 * boundary on an ease-out curve, covers at most 90% of that gap, and never moves backwards.
 *   const c = creeper(); c.next(real, boundary, tauSeconds, elapsedSeconds, key)
 * `key` names the run (a new build starts from its own real value).
 */
export function creeper() {
  let shown = 0, k = null;
  return {
    next(real, boundary, tau, elapsed, key = "") {
      if (key !== k) { k = key; shown = 0; }
      const gap = Math.max(0, boundary - real);
      const target = real + gap * 0.9 * (1 - Math.exp(-Math.max(0, elapsed) / Math.max(1, tau)));
      shown = Math.max(shown, Math.min(target, Math.max(real, boundary)));
      return shown;
    },
  };
}

const SCENE_PCT = { waiting: 0, pending: 0, reading: 15, writing: 45, written: 60, compiled: 75, rendered: 100, ready: 100, done: 100 };
const SCENE_NEXT = [15, 45, 60, 75, 100];
/** Where a scene's own bar may creep to before its next real update. */
export const sceneBoundary = (pct) => SCENE_NEXT.find((v) => v > pct + 0.5) ?? 100;

/**
 * The scenes being made, each with its own percent: state.json `build.scenes: [{ id, label, status, pct }]`
 * (status reading | writing | compiled | rendered). Without it, read from the build's events:
 * "Scenes 4, 5: reading ...", "Scene 6 of 11 written", "Scenes 4, 5 ready".
 */
export function sceneList(snap, events = []) {
  const list = snap.state?.build?.scenes;
  if (Array.isArray(list) && list.length) {
    return list.map((x, i) => {
      const status = String(x.status || "waiting");
      const pct = x.pct != null && Number.isFinite(Number(x.pct)) ? Number(x.pct) : SCENE_PCT[status] ?? 0;
      return { id: String(x.id ?? i + 1), label: x.label || `Scene ${x.id ?? i + 1}`, status, pct: Math.max(0, Math.min(100, pct)) };
    });
  }
  const from = events.map((e) => e.kind).lastIndexOf("answered") + 1;
  const seen = new Map();
  let total = 0;
  const set = (id, status) => { if ((SCENE_PCT[status] ?? 0) >= (SCENE_PCT[seen.get(id)] ?? -1)) seen.set(id, status); };
  const ids = (t) => (t.match(/\d+/g) || []).map(Number);
  for (const e of events.slice(from)) {
    const m = e.msg || "";
    let x;
    if ((x = m.match(/^Scenes? ([\d, and]+?)\s*:\s*reading/i))) ids(x[1]).forEach((id) => set(id, "reading"));
    else if ((x = m.match(/^Scenes? ([\d, and]+?)\s*:\s*writing/i))) ids(x[1]).forEach((id) => set(id, "writing"));
    else if ((x = m.match(/^Scene (\d+) of (\d+) (written|compiled|rendered|ready)/i))) { total = Math.max(total, Number(x[2])); set(Number(x[1]), x[3].toLowerCase()); }
    else if ((x = m.match(/^Scenes? ([\d, and]+?) (ready|rendered|compiled)\b/i))) ids(x[1]).forEach((id) => set(id, x[2].toLowerCase()));
    else if ((x = m.match(/(\d+) scenes\b/i)) && /writing|building/i.test(m)) total = Math.max(total, Number(x[1]));
  }
  if (!seen.size) return [];
  total = Math.max(total, ...seen.keys());
  return Array.from({ length: total }, (_, i) => { const status = seen.get(i + 1) || "waiting"; return { id: String(i + 1), label: `Scene ${i + 1}`, status, pct: SCENE_PCT[status] ?? 0 }; });
}

/**
 * The Build page's one progress bar:
 *   { kind, title, steps, percent, done, active, scenes, boundary, tau, since, key }
 * Reads state.json `build: { steps: [{ id, label, status, n?, of? }], percent, kind, scenes? }`; without steps it
 * derives them. `percent` is the real value: the larger of what state.json says and what the steps and the scene
 * list add up to, so it follows the work even when one of them lags. `boundary` is where the next real update
 * would put it and `tau` the seconds that usually takes: the page creeps between the two (creeper()).
 * `done` means the build is over (every step done, or the stage has moved on): the loader and the bar stop.
 */
export function buildProgress(snap, events = [], { readOnly = false } = {}) {
  const b = snap.state?.build || {};
  const stage = stepOf(snap.state?.stage ?? snap.state?.step);
  const notesAt = afterNotes(events);
  const kind = b.kind === "revision" || (b.kind == null && notesAt >= 0) ? "revision" : "first";
  const since = Date.parse(snap.state?.updated) || snap.stateMtime || 0;
  let steps;
  // Notes just sent, the revision not started yet: its steps, the first one under way.
  if (notesSent(snap) && !revisionRunning(snap)) {
    steps = [["shots", "Your notes"], ["scenes", "Scenes"], ["cut", "New cut"], ["preview", "Preview"]].map(([id, label], i) => ({ id, label, status: i ? "pending" : "active" }));
    const at = Date.parse(snap.answers?.feedback?.at) || since;
    return { kind: "revision", title: "Applying your notes", steps, percent: readOnly ? 100 : 0, done: readOnly, active: readOnly ? null : steps[0], scenes: [], boundary: readOnly ? 100 : 12, tau: 40, since: at, key: `notes:${at}` };
  }
  if (Array.isArray(b.steps) && b.steps.length) steps = b.steps.map((s) => ({ ...s, label: s.label || labelOf(s.id), status: ["pending", "active", "done"].includes(s.status) ? s.status : "pending" }));
  else if (kind === "revision") {
    // A revision in an older project: one step, driven by the events since the notes were sent.
    const later = events.slice(notesAt + 1).filter((e) => !quietEvent(e));
    const fin = later.some((e) => e.kind === "done" && /render|build|preview|mix/i.test(e.step)) && !running(events);
    const pct = [...later].reverse().find((e) => e.pct != null)?.pct;
    steps = [{ id: "scenes", label: "Your notes", status: fin ? "done" : "active", ...(pct != null && !fin ? { n: Math.round(pct), of: 100, pctOnly: true } : {}) }];
  } else steps = derivedSteps(snap, events);
  // The build is over only when the director says so (stage feedback or later), never from a render event or from
  // every step being ticked: late fixes and a second render can still follow. Until then the bar tops out at 97%.
  const allDone = steps.every((s) => s.status === "done");
  const done = readOnly || stage === "final" || (stage === "feedback" && !revisionRunning(snap));
  if (done) steps = steps.map((s) => ({ ...s, status: "done", ...(s.of != null ? { n: s.of } : {}) }));
  const key = `${kind}:${steps.map((s) => s.id).join(",")}`;
  if (done) return { kind, title: kind === "revision" ? "Applying your notes" : "Building your video", steps, percent: 100, done, active: null, scenes: [], boundary: 100, tau: 1, since, key };

  // Each step's share of the bar, by the director's weights. The step under way is the active one, else the first
  // that is not done (a build that has only just started still has something moving).
  const has = (id) => steps.some((x) => x.id === id);
  const WT = has("world") ? STEP_WEIGHT_V3 : has("check") && !has("board") && !has("kit") ? (has("prep") ? STEP_WEIGHT_V5 : STEP_WEIGHT_V4) : STEP_WEIGHT;
  const total = steps.reduce((x, s) => x + (WT[s.id] ?? 10), 0) || 1;
  const active = steps.find((s) => s.status === "active") || steps.find((s) => s.status !== "done") || null;
  const scenes = active?.id === "scenes" || steps.some((s) => s.id === "scenes" && s.status !== "done") ? sceneList(snap, events) : [];
  let start = 0, real = 0, boundary = 100, tau = 60;
  for (const s of steps) {
    const w = (100 * (WT[s.id] ?? 10)) / total;
    if (s.status === "done") real += w;
    else if (s === active) {
      let frac = s.of > 0 ? Math.min(1, (s.n ?? 0) / s.of) : 0;
      let unit = s.of > 0 ? 1 / s.of : 1;
      if (s.id === "scenes" && scenes.length) {
        // The scene list knows more than n of N: a scene being written already counts for part of itself.
        frac = Math.max(frac, scenes.reduce((x, c) => x + c.pct, 0) / (100 * scenes.length));
        unit = scenes.reduce((x, c) => x + (c.pct >= 100 ? 0 : sceneBoundary(c.pct) - c.pct), 0) / (100 * scenes.length) || unit;
      }
      real += w * frac;
      boundary = Math.min(start + w, real + w * unit);
      tau = (expectedSeconds(s.id) * Math.max(0.05, (boundary - real) / w)) / 1.6;
    }
    if (s.status === "done" || s === active) start += w; else break;
  }
  // A percent in state.json (or from a render event) counts only inside the share of the step under way.
  const said = Number.isFinite(Number(b.percent)) && b.percent !== null && b.percent !== "" && Array.isArray(b.steps) ? Number(b.percent) : 0;
  const percent = Math.max(0, Math.min(97, start, Math.max(real, said)));
  boundary = Math.max(percent, Math.min(97, boundary));
  return { kind, title: kind === "revision" ? "Applying your notes" : "Building your video", steps, percent, done, active: steps.find((s) => s.status === "active") || (allDone ? steps[steps.length - 1] || null : null), opening: allDone, scenes, boundary, tau, since, key };
}

/* ------------------------------------------------------------ Claude's review */

/** review.json as the page shows it: [{ id, t0, t1, shot, text, status: "fixed" | "open" }]. Older keys are read. */
export function reviewNotes(snap, events = []) {
  const file = snap.reviewNotes;
  const list = Array.isArray(file) ? file : file?.notes || [];
  const num = (v) => (v == null || v === "" || Number.isNaN(Number(v)) ? null : Number(v));
  const out = list.map((n, i) => {
    const t0 = num(n.t0 ?? n.t ?? n.t_s ?? n.start);
    const t1 = num(n.t1 ?? n.t2 ?? n.t2_s ?? n.end);
    return { id: String(n.id ?? i + 1), t0, t1: t1 != null && t0 != null && t1 > t0 ? t1 : null, shot: n.shot ?? n.shot_id ?? null, text: String(n.text || n.msg || "").trim(), status: n.status === "fixed" ? "fixed" : "open" };
  }).filter((n) => n.text);
  for (const e of events) {
    if (e.kind !== "note" || e.who !== "claude" || !e.msg) continue;
    const r = e.raw || {};
    if (out.some((n) => n.text === e.msg)) continue;
    out.push({ id: `ev${e.t}`, t0: num(r.t0 ?? r.t_s ?? r.time_s ?? r.start), t1: num(r.t1 ?? r.t2_s ?? r.end), shot: r.shot ?? r.shot_id ?? null, text: e.msg, status: "open" });
  }
  return out;
}

/** Is a review running right now? The build's review step is active, or the last review event has no end. */
export function reviewRunning(snap, events = []) {
  const step = (snap.state?.build?.steps || []).find((s) => s.id === "check" || s.id === "dailies" || s.id === "review");
  if (step) return step.status === "active";
  const last = [...events].reverse().find((e) => REVIEWISH.test(e.step) && e.kind !== "note");
  return !!last && (last.kind === "start" || last.kind === "progress");
}

/* ------------------------------------------------------------ the script */

/** The on-screen titles, shot by shot: [{ shot, titles: [{ text, t_s }] }]. Reads script.shots[].titles, else the beats. */
export function scriptTimeline(script) {
  const shots = Array.isArray(script?.shots) ? script.shots : [];
  const fromShots = shots.map((s, i) => ({ shot: s.id ?? i + 1, titles: (s.titles || []).map((t) => (typeof t === "string" ? { text: t, t_s: null } : { text: String(t.text || ""), t_s: t.t_s ?? t.t ?? null })).filter((t) => t.text.trim()) })).filter((s) => s.titles.length);
  if (fromShots.length) return fromShots;
  return (script?.beats || []).filter((b) => (b.onScreen || "").trim()).map((b, i) => ({ shot: b.id ?? i + 1, titles: [{ text: b.onScreen.trim(), t_s: b.start ?? null }] }));
}

/**
 * The storyboard (board.json) as the Timeline lists it: each shot with its place, its on-screen words and its time.
 *   [{ shot, place, t_s, titles: [{ text, t_s }] }]   (empty when there is no board)
 */
export function boardTimeline(board) {
  const places = new Map((Array.isArray(board?.places) ? board.places : []).map((p) => [String(p.id), p]));
  return (Array.isArray(board?.shots) ? board.shots : []).map((s, i) => {
    const pl = places.get(String(s.place));
    const words = Object.values(s.text && typeof s.text === "object" ? s.text : {}).map((f) => (typeof f === "string" ? f : f?.value)).filter((x) => typeof x === "string" && x.trim());
    return { shot: s.id ?? i + 1, place: pl ? pl.what || pl.part || pl.id : s.place ? String(s.place) : "", t_s: Number.isFinite(Number(s.start_s)) ? Number(s.start_s) : null,
      titles: words.map((text) => ({ text: text.trim(), t_s: Number.isFinite(Number(s.start_s)) ? Number(s.start_s) : null })) };
  });
}

/**
 * The storyboard as the Timeline lists it (script.shots[].picture): one row per shot, or [] when no shot has a picture.
 *   [{ shot, start, end, story, titles: [text], layout, out, thumb: { kind: "section"|"image", ref } | null, tile }]
 * `thumb` is the first section use (its still, public/sections/<id>.png), else the first image use; `tile` is the
 * kind word shown when there is no picture to show ("type", "logo", "recording"...).
 */
export function storyboardRows(script) {
  const shots = Array.isArray(script?.shots) ? script.shots : [];
  if (!shots.some((s) => s?.picture && typeof s.picture === "object")) return [];
  const num = (v) => (v != null && v !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
  const str = (v) => (typeof v === "string" ? v.trim() : "");
  return shots.map((s, i) => {
    const p = s.picture && typeof s.picture === "object" ? s.picture : {};
    const uses = (Array.isArray(p.uses) ? p.uses : []).filter((u) => u && typeof u === "object");
    const pick = uses.find((u) => u.kind === "section" && str(u.ref)) || uses.find((u) => u.kind === "image" && str(u.ref)) || null;
    const titles = (s.titles || []).map((t) => (typeof t === "string" ? t : String(t?.text || ""))).map((t) => t.trim()).filter(Boolean);
    return { shot: s.id ?? i + 1, start: num(s.start ?? s.start_s), end: num(s.end ?? s.end_s), story: str(s.story), titles, layout: str(p.layout), out: str(p.out),
      thumb: pick ? { kind: pick.kind, ref: str(pick.ref) } : null, tile: str(uses[0]?.kind) || "shot" };
  });
}

/** The script as plain text for editing: one on-screen title per line. */
export const scriptText = (script) => scriptTimeline(script).flatMap((s) => s.titles.map((t) => t.text.trim())).join("\n");

/* ------------------------------------------------------------ the video's text (edited on the Feedback page) */

/**
 * Every on-screen text field, shot by shot: shots.json `text: { <field>: { value, role, max_chars, hard_max_chars,
 * max_lines, original?, edited? } }`, timed with video.json's scenes.
 *   [{ shot, n, t, end, field, value, role, max, hard, lines, original, edited }]
 * Shots whose `text` is a plain string (older projects) have nothing to edit: the list is empty and the tab hides.
 */
export function textFields(snap) {
  const list = snap.shots?.shots || (Array.isArray(snap.shots) ? snap.shots : []);
  const scenes = snap.video?.scenes || [];
  const fps = snap.video?.fps || snap.shots?.fps || 30;
  const out = [];
  list.forEach((s, i) => {
    if (!s || !s.text || typeof s.text !== "object" || Array.isArray(s.text)) return;
    const sc = scenes.find((x) => String(x.id) === String(s.id));
    const t = sc ? sc.from / fps : null;
    const end = sc ? (sc.from + sc.dur) / fps : null;
    for (const [field, f] of Object.entries(s.text)) {
      if (!f || typeof f !== "object" || typeof f.value !== "string") continue;
      const max = Number(f.max_chars) > 0 ? Number(f.max_chars) : null;
      const hard = Number(f.hard_max_chars) > 0 ? Number(f.hard_max_chars) : max ?? 200;
      out.push({ shot: s.id, n: i + 1, t, end, field, value: f.value, role: f.role || "", max, hard, lines: Number(f.max_lines) > 0 ? Number(f.max_lines) : 1, original: typeof f.original === "string" ? f.original : null, edited: f.edited === true,
        // The box the scene laid the text out in and its designed size, when the scene exported them: [w, h] px, px.
        box: Array.isArray(f.box_px) && Number(f.box_px[0]) > 0 ? [Number(f.box_px[0]), Number(f.box_px[1]) || 0] : null, size: Number(f.size_px) > 0 ? Number(f.size_px) : null });
    }
  });
  return out;
}

/**
 * How a typed value sits against a field's limits: "ok", "shrink" (it still fits, smaller) or "over" (blocked).
 * Characters decide "over" (the server checks the same number). "shrink" is over max_chars, or, when the scene
 * exported its box and size and `measure(text, sizePx)` can give the real width in the brand font, wider than the
 * box at the designed size: wide letters warn earlier than narrow ones.
 */
export function textFit(value, f, measure) {
  const v = String(value);
  const n = [...v].length;
  if (n > f.hard) return "over";
  if (f.max != null && n > f.max) return "shrink";
  if (measure && f.box && f.size) {
    const lines = v.split("\n");
    const widest = Math.max(...lines.map((l) => Number(measure(l, f.size)) || 0));
    // One line must fit the box; a field with more lines may wrap, so the whole text has that many box widths.
    const room = f.box[0] * (lines.length > 1 ? 1 : Math.max(1, f.lines || 1));
    if (widest > room * 1.01) return "shrink";
  }
  return "ok";
}

/** The text job, from the events on step "text": { running, msg, pct, error, at }. */
export function textJob(events = []) {
  let i = events.length - 1;
  while (i >= 0 && !(events[i].step === "text" && ["start", "done", "error", "failed"].includes(events[i].kind))) i--;
  if (i < 0) return { running: false, msg: "", pct: null, error: null, at: 0 };
  const e = events[i];
  if (e.kind !== "start") return { running: false, msg: "", pct: null, error: e.kind === "done" ? null : e.msg || "The text wasn't changed.", at: e.t };
  const later = events.slice(i + 1);
  const pct = [...later].reverse().find((x) => x.step === "render" && x.pct != null)?.pct ?? null;
  return { running: true, msg: [...later].reverse().find((x) => x.step === "text")?.msg || e.msg || "Updating the text", pct, error: null, at: e.t };
}

/** Claude's notes that are still open. Fixed ones were dealt with before Feedback opened and are not shown. */
export const openReviewNotes = (notes = []) => notes.filter((n) => n.status !== "fixed");

/**
 * The tabs of the Feedback rail: always Comments; Text when the shots carry editable text; Claude review only when
 * it left notes open (or a review is running right now). One tab means no switch at all.
 */
export function railTabs({ fields = [], notes = [], reviewing = false, canEdit = true } = {}) {
  return ["comments", ...(canEdit && fields.length ? ["text"] : []), ...(openReviewNotes(notes).length || reviewing ? ["claude"] : [])];
}
