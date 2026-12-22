// Images the user attaches: to a comment (Feedback) or to a storyboard shot (Build). The limits are shared with
// serve.mjs, which checks them again; the rest is the page's control, thumbnails, paste and drop.
import { h, toast, openLightbox, assetUrl, icons } from "./common.js";

export const IMAGE_EXT = /\.(png|jpe?g|webp|gif|svg)$/i;
export const IMAGE_MAX = 15 * 1024 * 1024;
export const IMAGE_COUNT = 4;
const BY_TYPE = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif", "image/svg+xml": "svg" };

/** Which of the chosen files can be attached when `have` are already there: { ok: [files], problem: "" }. */
export function pickImages(files, have = 0) {
  const ok = [];
  let problem = "";
  for (const f of [...(files || [])]) {
    if (!IMAGE_EXT.test(f.name || "") && !BY_TYPE[f.type]) problem = "Images only: png, jpg, webp, gif or svg";
    else if (f.size > IMAGE_MAX) problem = "Images up to 15 MB";
    else if (have + ok.length >= IMAGE_COUNT) problem = `Up to ${IMAGE_COUNT} images`;
    else ok.push(f);
  }
  return { ok, problem };
}

/** Upload one image; { file: "uploads/<name>" (inside the project's public/), name: the original name }. */
export async function uploadImage(f) {
  const name = IMAGE_EXT.test(f.name || "") ? f.name : `image.${BY_TYPE[f.type] || "png"}`;
  const r = await fetch(`/api/upload?kind=image&name=${encodeURIComponent(name)}`, { method: "POST", body: f });
  if (!r.ok) throw new Error((await r.text()) || "The image couldn't be uploaded.");
  return { file: (await r.json()).file.replace(/^public\//, ""), name: f.name || name };
}

/** The one script request a storyboard row posts for its images and the user's words: { id, ts, text, body }. */
export function imageRequest(shot, images, words = "", now = Date.now()) {
  const id = `s${now.toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  const ts = new Date(now).toISOString();
  const text = String(words).trim() || `Shot ${shot}: the user attached images for this shot`;
  return { id, ts, text, body: { decision: "note", general: text, id, ts, shot, images } };
}

/** The image requests made on one shot, from any mix of request lists (joined by id): [{ id, images, status, note }]. */
export function shotImages(shot, ...lists) {
  const byId = new Map();
  for (const list of lists) for (const r of Array.isArray(list) ? list : []) {
    if (!r?.id) continue;
    const was = byId.get(r.id) || {};
    byId.set(r.id, { ...was, ...Object.fromEntries(Object.entries(r).filter(([, v]) => v != null)) });
  }
  return [...byId.values()].filter((r) => String(r.shot) === String(shot) && r.images?.length)
    .map((r) => ({ id: r.id, images: r.images, status: r.status || "sent", note: r.note || "" }));
}

// The pages' own keys (Space plays, Delete removes a comment) must not take over these buttons.
const keepKeys = (e) => { if ([" ", "Enter", "Delete", "Backspace"].includes(e.key)) e.stopPropagation(); };

/** The "Add image" button with its hidden file input. `label` false: an icon alone (the label is its name). */
export function imageControl(onFiles, { cls = "tool", label = true, icon = icons.image } = {}) {
  const input = h("input", { type: "file", accept: ".png,.jpg,.jpeg,.webp,.gif,.svg", multiple: true, hidden: true });
  const button = h("button", { class: `${cls} img-add`, type: "button", title: label ? null : "Add image", "aria-label": "Add image", onclick: (e) => { e.stopPropagation(); input.click(); }, onkeydown: keepKeys },
    icon(), label ? "Add image" : null);
  input.addEventListener("click", (e) => e.stopPropagation());
  input.addEventListener("change", () => { const files = [...input.files]; input.value = ""; onFiles(files); });
  return { button, input };
}

/** Thumbnails; a click opens one large. With onRemove(i), each has a × button. */
export function imageChips(images, onRemove) {
  if (!images?.length) return null;
  return h("div", { class: "img-chips" }, ...images.map((im, i) => {
    const src = im.src || assetUrl(`public/${im.file}`);
    const name = im.name || im.file;
    return h("span", { class: "img-chip" },
      h("button", { class: "img-view", type: "button", title: name, "aria-label": `Show ${name} larger`, onkeydown: keepKeys, onclick: (e) => { e.stopPropagation(); openLightbox(src, name); } }, h("img", { src, alt: "" })),
      onRemove ? h("button", { class: "img-x", type: "button", "aria-label": `Remove ${name}`, onkeydown: keepKeys, onclick: (e) => { e.stopPropagation(); onRemove(i); } }, "×") : null);
  }));
}

/** Drop image files onto `el`, or paste them while the cursor is inside it. Text pastes are left alone. */
export function acceptImages(el, onFiles) {
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
  el.addEventListener("dragover", (e) => { if (!hasFiles(e)) return; e.preventDefault(); el.classList.add("dropping"); });
  el.addEventListener("dragleave", (e) => { if (!el.contains(e.relatedTarget)) el.classList.remove("dropping"); });
  el.addEventListener("drop", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault(); e.stopPropagation();
    el.classList.remove("dropping");
    onFiles([...e.dataTransfer.files]);
  });
  el.addEventListener("paste", (e) => {
    const files = [...(e.clipboardData?.files || [])].filter((f) => String(f.type).startsWith("image/"));
    // Office apps put a picture of the selection beside the text: that paste is text.
    if (!files.length || e.clipboardData.getData("text/plain")?.trim()) return;
    e.preventDefault();
    onFiles(files);
  });
}

export const uploadFailed = (e) => toast(String(e.message || e));

const WORDS = "What should Claude do with it";

/**
 * A storyboard row's own composer. Images wait here, removable, and nothing is uploaded until Send; then one request
 * carries them all with the user's words. `draft` ({ items: [], text: "" }) is kept by the page, so it outlives a
 * redraw of the rows. send(request from imageRequest) posts it.
 */
export function shotComposer(shot, draft, send) {
  const chips = h("div", { class: "sb-draft" });
  const words = h("input", { class: "input", placeholder: WORDS, "aria-label": WORDS, value: draft.text });
  const go = h("button", { class: "btn small primary", type: "button" }, "Send");
  const line = h("div", { class: "sb-send" }, words, go);
  const add = (files) => {
    if (draft.sending) return;
    const { ok, problem } = pickImages(files, draft.items.length);
    if (problem) toast(problem);
    for (const file of ok) draft.items.push({ file, name: file.name || "image", src: URL.createObjectURL(file) });
    draft.redraw();
  };
  const control = imageControl(add, { cls: "add", icon: icons.plus });
  const draw = () => {
    const list = imageChips(draft.items, draft.sending ? null : (i) => { URL.revokeObjectURL(draft.items.splice(i, 1)[0].src); draft.redraw(); });
    chips.replaceChildren(...(list ? [list] : []));
    line.hidden = !draft.items.length;
    go.disabled = !draft.items.length || !!draft.sending;
    words.disabled = control.button.disabled = !!draft.sending;
    words.value = draft.text;
  };
  const submit = async () => {
    if (draft.sending || !draft.items.length) return;
    draft.sending = true;
    draft.redraw();
    try {
      for (const item of draft.items) item.image ||= await uploadImage(item.file);
      await send(imageRequest(shot, draft.items.map((i) => i.image), draft.text));
      for (const item of draft.items) URL.revokeObjectURL(item.src);
      draft.items = [];
      draft.text = "";
    } catch (e) { uploadFailed(e); }
    draft.sending = false;
    draft.redraw();
  };
  words.addEventListener("input", () => (draft.text = words.value));
  words.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); submit(); } });
  go.addEventListener("click", submit);
  draft.redraw = draw;
  draw();
  return { el: h("div", { class: "sb-add" }, chips, line, control.button, control.input), add };
}
