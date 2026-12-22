// The Build page. Left: one progress bar with the build's named steps ticking off, the scene stills stacking up
// beside it, the script (the story as prose, the on-screen titles behind "Timeline") and the look. Right: Claude's
// activity in a narrow column of its own. The page moves on to Feedback only when state.json says the stage is
// feedback, which is after Claude's own review and fixes.
import { h, fileUrl, quiet, toast, icons, openLightbox, fmt, stepsBar, paintLoader } from "./common.js";
import { running, estimate, leftText, ago, quietEvent, buildProgress, stepLabel, scriptTimeline, boardTimeline, storyboardRows, scriptText, creeper, sceneBoundary, expectedSeconds, learnDuration, currentStep } from "./live.js";
import { shotImages, shotComposer, imageChips, acceptImages } from "./attach.js";

export { scriptText };

/**
 * Progress. With { build: true } it is the Build page's bar: named steps from state.json, one percent, scene stills.
 * Without it (Final) it follows whatever Claude is running. Either way nothing moves once the work is done.
 */
export function progressPanel({ stills = false, build = false, video: extVideo = null, current = false, chip = "First cut" } = {}) {
  const loader = h("div", { class: "loader", "aria-hidden": "true" }, ...[0, 1, 2, 3, 4].map((i) => h("i", { style: { animationDelay: `${i * 0.14}s` } })));
  const now = h("p", { class: "progress-now" }, "Getting ready");
  const age = h("p", { class: "hint progress-age" });
  const pctEl = h("span", { class: "progress-pct mono" });
  const steps = build ? stepsBar("Build progress") : null;
  const fill = h("i");
  const barEl = steps ? steps.bar : h("div", { class: "progress-bar", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100", "aria-label": "Progress" }, fill);
  const sceneGrid = h("ol", { class: "scene-grid", "aria-label": "Scenes", hidden: true });
  const stack = stills ? h("div", { class: "still-stack empty", hidden: true, role: "img", "aria-label": "Scenes appear here as they are built" }) : null;
  const el = h("div", { class: "progress-panel" },
    h("div", { class: "progress-main" }, h("div", { class: "progress-top" }, loader, h("div", { class: "progress-text" }, now, age), pctEl), steps ? steps.el : barEl, sceneGrid),
    stack);
  // The overall bar and each scene's own bar creep between real updates; they never run backwards.
  const overall = creeper();
  const sceneCreep = new Map();
  let creepKey = "";
  const seenSteps = new Map(); // step id -> { status, at }: how long each step took, for the next build's pace
  const learn = (bp) => {
    for (const st of bp.steps) {
      const was = seenSteps.get(st.id);
      if (was && was.status === "active" && st.status === "done" && was.live) learnDuration(st.id, (Date.now() - was.at) / 1000);
      if (!was || was.status !== st.status) seenSteps.set(st.id, { status: st.status, at: Date.now(), live: !!was });
    }
  };
  const drawScenes = (bp, elapsed) => {
    const list = bp.done ? [] : bp.scenes;
    sceneGrid.hidden = !list.length;
    if (!list.length) return;
    if (sceneGrid.children.length !== list.length || [...sceneGrid.children].some((li, i) => li.dataset.id !== list[i].id)) {
      sceneGrid.replaceChildren(...list.map((c) => h("li", { class: "scene-cell", "data-id": c.id },
        h("span", { class: "scene-name" }, c.label), h("span", { class: "scene-pct mono" }),
        h("div", { class: "progress-bar mini", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100", "aria-label": c.label }, h("i")))));
    }
    list.forEach((c, i) => {
      const li = sceneGrid.children[i];
      if (!sceneCreep.has(c.id)) sceneCreep.set(c.id, creeper());
      // A scene nobody has started yet stays at 0; one under way creeps toward its next stage. A written one is done.
      const done = c.pct >= 100 || c.status === "compiled" || c.status === "rendered";
      const v = done ? 100 : c.status === "waiting" || c.status === "pending" ? c.pct : sceneCreep.get(c.id).next(c.pct, sceneBoundary(c.pct), expectedSeconds("scene") / 2, elapsed, bp.key);
      li.classList.toggle("is-done", done);
      li.classList.toggle("is-idle", v <= 0);
      // A scene nobody has started says so in words; a row of 0% reads as a stuck build.
      li.querySelector(".scene-pct").textContent = v < 1 ? "Next up" : v >= 100 ? "Done" : `${Math.floor(v)}%`;
      li.querySelector("i").style.width = `${v.toFixed(2)}%`;
      const bar = li.querySelector(".progress-bar");
      bar.setAttribute("aria-valuenow", String(Math.floor(v)));
      bar.classList.toggle("alive", v > 0 && v < 100);
    });
  };
  let snap = null, events = [], readOnly = false;
  const mounted = Date.now();
  const shown = new Set();
  // Once the first cut exists (the cut step is done and a preview file is on disk) the box is a small player: the
  // still as poster, play and pause in place, a thin line along the bottom. Only something to watch meanwhile.
  let cutEl = null, cutVideo = null, cutKey = "";
  const drawCut = (on) => {
    if (!stack) return;
    stack.classList.toggle("is-cut", on);
    if (!on) { cutVideo?.pause(); cutEl?.remove(); cutEl = cutVideo = null; cutKey = ""; return; }
    const p = snap.preview, key = p.file + p.mtime;
    if (!cutEl) {
      const poster = (snap.stills || [])[0];
      // On the Feedback page the review's own <video> is lent to this box, so its transport row and timeline drive it.
      cutVideo = extVideo || h("video", { preload: "metadata", playsinline: true, poster: poster ? fileUrl(poster.file) : null });
      if (extVideo && poster && !extVideo.poster) extVideo.poster = fileUrl(poster.file);
      const line = h("i");
      const big = h("div", { class: "cut-play", "aria-hidden": "true" }, icons.play());
      cutEl = h("figure", { class: "cut-player", role: "group", "aria-label": "The first cut" }, cutVideo, big, h("div", { class: "cut-line", "aria-hidden": "true" }, line),
        h("figcaption", {}, h("span", { class: "cap" }, chip)));
      const toggle = () => (cutVideo.paused ? cutVideo.play().catch(() => {}) : cutVideo.pause());
      cutEl.addEventListener("click", (e) => { if (!e.target.closest(".cut-line")) toggle(); });
      cutEl.tabIndex = 0;
      cutEl.addEventListener("keydown", (e) => { if (e.key === " " || e.key === "Enter") { e.preventDefault(); toggle(); } });
      cutVideo.addEventListener("play", () => cutEl.classList.add("playing"));
      cutVideo.addEventListener("pause", () => cutEl.classList.remove("playing"));
      cutVideo.addEventListener("timeupdate", () => { line.style.width = `${(100 * cutVideo.currentTime) / (cutVideo.duration || 1)}%`; });
      cutVideo.addEventListener("loadedmetadata", () => { if (cutVideo.videoWidth) stack.style.setProperty("--ar", `${cutVideo.videoWidth} / ${cutVideo.videoHeight}`); });
      cutEl.querySelector(".cut-line").addEventListener("pointerdown", (e) => {
        const r = e.currentTarget.getBoundingClientRect();
        const seek = (x) => { cutVideo.currentTime = Math.max(0, Math.min(1, (x - r.left) / r.width)) * (cutVideo.duration || 0); };
        seek(e.clientX);
        const move = (m) => seek(m.clientX), up = () => { removeEventListener("pointermove", move); removeEventListener("pointerup", up); };
        addEventListener("pointermove", move); addEventListener("pointerup", up);
      });
      stack.append(cutEl);
    }
    if (cutVideo.parentElement !== cutEl) cutEl.prepend(cutVideo);
    if (extVideo) { cutKey = key; return; }
    if (key !== cutKey) {
      // A newer preview from the fixes: swap the source quietly, keeping the place and whether it was playing.
      const at = cutVideo.currentTime, was = !cutVideo.paused && cutKey !== "";
      cutKey = key;
      cutVideo.src = fileUrl(p.file);
      if (at > 0) cutVideo.addEventListener("loadedmetadata", () => { if (at < cutVideo.duration) cutVideo.currentTime = at; if (was) cutVideo.play().catch(() => {}); }, { once: true });
    }
  };
  // The kit sheet (while the kit is made) and the dailies sheet (while they are checked and fixed): one image,
  // contained at its own shape, click for it large. A preview video, when there is one during fixes, comes first.
  let sheetEl = null, sheetKey = "";
  const drawSheet = (pick) => {
    if (!pick) { sheetEl?.remove(); sheetEl = null; sheetKey = ""; stack.classList.remove("is-sheet"); return; }
    stack.classList.add("is-sheet");
    const key = `${pick.kind}:${pick.f.file}:${pick.f.mtime}`;
    if (key === sheetKey) return;
    sheetKey = key;
    const src = `${fileUrl(pick.f.file)}&v=${Math.round(pick.f.mtime)}`;
    const img = h("img", { src, alt: pick.kind, onload: (e) => { const { naturalWidth: w, naturalHeight: ht } = e.target; if (w && ht) stack.style.setProperty("--ar", `${w} / ${ht}`); } });
    const fig = h("button", { class: "sheet-view", type: "button", "aria-label": `${pick.kind}, open large` }, img, h("span", { class: "sheet-chip" }, h("span", { class: "cap" }, pick.kind)));
    fig.addEventListener("click", () => openLightbox(src, pick.kind));
    sheetEl?.remove();
    sheetEl = fig;
    stack.append(fig);
  };
  const drawStills = (bp) => {
    if (!stack) return;
    const st = (id) => bp?.steps.find((x) => x.id === id)?.status;
    const live = (id) => st(id) === "active" || st(id) === "done";
    const cut = !readOnly && !!snap?.preview && (current || (!!bp && !bp.done && (st("cut") === "done" || st("fixes") === "active" || st("check") === "active")));
    // No picture of the work in progress on the Build page (the author's look sheet, dailies, stills): the user asked
    // for the steps alone. Only an existing cut stays playable during a revision.
    const pick = null;
    drawCut(cut);
    drawSheet(pick);
    const list = [];
    if (list.length) stack.setAttribute("aria-label", `${list.length} scenes built`);
    list.forEach((s, i) => {
      if (shown.has(s.name + s.mtime)) return;
      shown.add(s.name + s.mtime);
      // Newest on top, each a little turned and offset, so the pile grows. Stills that were already there when the
      // page opened (a revision, or looking back) are simply in place: only new ones drop in.
      const rot = ((i * 37) % 7) - 3;
      const old = s.mtime < mounted - 3000;
      stack.append(h("figure", { class: `still${old ? " settled" : ""}`, style: { "--rot": `${rot * 0.8}deg`, "--dx": `${((i * 13) % 9) - 4}px`, "--dy": `${((i * 7) % 7) - 3}px`, zIndex: String(i + 1) } },
        h("img", { src: fileUrl(s.file), alt: "", onload: (e) => { const { naturalWidth: w, naturalHeight: ht } = e.target; if (w && ht) stack.style.setProperty("--ar", `${w} / ${ht}`); } }), h("figcaption", {}, h("span", { class: "cap" }, `Scene ${s.scene ?? i + 1}`))));
    });
    stack.classList.toggle("empty", !list.length);
    stack.hidden = !list.length && !cut && !pick;
  };
  const draw = () => {
    const run = running(events);
    const last = events[events.length - 1];
    const work = [...events].reverse().find((e) => !quietEvent(e));
    drawStills(build ? buildProgress(snap || {}, events, { readOnly }) : null);
    paintLoader(loader, snap?.brand);
    if (build) {
      const bp = buildProgress(snap || {}, events, { readOnly });
      el.classList.toggle("done", bp.done);
      el.classList.remove("idle");
      if (bp.key !== creepKey) { creepKey = bp.key; sceneCreep.clear(); seenSteps.clear(); }
      learn(bp);
      const elapsed = Math.max(0, (Date.now() - (bp.since || mounted)) / 1000);
      const shownPct = bp.done ? 100 : overall.next(bp.percent, bp.boundary, bp.tau, elapsed, bp.key);
      steps.update(bp.steps.map((s) => ({ label: stepLabel(s), status: s.status })), shownPct, { stopped: bp.done });
      drawScenes(bp, elapsed);
      now.textContent = bp.done ? "All steps done" : bp.opening && bp.active ? `${stepLabel(bp.active)} · Opening feedback` : bp.active ? stepLabel(bp.active) : bp.kind === "revision" ? "Applying your notes" : "Getting ready";
      pctEl.textContent = bp.done ? "" : `${Math.floor(shownPct)}%`;
      age.textContent = !bp.done && last ? `Last update ${ago(Date.now() - last.t)}` : "";
      age.hidden = !age.textContent;
      return;
    }
    const est = estimate(run, events, snap?.timings || {});
    // Right after an answer, say what comes next until the new round reports progress.
    const next = !run && work?.kind === "answered"
      ? (work.step === "feedback" ? (/final/i.test(work.msg) ? "Making the final video" : "Working on your notes") : work.step === "final" ? "Making the new format" : "Starting")
      : null;
    now.textContent = run ? run.last?.msg || "Working" : next || work?.msg || "Waiting for Claude to start";
    el.classList.toggle("idle", !run);
    if (est) {
      fill.style.width = `${est.pct}%`;
      barEl.setAttribute("aria-valuenow", String(Math.round(est.pct)));
      pctEl.textContent = `${Math.round(est.pct)}%${est.left != null ? ` · ${leftText(est.left)}` : ""}`;
    } else { fill.style.width = "0%"; pctEl.textContent = ""; }
    barEl.classList.toggle("off", !run);
    barEl.classList.toggle("alive", !!run);
    age.textContent = run && last ? `Last update ${ago(Date.now() - last.t)}` : "";
    age.hidden = !age.textContent;
  };
  const timer = setInterval(draw, 1000);
  return { el, update(s, e, o = {}) { snap = s; events = e; readOnly = !!o.readOnly; draw(); }, destroy() { clearInterval(timer); } };
}

/** What Claude has done, newest first. The same line said several times in a row shows once, with its latest time. */
export function activityLines(events, max = 80) {
  const out = [];
  for (const e of events) {
    if (!e.msg || quietEvent(e)) continue;
    const last = out[out.length - 1];
    // "Still writing the scenes (3 min 14 s)" is a heartbeat: it only says the work is alive. One of them is enough,
    // and only while nothing newer has been said, so the list is what happened, not a clock.
    const beat = /^Still /.test(e.msg);
    if (last && last.beat) out.pop();
    const prev = out[out.length - 1];
    if (prev && prev.msg === e.msg && prev.kind === e.kind) prev.t = e.t; else out.push({ msg: e.msg, kind: e.kind, t: e.t, beat });
  }
  return out.slice(-max).reverse();
}
export function activityList(events, max = 80) {
  return h("ol", { class: "activity-list", "aria-label": "What Claude has done" },
    ...activityLines(events, max).map((e) => h("li", { class: `k-${e.kind}` },
      h("span", { class: "a-mark", "aria-hidden": "true" }, e.kind === "done" || e.kind === "answered" ? "✓" : e.kind === "error" ? "!" : "·"),
      h("span", { class: "a-msg" }, e.msg),
      h("span", { class: "a-time hint" }, new Date(e.t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })))));
}

/** "The look": swatches, the headline font, and the motion personality words. */
export function lookCard(brand) {
  const b = brand || {};
  const cols = b.colors || [];
  const head = (b.fonts || [])[0];
  const mood = [].concat(b.motion_tokens?.personality || []);
  if (!cols.length && !head) return null;
  return h("section", { class: "look-card", "aria-label": "The look" },
    h("h2", { class: "card-title" }, "The look"),
    cols.length ? h("div", { class: "look-swatches" }, ...cols.slice(0, 10).map((c) => h("span", { title: `${c.name} ${c.hex}`, style: { background: c.hex } }))) : null,
    head ? h("p", { class: "look-type", style: { fontFamily: `"${head.family}", var(--font-sans)`, fontWeight: (head.weights || [400])[0], letterSpacing: head.tracking || "normal" } }, b.sample_headline || b.name || head.family) : null,
    head ? h("p", { class: "hint" }, (b.fonts || []).map((f) => f.family).join(" · ")) : null,
    mood.length ? h("div", { class: "words" }, ...mood.map((w) => h("span", { class: "word" }, w))) : null);
}

/** One storyboard shot: its picture (a section still or an image, else a tile with the kind word), time, story, words, layout; then the "then:" line to the next shot. */
function storyboardItems(r, i, more, composerFor) {
  const tile = h("span", { class: "sb-tile" }, r.tile);
  const thumb = h("span", { class: "sb-thumb", "aria-hidden": "true" }, tile);
  if (r.thumb) {
    const src = `/asset?p=${encodeURIComponent(r.thumb.kind === "section" ? `sections/${r.thumb.ref}.png` : r.thumb.ref)}`;
    const img = h("img", { src, alt: "", loading: "lazy" });
    img.addEventListener("error", () => img.remove());
    img.addEventListener("load", () => tile.remove());
    thumb.append(img);
  }
  const range = r.start == null ? "" : `${fmt(r.start)}${r.end == null ? "" : `\u2013${fmt(r.end)}`}`;
  const composer = composerFor(r.shot);
  const li = h("li", { class: "tl-shot sb-shot", "data-shot": String(r.shot) }, thumb,
    h("div", { class: "sb-body" },
      h("p", { class: "sb-head" }, h("span", { class: "cap", "aria-label": `Shot ${i + 1}` }, String(i + 1)), range ? h("span", { class: "tl-t mono" }, range) : null),
      r.story ? h("p", { class: "sb-story" }, r.story) : null,
      ...r.titles.map((t) => h("p", { class: "tl-words" }, t)),
      r.layout ? h("p", { class: "sb-layout hint" }, r.layout) : null,
      h("div", { class: "sb-images" }),
      composer.el));
  // A drop anywhere on the row; paste while the cursor is in it. Not once the composer is hidden (final video).
  acceptImages(li, (files) => { if (!composer.el.hidden) composer.add(files); });
  return more && r.out ? [li, h("li", { class: "sb-then hint" }, `then: ${r.out}`)] : [li];
}

export function mountPreview(el, ctx) {
  let snap = ctx.snap, events = ctx.events;
  const panel = progressPanel({ stills: true, build: true });
  const title = h("h1", { class: "type-display" });
  const lead = h("p", { class: "type-lead" });

  /* The script: the story as prose. "Timeline" opens the on-screen titles shot by shot, with their times.
     "Edit script" opens a small chat: say what should change, and watch each request go Sent, Claude is updating
     the script, Updated (state.json script_requests). The story above refreshes in place when the script changes. */
  const story = h("div", { class: "script-story", tabindex: "0", "aria-label": "The story" });
  const text = h("pre", { class: "script-text", tabindex: "0", "aria-label": "The script" });
  const timeline = h("ol", { class: "script-timeline", id: "script-timeline", "aria-label": "On-screen titles", hidden: true });
  const timelineBtn = h("button", { class: "btn small", type: "button", "aria-expanded": "false", "aria-controls": "script-timeline", hidden: true }, "Timeline");
  const edit = h("button", { class: "btn small", type: "button", "aria-expanded": "false", "aria-controls": "script-chat" }, "Edit script");
  let open = false, chatOpen = false;
  const sentNow = []; // requests sent from this page that state.json does not list yet: { id, text, ts }
  timelineBtn.addEventListener("click", () => { open = !open; draw(); });
  const thread = h("ol", { class: "chat-thread", "aria-label": "Script changes asked for" });
  const ask = h("textarea", { class: "textarea", rows: 1, placeholder: "What should change in the script?", "aria-label": "What should change in the script?" });
  const sendAsk = h("button", { class: "btn small primary", type: "button" }, "Send");
  const chat = h("div", { class: "script-chat", id: "script-chat", hidden: true }, thread, h("div", { class: "chat-input" }, ask, sendAsk));
  const post = async (body, r) => { await ctx.send("script", body); sentNow.push(r); draw(); };
  const drafts = new Map(); // shot -> what is waiting in that row's composer
  const composerFor = (shot) => {
    if (!drafts.has(shot)) drafts.set(shot, { items: [], text: "" });
    return shotComposer(shot, drafts.get(shot), (q) => post(q.body, { id: q.id, text: q.text, ts: q.ts, shot, images: q.body.images }));
  };
  const drawShotImages = () => {
    const open = currentStep(snap) !== "final";
    for (const li of timeline.querySelectorAll(".sb-shot")) {
      li.querySelector(".sb-add").hidden = !open;
      const items = shotImages(li.dataset.shot, snap.scriptRequests, sentNow, snap.state?.script_requests);
      const key = JSON.stringify(items);
      const box = li.querySelector(".sb-images");
      if (box.dataset.key === key) continue;
      box.dataset.key = key;
      box.replaceChildren(...items.map((x) => h("div", { class: "sb-image" }, imageChips(x.images),
        h("p", { class: `chat-status is-${x.status}` }, h("span", { class: "dot", "aria-hidden": "true" }),
          x.status === "failed" ? `Could not${x.note ? `: ${x.note}` : ""}` : x.status === "working" || x.status === "done" ? STATUS[x.status] : x.images.length > 1 ? "Images added" : "Image added"))));
    }
  };
  const submitAsk = async () => {
    const v = ask.value.trim();
    if (!v) return ask.focus();
    const r = { id: `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, text: v, ts: new Date().toISOString() };
    sendAsk.disabled = true;
    try { await post({ decision: "note", general: v, id: r.id, ts: r.ts }, r); ask.value = ""; thread.lastElementChild?.scrollIntoView({ block: "nearest" }); }
    catch (e) { toast(String(e.message || e)); }
    sendAsk.disabled = false;
    ask.focus();
  };
  sendAsk.addEventListener("click", submitAsk);
  ask.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submitAsk(); } });
  edit.addEventListener("click", () => { chatOpen = !chatOpen; draw(); if (chatOpen) ask.focus(); });
  const STATUS = { sent: "Sent", working: "Claude is updating the script", done: "Updated" };
  let threadKey = "";
  const drawThread = () => {
    const listed = Array.isArray(snap.state?.script_requests) ? snap.state.script_requests : [];
    for (let i = sentNow.length - 1; i >= 0; i--) if (listed.some((x) => x.id === sentNow[i].id)) sentNow.splice(i, 1);
    const all = [...listed.map((x) => ({ id: x.id, text: x.text, status: x.status, note: x.note, ts: x.ts })), ...sentNow.map((x) => ({ ...x, status: "sent" }))]
      .sort((a, b) => (Date.parse(a.ts) || 0) - (Date.parse(b.ts) || 0));
    const k = JSON.stringify(all);
    if (k === threadKey) return;
    threadKey = k;
    thread.hidden = !all.length;
    thread.replaceChildren(...all.map((x) => h("li", { class: "chat-item" },
      h("p", { class: "chat-ask" }, x.text),
      h("p", { class: `chat-status is-${x.status}` }, h("span", { class: "dot", "aria-hidden": "true" }), x.status === "failed" ? `Could not${x.note ? `: ${x.note}` : ""}` : STATUS[x.status] || "Sent"))));
  };
  const scriptTitle = h("h2", { class: "card-title" }, "The script");
  const scriptCard = h("section", { class: "script-card", "aria-label": "The script" },
    h("div", { class: "card-head" }, scriptTitle, h("div", { class: "row card-actions" }, timelineBtn, ...(ctx.readOnly ? [] : [edit]))),
    story, text, timeline,
    ctx.readOnly ? null : chat);
  const lookBox = h("div", {});
  const activityBox = h("div", { class: "activity-scroll" });

  el.replaceChildren(h("div", { class: "page build" },
    h("div", { class: "head" }, title, lead),
    h("div", { class: "build-grid" },
      h("div", { class: "build-main" }, panel.el, scriptCard, lookBox),
      h("aside", { class: "build-side", "aria-label": "Activity" }, h("h2", { class: "card-title" }, "Activity"), activityBox))));

  let lookKey = "", scriptKey = "", activityKey = "";
  let prevParas = null;
  const drawScript = () => {
    const sc = snap.script;
    const current = scriptText(sc);
    const prose = String(sc?.story || "").trim();
    // With a storyboard the Timeline lists each shot with its place, words and time; without, the script's titles.
    const board = boardTimeline(snap.board);
    const rows = storyboardRows(sc);
    const shots = board.length ? board : scriptTimeline(sc);
    const hasTimeline = rows.length > 0 || ((!!prose || board.length > 0) && shots.length > 0);
    scriptTitle.textContent = rows.length ? "The storyboard" : "The script";
    scriptCard.setAttribute("aria-label", scriptTitle.textContent);
    chat.hidden = !chatOpen;
    edit.setAttribute("aria-expanded", String(chatOpen));
    drawThread();
    const k = JSON.stringify([prose, shots, rows, open]);
    if (k === scriptKey) return;
    scriptKey = k;
    story.hidden = !prose;
    text.hidden = !!prose;
    timelineBtn.hidden = !hasTimeline;
    timelineBtn.setAttribute("aria-expanded", String(open && hasTimeline));
    timeline.hidden = !hasTimeline || !open;
    // When the story changes under the user's eyes, the sentences that are new fade in marked.
    const paras = prose ? prose.split(/\n\s*\n/).map((x) => x.trim()) : [];
    if (prose) story.replaceChildren(...paras.map((para) => h("p", { class: prevParas && !prevParas.includes(para) ? "just-changed" : "" }, para)));
    prevParas = paras.length ? paras : prevParas;
    text.textContent = current || "Claude is writing the script.";
    timeline.classList.toggle("is-storyboard", rows.length > 0);
    if (rows.length) { timeline.replaceChildren(...rows.flatMap((r, i) => storyboardItems(r, i, i < rows.length - 1, composerFor))); return; }
    timeline.replaceChildren(...shots.map((s, i) => h("li", { class: "tl-shot" },
      h("span", { class: "tl-n", "aria-label": `Shot ${i + 1}` }, h("span", { class: "cap" }, String(i + 1))),
      h("div", { class: "tl-titles" }, s.place ? h("p", { class: "tl-place hint" }, s.place) : null, ...s.titles.map((t) => h("p", { class: "tl-title" },
        h("span", { class: "tl-t mono" }, t.t_s == null ? "" : fmt(Number(t.t_s))),
        h("span", { class: "tl-words" }, t.text)))))));
  };
  const draw = () => {
    const bp = buildProgress(snap, events, { readOnly: ctx.readOnly });
    title.textContent = ctx.readOnly ? "The build" : bp.title;
    lead.textContent = ctx.readOnly ? "The script and the look this video was built from."
      : bp.kind === "revision" ? "The new preview opens here when your notes are in."
      : "The preview opens for your notes once Claude has reviewed and fixed it.";
    panel.update(snap, events, { readOnly: ctx.readOnly });
    drawScript();
    drawShotImages();
    const lk = JSON.stringify([snap.brand?.colors, snap.brand?.fonts, snap.brand?.motion_tokens]);
    if (lk !== lookKey) { lookKey = lk; lookBox.replaceChildren(lookCard(snap.brand) || ""); }
    const ak = `${events.length}:${events[events.length - 1]?.t}`;
    if (ak !== activityKey) {
      activityKey = ak;
      const top = activityBox.scrollTop;
      activityBox.replaceChildren(activityList(events));
      activityBox.scrollTop = top;
    }
  };
  draw();
  return { update(n) { snap = n.snap; events = n.events; draw(); }, destroy() { panel.destroy(); } };
}
