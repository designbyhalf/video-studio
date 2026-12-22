// Shared bits for the studio pages.
export const $ = (sel, el = document) => el.querySelector(sel);
export const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];

export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else if (k.startsWith("on")) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === "html") el.innerHTML = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
}

export async function getData() {
  const r = await fetch("/data");
  if (!r.ok) throw new Error(await r.text());
  return r.json();
}

export async function submit(body) {
  const r = await fetch("/api/submit", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(await r.text());
  return r.json();
}

export const fileUrl = (p) => `/file?p=${encodeURIComponent(p)}`;

export function fmt(t, precise = true) {
  if (t == null || Number.isNaN(t)) return "0:00";
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return precise ? `${m}:${s.toFixed(1).padStart(4, "0")}` : `${m}:${String(Math.floor(s)).padStart(2, "0")}`;
}

/** The portfolio's switch: a circle, one half filled. It turns over, and the other theme opens out from it. */
export function themeToggle() {
  const isLight = () => document.documentElement.dataset.theme === "paper";
  const icon = svg('<circle cx="10" cy="10" r="8.25" stroke="currentColor" stroke-width="1.5"/><path d="M10 1.75a8.25 8.25 0 0 0 0 16.5z" fill="currentColor"/>');
  icon.setAttribute("viewBox", "0 0 20 20");
  const b = h("button", { class: "theme", type: "button" }, icon);
  const sync = () => { b.setAttribute("aria-label", `Switch to ${isLight() ? "dark" : "light"} mode`); b.classList.toggle("light", isLight()); };
  sync();
  b.addEventListener("click", () => {
    const next = isLight() ? "night" : "paper";
    const apply = () => { document.documentElement.dataset.theme = next; try { localStorage.setItem("studio-theme", next); } catch {} sync(); };
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduce || !document.startViewTransition) return apply();
    const r = b.getBoundingClientRect();
    document.documentElement.style.setProperty("--wipe-x", `${r.left + r.width / 2}px`);
    document.documentElement.style.setProperty("--wipe-y", `${r.top + r.height / 2}px`);
    document.startViewTransition(apply);
  });
  return b;
}

export function bar(left, ...right) {
  return h("header", { class: "bar" }, h("div", { class: "left" }, left, ...right), themeToggle());
}

/*
 * Toasts: a small card at the bottom right that rises into place, with a × to dismiss it and an optional
 * action (such as Undo). Hovering it holds it open. A new toast replaces the one showing.
 */
let toastEl = null;
let toastTimer = null;
function showToast(msg, action, ms) {
  if (toastEl) toastEl.remove();
  const close = h("button", { class: "toast-close", type: "button", "aria-label": "Dismiss" }, svg('<path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>'));
  const el = h("div", { class: "toast", role: "status", "aria-live": "polite" },
    h("span", { class: "toast-msg" }, msg),
    action ? h("button", { class: "toast-action", type: "button" }, action.label) : null,
    close);
  const dismiss = () => {
    clearTimeout(toastTimer);
    el.classList.remove("on");
    el.classList.add("off");
    setTimeout(() => el.remove(), 220);
    if (toastEl === el) toastEl = null;
  };
  close.addEventListener("click", dismiss);
  if (action) el.querySelector(".toast-action").addEventListener("click", () => { dismiss(); action.fn(); });
  const arm = () => { clearTimeout(toastTimer); toastTimer = setTimeout(dismiss, ms); };
  el.addEventListener("mouseenter", () => clearTimeout(toastTimer));
  el.addEventListener("mouseleave", arm);
  document.body.append(el);
  toastEl = el;
  requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add("on")));
  arm();
}
export function toast(msg) { showToast(msg, null, 2400); }

/** A toast with one action, such as "Comment deleted · Undo". Stays longer so there's time to press it. */
export function toastAction(msg, label, fn, ms = 6000) { showToast(msg, { label, fn }, ms); }

export function sentScreen(title, line, copyText) {
  const app = $("#app");
  app.replaceChildren(
    h("main", { class: "done" },
      h("div", { class: "stack" },
        h("div", { class: "tick", "aria-hidden": "true" }, "✓"),
        h("h1", { class: "type-display" }, title),
        h("p", { class: "type-lead" }, line),
        copyText ? h("button", { class: "btn", onclick: async () => { await navigator.clipboard.writeText(copyText); toast("Copied"); } }, "Copy as text") : null,
      ),
    ),
  );
}

export function fail(e) {
  $("#app").replaceChildren(h("main", { class: "error" }, h("p", { class: "type-lead" }, String(e.message || e))));
}

/** A labelled field. `opt` marks it optional; `hint` is one short line under the label. */
export function field(label, kids, { opt = false, hint } = {}) {
  return h("div", { class: "field" },
    h("label", { class: "field-label" }, label, opt ? h("span", { class: "opt" }, "Optional") : null),
    hint ? h("p", { class: "hint" }, hint) : null,
    ...[].concat(kids));
}

const svg = (d) => {
  const el = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  el.setAttribute("viewBox", "0 0 16 16"); el.setAttribute("fill", "none"); el.setAttribute("aria-hidden", "true");
  el.innerHTML = d;
  return el;
};
export const icons = {
  image: () => svg('<rect x="2" y="3" width="12" height="10" rx="1.5" stroke="currentColor" stroke-width="1.2"/><circle cx="5.7" cy="6.4" r="1.1" fill="currentColor"/><path d="M3 12l3.5-3.5 2 2L11 8l3 3" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>'),
  comment: () => svg('<path d="M2.5 3.5h11v7.5H7l-3 2.5V11H2.5z" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>'),
  close: () => svg('<path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>'),
  history: () => svg('<path d="M2.5 8a5.5 5.5 0 1 0 1.6-3.9M2.5 2.8v2.6h2.6" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/><path d="M8 5v3.2l2 1.3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>'),
  back: () => svg('<path d="M10 3.5L5.5 8l4.5 4.5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>'),
  film: () => svg('<rect x="2" y="3" width="12" height="10" rx="1.5" stroke="currentColor" stroke-width="1.2"/><path d="M5 3v10M11 3v10M2 6.3h3M2 9.7h3M11 6.3h3M11 9.7h3" stroke="currentColor" stroke-width="1.2"/>'),
  sound: () => svg('<path d="M2.5 6h2.2L8 3.2v9.6L4.7 10H2.5z" fill="currentColor"/><path d="M10.5 5.5a3.5 3.5 0 0 1 0 5M12.3 3.7a6 6 0 0 1 0 8.6" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>'),
  muted: () => svg('<path d="M2.5 6h2.2L8 3.2v9.6L4.7 10H2.5z" fill="currentColor"/><path d="M10.5 6l3.5 4M14 6l-3.5 4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>'),
  full: () => svg('<path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>'),
  keys: () => svg('<rect x="1.5" y="4" width="13" height="8.5" rx="1.5" stroke="currentColor" stroke-width="1.2"/><path d="M4 7h1M7.5 7h1M11 7h1M5 10h6" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>'),
  edit: () => svg('<path d="M10.5 3.5l2 2L6 12H4v-2z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/>'),
  trash: () => svg('<path d="M3.5 4.5h9M6.5 4.5V3h3v1.5M5 4.5l.5 8h5l.5-8" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" stroke-linecap="round"/>'),
  again: () => svg('<path d="M3 8a5 5 0 1 0 1.5-3.5M3 2.5v2.5h2.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>'),
  minus: () => svg('<path d="M3 8h10" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>'),
  plus: () => svg('<path d="M8 3v10M3 8h10" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>'),
  play: () => svg('<path d="M4.5 2.8v10.4a.6.6 0 0 0 .9.5l8.2-5.2a.6.6 0 0 0 0-1L5.4 2.3a.6.6 0 0 0-.9.5z" fill="currentColor"/>'),
  pause: () => svg('<rect x="3.5" y="2.5" width="3" height="11" rx=".8" fill="currentColor"/><rect x="9.5" y="2.5" width="3" height="11" rx=".8" fill="currentColor"/>'),
};

/** "+ Add a note": a quiet text button that swaps itself for a text box when pressed. */
export function addNote(label, box) {
  box.hidden = true;
  const btn = h("button", { class: "add", type: "button" }, icons.plus(), label);
  btn.addEventListener("click", () => { btn.hidden = true; box.hidden = false; box.focus(); });
  return h("div", { class: "add-note" }, btn, box);
}

/** Chips where one choice is "Custom", which opens a small text box for any other value. */
export function chipsCustom(options, { multi = false, value, placeholder = "", customLabel = "Custom" } = {}) {
  const input = h("input", { class: "input chip-input", placeholder, hidden: true });
  const base = chips([...options, ["__custom", customLabel]], { multi, value });
  base.addEventListener("click", () => {
    const on = multi ? base.get().includes("__custom") : base.get() === "__custom";
    const was = input.hidden;
    input.hidden = !on;
    if (on && was) input.focus();
  });
  const wrap = h("div", { class: "chips" }, base, input);
  wrap.style.alignItems = "center";
  // set("25") picks a matching chip, or "Custom" with the value in its box.
  wrap.set = (v) => {
    if (multi) {
      const list = [].concat(v), ok = list.filter((x) => options.some(([o]) => o === x)), extra = list.filter((x) => !ok.includes(x));
      base.set(extra.length ? [...ok, "__custom"] : ok);
      input.hidden = !extra.length;
      input.value = extra[0] || "";
      return;
    }
    const known = options.some(([o]) => o === v);
    base.set(known ? v : "__custom");
    input.hidden = known;
    if (!known) input.value = v;
  };
  wrap.get = () => {
    const v = base.get();
    const custom = input.value.trim();
    if (multi) return v.filter((x) => x !== "__custom").concat(v.includes("__custom") && custom ? [custom] : []);
    return v === "__custom" ? custom : v;
  };
  return wrap;
}

export function chips(options, { multi = false, value = multi ? [] : "" } = {}) {
  let state = multi ? [...value] : value;
  const wrap = h("div", { class: "chips", role: "group" });
  const render = () => {
    wrap.replaceChildren(...options.map(([v, label]) => {
      const on = multi ? state.includes(v) : state === v;
      return h("button", {
        class: "chip", type: "button", "aria-pressed": String(on),
        onclick: () => { state = multi ? (on ? state.filter((x) => x !== v) : [...state, v]) : on ? "" : v; render(); },
      }, label);
    }));
  };
  render();
  wrap.get = () => state;
  wrap.set = (v) => { state = multi ? [...v] : v; render(); };
  return wrap;
}

/* ------------------------------------------------------------ studio page (v2) helpers */

/** A brand file: resolved by the server against the project, its public/ folder and the brand folders. */
export const assetUrl = (p) => (!p ? "" : /^(https?:|data:)/.test(p) ? p : `/asset?p=${encodeURIComponent(p)}`);

/** Load a brand's fonts once: its own files, its css link, or Google Fonts by family name as a last try. */
const loadedFonts = new Set();
export function loadBrandFonts(brand, urlFor = assetUrl) {
  for (const f of brand?.fonts || []) {
    if (!f?.family || loadedFonts.has(f.family)) continue;
    loadedFonts.add(f.family);
    if (f.css) document.head.append(h("link", { rel: "stylesheet", href: f.css }));
    else if (f.file) {
      const st = h("style");
      st.textContent = `@font-face{font-family:"${f.family}";src:url("${urlFor(f.file)}");font-weight:${(f.weights || [400]).length > 1 ? (f.weights || []).slice(0, 2).join(" ") : (f.weights || [400])[0]};font-display:swap;}`;
      document.head.append(st);
    } else {
      document.head.append(h("link", { rel: "stylesheet", href: `https://fonts.googleapis.com/css2?family=${encodeURIComponent(f.family).replace(/%20/g, "+")}:wght@300;400;500;600;700&display=swap` }));
    }
  }
}

/** One lightbox for the page: a native dialog, so Esc and focus are handled by the browser. */
let lightboxEl = null;
export function openLightbox(src, alt = "") {
  if (!lightboxEl) {
    const img = h("img", { alt: "" });
    const close = h("button", { class: "lightbox-close", type: "button", "aria-label": "Close" }, icons.close());
    lightboxEl = h("dialog", { class: "lightbox", "aria-label": "Image" }, img, close);
    close.addEventListener("click", () => lightboxEl.close());
    // The page's keys (Space, Delete) stay out while an image is open; Esc is the dialog's own.
    lightboxEl.addEventListener("keydown", (e) => e.stopPropagation());
    lightboxEl.addEventListener("click", (e) => { if (e.target === lightboxEl) lightboxEl.close(); });
    document.body.append(lightboxEl);
  }
  const img = lightboxEl.querySelector("img");
  img.src = src; img.alt = alt;
  lightboxEl.showModal();
}

/** An image as a thumbnail (never taller than 240 px) that opens larger on click. */
export function thumbImage(src, alt = "", cls = "") {
  return h("button", { class: `thumb-img ${cls}`, type: "button", "aria-label": `Show ${alt || "image"} larger`, onclick: () => openLightbox(src, alt) },
    h("img", { src, alt, loading: "lazy" }));
}

/** A grey placeholder that shimmers while something is on its way. */
export const skeleton = (cls = "", label = "Loading") => h("div", { class: `skeleton ${cls}`, role: "status", "aria-label": label });

/** A quiet text link (the secondary action on a page). */
export const quiet = (label, onclick, attrs = {}) => h("button", { class: "quiet", type: "button", onclick, ...attrs }, label);

/**
 * Named steps that tick off, with one bar above them: stepsBar().update([{ label, status: pending|active|done }], percent).
 * Text inside the circles and pills sits in a .cap span, which is trimmed to cap height so it is truly centred.
 */
export function stepsBar(label = "Progress") {
  const fill = h("i");
  const bar = h("div", { class: "progress-bar", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100", "aria-label": label }, fill);
  const list = h("ol", { class: "bsteps" });
  const el = h("div", { class: "steps-bar" }, bar, list);
  let key = "";
  return {
    el, bar,
    update(steps, percent, { stopped = false } = {}) {
      const pct = Math.max(0, Math.min(100, percent));
      fill.style.width = `${pct.toFixed(2)}%`;
      bar.setAttribute("aria-valuenow", String(Math.round(pct)));
      el.classList.toggle("stopped", stopped);
      // While it runs the fill glides from one value to the next and a soft sheen travels along it.
      bar.classList.toggle("alive", !stopped);
      const k = JSON.stringify(steps.map((s) => [s.label, s.status]));
      if (k === key) return;
      key = k;
      list.replaceChildren(...steps.map((s, i) => h("li", { class: `bstep is-${s.status}`, "aria-current": s.status === "active" ? "step" : null },
        h("span", { class: "bstep-n", "aria-hidden": "true" }, h("span", { class: "cap" }, s.status === "done" ? "✓" : String(i + 1))),
        h("span", { class: "bstep-label" }, h("span", { class: "cap" }, s.label)),
        h("span", { class: "visually-hidden" }, s.status === "done" ? ", done" : s.status === "active" ? ", in progress" : ", not started"))));
    },
  };
}

/** A two-way switch (tabs): segmented([[id, label]], value, onChange). setCount(id, n) puts a small count beside a label. */
export function segmented(options, value, onChange, label = "View") {
  const counts = {};
  const btns = options.map(([id, text]) => {
    const count = h("span", { class: "count", hidden: true }, h("span", { class: "cap" }, ""));
    counts[id] = count;
    const b = h("button", { type: "button", role: "tab", class: "seg-btn", "data-id": id }, h("span", { class: "cap" }, text), count);
    b.addEventListener("click", () => { if (value !== id) { set(id); onChange(id); } });
    return b;
  });
  const el = h("div", { class: "seg", role: "tablist", "aria-label": label }, ...btns);
  const set = (id) => { value = id; for (const b of btns) { const on = b.dataset.id === id; b.setAttribute("aria-selected", String(on)); b.tabIndex = on ? 0 : -1; } };
  el.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    const open = options.filter(([id]) => !btns.find((b) => b.dataset.id === id).hidden);
    if (open.length < 2) return;
    const i = Math.max(0, open.findIndex(([id]) => id === value));
    const next = open[(i + (e.key === "ArrowRight" ? 1 : open.length - 1)) % open.length][0];
    set(next); onChange(next); btns.find((b) => b.dataset.id === next)?.focus();
  });
  set(value);
  // A tab that has nothing to show is hidden; with one tab left there is nothing to switch, so the switch goes too.
  const setHidden = (id, off) => {
    const b = btns.find((x) => x.dataset.id === id);
    if (b) b.hidden = !!off;
    el.classList.toggle("single", btns.filter((x) => !x.hidden).length < 2);
  };
  return { el, set, setHidden, get: () => value, setCount(id, n) { const c = counts[id]; if (!c) return; c.hidden = !n; c.firstChild.textContent = n ? String(n) : ""; } };
}

// The small loader's bars take the project's brand colours, skipping any too close to the page background.
// Grey (the stylesheet's default) until a brand exists.
export function loaderInks(brand) {
  const lum = (hex) => { const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(String(hex || "").trim()); if (!m) return null; let x = m[1]; if (x.length === 3) x = [...x].map((c) => c + c).join(""); const n = parseInt(x, 16); const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(n >> 16) + 0.7152 * f((n >> 8) & 255) + 0.0722 * f(n & 255); };
  const bg = typeof document !== "undefined" ? getComputedStyle(document.body).backgroundColor.match(/\d+/g) : null;
  const bgL = bg ? lum("#" + bg.slice(0, 3).map((v) => (+v).toString(16).padStart(2, "0")).join("")) : 0.02;
  return (brand?.colors || []).map((c) => c.hex).filter((hex) => { const l = lum(hex); return l != null && (Math.max(l, bgL) + 0.05) / (Math.min(l, bgL) + 0.05) >= 1.8; });
}
export function paintLoader(loader, brand) {
  const inks = loaderInks(brand);
  const key = inks.join();
  if (loader.dataset.inks === key) return;
  loader.dataset.inks = key;
  [...loader.children].forEach((bar, i) => { bar.style.background = inks.length ? inks[i % inks.length] : ""; });
}
