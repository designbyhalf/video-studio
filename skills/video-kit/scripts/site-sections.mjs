#!/usr/bin/env node
// site-sections.mjs <url> [--project P] [--brand-dir DIR] : the WHOLE home page, section by section, saved so the film
// can show what the site really says and looks like (the problem, the process, the case studies, the testimonials...),
// not only its few animated objects. One scripted pass in a headless browser over the DevTools protocol.
// Per section, under <base>/sections/<id>/ (<base> = <brand-dir>/refs, or <project>/site):
//   shot.png       the section as the page shows it, after its reveal animations have run (at most 1800 px tall)
//   text.md        its visible words in reading order, headings as # / ##
//   element.html + computed.css + styles.css   the same source extraction site-source.mjs does
//   assets/        its images, background images and video posters
//   notes.md       what it is, its size, ground, counts, fonts
// and <base>/sections/index.json (the list), merged into brand.json -> sections.
// Nothing is photographed until the page is ready: loaded, no loader/splash covering the window, two small screenshots
// 400 ms apart alike (8 s at most). A loader that was seen and then left is film material too: s0-loader/{shot.png,
// shot-2.png, shot-3.png} (start, middle, end) first in the index, kind "loader". A shot that is one flat colour is
// retried twice, then kept with "blank": true.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { parseArgs, readJson, writeJson, cli, timingFact } from './lib/json.mjs';
import { isMain } from './lib/paths.mjs';
import { withLock } from './lib/events.mjs';
import { findChrome, openBrowser, extractInPage, matchedCss, download, rewriteUrls } from './site-source.mjs';

const HELP = `usage: site-sections.mjs <url> [--project P] [--brand-dir DIR] [--max 12] [--budget 90] [--chrome path]
                         [--scheme light|dark] [--force] [--append]
  captures the page section by section: sections/<id>/{shot.png, text.md, element.html, computed.css, styles.css,
  assets/, notes.md} and an index of { id, n, kind, heading, words, text_file, shot, source_dir, ground, size, images,
  cards, motion, clip, page }. kind: hero|problem|solution|process|features|proof|testimonials|logos|pricing|faq|cta|footer|other.
  A loader or splash screen is waited out; when there was one it is saved first as s0-loader (kind loader, 3 stills).
  A shot that stays one flat colour after two retries is marked "blank": true.
  With --brand-dir the folders go to DIR/refs/sections (+ index.json, merged into DIR/brand.json "sections");
  with --project also P/site-sections.json (absolute paths) and P/brand.json. With only --project: P/site/sections/.
  Adopts an earlier capture of the same page (P/site/sections or DIR/refs/sections) without opening a browser;
  --force captures again. --append captures a second page (e.g. /work, /pricing) into the same index: the sections
  already there stay, the new ones are numbered after them, get the page's path as "page" and the page slug in their id
  (s9-work-case-studies); the first section of an appended page is never the hero.
  Budget: --budget seconds in all (default 90); what is done is kept. Prints "ok site-sections: N sections (kinds) -> dir"
  or "ok site-sections: skipped (why)".`;
const VIEW = { width: 1440, height: 900 };
export const KINDS = ['hero', 'problem', 'solution', 'process', 'features', 'proof', 'testimonials', 'logos', 'pricing', 'faq', 'cta', 'footer', 'other', 'loader'];

// ---------------------------------------------------------------- pure helpers (tested)

const slugOf = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32).replace(/-+$/, '');
const NOISE_ID = /^(section|sec|block|framer|radix|react|__|:r|\d)|[0-9a-f]{6,}|^[a-z]{1,2}\d/i;
/** The folder name of a section: s<n>-<slug>, the slug from the id attribute, else the heading, else the kind.
 *  Appended pages put their page slug first: s9-work-case-studies. */
export function sectionId(n, { idAttr, heading, kind, pageSlug } = {}) {
  const fromId = idAttr && !NOISE_ID.test(idAttr) ? slugOf(idAttr) : '';
  let slug = fromId || slugOf(heading) || slugOf(kind) || 'section';
  if (pageSlug) slug = `${pageSlug}-${slug}`;
  return `s${n}-${slug}`;
}
/** The slug of a page path: "/work/" -> "work", "/" -> "". */
export const pageSlug = (p) => slugOf(String(p ?? '/').replace(/^\/+|\/+$/g, '').replace(/\//g, '-'));
/** Numbering for an appended page: the next number after the sections already in the index. */
export const nextNumber = (existing = []) => existing.reduce((m, e) => Math.max(m, Number(e.n) || 0), 0) + 1;

const RE = {
  faq: /\bfaqs?\b|frequently asked|common questions|questions\b/i,
  pricing: /\bpricing\b|\bplans?\b|per month|\/mo\b|per seat|free trial/i,
  testimonials: /testimonial|what (our |the )?(clients?|customers?|people|users|founders|teams?) (are )?(say|saying|think)|loved by|customer stor|in their words|\breviews?\b/i,
  logos: /trusted by|used by|our (clients|partners|customers)|as seen|featured in|backed by|works with/i,
  process: /how (it|we) works?|our process|the process|\bsteps?\b|our approach|how we (work|help|do)|getting started in|from .* to /i,
  problem: /\bproblem|struggl|tired of|pain\b|painful|without|the cost of|why .*(fail|break|stall)|broken|frustrat|stuck|too (slow|many|much)|\bchallenge|the old way|sound familiar|drowning|wasting/i,
  solution: /\bsolution|introducing|meet |what we do|the answer|here'?s how|that'?s why|we (built|make|help)|one place|all in one|\bplatform\b/i,
  proof: /results|case stud|outcomes|impact|portfolio|selected work|our work|\bproof\b|by the numbers|stories/i,
  features: /features|capabilities|what you get|benefits|everything you need|built for|what'?s included|services|what we offer/i,
  cta: /get started|stop (planning|waiting)|start building|book a|contact|ready to|let'?s (talk|work|build)|start (now|free|today|your)|join (us|the)|schedule|request a|talk to/i,
};
/**
 * A guess at what a section is. `counts`: { images, cards, logos (small images), quotes, steps, prices, buttons, last }.
 * `allowHero: false` for the pages appended after the home page (their first section is not a hero).
 */
export function kindFor({ n, heading = '', text = '', tag = '', counts = {}, allowHero = true } = {}) {
  const c = counts, words = String(text).split(/\s+/).filter(Boolean).length, h = String(heading), head = `${h}\n${String(text).slice(0, 400)}`;
  if (String(tag).toLowerCase() === 'footer') return 'footer';
  if (n === 1 && allowHero) return 'hero';
  if ((c.quotes ?? 0) >= 1 && ((c.quotes ?? 0) >= 2 || RE.testimonials.test(head))) return 'testimonials';
  if (RE.testimonials.test(h)) return 'testimonials';
  if ((c.prices ?? 0) >= 2 || RE.pricing.test(h)) return 'pricing';
  if (RE.faq.test(h)) return 'faq';
  if ((c.logos ?? 0) >= 4 && words < 80) return 'logos';
  if (RE.logos.test(h) && (c.logos ?? 0) >= 2) return 'logos';
  if ((c.steps ?? 0) >= 3 || RE.process.test(h)) return 'process';
  if (RE.problem.test(h)) return 'problem';
  if (RE.solution.test(h)) return 'solution';
  if (RE.proof.test(h)) return 'proof';
  if (RE.features.test(h) || (c.cards ?? 0) >= 3) return 'features';
  if (RE.cta.test(h) || (c.last && words < 60 && (c.buttons ?? 0) >= 1)) return 'cta';
  if (RE.problem.test(head)) return 'problem';
  if (RE.testimonials.test(head)) return 'testimonials';
  if (RE.process.test(head) && (c.cards ?? 0) >= 2) return 'process';
  return 'other';
}

/** Words in a text.md (headings count, the # marks do not). */
export const wordCount = (md) => String(md).replace(/^[#\-\s]+/gm, '').split(/\s+/).filter(Boolean).length;

/** One short paragraph for notes.md. */
export function notesFor(e, { fonts = [], skipped = [], truncated = false, url = '' } = {}) {
  return [
    `# ${e.id}: ${e.kind}${e.heading ? `, "${e.heading}"` : ''}`,
    `A ${e.kind} section of ${url || 'the page'}${e.page && e.page !== '/' ? ` (${e.page})` : ''}, ${e.size[0]} x ${e.size[1]} px at a ${VIEW.width} px window, on ${e.ground ?? 'an unknown ground'}. ${e.words} words, ${e.images.length} saved image${e.images.length === 1 ? '' : 's'}, ${e.cards} repeated card${e.cards === 1 ? '' : 's'}${e.motion.length ? `, the site motion ${e.motion.map((m) => `\`${m}\``).join(', ')}` : ''}.${fonts.length ? ` Fonts: ${fonts.join(', ')}.` : ''}`,
    e.pinned ? `The section pins one scene while the page scrolls: shot.png is that scene${e.shots?.length > 1 ? ` (${e.shots.slice(1).map((x) => '`' + x + '`').join(', ')} are later moments of the scroll)` : ''}, not the whole scroll track.` : '',
    e.blank ? 'Blank: shot.png is one flat colour even after two retries; do not use it as a picture of this section.' : '',
    e.unsettled ? 'Unsettled: the numbers or words on this section were still changing when it was photographed, so shot.png may not match text.md exactly.' : '',
    'Files: `shot.png` (the section as shown), `text.md`, `element.html` (nodes tagged `data-cs`), `computed.css`, `styles.css`, `assets/`.',
    truncated ? 'element.html is long: computed.css covers only its first 400 nodes.' : '',
    ...skipped.map((s) => `Skipped: ${s}.`), '',
  ].filter((x) => x !== '').join('\n\n') + '\n';
}

/** True when the last `need` readings (strings) are all the same: the section has stopped changing. */
export const isSettled = (readings, need = 3) => readings.length >= need && readings.slice(-need).every((r) => r === readings[readings.length - 1]);

/** Lines of several text.md readings joined, each line once, in the order first seen (text that fades in at some scroll positions). */
export const unionText = (texts) => { const seen = new Set(), out = []; for (const t of texts) for (const l of String(t ?? '').split('\n')) if (l.trim() && !seen.has(l)) { seen.add(l); out.push(l); } return out.join('\n'); };

/** The pixels of a PNG as Chrome writes it (8-bit RGB or RGBA, not interlaced): { width, height, channels, data }. */
export function pngPixels(buf) {
  let width = 0, height = 0, channels = 0;
  const idat = [];
  for (let p = 8; p + 8 <= buf.length;) {
    const len = buf.readUInt32BE(p), type = buf.toString('latin1', p + 4, p + 8), d = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') {
      width = d.readUInt32BE(0); height = d.readUInt32BE(4); channels = d[9] === 2 ? 3 : d[9] === 6 ? 4 : 0;
      if (d[8] !== 8 || !channels || d[12]) throw new Error('pngPixels: only 8-bit RGB or RGBA, not interlaced');
    } else if (type === 'IDAT') idat.push(d);
    else if (type === 'IEND') break;
    p += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat)), row = width * channels, data = Buffer.alloc(row * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (row + 1)], from = y * (row + 1) + 1, to = y * row;
    for (let x = 0; x < row; x++) {
      const a = x >= channels ? data[to + x - channels] : 0, b = y ? data[to - row + x] : 0, c = y && x >= channels ? data[to - row + x - channels] : 0;
      let v = raw[from + x];
      if (filter === 1) v += a; else if (filter === 2) v += b; else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) { const q = a + b - c, pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      data[to + x] = v & 255;
    }
  }
  return { width, height, channels, data };
}
/** Byte offsets of at most about `n` pixels on an even grid. */
function gridOf({ width, height, channels }, n = 60000) {
  const step = Math.max(1, Math.floor(Math.sqrt((width * height) / n))), out = [];
  for (let y = step >> 1; y < height; y += step) for (let x = step >> 1; x < width; x += step) out.push((y * width + x) * channels);
  return out;
}
/** True when a picture is nearly one flat colour (grain within `tol` per channel counts as flat): a failed shot. */
export function isFlat(img, { share = 0.998, tol = 20 } = {}) {
  const at = gridOf(img), d = img.data, bins = new Map();
  if (!at.length) return true;
  for (const i of at) { const k = ((d[i] >> 4) << 8) | ((d[i + 1] >> 4) << 4) | (d[i + 2] >> 4); const b = bins.get(k); if (b) b.push(i); else bins.set(k, [i]); }
  const top = [...bins.values()].reduce((a, b) => (b.length > a.length ? b : a));
  const mean = [0, 1, 2].map((c) => top.reduce((s, i) => s + d[i + c], 0) / top.length);
  return at.filter((i) => mean.every((m, c) => Math.abs(d[i + c] - m) <= tol)).length / at.length >= share;
}
/** True when two pictures of the same size are the same or nearly so (at most `share` of the pixels moved). */
export function framesAlike(a, b, { share = 0.01, tol = 24 } = {}) {
  if (!a || !b || a.width !== b.width || a.height !== b.height || a.channels !== b.channels) return false;
  const at = gridOf(a);
  return at.filter((i) => [0, 1, 2].some((c) => Math.abs(a.data[i + c] - b.data[i + c]) > tol)).length <= at.length * share;
}
/** Start, middle and end of a list (fewer when it is shorter). */
export const threeOf = (list) => (list.length ? [...new Set([0, (list.length - 1) >> 1, list.length - 1])].map((i) => list[i]) : []);
/** A loader's words once: split-text effects hold the same line two or three times over. */
export const onceOnly = (t) => String(t ?? '').replace(/^(.{3,}?)(?: \1)+$/, '$1');

/** Order shot indexes of settled stills [{ f, legible }] (legible = words fully readable, not clipped or faded): the first is the
 *  one with most readable words (within 10% of the best, nearest `target`; when every still reads the same, the latest one, the scene
 *  has finished revealing), the rest follow by scroll position. */
export function orderStills(items, target = 0.4) {
  const top = Math.max(0, ...items.map((i) => i.legible ?? 0));
  const best = items.map((it, i) => ({ ...it, i })).filter((it) => (it.legible ?? 0) >= top * 0.9);
  const allTied = best.length === items.length && best.every((x) => x.legible === best[0].legible);
  const rep = allTied ? best.reduce((a, b) => (b.f > a.f ? b : a)) : best.reduce((a, b) => (Math.abs(b.f - target) < Math.abs(a.f - target) ? b : a));
  return [rep.i, ...items.map((_, i) => i).filter((i) => i !== rep.i).sort((a, b) => items[a].f - items[b].f)];
}
/** Scroll fractions (0..1 of a pin's scroll range) probed to find where the pinned scene is in view. */
export const PIN_PROBES = [0.005, 0.04, 0.08, 0.14, 0.25, 0.32, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9];
/** Of probed positions [{ f, cover }] (cover = share of the viewport the section's own scene fills), the stills to shoot:
 *  the first is the representative one (good cover, nearest `target`), then up to max-1 more at least `gap` apart. [] if none is good. */
export function pickStills(probes, { min = 0.7, target = 0.4, max = 3, gap = 0.15 } = {}) {
  const good = probes.filter((p) => p.cover >= min);
  if (!good.length) return [];
  const rep = good.reduce((a, b) => (Math.abs(b.f - target) < Math.abs(a.f - target) ? b : a));
  const out = [rep];
  while (out.length < max) {
    const next = good.filter((p) => !out.includes(p) && out.every((o) => Math.abs(o.f - p.f) >= gap)).sort((a, b) => Math.min(...out.map((o) => Math.abs(b.f - o.f))) - Math.min(...out.map((o) => Math.abs(a.f - o.f))))[0];
    if (!next) break;
    out.push(next);
  }
  return [out[0], ...out.slice(1).sort((a, b) => a.f - b.f)].map((p) => p.f);
}

/** Index paths (relative to the folder holding sections/) made absolute against `base`. */
export const absolutize = (list, base) => list.map((e) => ({ ...e, text_file: e.text_file && path.join(base, e.text_file), shot: e.shot && path.join(base, e.shot), ...(e.shots ? { shots: e.shots.map((x) => path.join(base, x)) } : {}), source_dir: e.source_dir && path.join(base, e.source_dir), images: (e.images ?? []).map((i) => path.join(base, i)) }));
/** The same list with a prefix on every path ("refs/": relative to the brand folder, as brand.json keeps them). */
export const prefixed = (list, prefix) => list.map((e) => ({ ...e, text_file: e.text_file && prefix + e.text_file, shot: e.shot && prefix + e.shot, ...(e.shots ? { shots: e.shots.map((x) => prefix + x) } : {}), source_dir: e.source_dir && prefix + e.source_dir, images: (e.images ?? []).map((i) => prefix + i) }));
/** A sections file's list, whether it is a bare array or { sections }. */
export const listOf = (j) => (Array.isArray(j) ? j : Array.isArray(j?.sections) ? j.sections : []);
const samePage = (a, b) => { try { const x = new URL(a), y = new URL(b); return x.host === y.host && x.pathname.replace(/\/$/, '') === y.pathname.replace(/\/$/, ''); } catch { return true; } };

/** Put `sections` into a brand.json (under the same lock site-source uses). */
export function mergeSections(file, list) {
  if (!fs.existsSync(file)) return false;
  withLock(file, () => { const b = readJson(file, {}); b.sections = list; writeJson(file, b); });
  return true;
}

// ---------------------------------------------------------------- in the page

/** Is a loader, splash or preloader over the window? A fixed or absolute element with z-index 10 or more that covers
 *  90% of it, takes the clicks and is not the page itself. The one found is remembered and followed: `blocking` while it
 *  still takes clicks, `present` while it is still to be seen (an exit animation). Also used by site-record.mjs. */
export function loaderInPage() {
  const shown = (e) => {
    let o = 1;
    for (let p = e; p && p.nodeType === 1; p = p.parentElement) { const c = getComputedStyle(p); if (c.display === 'none') return false; o *= +c.opacity; }
    if (getComputedStyle(e).visibility === 'hidden' || o <= 0.05) return false;
    const r = e.getBoundingClientRect();
    return (Math.min(r.right, innerWidth) - Math.max(r.left, 0)) >= innerWidth * 0.9 && (Math.min(r.bottom, innerHeight) - Math.max(r.top, 0)) >= innerHeight * 0.9;
  };
  let el = window.__vsLoader;
  if (!el || !el.isConnected || !shown(el)) {
    el = null;
    for (const e of document.querySelectorAll('body *')) {
      const c = getComputedStyle(e);
      if ((c.position !== 'fixed' && c.position !== 'absolute') || !(+c.zIndex >= 10) || c.pointerEvents === 'none') continue;
      if (e.querySelector('main, h1 ~ section, footer') || !shown(e)) continue;
      el = window.__vsLoader = e;
      break;
    }
  }
  if (!el) return { blocking: false, present: false, text: '', ground: null };
  const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?/;
  let ground = null;
  for (const e of [el, ...el.querySelectorAll('*')]) { const g = m.exec(getComputedStyle(e).backgroundColor); if (g && (g[4] === undefined || +g[4] > 0.5) && shown(e)) { ground = '#' + [g[1], g[2], g[3]].map((x) => (+x).toString(16).padStart(2, '0')).join(''); break; } }
  return { blocking: getComputedStyle(el).pointerEvents !== 'none', present: true, text: String(el.innerText || '').replace(/\s+/g, ' ').trim(), ground };
}

// Finds the sections in page order, tags each data-vs-cand="<i>", and describes them.
function discoverInPage(motionSel, maxN) {
  const W = innerWidth, round = (x) => Math.round(x);
  const hidden = /^(SCRIPT|STYLE|LINK|NOSCRIPT|TEMPLATE|META)$/;
  const geo = (el) => { const r = el.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height }; };
  const live = (el) => { if (hidden.test(el.tagName)) return false; const cs = getComputedStyle(el); return cs.display !== 'none' && cs.visibility !== 'hidden' && cs.position !== 'fixed'; };
  const kids = (el) => [...el.children].filter(live);
  const navLike = (el) => el.tagName === 'NAV' || (el.tagName === 'HEADER' && geo(el).h < 300) || el.tagName === 'ASIDE';
  const root = document.querySelector('main, [role="main"]') || document.body;
  let level = kids(root);
  for (let g = 0; g < 4; g++) {
    const real = level.filter((c) => !navLike(c) && c.tagName !== 'FOOTER' && geo(c).h >= 40);
    if (real.length === 1 && real[0].tagName !== 'SECTION' && kids(real[0]).length >= 2) {
      const i = level.indexOf(real[0]);
      level = [...level.slice(0, i), ...kids(real[0]), ...level.slice(i + 1)];
    } else break;
  }
  // a plain div that groups two or more sections
  level = level.flatMap((c) => (c.tagName !== 'SECTION' && kids(c).filter((k) => k.tagName === 'SECTION').length >= 2 ? kids(c) : [c]));
  const pool = [...level];
  if (root !== document.body) for (const c of kids(document.body)) if (!c.contains(root) && !root.contains(c) && (c.tagName === 'FOOTER' || c.tagName === 'SECTION' || (c.tagName === 'HEADER' && geo(c).h >= 300))) pool.push(c);
  for (const f of document.querySelectorAll('footer')) if (live(f) && !pool.some((p) => p.contains(f) || f.contains(p)) && !f.closest('section, article')) pool.push(f);
  let list = [...new Set(pool)].filter((el) => !navLike(el)).map((el) => ({ el, g: geo(el) })).filter(({ el, g }) => g.w >= W * 0.5 && g.h >= 1);
  list.sort((a, b) => a.g.y - b.g.y);
  list = list.filter(({ el }, i) => !list.some((o, j) => j !== i && o.el !== el && o.el.contains(el)));
  // slivers (dividers, spacers) are dropped; the rest must be tall enough
  // (a short <section> with its own heading, a contact block, is a real section)
  list = list.filter(({ el, g }) => g.h >= (el.tagName === 'FOOTER' ? 80 : el.tagName === 'SECTION' && el.querySelector('h1, h2, h3') ? 120 : 200));
  if (list.length > maxN) { const foot = list[list.length - 1].el.tagName === 'FOOTER'; list = foot ? [...list.slice(0, maxN - 1), list[list.length - 1]] : list.slice(0, maxN); }
  const motionIds = (el) => motionSel.filter(([, sel]) => { try { return el.matches(sel) || !!el.querySelector(sel); } catch { return false; } }).map(([id]) => id);
  const hex = (s) => { const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?/.exec(s); return m && (m[4] === undefined || +m[4] > 0.5) ? '#' + [m[1], m[2], m[3]].map((x) => (+x).toString(16).padStart(2, '0')).join('') : null; };
  const ground = (el) => { for (let p = el; p; p = p.parentElement) { const h = hex(getComputedStyle(p).backgroundColor); if (h) return h; } return '#ffffff'; };
  const clean = (t) => String(t ?? '').replace(/\s+/g, ' ').trim();
  const INL = new Set(['a', 'span', 'strong', 'em', 'b', 'i', 'br', 'small', 'mark', 'code', 'sup', 'sub', 'u', 'abbr', 'time', 'cite', 's', 'wbr', 'label']);
  const pathOf = (el) => { const bits = []; for (let p = el; p && p !== document.body; p = p.parentElement) bits.unshift(`${p.localName}:nth-child(${[...p.parentElement.children].indexOf(p) + 1})`); return 'body > ' + bits.join(' > '); };
  // the words of one section as the page shows them right now (read again later, once the section has settled)
  const read = (el) => {
    const lines = [], seen = new Set();
    const emit = (t, li) => { if (!t || !/\p{L}|\d/u.test(t)) return; const l = li ? `- ${t}` : t; if (seen.has(l)) return; seen.add(l); lines.push(l); };
    const walk = (e) => {
      if (!live(e) && e !== el) return;
      if (/^(script|style|noscript|svg|template|iframe|canvas|video)$/i.test(e.localName)) return;
      const h = /^h([1-6])$/.exec(e.localName);
      if (h) { const t = clean(e.innerText); if (t && !seen.has(`#${t}`)) { seen.add(`#${t}`); lines.push(`${h[1] === '1' ? '#' : '##'} ${t}`); } return; }
      const ch = [...e.children];
      if (ch.length && !ch.every((k) => INL.has(k.localName)) || !ch.length && !e.childNodes.length) { for (const n of e.childNodes) { if (n.nodeType === 3) emit(clean(n.textContent)); else if (n.nodeType === 1) walk(n); } return; }
      emit(clean(e.innerText ?? e.textContent), e.localName === 'li');
    };
    walk(el);
    const headEl = el.querySelector('h1, h2, h3');
    const heading = clean(headEl?.innerText) || clean(lines.find((l) => !l.startsWith('#') && l.length < 90)?.replace(/^- /, '')) || '';
    // finite animations still running inside the section (a count-up, a reveal): a change here means "not settled yet"
    let anim = 0;
    try { for (const a of el.getAnimations({ subtree: true })) { const t = a.effect?.getComputedTiming?.(); if (a.playState === 'running' && t && Number.isFinite(t.endTime)) anim++; } } catch {}
    return { lines, text: lines.join('\n'), heading, anim };
  };
  window.__vsRead = (i) => { const r = read(list[i].el); return { text: r.text, heading: r.heading, anim: r.anim }; };
  return list.map(({ el, g }, i) => {
    el.dataset.vsCand = String(i);
    const { lines, text, heading } = read(el);
    // counts
    const vis = (e, w, h) => { const r = e.getBoundingClientRect(); return r.width >= w && r.height >= h && live(e); };
    const imgs = [...el.querySelectorAll('img, picture img')].filter((e) => vis(e, 24, 12));
    const svgs = [...el.querySelectorAll('svg')].filter((e) => !e.closest('button, a') || true).filter((e) => vis(e, 24, 12));
    let bg = 0;
    for (const e of el.querySelectorAll('*')) { if (/url\(/.test(getComputedStyle(e).backgroundImage) && vis(e, 60, 60)) bg++; }
    const posters = [...el.querySelectorAll('video')].filter((e) => e.poster).length;
    const logos = [...imgs, ...svgs].filter((e) => { const r = e.getBoundingClientRect(); return r.width <= 220 && r.height <= 80 && r.width >= 24; }).length;
    const quotes = el.querySelectorAll('blockquote, [class*="testimonial" i], [class*="quote" i]').length || lines.filter((l) => /^["“”‘].{30,}["”’]$/.test(l)).length;
    const steps = [...el.querySelectorAll('*')].filter((e) => !e.children.length && /^(0?[1-9]\.?|step\s*0?[1-9]\b.*)$/i.test(clean(e.textContent))).length;
    const prices = (text.match(/[$€£₹]\s?\d/g) || []).length;
    const buttons = el.querySelectorAll('button, a[class*="btn" i], a[class*="button" i]').length;
    let cards = 0;
    for (const p of [el, ...el.querySelectorAll('*')]) {
      const by = new Map();
      for (const c of p.children) { const r = c.getBoundingClientRect(); if (r.width < 120 || r.height < 70 || !live(c) || !clean(c.innerText) && !c.querySelector('img, svg')) continue; const k = c.localName + '|' + (typeof c.className === 'string' ? c.className : ''); by.set(k, (by.get(k) ?? 0) + 1); }
      for (const n of by.values()) if (n >= 2) cards = Math.max(cards, n);
    }
    let pin = 0;
    if (g.h > innerHeight * 1.4) for (const e of el.querySelectorAll('*')) { if (getComputedStyle(e).position !== 'sticky') continue; const r = e.getBoundingClientRect(); if (r.width >= W * 0.8 && r.height >= innerHeight * 0.6) { pin = Math.round(Math.min(r.height, innerHeight)); break; } }
    const fonts = new Set();
    for (const e of [el.querySelector('h1, h2, h3'), el.querySelector('p, li')]) if (e) { const cs = getComputedStyle(e); fonts.add(`${cs.fontFamily.split(',')[0].replace(/["']/g, '').trim()} ${cs.fontWeight}`); }
    return { idx: i, tag: el.localName, idAttr: el.id || '', rect: [g.x, g.y, g.w, g.h], text, heading, ground: ground(el), motion: motionIds(el), selector: pathOf(el), pin, fonts: [...fonts],
      counts: { images: imgs.length + svgs.length + bg + posters, cards, logos, quotes, steps, prices, buttons } };
  });
}

// ---------------------------------------------------------------- capture

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Wait until the page is ready to be photographed: loaded, nothing loading over it, two small screenshots 400 ms apart
 *  alike; `cap` ms after it loaded at most. With `film`, a full screenshot of the window is kept while a loader shows.
 *  -> { loader: null | { frames: [png], words: [..], ground } } (only a loader that left again counts). */
async function waitReady(b, sid, ev, { deadline, cap = 8000, film = false }) {
  const grab = async (scale) => Buffer.from((await b.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, ...VIEW, scale } }, sid)).data, 'base64');
  const t0 = Date.now(), frames = [], words = [];
  let loadedAt = null, prev = null, seen = false, gone = false, ground = null, unblockedAt = null;
  for (;;) {
    const tick = Date.now();
    const at = await ev(`location.href === 'about:blank' ? null : { state: document.readyState, loader: (${loaderInPage})() }`).catch(() => null);
    const l = at?.loader;
    if (at?.state === 'complete') loadedAt ??= tick;
    if (l?.blocking) { seen = true; gone = false; unblockedAt = null; ground ??= l.ground; } else if (l) unblockedAt ??= tick;
    if (seen && l && !l.present) gone = true;
    try {
      if (l?.present && seen) {
        const said = onceOnly(l.text);
        if (said && !words.includes(said)) words.push(said);
        if (film && frames.length < 30) frames.push(await grab(0.5)); // 0.5 of a 2x screen: 1440 x 900
      }
      if (loadedAt && l && !l.blocking) {
        const cur = pngPixels(await grab(0.25));
        // an exit animation: wait for the element to leave, but not for ever (a see-through layer may stay)
        if (framesAlike(prev, cur) && (!l.present || tick - unblockedAt > 2000)) { if (seen) gone = true; break; }
        prev = cur;
      } else prev = null;
    } catch {}
    if (Date.now() - (loadedAt ?? t0) > cap || Date.now() - t0 > cap + 8000 || Date.now() > deadline - 20000) break;
    await sleep(Math.max(50, 400 - (Date.now() - tick)));
  }
  if (process.env.VS_DEBUG) console.error(`ready after ${Date.now() - t0} ms, loaded at ${loadedAt && loadedAt - t0}, loader ${seen} gone ${gone}, ${frames.length} frames`);
  // the page as it is now: a still that already looks like it shows the page, not the loader
  const settled = seen && gone && film ? await grab(0.5).catch(() => null) : null;
  return { loader: seen && gone ? { frames, words, ground, settled } : null };
}

/** The s0-loader folder and its index entry: 3 stills across the loader, its words. null when no still was taken. */
function saveLoader(secDir, { frames, words, ground, settled }, { pageUrl, page }) {
  const after = settled && pngPixels(settled);
  const drawn = frames.map((buf) => ({ buf, px: pngPixels(buf) })).filter((f) => !isFlat(f.px));
  const own = drawn.filter((f) => !framesAlike(f.px, after, { share: 0.08 }));
  const telling = (own.length >= 3 ? own : drawn).map((f) => f.buf);
  const stills = threeOf(telling);
  if (!stills.length) return null;
  const id = 's0-loader', rel = `sections/${id}`, dir = path.join(secDir, id);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const shots = stills.map((buf, k) => { const name = k ? `shot-${k + 1}.png` : 'shot.png'; fs.writeFileSync(path.join(dir, name), buf); return `${rel}/${name}`; });
  const text = threeOf(words).filter((w, i, a) => i === 0 || i === a.length - 1).join('\n');
  fs.writeFileSync(path.join(dir, 'text.md'), text + '\n');
  fs.writeFileSync(path.join(dir, 'notes.md'), `# ${id}: loader\n\nThe loading screen of ${pageUrl}, shown before the page appears. ${shots.length} stills across it, start to end: ${shots.map((x) => `\`${path.basename(x)}\``).join(', ')}. The hero recording (site-record.mjs) has it moving.\n`);
  return { id, n: 0, kind: 'loader', heading: (words[0] ?? '').slice(0, 120), words: wordCount(text), text_file: `${rel}/text.md`, shot: shots[0], source_dir: rel, ground: ground ?? '#ffffff',
    size: [VIEW.width, VIEW.height], images: [], cards: 0, motion: [], clip: null, shots, page, url: pageUrl, top: 0, selector: null };
}

async function capture(url, { exe, motion, max, deadline, secDir, scheme, pageUrl, start, appendMode, page, existingIds }) {
  const b = await openBrowser(exe, deadline);
  const out = [];
  let note = null;
  try {
    const { targetId } = await b.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId: sid } = await b.send('Target.attachToTarget', { targetId, flatten: true });
    await b.send('Page.enable', {}, sid);
    await b.send('Emulation.setDeviceMetricsOverride', { ...VIEW, deviceScaleFactor: 2, mobile: false }, sid);
    await b.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }, { name: 'prefers-reduced-motion', value: 'no-preference' }] }, sid).catch(() => {});
    const ev = async (expr, awaitPromise = false) => {
      const r = await b.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise }, sid);
      if (r.exceptionDetails) throw new Error(`in the page: ${r.exceptionDetails.exception?.description?.split('\n')[0] ?? r.exceptionDetails.text}`);
      return r.result.value;
    };
    const loaded = b.once('Page.loadEventFired', Math.max(1000, Math.min(20000, deadline - Date.now() - 20000)));
    await b.send('Page.navigate', { url }, sid);
    // watched from the first moment (a loader plays before "load"), and waited out before anything is scrolled
    const { loader } = await waitReady(b, sid, ev, { deadline, film: !appendMode });
    await loaded;
    // scroll slowly to the bottom once (lazy content, scroll reveals), then back to the top and let it settle
    await ev(`(async () => { for (let y = 0, k = 0; k < 40; k++) { const h = Math.min(document.documentElement.scrollHeight, 24000); if (y >= h) break; y += 500; scrollTo(0, y); await new Promise((r) => setTimeout(r, 140)); } await new Promise((r) => setTimeout(r, 400)); scrollTo(0, 3); await new Promise((r) => setTimeout(r, 200)); scrollTo(0, 0); await document.fonts?.ready; await new Promise((r) => setTimeout(r, 700)); })()`, true).catch(() => {});
    // the sweep leaves scroll-driven scenes in their "already scrolled past" state (a later section stays slid over a pinned hero):
    // load the page again (lazy files are cached now) so every section is photographed as a visitor meets it, top to bottom.
    const again = b.once('Page.loadEventFired', Math.max(1000, Math.min(15000, deadline - Date.now() - 25000)));
    await b.send('Page.reload', {}, sid).catch(() => {});
    await again.catch(() => {});
    await ev('document.fonts?.ready.then(() => 1)', true).catch(() => {});
    await waitReady(b, sid, ev, { deadline }); // the loader may play again
    const motionSel = motion.filter((m) => m.where?.selector).map((m) => [m.id, String(m.where.selector).replace(/::?(before|after|hover|focus|focus-visible|active|first-line|first-letter|placeholder|marker)\b/g, '').trim()]).filter(([, s]) => s);
    const found = await ev(`(${discoverInPage})(${JSON.stringify(motionSel)}, ${Math.max(1, max)})`);
    if (!found?.length) throw new Error('no sections found on the page');
    // fixed and sticky bars (the nav) outside the sections would sit on every screenshot
    await ev(`(() => { for (const e of document.querySelectorAll('body *')) { if (e.closest('[data-vs-cand]')) continue; const p = getComputedStyle(e).position; if ((p === 'fixed' || p === 'sticky') && !e.querySelector('[data-vs-cand]')) e.style.visibility = 'hidden'; } })()`).catch(() => {});
    await b.send('DOM.enable', {}, sid);
    await b.send('CSS.enable', {}, sid);
    const first = start;
    const t1 = Date.now() + (deadline - Date.now()) * 0.7;
    const work = [];
    let n = first;
    for (const f of found) {
      if (Date.now() > t1 && out.length) { note = `the time ran out after ${out.length} of ${found.length} sections`; break; }
      const [rx, ry, rw, rh] = f.rect;
      // as a visitor sees it: scrolled to (so scroll reveals fire), then waited on until the words and the running
      // animations stop changing (a count-up, a fade-in), at most ~4 s; the words are read at that same moment as the picture.
      const scrollTo_ = (y) => ev(`scrollTo(0, ${Math.max(0, Math.round(y))})`).catch(() => {});
      const settle = async () => {
        const t0 = Date.now(), sigs = [];
        let read = null;
        for (;;) {
          read = await ev(`window.__vsRead(${f.idx})`).catch(() => null);
          if (!read) return { read: { text: f.text, heading: f.heading }, sig: '', unsettled: false };
          sigs.push(`${read.text}|${read.anim}`);
          if (isSettled(sigs, 3)) return { read, sig: sigs[sigs.length - 1], unsettled: false };
          if (Date.now() - t0 > 4000 || Date.now() > deadline - 3000) return { read, sig: sigs[sigs.length - 1], unsettled: sigs.length < 2 || sigs[sigs.length - 1] !== sigs[sigs.length - 2] };
          await sleep(300);
        }
      };
      const shoot = async (name, clip, beyond) => {
        try {
          const shot = await b.send('Page.captureScreenshot', { format: 'png', ...(beyond ? { captureBeyondViewport: true } : {}), clip: { ...clip, scale: 1 } }, sid);
          shots.push([name, Buffer.from(shot.data, 'base64')]);
          return true;
        } catch (e) { note = `a screenshot failed (${e.message})`; return false; }
      };
      const shots = [], reads = [];
      let unsettled = false;
      // a pinned scene (a sticky stage the page scrolls through) is found by looking: scroll across its range and keep the
      // positions where the section's own scene fills the viewport (a later section can slide over it); canvases are in a
      // viewport screenshot, so the still is taken of the viewport itself, never of an element.
      const stills = [];
      if (f.pin) {
        const range = Math.max(0, rh - f.pin);
        const probes = [];
        for (const fr of PIN_PROBES) {
          await scrollTo_(ry + fr * range);
          await sleep(200);
          const m = await ev(`(() => { const el = document.querySelector('[data-vs-cand="${f.idx}"]'); if (!el) return { cover: 0, legible: 0 }; let hit = 0, tot = 0; for (const fx of [0.1, 0.3, 0.5, 0.7, 0.9]) for (const fy of [0.15, 0.4, 0.65, 0.9]) { tot++; const e = document.elementFromPoint(innerWidth * fx, innerHeight * fy); if (e && el.contains(e)) hit++; } let legible = 0; for (const t of el.querySelectorAll('h1, h2, h3, p, a, span, li, div')) { if (t.children.length || !(t.textContent || '').trim()) continue; const r = t.getBoundingClientRect(); if (r.width < 4 || r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight) continue; let o = 1; for (let q = t; q && q !== document.body; q = q.parentElement) o *= +getComputedStyle(q).opacity; if (o < 0.9) continue; const h = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); if (h && (t === h || t.contains(h))) legible += (t.textContent || '').trim().split(/\\s+/).length; } return { cover: hit / tot, legible }; })()`).catch(() => ({ cover: 0, legible: 0 }));
          probes.push({ f: fr, cover: m.cover });
        }
        stills.push(...(pickStills(probes).length ? pickStills(probes) : [0.4]).map((fr) => ({ f: fr, y: ry + fr * range })));
      }
      // a shot that is one flat colour has failed (something not yet drawn): wait and take it again, twice at most
      let blank = false;
      const retryFlat = async (clip, beyond) => {
        for (let k = 0; ; k++) {
          const i = shots.findIndex(([nm]) => nm === 'shot.png');
          if (i < 0) return;
          let flat = false;
          try { flat = isFlat(pngPixels(shots[i][1])); } catch {}
          if (!flat) return;
          if (k === 2 || Date.now() > deadline - 6000) { blank = true; return; }
          await sleep(1500);
          if (await shoot('shot.png', clip, beyond)) shots[i] = shots.pop();
        }
      };
      if (stills.length) {
        const got = [];
        for (let k = 0; k < stills.length; k++) {
          if (k > 0 && Date.now() > t1) break;
          await scrollTo_(stills[k].y);
          await sleep(200);
          const st = await settle();
          const y = await ev('scrollY').catch(() => stills[k].y);
          const n0 = shots.length;
          const ok = await shoot('x', { x: 0, y, width: VIEW.width, height: VIEW.height }, false);
          const after = await ev(`window.__vsRead(${f.idx})`).catch(() => null);
          const legible = await ev(`(() => { const el = document.querySelector('[data-vs-cand="${f.idx}"]'); let n = 0; for (const t of el.querySelectorAll('*')) { if (t.children.length || !(t.textContent || '').trim()) continue; const r = t.getBoundingClientRect(); if (r.width < 4 || r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight) continue; let o = 1; for (let q = t; q && q !== document.body; q = q.parentElement) o *= +getComputedStyle(q).opacity; if (o < 0.9) continue; let okp = true; if (okp) n += (t.textContent || '').trim().split(/\\s+/).length; } return n; })()`).catch(() => 0);
          if (ok && shots.length > n0) got.push({ f: stills[k].f, y, legible, buf: shots.pop()[1], read: st.read, unsettled: st.unsettled || (after ? `${after.text}|${after.anim}` !== st.sig : false) });
        }
        const order = got.length ? orderStills(got) : [];
        order.forEach((gi, k) => { shots.push([k === 0 ? 'shot.png' : `shot-${k + 1}.png`, got[gi].buf]); });
        if (order.length) {
          unsettled = got[order[0]].unsettled; reads.push(got[order[0]].read, ...order.slice(1).map((gi) => got[gi].read));
          await scrollTo_(got[order[0]].y);
          await retryFlat({ x: 0, y: got[order[0]].y, width: VIEW.width, height: VIEW.height }, false);
        }
      } else {
        await scrollTo_(ry - 80);
        await sleep(150);
        const st = await settle();
        const clip = { x: Math.max(0, rx), y: Math.max(0, ry), width: Math.max(1, Math.min(rw, 1440)), height: Math.max(1, Math.min(rh, 1800)) };
        await shoot('shot.png', clip, true);
        await retryFlat(clip, true);
        const after = await ev(`window.__vsRead(${f.idx})`).catch(() => null);
        reads.push(st.read);
        unsettled = st.unsettled || (after ? `${after.text}|${after.anim}` !== st.sig : false);
      }
      // the words and the heading as they were at the moment of the picture (a pinned scene: all moments, each line once)
      if (reads.length) { f.text = unionText(reads.map((r) => r.text)) || f.text; f.heading = reads.map((r) => r.heading).find(Boolean) || f.heading; }
      const kind = kindFor({ n, heading: f.heading, text: f.text, tag: f.tag, counts: { ...f.counts, last: f === found[found.length - 1] }, allowHero: !appendMode });
      let id = sectionId(n, { idAttr: f.idAttr, heading: f.heading, kind, pageSlug: appendMode ? pageSlug(page) : '' });
      while (existingIds.has(id)) id += '-b';
      existingIds.add(id);
      const dir = path.join(secDir, id);
      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(dir, { recursive: true });
      for (const [name, buf] of shots) fs.writeFileSync(path.join(dir, name), buf);
      fs.writeFileSync(path.join(dir, 'text.md'), f.text + '\n');
      const skipped = [];
      let x = null, assets = [];
      try { x = await ev(`(${extractInPage})(${f.idx}, 400)`); } catch (e) { skipped.push(`element.html, computed.css (${e.message})`); }
      if (x) {
        const dl = await download(x.assets, path.join(dir, 'assets'), deadline);
        assets = [...dl.map.values()];
        fs.writeFileSync(path.join(dir, 'element.html'), rewriteUrls(x.html, dl.map) + '\n');
        fs.writeFileSync(path.join(dir, 'computed.css'), `/* computed style of each [data-cs] node in element.html, as the page shows it${x.truncated ? ' (first 400 nodes)' : ''} */\n${rewriteUrls(x.computed, dl.map)}\n`);
        work.push({ f, dl });
      }
      const rel = `sections/${id}`;
      const heading = f.heading.slice(0, 120);
      const entry = { id, n, kind, heading, words: wordCount(f.text), text_file: `${rel}/text.md`, shot: `${rel}/shot.png`, source_dir: rel, ground: f.ground,
        size: [Math.round(rw), Math.round(rh)], images: assets.map((a) => `${rel}/${a}`), cards: f.counts.cards, motion: f.motion, clip: null, ...(f.pin ? { pinned: true } : {}), ...(shots.length > 1 || f.pin ? { shots: shots.map(([nm]) => `${rel}/${nm}`) } : {}), ...(unsettled ? { unsettled: true } : {}), ...(blank ? { blank: true } : {}), page, url: pageUrl, top: Math.round(ry), selector: f.selector };
      out.push({ entry, f, dir, skipped, truncated: !!x?.truncated, idx: f.idx, dl: x ? true : false });
      n++;
    }
    // the author rules: the slow part, as far as the time goes
    for (const o of out) {
      if (!o.dl) continue;
      if (Date.now() > deadline - 2500) { o.skipped.push('styles.css (the time ran out)'); continue; }
      try {
        const css = await matchedCss(b.send, sid, o.idx, 60);
        const dlMap = new Map(); // urls in rules stay absolute: the assets are the ones element.html uses
        fs.writeFileSync(path.join(o.dir, 'styles.css'), rewriteUrls(css, dlMap));
      } catch (e) { o.skipped.push(`styles.css (${e.message})`); }
    }
    for (const o of out) fs.writeFileSync(path.join(o.dir, 'notes.md'), notesFor(o.entry, { fonts: o.f.fonts, skipped: o.skipped, truncated: o.truncated, url: pageUrl }));
    const first0 = loader && !appendMode ? saveLoader(secDir, loader, { pageUrl, page }) : null;
    if (first0) existingIds.add(first0.id);
    return { entries: [...(first0 ? [first0] : []), ...out.map((o) => o.entry)], note };
  } finally { b.close(); }
}

// ---------------------------------------------------------------- run

function finalize({ list, base, brandDir, P, prefix }) {
  const merged = [];
  if (brandDir) {
    writeJson(path.join(base, 'sections', 'index.json'), list);
    if (mergeSections(path.join(brandDir, 'brand.json'), prefixed(list, prefix))) merged.push('brand');
  } else if (P) writeJson(path.join(base, 'sections', 'index.json'), list);
  if (P) {
    writeJson(path.join(P, 'site-sections.json'), absolutize(list, base));
    if (mergeSections(path.join(P, 'brand.json'), prefixed(list, prefix))) merged.push('project');
  }
  return merged;
}

if (isMain(import.meta.url)) cli(async (argv) => {
  const a = parseArgs(argv, { bool: ['force', 'append'] });
  if (!a._[0]) throw new Error('usage: site-sections.mjs <url> [--project P] [--brand-dir DIR]');
  if (!a['brand-dir'] && !a.project) throw new Error('site-sections: say where to save (--brand-dir or --project)');
  const url = /^https?:\/\//.test(a._[0]) ? a._[0] : `https://${a._[0]}`;
  const brandDir = a['brand-dir'] ? path.resolve(a['brand-dir']) : null;
  const P = a.project ? path.resolve(a.project) : null;
  const base = brandDir ? path.join(brandDir, 'refs') : path.join(P, 'site');
  const secDir = path.join(base, 'sections'), indexFile = path.join(secDir, 'index.json');
  const prefix = brandDir ? 'refs/' : 'site/';
  const append = a.append === true;
  const page = (() => { try { return new URL(url).pathname || '/'; } catch { return '/'; } })();
  const done = (list, how, extra = '') => {
    const merged = finalize({ list, base, brandDir, P, prefix });
    timingFact({ sections: list.length });
    console.log(`ok site-sections: ${list.length} section${list.length === 1 ? '' : 's'} (${list.map((e) => e.kind).join(', ') || 'none'})${how}${extra}${merged.length ? `, in ${merged.length} brand.json` : ''} -> ${secDir}`);
  };
  const existing = listOf(readJson(indexFile, []));
  if (!append && !a.force) {
    if (brandDir && existing.length && (!existing[0].url || samePage(existing[0].url, url))) return done(existing, ' (already captured)');
    const mine = P && path.join(P, 'site', 'sections');
    if (brandDir && mine && fs.existsSync(path.join(mine, 'index.json')) && !fs.existsSync(indexFile)) {
      const list = listOf(readJson(path.join(mine, 'index.json'), []));
      if (list.length && (!list[0].url || samePage(list[0].url, url))) {
        fs.mkdirSync(path.dirname(secDir), { recursive: true });
        fs.cpSync(mine, secDir, { recursive: true });
        return done(list, ' (adopted from the project)');
      }
    }
    if (!brandDir && existing.length && (!existing[0].url || samePage(existing[0].url, url))) return done(existing, ' (already captured)');
  }
  const exe = findChrome(a.chrome);
  const skip = (why) => { if (!existing.length) writeJson(indexFile, []); if (P) writeJson(path.join(P, 'site-sections.json'), []); console.log(`ok site-sections: skipped (${String(why).split('\n')[0].slice(0, 160)})`); };
  if (!exe) return skip('no headless browser (install the engine first)');
  const motion = [brandDir && readJson(path.join(brandDir, 'brand.json'), {}).site_motion, P && readJson(path.join(P, 'brand.json'), {}).site_motion, P && readJson(path.join(P, 'site-motion.json'), {}).site_motion].find((x) => Array.isArray(x) && x.length) ?? [];
  fs.mkdirSync(secDir, { recursive: true });
  const kept = append ? existing : [];
  let r;
  try {
    r = await capture(url, { exe, motion, max: Number(a.max) || 12, deadline: Date.now() + (Number(a.budget) || 90) * 1000, secDir, scheme: a.scheme === 'dark' ? 'dark' : 'light', pageUrl: url, start: nextNumber(kept), appendMode: append, page, existingIds: new Set(kept.map((e) => e.id)) });
  } catch (e) { return skip(e.message || e); }
  done([...kept, ...r.entries], '', r.note ? `; ${r.note}` : '');
}, HELP).then(() => {
  // a Chrome helper can hold the browser's pipe for 20 s after everything is done: do not wait for it
  setTimeout(() => process.exit(), 1500).unref();
});
