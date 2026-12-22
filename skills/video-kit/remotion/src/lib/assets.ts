// Fonts and SVG shapes. Fonts load from the project's public/ (or Google CSS) before the first frame.
// Shapes are fetched once, recoloured, optionally given the paper treatment, and drawn as cached <img> data URIs
// so Chrome rasterises each one once instead of running SVG filters on every frame.
import { useEffect, useState } from "react";
import { continueRender, delayRender, staticFile } from "remotion";
import type { BrandJson } from "./brand";

export const src = (p?: string) => (!p ? "" : /^(https?:|data:|blob:)/.test(p) ? p : staticFile(p.replace(/^public\//, "")));

const WEIGHT_NAMES: [RegExp, number][] = [[/thin|hairline/i, 100], [/extra-?light|ultra-?light/i, 200], [/light/i, 300], [/semi-?bold|demi-?bold/i, 600], [/extra-?bold|ultra-?bold/i, 800], [/black|heavy/i, 900], [/bold/i, 700], [/medium/i, 500], [/regular|normal|book|roman/i, 400]];
/** The weight a font file holds: the kit's own number when given, else read from its name ("-Extrabold" is 800), else 400. */
export function fontWeightOf(file: string, given?: number): number {
  if (given && given >= 1 && given <= 1000) return given;
  const name = file.split("/").pop() ?? file;
  const num = /(?:^|[-_ ])([1-9]00)(?:[-_ .]|$)/.exec(name);
  if (num) return Number(num[1]);
  for (const [re, w] of WEIGHT_NAMES) if (re.test(name)) return w;
  return 400;
}

let fontsPromise: Promise<void> | null = null;
export function loadFonts(brand: BrandJson) {
  if (fontsPromise) return fontsPromise;
  const jobs: Promise<unknown>[] = [];
  for (const f of brand.fonts ?? []) {
    const files: string[] = Array.isArray((f as { files?: string[] }).files) ? ((f as { files?: string[] }).files as string[]).filter(Boolean) : [];
    if (files.length) {
      // One file per weight or style (CabinetGrotesk-Medium.woff2, -Bold, -Extrabold): each is its own face. The weight
      // comes from the kit's weights list when it lines up with the files, else from the file's name.
      files.forEach((file, i) => {
        const ff = new FontFace(f.family, `url(${src(file)})`, { weight: String(fontWeightOf(file, files.length === (f.weights ?? []).length ? f.weights?.[i] : undefined)), style: /italic|oblique/i.test(file) ? "italic" : "normal" });
        jobs.push(ff.load().then((x) => document.fonts.add(x)).catch(() => undefined));
      });
    } else if (f.file) {
      const ff = new FontFace(f.family, `url(${src(f.file)})`, { weight: "100 900", style: "normal" });
      jobs.push(ff.load().then((x) => document.fonts.add(x)).catch(() => undefined));
    } else if (f.google) {
      const w = (f.weights ?? [400, 500, 600]).join(";");
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(f.family).replace(/%20/g, "+")}:wght@${w}&display=block`;
      document.head.appendChild(link);
      jobs.push(
        new Promise((res) => {
          link.onload = res;
          link.onerror = res;
        }).then(() => Promise.all((f.weights ?? [500]).map((wt) => document.fonts.load(`${wt} 40px "${f.family}"`).catch(() => undefined)))),
      );
    }
  }
  fontsPromise = Promise.all(jobs).then(() => undefined);
  return fontsPromise;
}

export function useFonts(brand: BrandJson) {
  const [h] = useState(() => delayRender("brand fonts", { timeoutInMilliseconds: 60000 }));
  useEffect(() => {
    loadFonts(brand).then(() => continueRender(h));
  }, [brand, h]);
}

/* ---------- SVG shapes ---------- */
type Svg = { viewBox: [number, number, number, number]; inner: string };
const svgCache = new Map<string, Svg>();
const svgWait = new Map<string, Promise<Svg>>();

function parseSvg(text: string): Svg {
  const vb = /viewBox="([^"]+)"/.exec(text)?.[1]?.trim().split(/[\s,]+/).map(Number) ?? [0, 0, 100, 100];
  const inner = text.replace(/^[\s\S]*?<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "");
  return { viewBox: vb as Svg["viewBox"], inner };
}
export function fetchSvg(path: string): Promise<Svg> {
  if (svgCache.has(path)) return Promise.resolve(svgCache.get(path)!);
  if (!svgWait.has(path))
    svgWait.set(
      path,
      fetch(src(path))
        .then((r) => r.text())
        .then((t) => {
          const s = parseSvg(t);
          svgCache.set(path, s);
          return s;
        })
        .catch(() => {
          const s = { viewBox: [0, 0, 100, 100] as Svg["viewBox"], inner: "" };
          svgCache.set(path, s);
          return s;
        }),
    );
  return svgWait.get(path)!;
}
export function useSvg(path?: string): Svg | null {
  const [s, set] = useState<Svg | null>(() => (path ? svgCache.get(path) ?? null : null));
  useEffect(() => {
    if (!path || svgCache.has(path)) {
      if (path && !s) set(svgCache.get(path)!);
      return;
    }
    const h = delayRender(`svg ${path}`);
    fetchSvg(path).then((x) => {
      set(x);
      continueRender(h);
    });
  }, [path]);
  return s;
}

/**
 * Paper treatment: rough, slightly displaced edge plus fine paper grain knocked out of the fill.
 * `grain: false` gives the edge only (used behind device screens so nothing shows through).
 * Units are the shape's own viewBox units, so the look is the same at any size.
 */
export function paperFilter(id: string, unit: number, grain = true) {
  const f = 0.04 / unit, g = 0.9 / unit, sc = 4 * unit;
  return (
    `<filter id="${id}" x="-10%" y="-10%" width="120%" height="120%">` +
    `<feTurbulence type="fractalNoise" baseFrequency="${f}" numOctaves="2" seed="4" result="edge"/>` +
    `<feDisplacementMap in="SourceGraphic" in2="edge" scale="${sc}" result="shape"/>` +
    (grain
      ? `<feTurbulence type="fractalNoise" baseFrequency="${g}" numOctaves="1" seed="9" result="grain"/>` +
        `<feColorMatrix in="grain" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -1.1 1.5" result="mask"/>` +
        `<feComposite in="shape" in2="mask" operator="in"/>`
      : "") +
    `</filter>`
  );
}

const uriCache = new Map<string, string>();
/** Data URI for a shape in one colour, padded so rough edges are not clipped. pad is a fraction of the width. */
export function shapeUri(svg: Svg, color: string, opts: { paper?: boolean; grain?: boolean; pad?: number } = {}) {
  const key = `${svg.inner.length}:${svg.viewBox.join(",")}:${color}:${opts.paper}:${opts.grain}:${opts.pad}:${svg.inner.slice(0, 80)}`;
  const hit = uriCache.get(key);
  if (hit) return hit;
  const [x, y, w, h] = svg.viewBox;
  const pad = (opts.pad ?? (opts.paper ? 0.0273 : 0)) * w;
  const unit = w / 220; // the paper filter was tuned on 220-unit artwork
  const recol = svg.inner.replace(/fill="(?!none)[^"]*"/g, `fill="${color}"`).replace(/fill:\s*(?!none)[^;"]+/g, `fill:${color}`);
  const body = opts.paper ? `<defs>${paperFilter("p", unit, opts.grain !== false)}</defs><g filter="url(#p)" fill="${color}">${recol}</g>` : `<g fill="${color}">${recol}</g>`;
  const out = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${x - pad} ${y - pad} ${w + 2 * pad} ${h + 2 * pad}" preserveAspectRatio="xMidYMid meet">${body}</svg>`;
  const uri = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(out)}`;
  uriCache.set(key, uri);
  return uri;
}

/** Procedural grain tile (no file needed), offset per frame by the Grain piece. */
export function grainUri(size = 256) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><filter id="n"><feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="2" stitchTiles="stitch"/><feColorMatrix values="0 0 0 0 0.5  0 0 0 0 0.5  0 0 0 0 0.5  0 0 0 1.6 -0.3"/></filter><rect width="100%" height="100%" filter="url(#n)"/></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
