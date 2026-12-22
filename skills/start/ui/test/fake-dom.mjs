// Just enough of the DOM to run a page's form code in node: elements, attributes, children, bubbling events.
class Node {
  constructor(tag, text = null) { this.tag = tag; this.nodeType = 1; this.text = text; this.children = []; this.parentElement = null; this.listeners = {}; this.attrs = {}; this.dataset = {}; this.style = {}; this.className = ""; this.value = ""; this.hidden = false; this.disabled = false; }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === "value") this.value = String(v); if (k === "hidden") this.hidden = true; if (k.startsWith("data-")) this.dataset[k.slice(5)] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  adopt(kids) { for (const k of kids) { k.remove(); k.parentElement = this; } return kids; }
  append(...kids) { this.children.push(...this.adopt(kids)); }
  replaceChildren(...kids) { for (const c of this.children) c.parentElement = null; this.children = this.adopt(kids); }
  remove() { const p = this.parentElement; if (p) p.children = p.children.filter((c) => c !== this); this.parentElement = null; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  async dispatch(type, init = {}) {
    let stopped = false;
    const e = { type, target: this, preventDefault() {}, stopPropagation() { stopped = true; }, ...init };
    const path = []; for (let n = this; n; n = n.parentElement) path.push(n);
    const out = [];
    for (const n of path) { for (const fn of n.listeners[type] || []) out.push(fn(e)); if (stopped) break; }
    await Promise.all(out);
  }
  dispatchEvent(e) { this.dispatch(e.type); return true; }
  click() { return this.dispatch("click"); }
  focus() {}
  setSelectionRange() {}
  *walk() { for (const c of this.children) { yield c; yield* c.walk(); } }
  matches(sel) { return sel.split(",").some((s) => { s = s.trim(); return s.startsWith(".") ? this.className.split(" ").includes(s.slice(1)) : this.tag === s; }); }
  querySelectorAll(sel) { return [...this.walk()].filter((n) => n.matches(sel)); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  get textContent() { return this.text ?? this.children.map((c) => c.textContent).join(""); }
  get isShown() { for (let n = this; n; n = n.parentElement) if (n.hidden) return false; return true; }
}

export function installDom() {
  globalThis.document = { createElement: (t) => new Node(t), createElementNS: (_, t) => new Node(t), createTextNode: (t) => new Node("#text", t) };
}
