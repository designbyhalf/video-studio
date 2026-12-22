import { h, getData, submit, bar, sentScreen, fail, fmt, fileUrl, toast, toastAction, addNote, icons, segmented, $ } from "./common.js";
import { progressPanel } from "./page-preview.js";
import { pickImages, uploadImage, uploadFailed, imageControl, imageChips, acceptImages } from "./attach.js";
import { textFit, creeper, railTabs, openReviewNotes, commentChip } from "./live.js";

/*
 * Review a render. The timeline has two lanes:
 *   Video     the thumbnails. Click or drag to move through the video. It never creates a comment.
 *   Comments  click to comment on a moment, drag for a range. Every comment sits here as a pin or a block;
 *             clicking one selects it in the list on the right, and hovering a comment in the list lights it here.
 * On the studio page the rail has a switch:
 *   Comments       only the user's notes
 *   Text           every on-screen text field, shot by shot: click to see it, type to change it, "Apply changes"
 *                  re-renders just those scenes through the page's own server (no Claude). Hidden when the shots
 *                  carry no editable text.
 *   Claude review  only when review.json has notes Claude could not fix (status open), with their count. Fixed
 *                  notes are not listed anywhere. Its notes show on the Comments lane only while it is selected.
 * With one tab left there is no switch, just the "Comments" title.
 * Keys: Space play/pause, ←/→ 1 s (Shift: 1 frame), C comment at the playhead, I / O mark a range, Esc clear.
 * Comments are kept in localStorage until sent, so a refresh loses nothing.
 */
const FPS = 30;

/**
 * mountFeedback(app, data, opts): the review page inside `app`.
 * data: { video, name, project, duration, thumbs, beats, history }
 * opts (studio page): { embedded: true, signal, quality: "preview", onSend(action: "notes"|"final", body) }
 *   also: onTab(id), text: { apply(edits: [{ shot, field, value }]) -> { ok, errors?, error? } }
 * Returns { video, setReview({ notes: [{ id, t0, t1, shot, text, status }], reviewing }),
 *           setText({ fields: textFields(snap), job: textJob(events) }), destroy }.
 * Without opts it is the one-shot page: its own bar and one "Send feedback" button.
 */
export async function mountFeedback(app, data, opts = {}) {
  const signal = opts.signal;
  let syncFoot = () => {};
  const KEY = `studio-feedback:${data.video}`;
  const versionOf = (v) => (v || "").split("/").pop().replace(/\.[^.]+$/, "").match(/v\d+$/)?.[0] || (v === data.video ? "this preview" : "an earlier version");
  const history = data.history || [];
  let showHistory = false;
  // Only the user's notes live here. (Older pages mixed Claude's review notes in; those are left out.)
  let comments = JSON.parse(localStorage.getItem(KEY) || "[]").filter((c) => c.by !== "claude");
  let tab = "comments"; // or "text": the video's words, or "claude": what Claude could not fix
  let review = { notes: [], reviewing: false };
  let activeNote = null;
  // Text: what the shots say now, the user's edits not applied yet (`${shot}:${field}` -> value), the running job.
  let text = { fields: [], job: { running: false, error: null, at: 0 } };
  // The revision made from notes already sent: shown in place (strip over the player, a chip on each note).
  let rev = { active: false, bp: null, sent: [] };
  let localSent = [];
  // Questions Claude asked (answers/questions.json), shown in the rail under the comment they are about.
  let questions = [];
  const drafts = new Map(); // question id -> text typed so far
  let focusQ = null;
  const pendingText = new Map();
  let textError = "", textErrorAt = 0, applying = false;
  let sel = null; // the moment or range the next comment is about: {t, t2?}
  let activeId = null;
  let hoverId = null;
  let enterId = null;
  // Images: those waiting in the comment box, and uploads still on their way ("new" or a comment's id -> count).
  const draft = [];
  const uploads = new Map();
  const uploading = () => [...uploads.values()].some(Boolean);
  let wholeVideo = false; // the × on the time tag: this note is about the whole video, until the playhead moves // the comment just added, so it (and its pin) can animate in once
    // Every change to the comments is a step you can undo with Cmd/Ctrl+Z (and redo with Shift).
    let last = JSON.stringify(comments);
    const undoStack = [], redoStack = [];
    const save = () => {
      const now = JSON.stringify(comments);
      if (now === last) return;
      undoStack.push(last); redoStack.length = 0; last = now;
      localStorage.setItem(KEY, now);
    };
    const restore = (from, to) => {
      if (!from.length) return false;
      to.push(last); last = from.pop();
      comments = JSON.parse(last);
      localStorage.setItem(KEY, last);
      if (!comments.some((c) => c.id === activeId)) activeId = null;
      drawPins(); drawList();
      return true;
    };

  const video = h("video", { src: fileUrl(data.video), preload: "auto", playsinline: true });
  let duration = data.duration || 0;
  video.addEventListener("loadedmetadata", () => { duration = video.duration || duration; drawAll(); });
  // A file that was still being written when it was opened: try again a few times.
  let retries = 0;
  let transport = null; // the transport row and the timeline: hidden when there is no video to drive
  video.addEventListener("error", () => { if (retries++ < 4) setTimeout(() => video.load(), 1200); else if (transport) transport.hidden = true; });

  /* ---------- timeline */
  const pct = (t) => `${(100 * t) / (duration || 1)}%`;
  const ruler = h("div", { class: "ruler" });
  const strip = h("div", { class: "strip", title: "Drag to move through the video" }, ...(data.thumbs || []).map((src) => h("img", { src, alt: "" })));
  const pins = h("div", { class: "pins" });
  const ghost = h("div", { class: "cursor-line", hidden: true }, h("span", {}));
  // A range you've dragged but not commented on yet: its edges can be pulled to adjust it before you write.
  const selection = h("div", { class: "selection", hidden: true },
    h("i", { class: "sel-handle l", "data-sel-edge": "l", title: "Drag to adjust the start" }),
    h("i", { class: "sel-handle r", "data-sel-edge": "r", title: "Drag to adjust the end" }));
  const laneHint = h("span", { class: "lane-hint" }, "Drag here to select a range");
  const lane = h("div", { class: "lane", role: "group", "aria-label": "Comments on the timeline" }, laneHint, selection, pins, ghost);
  const playhead = h("div", { class: "playhead" });
  // The whole Video track (ruler, frames, beats) moves the playhead: click a second on the ruler to jump there.
  // A time box follows the pointer over the video track, and rides on the playhead while you drag it.
  const scrubTip = h("div", { class: "cursor-line scrub-line", hidden: true }, h("span", {}));
  const videoTrack = h("div", { class: "track scrub" }, ruler, strip, scrubTip);
  const headTime = h("span", { class: "head-time" });
  const tracks = h("div", { class: "tracks" },
    h("div", { class: "track-name" }, "Video"), videoTrack,
    h("div", { class: "track-name" }, "Comments"), h("div", { class: "track" }, lane),
    h("div", { class: "playhead-wrap" }, playhead));
  playhead.append(headTime);
  // While adjusting a range, the playhead stays where you left it, and edges snap to it when they get close,
  // so you can park the playhead on a frame and pull an edge onto it.
  const snapToHead = (t) => {
    const r = lane.getBoundingClientRect();
    const px = Math.abs(t - video.currentTime) / (duration || 1) * r.width;
    return px <= 8 ? video.currentTime : t;
  };
  const restTimers = new WeakMap();
  const rest = (line) => {
    line.classList.remove("rest");
    clearTimeout(restTimers.get(line));
    restTimers.set(line, setTimeout(() => line.classList.add("rest"), 500));
  };
  const timeAt = (x, el = strip) => {
    const r = el.getBoundingClientRect();
    return Math.max(0, Math.min(duration, ((x - r.left) / r.width) * duration));
  };
  const order = (a, b) => (a.t ?? -1) - (b.t ?? -1);
  const timed = () => comments.filter((c) => c.t != null);
  // A small frame from the video at the comment's time, so each card shows the moment it's about.
  const frameAt = (t) => {
    const th = data.thumbs || [];
    if (t == null || !th.length || !duration) return null;
    return th[Math.max(0, Math.min(th.length - 1, Math.floor((t / duration) * th.length)))];
  };
  const thumb = (c) => {
    const src = frameAt(c.t);
    return h("div", { class: `thumb${src ? "" : " none"}` }, src ? h("img", { src, alt: "" }) : icons.film(), h("span", { class: "n" }, c.n ?? ""));
  };
  const span = (c) => (c.t == null ? "Whole video" : c.t2 != null ? `${fmt(c.t)} – ${fmt(c.t2)}` : fmt(c.t));
  const beatAt = (t) => (data.beats || []).find((b) => t >= b.start && t < b.end)?.id;
  // With shots.json + video.json the director thinks in shots: a note carries shot_id (and its name), else the beat.
  const shotAt = (t) => (data.shots || []).find((s) => t >= s.start && t < s.end);
  const place = (t) => { const s = t == null ? null : shotAt(t); return s ? { shot_id: s.id, shot: s.name, beat: beatAt(t) } : { beat: beatAt(t) }; };

  function drawRuler() {
    if (!duration) return;
    // A ruler: a tick every second (fewer on long videos), a taller tick with a label on every major step.
    const major = duration > 120 ? 30 : duration > 40 ? 10 : 5;
    const minor = duration > 120 ? 5 : duration > 40 ? 2 : 1;
    ruler.replaceChildren();
    for (let t = 0; t <= duration + 0.001; t += minor) {
      const isMajor = Math.abs(t / major - Math.round(t / major)) < 1e-6;
      ruler.append(h("i", { class: isMajor ? "major" : "", style: { left: pct(t) } }));
      if (isMajor) ruler.append(h("span", { style: { left: pct(t) } }, fmt(t, false)));
    }
    // Beats from the script: a small diamond on the ruler where each one starts. Hover for which beat it is.
    for (const b of data.beats || []) {
      ruler.append(h("em", { class: "beat-mark", style: { left: pct(b.start) }, "data-tip": `Beat ${b.id}${b.onScreen ? ` · ${b.onScreen}` : ""}`, "aria-label": `Beat ${b.id}` }));
    }
  }
  function drawBeats() {}
  // Comments that overlap in time go on separate rows, so no block hides another.
  function rows(items = timed()) {
    const ends = [];
    const out = new Map();
    for (const c of [...items].sort(order)) {
      const end = (c.t2 ?? c.t) + Math.max(0.6, duration * 0.02);
      let r = ends.findIndex((e) => e <= c.t);
      if (r === -1) { r = ends.length; ends.push(end); } else ends[r] = end;
      out.set(c.id, r);
    }
    return { out, n: Math.max(1, ends.length) };
  }
  // Claude's review notes as lane items, numbered as in its list.
  const reviewTimed = () => review.notes.map((x, i) => ({ id: x.id, n: i + 1, t: x.t0, t2: x.t1, text: x.text, fixed: x.status === "fixed" })).filter((x) => x.t != null);
  function drawReviewPins() {
    const items = reviewTimed();
    const { out, n } = rows(items);
    lane.style.setProperty("--rows", String(n));
    lane.style.setProperty("--rows-visible", String(Math.min(n, 3)));
    laneHint.hidden = true;
    pins.replaceChildren(...items.map((c) => {
      const range = c.t2 != null;
      return h("button", {
        type: "button", "data-note": c.id,
        class: `pin claude${range ? " range" : ""}${c.fixed ? " fixed" : ""}${c.id === activeNote ? " active" : ""}`,
        title: `${range ? `${fmt(c.t)}–${fmt(c.t2)}` : fmt(c.t)}  ${c.text}`,
        style: { left: pct(c.t), top: `calc(${out.get(c.id)} * var(--row-h) + 3px)`, ...(range ? { width: pct(c.t2 - c.t) } : {}) },
      }, h("span", {}, String(c.n)));
    }));
  }
  function drawPins() {
    if (tab === "claude") return drawReviewPins();
    const { out, n } = rows();
    // The lane is as tall as the frames. One row fills it, two split it in half, three in thirds; from four rows on
    // the lane scrolls so nothing gets too thin to read.
    lane.style.setProperty("--rows", String(n));
    lane.style.setProperty("--rows-visible", String(Math.min(n, 3)));
    laneHint.hidden = timed().length > 0 || !!sel;
    pins.replaceChildren(...timed().map((c) => {
      const range = c.t2 != null;
      const row = out.get(c.id);
      const el = h("button", {
        type: "button",
        "data-id": c.id,
        class: `pin${c.id === enterId ? " enter" : ""}${range ? " range" : ""}${c.id === activeId ? " active" : ""}${c.id === hoverId ? " hover" : ""}`,
        title: `${range ? `${fmt(c.t)}–${fmt(c.t2)}` : fmt(c.t)}  ${c.text}`,
        style: { left: pct(c.t), top: `calc(${row} * var(--row-h) + 3px)`, ...(range ? { width: pct(c.t2 - c.t) } : {}) },
      }, h("span", {}, String(number(c))),
        // The selected comment can be moved (drag it) or trimmed (drag an edge). A moment can only be moved.
        ...(c.id === activeId && range ? [h("i", { class: "handle l", "data-edge": "l" }), h("i", { class: "handle r", "data-edge": "r" })] : []));
      el.addEventListener("mouseenter", () => setHover(c.id));
      el.addEventListener("mouseleave", () => setHover(null));
      return el;
    }));
  }
  // Comments are numbered in the order you wrote them, and the list shows the newest first.
  const number = (c) => [...comments].sort((a, b) => a.id - b.id).findIndex((x) => x.id === c.id) + 1;
  function drawSelection() {
    selection.hidden = !sel;
    laneHint.hidden = timed().length > 0 || !!sel;
    if (!sel) return;
    const a = sel.t, b = sel.t2 ?? sel.t;
    selection.classList.toggle("point", sel.t2 == null);
    selection.style.left = pct(Math.min(a, b));
    selection.style.width = sel.t2 != null ? pct(Math.abs(b - a)) : "";
  }
  const drawAll = () => { drawRuler(); drawBeats(); drawPins(); drawList(); drawSelection(); updateComposer(); };
  let lastT = -1;
  const tick = () => {
    if (signal?.aborted) return;
    if (video.currentTime !== lastT) { lastT = video.currentTime; if (!sel) { wholeVideo = false; updateComposer(); } }
    playhead.style.left = pct(video.currentTime); headTime.textContent = fmt(video.currentTime); time.textContent = `${fmt(video.currentTime)} / ${fmt(duration)}`; requestAnimationFrame(tick); };

  // Video lane: scrub only.
  let scrubbing = false;
  videoTrack.addEventListener("pointerdown", (e) => { videoTrack.setPointerCapture(e.pointerId); scrubbing = true; tracks.classList.add("scrubbing"); scrubTip.hidden = true; video.pause(); video.currentTime = timeAt(e.clientX); });
  videoTrack.addEventListener("pointermove", (e) => {
    const t = timeAt(e.clientX);
    if (scrubbing) { video.currentTime = t; return; }
    scrubTip.hidden = false; scrubTip.style.left = pct(t); scrubTip.firstChild.textContent = fmt(t); rest(scrubTip);
  });
  videoTrack.addEventListener("pointerleave", () => (scrubTip.hidden = true));
  videoTrack.addEventListener("pointerup", () => { scrubbing = false; tracks.classList.remove("scrubbing"); });

  // Comments lane: click = a moment, drag = a range. A ghost line shows where a click would land.
  let drag = null;
  lane.addEventListener("pointermove", (e) => {
    const t = timeAt(e.clientX, lane);
    ghost.hidden = false;
    ghost.style.left = pct(t);
    ghost.firstChild.textContent = fmt(t);
    if (!drag) { rest(ghost); return; }
    ghost.classList.add("rest");
    if (drag.selEdge) {
      const MIN = 0.2;
      const tt = snapToHead(t);
      if (drag.selEdge === "l") sel.t = Math.max(0, Math.min(sel.t2 - MIN, tt));
      else sel.t2 = Math.min(duration, Math.max(sel.t + MIN, tt));
      ghost.firstChild.textContent = `${fmt(sel.t)} – ${fmt(sel.t2)}`;
      drawSelection(); updateComposer();
      return;
    }
    if (drag.edit) {
      const c = drag.edit, dt = t - drag.t, MIN = 0.2;
      if (drag.mode === "move") {
        const len = (drag.t2 ?? drag.t1) - drag.t1;
        c.t = +Math.max(0, Math.min(duration - len, drag.t1 + dt)).toFixed(2);
        if (c.t2 != null) c.t2 = +(c.t + len).toFixed(2);
      } else if (drag.mode === "l") c.t = +Math.max(0, Math.min(c.t2 - MIN, snapToHead(drag.t1 + dt))).toFixed(2);
      else c.t2 = +Math.min(duration, Math.max(c.t + MIN, snapToHead(drag.t2 + dt))).toFixed(2);
      drag.moved = drag.moved || Math.abs(e.clientX - drag.x) > 3;
      const el = pins.querySelector(`[data-id="${c.id}"]`);
      if (el) { el.style.left = pct(c.t); if (c.t2 != null) el.style.width = pct(c.t2 - c.t); }
      ghost.firstChild.textContent = c.t2 != null ? `${fmt(c.t)} – ${fmt(c.t2)}` : fmt(c.t);
      return;
    }
    if (Math.abs(e.clientX - drag.x) > 4) {
      sel = { t: Math.min(drag.t, t), t2: Math.max(drag.t, t) };
      drawSelection();
      video.currentTime = t;
    }
  });
  lane.addEventListener("pointerleave", () => (ghost.hidden = true));
  lane.addEventListener("pointerdown", (e) => {
    // Claude review: the lane only shows its notes. A press picks one, or moves the playhead; nothing is drawn.
    if (tab === "claude") {
      const id = e.target.closest(".pin")?.dataset.note;
      video.pause();
      if (id != null) focusNote(id, true); else video.currentTime = timeAt(e.clientX, lane);
      return;
    }
    // Text: the lane keeps showing the comments, but a press only moves the playhead.
    if (tab === "text") { video.pause(); video.currentTime = timeAt(e.clientX, lane); return; }
    lane.setPointerCapture(e.pointerId);
    // Pulling an edge of the range you just drew adjusts it; pressing anywhere else starts a new one.
    const selEdge = e.target.dataset?.selEdge;
    if (selEdge && sel?.t2 != null) { drag = { x: e.clientX, selEdge }; video.pause(); return; }
    // A press on a pin that doesn't move selects that comment; one that moves still draws a new range.
    drag = { x: e.clientX, t: timeAt(e.clientX, lane), pin: e.target.closest(".pin")?.dataset.id };
    video.pause();
    // Pressing the selected comment's block (or an edge of it) moves or trims it instead of drawing a new range.
    const picked = drag.pin && Number(drag.pin) === activeId && comments.find((c) => c.id === activeId);
    if (picked) {
      Object.assign(drag, { edit: picked, mode: e.target.dataset.edge || "move", t1: picked.t, t2: picked.t2 });
      lane.classList.add("editing-pin");
      return;
    }
    video.currentTime = drag.t;
  });
  lane.addEventListener("pointerup", (e) => {
    if (!drag) return;
    if (drag.selEdge) { drag = null; input.focus(); return; }
    if (drag.edit) {
      const c = drag.edit;
      lane.classList.remove("editing-pin");
      if (c.t != null) { delete c.shot_id; delete c.shot; Object.assign(c, place(c.t)); }
      drag = null;
      save(); drawPins(); drawList();
      return;
    }
    const still = Math.abs(e.clientX - drag.x) <= 4;
    if (still && drag.pin) { const id = Number(drag.pin); drag = null; focusComment(id, true); return; }
    if (still || (sel?.t2 != null && sel.t2 - sel.t < 0.15)) {
      // A plain click on the lane only moves the playhead. Use the "+" on the playhead to comment on that moment.
      drag = null; sel = null; activeId = null;
      drawSelection(); drawPins(); drawList(); updateComposer();
      return;
    }
    drag = null;
    activeId = null;
    drawSelection(); drawPins(); drawList(); updateComposer();
    input.focus();
  });

  // Clicking anywhere that isn't a comment (or its pin) lets go of the selected one.
  // Working on the timeline never takes the cursor out of the comment box: if you were typing, you still are.
  let typing = false;
  tracks.addEventListener("pointerdown", () => { typing = document.activeElement === input; }, true);
  // (Picking a comment on the lane is different: that selects the comment, so the keyboard goes to it.)
  tracks.addEventListener("pointerup", () => { if (typing) setTimeout(() => { if (activeId == null) input.focus({ preventScroll: true }); }); typing = false; }, true);
  // A drawn range lives while you work on the timeline or write about it; clicking anywhere else drops it.
  document.addEventListener("pointerdown", (e) => {
    if (sel && !e.target.closest(".tracks, .compose-box")) { sel = null; drawSelection(); updateComposer(); }
  }, { capture: true, signal });
  document.addEventListener("pointerdown", (e) => {
    if (activeId == null || e.target.closest(".comment, .pin, .tools, .track.scrub, .controls")) return;
    activeId = null;
    for (const el of list.querySelectorAll(".comment.active")) el.classList.remove("active");
    drawPins();
  }, { capture: true, signal });

  /* ---------- player */
  const playBtn = h("button", { class: "play", type: "button", "aria-label": "Play", title: "Play (Space)", onclick: () => toggle() }, icons.play());
  const time = h("span", { class: "timecode" }, "0:00.0");
  const toggle = () => (video.paused ? video.play().catch(() => {}) : video.pause());
  const bigPlay = h("div", { class: "big-play", "aria-hidden": "true" }, icons.play());
  video.addEventListener("play", () => { playBtn.replaceChildren(icons.pause()); playBtn.setAttribute("aria-label", "Pause"); player.classList.add("playing"); });
  // Pausing usually means "something's wrong here": put the cursor in the comment box, ready to type.
  video.addEventListener("pause", () => { if (!scrubbing && !document.querySelector(".editing")) setTimeout(() => input.focus({ preventScroll: true })); });
  video.addEventListener("pause", () => { playBtn.replaceChildren(icons.play()); playBtn.setAttribute("aria-label", "Play"); player.classList.remove("playing"); });
  video.addEventListener("timeupdate", () => {
    if (video.paused) return;
    const t = video.currentTime;
    if (tab === "claude") return;
    const hit = comments.find((c) => (c.t2 != null ? t >= c.t && t <= c.t2 : Math.abs(t - c.t) < 0.4));
    const id = hit?.id ?? null;
    if (id !== activeId) { activeId = id; drawPins(); drawList(); }
  });
  // While changed text is re-rendered: a quiet line and a bar over the player. The new preview swaps in when done.
  const updFill = h("i");
  const updMsg = h("span", {}, "Updating the text");
  const updating = h("div", { class: "text-updating", role: "status", hidden: true }, updMsg, h("div", { class: "progress-bar alive", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100", "aria-label": "Updating the text" }, updFill));
  // While the notes are applied the player's box holds the revision's progress card instead (same card as Build).
  const revPanel = progressPanel({ stills: true, build: true, video, current: true, chip: "Current cut" });
  const revBox = h("div", { class: "player rev-card", hidden: true }, h("div", { class: "rev-inner" }, h("h2", { class: "card-title" }, "Applying your notes"), revPanel.el));
  const player = h("div", { class: "player", onclick: () => toggle() }, video, bigPlay, updating);

  // Sound and full screen sit at the right of the play row, like any player.
  const muteBtn = h("button", { class: "icon-ctl", type: "button", title: "Mute (M)", "aria-label": "Mute" }, icons.sound());
  const syncMute = () => { muteBtn.replaceChildren(video.muted ? icons.muted() : icons.sound()); muteBtn.setAttribute("aria-label", video.muted ? "Unmute" : "Mute"); muteBtn.title = video.muted ? "Unmute (M)" : "Mute (M)"; };
  muteBtn.addEventListener("click", () => { video.muted = !video.muted; syncMute(); });
  // Volume: remembered between rounds, so every preview plays at the level you set.
  const volume = h("input", { class: "volume", type: "range", min: "0", max: "1", step: "0.05", value: localStorage.getItem("studio-volume") || "1", "aria-label": "Volume" });
  video.volume = Number(volume.value);
  volume.addEventListener("input", () => { video.volume = Number(volume.value); video.muted = video.volume === 0; syncMute(); try { localStorage.setItem("studio-volume", volume.value); } catch {} });
  const fullBtn = h("button", { class: "icon-ctl", type: "button", title: "Full screen (F)", "aria-label": "Full screen" }, icons.full());
  const goFull = () => (document.fullscreenElement ? document.exitFullscreen() : ((video.closest(".player, .cut-player") || player).requestFullscreen?.() ?? video.webkitEnterFullscreen?.()));
  fullBtn.addEventListener("click", goFull);
  // Shortcuts live behind one key icon: hover or click it to see them, so they're there without crowding the row.
  const keysPop = h("div", { class: "keys-pop", role: "tooltip" },
    ...[["Space", "Play or pause"], ["C", "Write a comment"], ["I  O", "Mark a range"], ["← →", "Move 1 second"], ["Shift ← →", "Move 1 frame"], ["M", "Mute"], ["F", "Full screen"], ["Delete", "Delete the selected comment"], ["⌘ Z", "Undo a comment change"]]
      .map(([k, v]) => h("div", {}, h("span", { class: "kbd" }, ...k.split("  ").map((x) => h("b", {}, x))), h("span", {}, v))));
  const keysBtn = h("button", { class: "icon-ctl keys", type: "button", "aria-label": "Keyboard shortcuts", "aria-expanded": "false" }, icons.keys(), keysPop);
  keysBtn.addEventListener("click", () => { const open = !keysBtn.classList.contains("open"); keysBtn.classList.toggle("open", open); keysBtn.setAttribute("aria-expanded", String(open)); });

  /* ---------- comments list */
  const list = h("div", { class: "comments" });
  const count = h("span", { class: "type-label" });
  const sideTitle = h("h2", { class: "side-title" }, "Comments");
  // History of earlier rounds sits behind one icon at the right of the header.
  const historyBtn = h("button", { class: "tool", type: "button", title: "Notes on earlier versions", "aria-label": "Notes on earlier versions", hidden: !history.length }, icons.history());
  // One button at the right toggles history: the clock opens it (and stays lit), an × in the same spot closes it.
  const setHistory = (on) => {
    showHistory = on;
    historyBtn.classList.toggle("on", on);
    historyBtn.replaceChildren(on ? icons.close() : icons.history());
    historyBtn.title = on ? "Close earlier versions" : "Notes on earlier versions";
    historyBtn.setAttribute("aria-label", historyBtn.title);
    historyBtn.setAttribute("aria-pressed", String(on));
    sideTitle.textContent = on ? "Previous versions" : "Comments";
    count.hidden = on;
    syncSide();
    drawList();
  };
  // The switch above the rail. With history open the title takes its place.
  const seg = opts.embedded ? segmented([["comments", "Comments"], ["text", "Text"], ["claude", "Claude review"]], tab, (id) => setTab(id), "Notes") : null;
  const composerEl = h("div", { class: "composer" });
  const applyBtn = h("button", { class: "btn primary", type: "button", disabled: true }, "Apply changes");
  const textFoot = h("div", { class: "composer text-apply", hidden: true }, applyBtn);
  // Text shows when the shots carry editable text; Claude review only when it left something open.
  function syncTabs() {
    if (!seg) return;
    const tabs = railTabs({ fields: text.fields, notes: review.notes, reviewing: review.reviewing, canEdit: !!opts.text });
    const noText = !tabs.includes("text"), noClaude = !tabs.includes("claude");
    seg.setHidden("text", noText);
    seg.setHidden("claude", noClaude);
    if ((tab === "text" && noText) || (tab === "claude" && noClaude)) return setTab("comments");
    syncSide();
  }
  function syncSide() {
    if (seg) {
      const single = seg.el.classList.contains("single");
      seg.el.hidden = showHistory || single;
      sideTitle.hidden = !(showHistory || single);
      count.hidden = showHistory || !single;
    }
    historyBtn.hidden = !history.length || tab !== "comments";
    composerEl.hidden = showHistory || tab !== "comments";
    textFoot.hidden = showHistory || tab !== "text";
    list.classList.toggle("review", tab === "claude" && !showHistory);
    list.classList.toggle("texts", tab === "text" && !showHistory);
  }
  function setTab(id) {
    tab = id;
    seg?.set(id);
    opts.onTab?.(id);
    sel = null; activeId = null; activeNote = null;
    syncSide(); drawSelection(); drawPins(); drawList(); updateComposer();
  }
  historyBtn.addEventListener("click", () => setHistory(!showHistory));
  function setHover(id) {
    if (hoverId === id) return;
    hoverId = id;
    for (const el of pins.children) el.classList.toggle("hover", el.dataset.id === String(id));
    for (const el of list.querySelectorAll(".comment")) el.classList.toggle("hover", el.id === `c${id}`);
  }
  async function attach(files, id = null) {
    const key = id ?? "new";
    const have = id == null ? draft.length : comments.find((c) => c.id === id)?.images?.length || 0;
    const { ok, problem } = pickImages(files, have + (uploads.get(key) || 0));
    if (problem) toast(problem);
    if (!ok.length) return;
    uploads.set(key, (uploads.get(key) || 0) + ok.length);
    syncUploads();
    for (const f of ok) {
      try {
        const image = await uploadImage(f);
        // Looked up again: the comment may have been deleted, sent or restored by Undo while this was on its way.
        const c = id == null ? null : comments.find((x) => x.id === id);
        if (id == null) { draft.push(image); drawDraft(); }
        else if (c) {
          list.querySelector(".text.editing")?.blur(); // keep what is being typed before the list redraws
          c.images = [...(c.images || []), image];
          save(); drawList();
        }
      } catch (e) { uploadFailed(e); }
      uploads.set(key, uploads.get(key) - 1);
      syncUploads();
    }
  }
  function removeImage(id, i) {
    const c = comments.find((x) => x.id === id);
    if (!c?.images) return;
    c.images = c.images.filter((_, n) => n !== i);
    if (!c.images.length) delete c.images;
    save(); drawList();
  }
  function drawList() {
    syncFoot();
    comments.sort((a, b) => b.id - a.id);
    count.textContent = comments.length ? String(comments.length) : "";
    seg?.setCount("comments", comments.length);
    seg?.setCount("claude", review.notes.length);
    if (showHistory) return drawHistory();
    if (tab === "claude") return drawReview();
    if (tab === "text") return drawText();
    const chipEl = (c, sent) => { if (!sent && rev.active) return h("span", { class: "note-chip is-queued" }, h("span", { class: "dot", "aria-hidden": "true" }), "Next round"); const x = commentChip(c, { bp: rev.active ? rev.bp : null, sent }); return x ? h("span", { class: `note-chip is-${x.state}`, title: x.title || null }, h("span", { class: "dot", "aria-hidden": "true" }), x.label) : null; };
    const qCard = (q) => {
      const done = q.status === "answered";
      const ta = h("textarea", { class: "textarea", rows: 1, placeholder: "Your answer", "aria-label": `Answer: ${q.text}` });
      ta.value = drafts.get(q.id) || "";
      ta.addEventListener("input", () => drafts.set(q.id, ta.value));
      ta.addEventListener("focus", () => (focusQ = q.id)); ta.addEventListener("blur", () => { if (focusQ === q.id) focusQ = null; });
      const reply = async (answer, option) => {
        const a = String(answer || "").trim();
        if (!a) return ta.focus();
        try {
          const r = await fetch("/api/question", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: q.id, answer: a, ...(option != null ? { option } : {}) }) });
          const j = await r.json().catch(() => ({}));
          if (!r.ok || !j.ok) throw new Error(j.error || "Couldn't send that.");
          Object.assign(q, { status: "answered", answer: a, ...(option != null ? { option } : {}) }); drafts.delete(q.id); drawList();
        } catch (e) { toast(String(e.message || e)); }
      };
      ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); reply(ta.value); } });
      return h("div", { class: `comment question${done ? " answered" : ""}`, "data-q": q.id }, h("div", { class: "body" },
        h("div", { class: "top" }, h("div", { class: "when" }, h("span", { class: "time" }, "Claude asks"))),
        h("div", { class: "text" }, q.text),
        done ? h("p", { class: "q-answer" }, q.answer)
          : h("div", { class: "q-reply" },
            (q.options || []).length ? h("div", { class: "q-options" }, ...q.options.map((o) => h("button", { class: "btn small", type: "button", onclick: () => reply(o, o) }, o))) : null,
            h("div", { class: "chat-input" }, ta, h("button", { class: "btn small primary", type: "button", onclick: () => reply(ta.value) }, "Reply")))));
    };
    const qAbout = (c) => questions.filter((q) => q.about?.comment_id != null && String(q.about.comment_id) === String(c.id));
    const known = new Set([...comments, ...(rev.sent || [])].map((c) => String(c.id)));
    const qTop = questions.filter((q) => q.about?.comment_id == null || !known.has(String(q.about.comment_id)));
    const sentCards = rev.active ? (rev.sent || []).map((c, i) => h("div", { class: "comment sent" }, h("div", { class: "body" },
      h("div", { class: "top" }, h("div", { class: "when" }, h("span", { class: "num" }, h("span", { class: "cap" }, String(c.n ?? i + 1))), h("span", { class: "time" }, span(c)),
        c.shot_id != null ? h("span", { class: "beat-tag", title: c.shot || "" }, `Shot ${c.shot_id}`) : null), chipEl(c, true)),
      h("div", { class: "text" }, c.text), imageChips(c.images)))) : [];
    list.replaceChildren(
      ...qTop.map(qCard),
      ...sentCards,
      ...(comments.length ? comments.map((c, i) => {
        // Editing happens in place: the same text becomes editable, so nothing moves.
        const text = h("div", { class: "text", spellcheck: "true" }, c.text);
        const startEdit = () => {
          markActive(c.id);
          text.contentEditable = "plaintext-only";
          text.classList.add("editing");
          text.focus();
          getSelection().selectAllChildren(text); getSelection().collapseToEnd();
        };
        const stopEdit = (keep) => {
          text.contentEditable = "false";
          text.classList.remove("editing");
          if (keep) { c.text = text.innerText.trim() || c.text; save(); }
          text.textContent = c.text;
        };
        text.addEventListener("dblclick", (e) => { e.stopPropagation(); startEdit(); });
        text.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); stopEdit(true); } if (e.key === "Escape") stopEdit(false); });
        text.addEventListener("blur", () => text.classList.contains("editing") && stopEdit(true));
        const add = opts.embedded ? imageControl((files) => attach(files, c.id), { label: false }) : null;
        const card = h("div", { class: `comment${c.id === enterId ? " enter" : ""}${c.id === activeId ? " active" : ""}${c.id === hoverId ? " hover" : ""}`, id: `c${c.id}` },
          h("div", { class: "body" },
          h("div", { class: "top" },
            h("div", { class: "when" }, h("span", { class: "num" }, h("span", { class: "cap" }, String(number(c)))), h("span", { class: "time" }, span(c)), c.shot_id != null ? h("span", { class: "beat-tag", title: c.shot || "" }, `Shot ${c.shot_id}${c.shot ? ` · ${c.shot.split(" “")[0]}` : ""}`) : c.beat ? h("span", { class: "beat-tag" }, `Beat ${c.beat}`) : null, chipEl(c, false)),
            h("div", { class: "tools" },
              add?.button, add?.input,
              h("button", { class: "tool", type: "button", title: "Edit", "aria-label": "Edit comment", onclick: (e) => { e.stopPropagation(); startEdit(); } }, icons.edit()),
              h("button", { class: "tool", type: "button", title: "Delete", "aria-label": "Delete comment", onclick: (e) => { e.stopPropagation(); deleteComment(c.id); } }, icons.trash()))),
          text,
          imageChips(c.images, (i) => removeImage(c.id, i))));
        if (opts.embedded) acceptImages(card, (files) => attach(files, c.id));
        card.addEventListener("click", (e) => { if (activeId !== c.id && !e.target.closest("button, .editing")) focusComment(c.id, false); });
        card.addEventListener("mouseenter", () => setHover(c.id));
        card.addEventListener("mouseleave", () => setHover(null));
        const qs = qAbout(c);
        return qs.length ? h("div", { class: "with-questions" }, card, ...qs.map(qCard)) : card;
      }) : rev.active && rev.sent.length ? [] : [h("div", { class: "empty-state" },
        h("div", { class: "empty-icon" }, icons.comment()),
        // On a new version with earlier rounds, say so, and point at where the old notes are.
        h("p", { class: "empty-title" }, history.length ? `No comments on ${versionOf(data.video)} yet` : "No comments yet"),
        history.length ? h("p", { class: "empty-line" }, h("span", { class: "inline-icon" }, icons.history()), `Your notes on ${versionOf(history[0].video)} are under the history icon.`) : null,
        h("p", { class: "empty-line" }, "Pause the video where something's off and type."),
        h("p", { class: "empty-line" }, "Or drag across the Comments lane to comment on a stretch."))]),
    );
  }
  /* ---------- Text: the video's words as a list. Type to change, Apply re-renders those scenes. */
  const keyOf = (f) => `${f.shot}:${f.field}`;
  // The typed text's real width in the brand font (opts.text.font(role) -> { family, weight }), on a canvas.
  let measureCtx = null;
  const measureFor = (f) => {
    if (!f.box || !f.size || !opts.text?.font) return null;
    const font = opts.text.font(f.role);
    if (!font?.family) return null;
    try { measureCtx ||= document.createElement("canvas").getContext("2d"); } catch { return null; }
    if (!measureCtx) return null;
    return (line, size) => { measureCtx.font = `${font.weight || 400} ${size}px "${font.family}", "Familjen Grotesk", sans-serif`; return measureCtx.measureText(line).width; };
  };
  const fitOf = (f, v) => textFit(v, f, measureFor(f));
  const valueOf = (f) => (pendingText.has(keyOf(f)) ? pendingText.get(keyOf(f)) : f.value);
  const clean = (v) => v.replace(/\r/g, "").split("\n").map((l) => l.replace(/[ \t]+/g, " ").trim()).join("\n").trim();
  const seekTo = (f) => { if (f.t == null) return; video.pause(); video.currentTime = Math.min(duration || Infinity, f.t + Math.max(0, ((f.end ?? f.t) - f.t) * 0.6)); };
  // The counter ("21 of 28"), the warning between the two limits, and what is blocked above the ceiling.
  function paintRow(row, f) {
    const v = valueOf(f);
    const n = [...v].length;
    const fit = fitOf(f, v);
    const changed = pendingText.has(keyOf(f));
    row.classList.toggle("changed", changed);
    row.classList.toggle("shrink", fit === "shrink");
    row.classList.toggle("over", fit === "over");
    row.querySelector(".text-count").textContent = f.max != null ? `${n} of ${f.max}` : String(n);
    const warn = row.querySelector(".text-warn");
    warn.textContent = fit === "shrink" ? "will shrink" : fit === "over" ? `too long, ${f.hard} at most` : "";
    warn.hidden = fit === "ok";
    row.querySelector(".text-refit").hidden = fit !== "over";
    const undo = row.querySelector(".text-undo");
    undo.hidden = !(changed || (f.edited && f.original != null));
    undo.title = changed ? "Discard this change" : "Back to the original";
    undo.setAttribute("aria-label", undo.title);
  }
  function syncTextFoot() {
    const over = text.fields.some((f) => pendingText.has(keyOf(f)) && fitOf(f, valueOf(f)) === "over");
    const busy = applying || text.job.running;
    applyBtn.disabled = busy || !pendingText.size || over;
    applyBtn.textContent = busy ? "Updating the text" : "Apply changes";
  }
  function drawText() {
    const groups = [];
    for (const f of text.fields) { const g = groups[groups.length - 1]; if (g && String(g[0].shot) === String(f.shot)) g.push(f); else groups.push([f]); }
    list.replaceChildren(...[
      textError ? h("p", { class: "text-error", role: "alert" }, textError) : null,
      ...groups.map((g) => h("section", { class: "text-shot", "aria-label": `Shot ${g[0].n}` },
        h("button", { class: "text-shot-head", type: "button", title: "Show this shot", onclick: () => seekTo(g[0]) },
          h("span", { class: "num" }, h("span", { class: "cap" }, String(g[0].n))), h("span", { class: "time" }, g[0].t == null ? "" : fmt(g[0].t))),
        ...g.map((f) => {
          const key = keyOf(f);
          const box = h("div", { class: "text-value", contenteditable: "plaintext-only", role: "textbox", spellcheck: "true", "aria-multiline": String(f.lines > 1), "aria-label": `Shot ${f.n} ${f.field}` }, valueOf(f));
          const undo = h("button", { class: "tool text-undo", type: "button", hidden: true }, icons.again());
          const refit = h("button", { class: "quiet text-refit", type: "button", hidden: true }, "Ask Claude to refit this shot");
          const row = h("div", { class: "text-row", "data-key": key },
            box,
            h("div", { class: "text-meta" }, h("span", { class: "text-count mono" }), h("span", { class: "text-warn", hidden: true }), refit, undo));
          box.addEventListener("focus", () => seekTo(f));
          box.addEventListener("keydown", (e) => { if (e.key === "Enter" && (f.lines <= 1 || !e.shiftKey)) { e.preventDefault(); box.blur(); } if (e.key === "Escape") box.blur(); });
          box.addEventListener("input", () => {
            const v = clean(box.innerText);
            if (v === f.value || !v) pendingText.delete(key); else pendingText.set(key, v);
            textError = "";
            list.querySelector(".text-error")?.remove();
            paintRow(row, f); syncTextFoot();
          });
          box.addEventListener("blur", () => { box.textContent = valueOf(f); });
          undo.addEventListener("click", () => {
            if (pendingText.has(key)) pendingText.delete(key); else if (f.original != null) pendingText.set(key, f.original);
            box.textContent = valueOf(f);
            paintRow(row, f); syncTextFoot();
          });
          // Too long to fit: hand it to Claude as an ordinary note on this shot, and leave the text as it is.
          refit.addEventListener("click", () => {
            const c = { id: Date.now(), t: f.t == null ? null : +f.t.toFixed(2), text: `Refit shot ${f.n} so this text fits: “${valueOf(f)}”`, ...(f.t == null ? {} : place(f.t)) };
            comments.push(c);
            save();
            pendingText.delete(key);
            activeId = c.id;
            setTab("comments");
          });
          paintRow(row, f);
          return row;
        }))),
    ].filter(Boolean));
    syncTextFoot();
  }
  applyBtn.addEventListener("click", async () => {
    const edits = text.fields.filter((f) => pendingText.has(keyOf(f))).map((f) => ({ shot: f.shot, field: f.field, value: pendingText.get(keyOf(f)) }));
    if (!edits.length || !opts.text) return;
    applying = true; textError = ""; textErrorAt = Date.now();
    syncTextFoot();
    let r;
    try { r = await opts.text.apply(edits); } catch (e) { r = { ok: false, error: String(e.message || e) }; }
    applying = false;
    if (!r?.ok) textError = r?.error || (r?.errors || []).map((x) => x.error).filter(Boolean).join(" ") || "The text couldn't be changed.";
    if (tab === "text") drawText(); else syncTextFoot();
  });
  // The bar over the player creeps while the scenes render, like the build's.
  const updCreep = creeper();
  function drawUpdating() {
    const j = text.job;
    updating.hidden = !j.running;
    if (!j.running) return;
    updMsg.textContent = j.msg || "Updating the text";
    const real = Math.max(2, Math.min(99, j.pct ?? 2));
    updFill.style.width = `${updCreep.next(real, Math.min(99, real + 30), 25, (Date.now() - j.at) / 1000, String(j.at)).toFixed(2)}%`;
  }
  const updTimer = setInterval(drawUpdating, 1000);
  signal?.addEventListener("abort", () => clearInterval(updTimer));
  let qKey = "";
  /** Claude's questions: the list from answers/questions.json. A new open one brings the Comments tab forward. */
  function setQuestions(list) {
    const k = JSON.stringify(list || []);
    if (k === qKey) return;
    const fresh = (list || []).some((q) => q.status === "open" && !questions.some((x) => x.id === q.id));
    qKey = k;
    questions = (list || []).map((q) => ({ ...q }));
    if (fresh && tab !== "comments") return setTab("comments");
    if (tab === "comments" && !showHistory) {
      drawList();
      if (focusQ) list_focus();
    }
  }
  const list_focus = () => { const ta = list.querySelector(`[data-q="${focusQ}"] textarea`); if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); } };
  /** The revision under way: { active, snap, events, bp, sent: [comments sent] }. */
  let revKey = "";
  function setRevision(r) {
    const k = JSON.stringify([r?.active, r?.bp?.steps, r?.bp?.scenes, r?.sent]);
    rev = { active: !!r?.active, bp: r?.bp || null, sent: r?.sent || [] };
    if (rev.active && !rev.sent.length) rev.sent = localSent;
    if (rev.active && r.snap) revPanel.update(r.snap, r.events || []);
    if (rev.active !== !revBox.hidden || (rev.active && !revBox.isConnected)) {
      if (rev.active) { video.pause(); player.replaceWith(revBox); revBox.hidden = false; }
      else { revBox.hidden = true; revBox.replaceWith(player); player.insertBefore(video, player.firstChild); }
    }
    if (k === revKey) return;
    revKey = k;
    syncFoot();
    if (tab === "comments" && !showHistory) drawList();
  }
  /** The text fields and the text job: { fields: textFields(snap), job: textJob(events) }. */
  let textKey = "";
  function setText(t) {
    const job = t?.job || { running: false, error: null, at: 0 };
    const fields = t?.fields || [];
    const k = JSON.stringify([fields, job.running, job.error, job.at]);
    text = { fields, job };
    drawUpdating();
    if (k === textKey) return;
    textKey = k;
    // An edit that is now what the shot says has been applied.
    for (const f of fields) if (pendingText.get(keyOf(f)) === f.value) pendingText.delete(keyOf(f));
    // A job that failed after the last Apply: say why, plainly. The words typed are still in their boxes.
    if (job.error && job.at >= textErrorAt) { textError = job.error; textErrorAt = job.at; }
    syncTabs();
    if (tab === "text" && !list.contains(document.activeElement)) drawText(); else syncTextFoot();
  }

  // Claude review: what Claude could not fix on this cut. A quiet row shows while a review runs.
  function drawReview() {
    const notes = review.notes;
    list.replaceChildren(...[
      review.reviewing ? h("div", { class: "review-running", role: "status" }, h("span", { class: "dot", "aria-hidden": "true" }), h("span", {}, "Claude is reviewing")) : null,
      ...notes.map((x, i) => {
        const fixed = x.status === "fixed";
        const card = h("div", { class: `comment review-note${fixed ? " fixed" : ""}${x.id === activeNote ? " active" : ""}`, "data-note": x.id },
          h("div", { class: "body" },
            h("div", { class: "top" },
              h("div", { class: "when" }, h("span", { class: "num" }, h("span", { class: "cap" }, String(i + 1))),
                h("span", { class: "time" }, x.t0 == null ? "Whole video" : x.t1 != null ? `${fmt(x.t0)} – ${fmt(x.t1)}` : fmt(x.t0)),
                x.shot != null && x.shot !== "" ? h("span", { class: "beat-tag" }, `Shot ${x.shot}`) : null),
              null),
            h("div", { class: "text" }, x.text)));
        card.addEventListener("click", () => focusNote(x.id, false));
        return card;
      }),
      !notes.length && !review.reviewing ? h("div", { class: "empty-state" }, h("p", { class: "empty-title" }, "No notes from Claude")) : null,
    ].filter(Boolean));
  }
  function focusNote(id, scroll) {
    const x = review.notes.find((n) => n.id === id);
    if (!x) return;
    activeNote = id;
    video.pause();
    if (x.t0 != null) video.currentTime = x.t0;
    drawPins();
    for (const el of list.querySelectorAll(".review-note")) el.classList.toggle("active", el.dataset.note === String(id));
    if (scroll) [...list.querySelectorAll(".review-note")].find((el) => el.dataset.note === String(id))?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }
  // History: every earlier round, newest first. A note that wasn't fixed can be added to this version again.
  function drawHistory() {
    list.replaceChildren(
      ...history.flatMap((r) => [
        h("p", { class: "type-label prev-head" }, `Your notes on ${versionOf(r.video)}`),
        ...r.comments.map((c) => h("div", { class: "comment prev" },
          h("div", { class: "body" },
            h("div", { class: "top" },
              h("div", { class: "when" }, h("span", { class: "time" }, span(c))),
              h("div", { class: "tools" }, h("button", { class: "tool wide", type: "button", title: "Not fixed? Add this note to this version", onclick: (e) => { e.stopPropagation(); reAdd(c); } }, icons.again(), "Add again"))),
            h("div", { class: "text" }, c.text), imageChips(c.images)))),
        r.general ? h("div", { class: "comment prev" }, h("div", { class: "body" }, h("div", { class: "when" }, h("span", { class: "time" }, "Whole video")), h("div", { class: "text" }, r.general))) : null,
      ]).filter(Boolean),
    );
  }
  // Move the selection to another comment without redrawing the list, so an edit that's starting isn't lost.
  function markActive(id) {
    if (activeId === id) return;
    activeId = id;
    const c = comments.find((x) => x.id === id);
    if (c && c.t != null) { video.pause(); video.currentTime = c.t; }
    for (const el of list.querySelectorAll(".comment:not(.prev)")) {
      el.classList.toggle("active", el.id === `c${id}`);
      const other = el.querySelector(".text.editing");
      if (other && el.id !== `c${id}`) other.blur();
    }
    for (const el of pins.children) el.classList.toggle("active", el.dataset.id === String(id));
  }
  // Delete from the bin icon or the Delete key; the toast offers an Undo (Cmd+Z works too).
  function deleteComment(id) {
    if (!comments.some((x) => x.id === id)) return;
    comments = comments.filter((x) => x.id !== id);
    if (activeId === id) activeId = null;
    save(); drawPins(); drawList();
    toastAction("Comment deleted", "Undo", () => restore(undoStack, redoStack));
  }
  function reAdd(c) {
    const copy = { id: Date.now(), t: c.t, ...(c.t2 != null ? { t2: c.t2 } : {}), text: c.text, ...(c.images ? { images: [...c.images] } : {}), ...place(c.t) };
    comments.push(copy); save(); activeId = copy.id; drawPins(); setHistory(false);
  }
  function focusComment(id, scroll) {
    const c = comments.find((x) => x.id === id);
    if (!c) return;
    activeId = id;
    sel = null;
    video.pause();
    if (c.t != null) video.currentTime = c.t;
    drawSelection(); drawPins(); drawList(); updateComposer();
    if (scroll) document.getElementById(`c${id}`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }

  /* ---------- composer */
  const where = h("span", { class: "at" });
  const input = h("textarea", { class: "bare", placeholder: "What should change here?", rows: 1, "aria-label": "Comment" });
  const addBtn = h("button", { class: "btn small primary", type: "button" }, "Comment");
  const draftBox = h("div", { class: "draft-images" });
  const addImage = opts.embedded ? imageControl((files) => attach(files)) : null;
  const composeBox = h("div", { class: "compose-box", onclick: (e) => e.target === composeBox && input.focus() }, where, input, draftBox, addImage?.button, addImage?.input, addBtn);
  if (opts.embedded) acceptImages(composeBox, (files) => attach(files));
  function drawDraft() {
    const chips = imageChips(draft, (i) => { draft.splice(i, 1); drawDraft(); });
    draftBox.replaceChildren(...(chips ? [chips] : []));
  }
  function syncUploads() {
    addBtn.disabled = !!uploads.get("new");
    syncFoot();
  }
  // The tag says what the next comment is about: the range you dragged, else wherever the playhead is.
  // The × turns it into a note on the whole video; moving the playhead brings the time back.
  let tagText = "";
  function updateComposer() {
    const text = sel ? (sel.t2 != null ? `${fmt(sel.t)} – ${fmt(sel.t2)}` : fmt(sel.t)) : wholeVideo ? "Whole video" : fmt(video.currentTime);
    input.placeholder = wholeVideo && !sel ? "A note on the whole video" : "What should change here?";
    if (text === tagText) return;
    tagText = text;
    where.classList.toggle("whole", wholeVideo && !sel);
    if (wholeVideo && !sel) return where.replaceChildren(text);
    const clear = h("button", { class: "at-clear", type: "button", title: "Make this a note on the whole video", "aria-label": "Make this a note on the whole video" }, "×");
    clear.addEventListener("click", (e) => { e.stopPropagation(); sel = null; wholeVideo = true; drawSelection(); updateComposer(); input.focus(); });
    where.replaceChildren(text, clear);
  }
  function add() {
    const text = input.value.trim();
    if (uploads.get("new") || (!text && !draft.length)) return input.focus();
    const at = sel || (wholeVideo ? null : { t: video.currentTime });
    const c = at
      ? { id: Date.now(), t: +at.t.toFixed(2), ...(at.t2 != null ? { t2: +at.t2.toFixed(2) } : {}), text, ...place(at.t) }
      : { id: Date.now(), t: null, text };
    if (draft.length) c.images = draft.splice(0);
    drawDraft();
    comments.push(c);
    enterId = c.id;
    save();
    input.value = "";
    sel = null;
    activeId = c.id;
    drawSelection(); drawPins(); drawList(); updateComposer();
    enterId = null;
  }
  addBtn.addEventListener("click", add);
  input.addEventListener("keydown", (e) => {
    // With nothing typed yet, Space still plays the video, so the auto-focus never gets in the way.
    if (e.key === " " && !input.value) { e.preventDefault(); input.blur(); toggle(); return; }
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); add(); } if (e.key === "Escape") { input.blur(); sel = null; drawSelection(); updateComposer(); } });
  input.addEventListener("focus", () => { video.pause(); updateComposer(); });


  /* ---------- keys */
  let rangeIn = null;
  document.addEventListener("keydown", (e) => {
    if (e.target.matches("textarea, input") || e.target.isContentEditable) return; // text fields keep their own undo
    if ((e.metaKey || e.ctrlKey) && (e.key === "z" || e.key === "Z")) {
      e.preventDefault();
      const done = e.shiftKey ? restore(redoStack, undoStack) : restore(undoStack, redoStack);
      return;
    }
    if ((e.metaKey || e.ctrlKey) && (e.key === "y" || e.key === "Y")) { e.preventDefault(); restore(redoStack, undoStack); return; }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (tab !== "comments" && /^[cCiIoO]$/.test(e.key)) setTab("comments");
    if ((e.key === "Delete" || e.key === "Backspace") && activeId != null) { e.preventDefault(); deleteComment(activeId); return; }
    if (e.key === " ") { e.preventDefault(); toggle(); }
    else if (e.key === "ArrowRight") { video.currentTime = Math.min(duration, video.currentTime + (e.shiftKey ? 1 / FPS : 1)); }
    else if (e.key === "ArrowLeft") { video.currentTime = Math.max(0, video.currentTime - (e.shiftKey ? 1 / FPS : 1)); }
    else if (e.key === "i" || e.key === "I") { rangeIn = video.currentTime; sel = { t: rangeIn }; drawSelection(); updateComposer(); }
    else if (e.key === "o" || e.key === "O") { if (rangeIn != null && video.currentTime > rangeIn) { sel = { t: rangeIn, t2: video.currentTime }; drawSelection(); updateComposer(); input.focus(); } }
    else if (e.key === "m" || e.key === "M") { video.muted = !video.muted; syncMute(); }
    else if (e.key === "f" || e.key === "F") { goFull(); }
    else if (e.key === "c" || e.key === "C") { e.preventDefault(); video.pause(); sel = { t: video.currentTime }; drawSelection(); updateComposer(); input.focus(); }
    else if (e.key === "Escape") { sel = null; rangeIn = null; activeId = null; drawSelection(); drawPins(); drawList(); updateComposer(); }
  }, { signal });

  /* ---------- send */
  const asText = () => [
    `Feedback on ${data.video}`,
    ...[...comments].sort((a, b) => a.id - b.id).map((c, i) => `${i + 1}. [${c.t == null ? "whole video" : c.t2 != null ? `${fmt(c.t)}-${fmt(c.t2)}` : fmt(c.t)}]${c.shot_id != null ? ` (shot ${c.shot_id})` : c.beat ? ` (beat ${c.beat})` : ""} ${c.text}${(c.images || []).map((x) => `\n   image: ${x.file}`).join("")}`),
  ].filter(Boolean).join("\n");
  const payload = () => ({ video: data.video, project: data.project, duration, comments: [...comments].sort((a, b) => a.id - b.id).map((c, i) => ({ ...c, n: i + 1 })), general: "" });
  const sendBtn = h("button", { class: "btn primary", type: "button" }, "Send feedback");
  const finalBtn = h("button", { class: "btn", type: "button" }, "Make the final video");
  // Studio page: "Send notes" is the main button when there are comments; with none, "Make the final video" is.
  syncFoot = () => {
    if (!opts.embedded) return;
    const has = comments.length > 0;
    sendBtn.textContent = "Send notes";
    sendBtn.className = `btn${has ? " primary" : " quiet-btn"}`;
    sendBtn.disabled = !has || rev.active || uploading();
    finalBtn.className = `btn${has ? " quiet-btn" : " primary"}`;
    finalBtn.disabled = rev.active || uploading();
  };
  const send = async (action) => {
    sendBtn.disabled = finalBtn.disabled = true;
    try {
      if (opts.onSend) {
        const body = payload();
        await opts.onSend(action, body);
        localStorage.removeItem(KEY);
        // The notes are out: they move from the box to the "sent" group, and wait there for the revision's states.
        if (action === "notes") { localSent = body.comments; comments = []; last = "[]"; activeId = null; drawPins(); drawList(); updateComposer(); }
      } else {
        await submit(payload());
        const text = asText();
        localStorage.removeItem(KEY);
        sentScreen("Sent to Claude", comments.length ? `${comments.length} comment${comments.length > 1 ? "s" : ""}. Claude works through them and brings back the next version.` : "Marked as approved.", text);
      }
    } catch (e) {
      sendBtn.disabled = finalBtn.disabled = false;
      syncFoot();
      // The page can't reach Claude: keep the comments and offer them as text.
      await navigator.clipboard?.writeText(asText()).catch(() => {});
      toast("Couldn't reach Claude. Copied as text: paste it in the chat");
    }
  };
  sendBtn.addEventListener("click", () => {
    if (!opts.embedded && !comments.length && !confirm("No comments yet. Send this as approved?")) return;
    send("notes");
  });
  finalBtn.addEventListener("click", () => send("final"));
  syncFoot();

  app.replaceChildren(
    h("div", { class: "fb" },
      opts.embedded ? h("div", {}) : bar(h("span", { class: "type-label" }, "Feedback"), h("span", { class: "name" }, data.name)),
      h("div", { class: "fb-main" },
        h("section", { class: "stage" }, player,
          transport = h("div", {},
            h("div", { class: "controls" }, playBtn, time, h("div", { class: "ctl-right" }, opts.quality === "preview" ? h("span", { class: "badge", title: "Fast render for checking. The final video is full quality." }, h("span", { class: "cap" }, "Preview quality")) : null, keysBtn, muteBtn, opts.embedded ? volume : null, fullBtn)),
            tracks)),
        h("aside", { class: "side" },
          h("div", { class: "side-head" }, h("div", { class: "row", style: { gap: ".5rem" } }, ...(seg ? [seg.el, sideTitle, count] : [sideTitle, count])), historyBtn),
          list,
          (composerEl.append(composeBox), composerEl), textFoot)),
      h("footer", { class: "fb-foot" }, h("p", { class: "hint grow" }, "Notes without a time are about the whole video."), ...(opts.embedded ? [opts.chatLink, finalBtn, sendBtn] : [sendBtn]))),
  );
  drawAll(); tick();
  /** Claude's review for the "Claude review" tab: { notes: [{ id, t0, t1, shot, text, status }], reviewing }. */
  let reviewKey = "";
  function setReview(r) {
    const k = JSON.stringify(r);
    if (k === reviewKey) return;
    reviewKey = k;
    // Only what is still open: Claude fixed the rest before this page opened, so it is not listed anywhere.
    review = { notes: openReviewNotes(r?.notes || []).map((n) => ({ ...n, id: String(n.id) })), reviewing: !!r?.reviewing };
    if (!review.notes.some((n) => n.id === activeNote)) activeNote = null;
    syncTabs();
    if (tab === "claude") drawPins();
    drawList();
  }
  syncTabs();
  /** Open a tab from outside (the page remembers it across a new preview). Ignored when that tab has nothing. */
  const openTab = (id) => { if (seg && id !== tab && ["comments", "text", "claude"].includes(id) && !seg.el.querySelector(`[data-id="${id}"]`)?.hidden) setTab(id); };
  return { video, setReview, setText, setRevision, setQuestions, openTab, refresh() { drawAll(); tick(); }, dataVideo: data.video, destroy() { video.pause(); clearInterval(updTimer); revPanel.destroy(); } };
}

if (document.body.dataset.mode === "feedback") {
  try { await mountFeedback($("#app"), await getData()); } catch (e) { fail(e); }
}
