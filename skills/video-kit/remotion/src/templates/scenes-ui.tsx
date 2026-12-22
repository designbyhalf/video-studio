/**
 * More shared scenes: real product screens in sequence, a pick between cards, a typed prompt, and the stacked end card
 * (logo or wordmark, title, subtitle). All brand-driven; times are frames local to the scene.
 *
 * ui-screens   real screenshots one after another in one device frame, each new screen uncovered from the bottom; an
 *              optional highlight (accent outline, the rest dimmed) draws around one area of each screen. No cursor.
 *              props: bg, text, textSize, textY, device (browser), size, top, y, rise, push, fill, url,
 *                     screens [{ media, at, highlight [x,y,w,h] (0..1 of the screen), highlightAt, scroll {from,to,at,dur}, mediaWidth }]
 * cards-pick   a headline, N cards rise one after another, then one is picked: accent outline, the others dim.
 *              props: bg, text, textSize, cards [{ name, text, picked }], cardsAt, pickAt, pickLabel, surface, accent
 * typed-prompt a field in the brand surface colour with text typed into it and a caret (the typewriter reveal).
 *              props: bg, text, label, at, wordTimes, speed_cps (or type.speed_cps), size, field (default true), surface
 * end-card     (stacked form) logo file or wordmark, then title, then subtitle. Used when the shot sets title,
 *              subtitle or wordmark, or the brand has no logo build. props: logo, wordmark (text), wordmarkFont,
 *              wordmarkSize, logoHeight, title, titleSize, subtitle (or url), subtitleSize (or urlSize), at, subtitleAt (or urlAt)
 *              With no logo file, the brand's `wordmark` ({ text, font, weight, style }) is set in its own font.
 * wordmark     the stacked end card with the wordmark, even if a logo file exists.
 */
import React from "react";
import { AbsoluteFill, useCurrentFrame } from "remotion";
import type { SceneProps } from "../types";
import { mix, prog, useMotion } from "../lib/motion";
import { useLayout } from "../lib/layout";
import { src, useSvg } from "../lib/assets";
import { contrast, useBrand, withAlpha } from "../lib/brand";
import type { BrandApi } from "../lib/brand";
import { Words } from "../pieces/type";
import { Device, deviceHeight, deviceSizeFrom, fitDevice, ScrollPage } from "../pieces/screens";

/* ---------- ui-screens ---------- */
type Screen = { media: string; at?: number; highlight?: [number, number, number, number]; highlightAt?: number; scroll?: { from?: number; to: number; at?: number; dur?: number }; mediaWidth?: number };

const ScreenStack: React.FC<{ screens: Screen[]; w: number; enter: number; dur: number }> = ({ screens, w, enter, dur }) => {
  const f = useCurrentFrame();
  const m = useMotion();
  const b = useBrand();
  const L = useLayout();
  const accent = b.accent();
  const n = screens.length;
  const slot = (dur - enter) / Math.max(1, n);
  const startOf = (i: number) => screens[i]?.at ?? (i === 0 ? 0 : enter + i * slot);
  return (
    <>
      {screens.map((s, i) => {
        const at = startOf(i);
        if (i > 0 && f < at) return null;
        if (i < n - 1 && f >= startOf(i + 1) + m.dur("slow")) return null; // fully covered by the next one
        const e = i === 0 ? 1 : prog(f, at, at + m.dur("slow"), m.ease("move"));
        const hAt = s.highlightAt ?? (i === 0 ? enter : at) + m.dur("slow") + m.dur("base");
        const h = s.highlight ? prog(f, hAt, hAt + m.dur("base"), m.ease("enter")) : 0;
        const sc = s.scroll;
        return (
          <div key={i} style={{ position: "absolute", inset: 0, overflow: "hidden", clipPath: `inset(${(1 - e) * 100}% 0 0 0)` }}>
            <ScrollPage src={s.media} width={s.mediaWidth ? s.mediaWidth * L.unit : w} from={(sc?.from ?? 0) * L.unit} to={(sc?.to ?? 0) * L.unit} at={sc?.at ?? at} dur={sc?.dur} />
            {s.highlight && h > 0 ? (
              <div style={{ position: "absolute", left: `${s.highlight[0] * 100}%`, top: `${s.highlight[1] * 100}%`, width: `${s.highlight[2] * 100}%`, height: `${s.highlight[3] * 100}%`,
                borderRadius: b.radius * L.unit, boxShadow: `0 0 0 ${3 * L.unit}px ${withAlpha(accent, h)}, 0 0 0 9999px ${withAlpha(b.fg(), 0.16 * h)}`, transform: `scale(${mix(1.04, 1, h)})` }} />
            ) : null}
          </div>
        );
      })}
    </>
  );
};

/** An accent outline around one area of a screen (x, y, w, h as 0..1 of the screen); the rest dims a little. */
export const ScreenHighlight: React.FC<{ rect: [number, number, number, number]; at: number }> = ({ rect, at }) => {
  const f = useCurrentFrame();
  const m = useMotion();
  const b = useBrand();
  const L = useLayout();
  const h = prog(f, at, at + m.dur("base"), m.ease("enter"));
  if (h <= 0) return null;
  return (
    <div style={{ position: "absolute", left: `${rect[0] * 100}%`, top: `${rect[1] * 100}%`, width: `${rect[2] * 100}%`, height: `${rect[3] * 100}%`,
      borderRadius: b.radius * L.unit, boxShadow: `0 0 0 ${3 * L.unit}px ${withAlpha(b.accent(), h)}, 0 0 0 9999px ${withAlpha(b.fg(), 0.16 * h)}`, transform: `scale(${mix(1.04, 1, h)})` }} />
  );
};

export const UiScreens: React.FC<SceneProps> = ({ brand: b, props: p, dur, enter }) => {
  const L = useLayout();
  const f = useCurrentFrame();
  const m = useMotion();
  const bg = b.color(p.bg ?? "bg");
  const kind = p.device ?? "browser";
  const band = p.text ? (p.textY ?? 72) * L.unit + L.type(p.textSize ?? "headline") * 1.15 + 36 * L.unit : 0;
  const S = deviceSizeFrom(p.size, kind, L.unit, L.h, !!b.devices[kind]) ?? fitDevice(kind, L.w, L.h, band, 0.94, !!b.devices[kind]);
  const H = deviceHeight(kind, S, !!b.devices[kind]);
  const y = p.top != null ? p.top * L.unit + H / 2 : p.y != null ? L.sy(p.y) : band + (L.h - band) / 2;
  const e = m.enter(f, enter + (p.deviceAt ?? 0), p.riseDur ?? "slow");
  const rise = (1 - e) * (p.rise ?? b.tokens.distance_px * 4) * L.unit;
  const push = 1 + (p.push ?? 0.05) * prog(f, 0, dur);
  const screens: Screen[] = p.screens ?? (p.media ? [{ media: p.media }] : []);
  const screenW = kind === "laptop" ? S * 0.8 : kind === "phone" ? S * 0.93 : S;
  return (
    <AbsoluteFill style={{ background: bg }}>
      {p.text ? <Words text={p.text} at={p.textAt ?? enter} size={p.textSize} defaultSize="headline" color={p.color ?? b.on(bg)} align="center" style={{ left: 0, width: L.w, top: (p.textY ?? 72) * L.unit }} /> : null}
      <div style={{ position: "absolute", left: L.cx, top: y + rise, transformOrigin: `0px ${-H / 2}px`, transform: `scale(${push})` }}>
        <Device kind={kind} size={S} fill={p.fill ?? (kind === "browser" ? "surface" : "#ffffff")} url={p.url} screen={<ScreenStack screens={screens} w={screenW} enter={enter} dur={dur} />} />
      </div>
    </AbsoluteFill>
  );
};

/* ---------- cards-pick ---------- */
export const CardsPick: React.FC<SceneProps> = ({ brand: b, props: p, dur, enter }) => {
  const L = useLayout();
  const f = useCurrentFrame();
  const m = useMotion();
  const bg = b.color(p.bg ?? "bg");
  const ink = p.color ? b.color(p.color) : b.on(bg);
  const dark = b.isDark(bg);
  const surface = b.color(p.surface ?? "surface", dark ? withAlpha("#ffffff", 0.07) : "#ffffff");
  const accent = b.color(p.accent ?? "accent", ink);
  const ring = b.isDark(accent) === dark ? ink : accent; // the pick must show on this background
  const cards: { name: string; text?: string; logline?: string; picked?: boolean }[] = p.cards ?? [];
  const u = L.unit;
  const n = Math.max(1, cards.length);
  const vertical = L.vertical;
  const headPx = L.type(p.textSize ?? "headline");
  const gap = 32 * u, pad = 48 * u;
  const cw = vertical ? L.w - 2 * L.safe.x : (L.w - 2 * L.safe.x - gap * (n - 1)) / n;
  const namePx = 56 * u, linePx = 36 * u;
  const hasLine = cards.some((c) => c.text ?? c.logline);
  const cardH = pad * 2 + namePx * 1.25 + (hasLine ? 14 * u + linePx * 1.4 * 2 : 0) + (p.pickLabel ? 22 * u * 2.6 : 0);
  const gridH = vertical ? n * cardH + (n - 1) * gap : cardH;
  const gapY = 80 * u;
  const top = L.cy - (headPx * 1.12 + gapY + gridH) / 2;
  const cardsTop = top + headPx * 1.12 + gapY;
  const cardsAt = p.cardsAt ?? enter + m.dur("base");
  const step = m.ms(Math.max(b.tokens.stagger_ms, 90));
  const pickAt = p.pickAt ?? Math.min(dur - m.dur("slow") * 2, cardsAt + step * n + m.dur("hero"));
  const pick = prog(f, pickAt, pickAt + m.dur("base"), m.ease("enter"));
  const anyPicked = cards.some((c) => c.picked);
  return (
    <AbsoluteFill style={{ background: bg }}>
      <Words text={p.text} at={p.textAt ?? enter} size={p.textSize} defaultSize="headline" color={ink} align="center" style={{ left: 0, width: L.w, top }} />
      {cards.map((c, i) => {
        const s = Math.round(cardsAt + i * step);
        const e = prog(f, s, s + m.dur("slow"), m.ease("enter"));
        const vis = prog(f, s, s + m.dur("micro"));
        const picked = anyPicked ? !!c.picked : i === 0;
        const dim = picked ? 1 : 1 - 0.6 * pick;
        const left = vertical ? L.safe.x : L.safe.x + i * (cw + gap);
        const ctop = vertical ? cardsTop + i * (cardH + gap) : cardsTop;
        return (
          <div key={i} style={{ position: "absolute", left, top: ctop + (1 - e) * m.distance * u, width: cw, height: cardH, boxSizing: "border-box", padding: pad,
            borderRadius: b.radius * 1.2 * u, background: surface, opacity: vis * dim, transform: `scale(${picked ? 1 + 0.025 * pick : 1})`,
            boxShadow: `inset 0 0 0 ${1 * u}px ${withAlpha(ink, 0.12)}${picked ? `, inset 0 0 0 ${3 * u}px ${withAlpha(ring, pick)}` : ""}`, fontFamily: b.family("body"), color: ink }}>
            <div style={{ fontSize: namePx, lineHeight: 1.25, letterSpacing: "-0.01em", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{c.name}</div>
            {(c.text ?? c.logline) ? <div style={{ marginTop: 14 * u, fontSize: linePx, lineHeight: 1.4, opacity: 0.72, display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" } as React.CSSProperties}>{c.text ?? c.logline}</div> : null}
            {picked && p.pickLabel ? (
              <div style={{ position: "absolute", left: pad, bottom: pad, height: 22 * u * 1.9, padding: `0 ${22 * u * 0.7}px`, display: "flex", alignItems: "center", fontSize: 22 * u, borderRadius: 99,
                background: withAlpha(ring, pick), color: pick > 0.5 ? b.on(ring) : ink, boxShadow: `inset 0 0 0 ${1 * u}px ${withAlpha(ink, 0.3 * (1 - pick))}` }}>{p.pickLabel}</div>
            ) : null}
          </div>
        );
      })}
    </AbsoluteFill>
  );
};

/* ---------- typed-prompt ---------- */
export const TypedPrompt: React.FC<SceneProps> = ({ brand: b, props: p, enter }) => {
  const L = useLayout();
  const f = useCurrentFrame();
  const m = useMotion();
  const bg = b.color(p.bg ?? "bg");
  const ink = p.color ? b.color(p.color) : b.on(bg);
  const dark = b.isDark(bg);
  const field = p.field !== false;
  const px = L.type(p.size ?? "display");
  const surface = b.color(p.surface ?? "surface", dark ? withAlpha("#ffffff", 0.07) : "#ffffff");
  const e = m.enter(f, 0, "base");
  const chars = String(p.text ?? "").length;
  const fieldW = Math.min(L.w - 2 * L.safe.x, Math.max(px * 0.55 * chars + px * 1.6, L.w * 0.5));
  const fieldH = px * 1.9;
  const top = L.cy - fieldH / 2;
  const textAt = p.at ?? p.textAt ?? enter + m.dur("base");
  return (
    <AbsoluteFill style={{ background: bg }}>
      {p.label ? <Words text={p.label} at={enter} size={p.labelSize ?? "caption"} reveal="mask-up" color={ink} align="center" style={{ left: 0, width: L.w, top: top - L.type("caption") * 2.2, opacity: 0.7 }} /> : null}
      {field ? (
        <div style={{ position: "absolute", left: L.cx - fieldW / 2, top, width: fieldW, height: fieldH, borderRadius: Math.min(fieldH / 2, b.radius * 2 * L.unit), background: surface,
          boxShadow: `inset 0 0 0 ${1.5 * L.unit}px ${withAlpha(ink, 0.14)}`, opacity: e, transform: `translateY(${(1 - e) * m.distance * L.unit * 0.5}px)` }} />
      ) : null}
      <Words text={p.text} at={textAt} times={p.wordTimes} reveal="typewriter" speed_cps={p.speed_cps} size={px / L.unit} color={ink}
        align={field ? "left" : "center"} style={field ? { left: L.cx - fieldW / 2 + px * 0.8, top: top + (fieldH - px * 1.12) / 2 } : { left: 0, width: L.w, top: L.cy - px * 0.56 }} />
    </AbsoluteFill>
  );
};

/* ---------- stacked end card / wordmark ---------- */
/** The brand's wordmark style: brand.json `wordmark` { text, font, weight, style }, else the brand name in the display font. */
export function wordmarkOf(b: BrandApi, override?: string, fontRole?: string) {
  const wm = (b.raw as any).wordmark as { text?: string; font?: string; weight?: number; style?: string } | undefined;
  const text = override ?? wm?.text ?? b.name;
  const fam = wm?.font;
  // a font with its own file is registered upright (the file carries any italic shape), so no synthetic slant
  const hasFile = !!fam && (b.raw.fonts ?? []).some((f) => f.family === fam && (f.file || ((f as { files?: string[] }).files ?? []).length));
  const family = fontRole ? b.family(fontRole) : fam ? `"${fam}", ${b.family("display")}` : b.family("display");
  return { text, family, weight: wm?.weight ?? 400, style: (hasFile ? "normal" : wm?.style ?? "normal") as "normal" | "italic" };
}

export const EndCardStack: React.FC<SceneProps & { forceWordmark?: boolean }> = ({ brand: b, props: p, enter, dur, forceWordmark }) => {
  const L = useLayout();
  const f = useCurrentFrame();
  const m = useMotion();
  const bg = b.color(p.bg ?? "fg");
  const color = p.color ? b.color(p.color) : b.on(bg);
  const at = p.at ?? enter;
  const u = L.unit;
  const logoFile: string | undefined = forceWordmark || p.wordmark ? undefined : p.logo && p.logo !== "build" ? p.logo : b.logo(b.isDark(bg));
  const wm = logoFile ? null : wordmarkOf(b, typeof p.wordmark === "string" ? p.wordmark : undefined, p.wordmarkFont);
  const title: string | undefined = p.title;
  const subtitle: string | undefined = p.subtitle ?? p.url;
  // readable at phone size: a lockup is never smaller than this
  const wmPx = (p.wordmarkSize ?? (title ? 96 : 170)) * u;
  const logoH = (p.logoHeight ?? (title ? 130 : 200)) * u;
  const aspect = p.aspect ?? 0.26;
  const topH = logoFile ? logoH : wm?.text ? wmPx * 1.2 : 0;
  const titlePx = L.type(p.titleSize ?? "display");
  const sizeOf = (v: unknown) => (typeof v === "number" ? v * u : typeof v === "string" ? L.type(v) : null);
  const subPx = Math.max(sizeOf(p.subtitleSize) ?? sizeOf(p.urlSize) ?? 64 * u, 48 * u);
  const g1 = title && topH ? (wm ? 22 : 40) * u : 0, g2 = subtitle ? 30 * u : 0;
  const total = topH + g1 + (title ? titlePx * 1.12 : 0) + g2 + (subtitle ? subPx * 1.12 : 0);
  const y0 = p.y != null ? L.sy(p.y) : L.cy - total / 2;
  // the lockup is visible from its first frame (rising the last part of the way), so no empty brand-colour frames
  const me = f < at ? 0 : 0.45 + 0.55 * m.enter(f, at, "slow");
  const logoSvg = useSvg(logoFile);
  // the logo keeps its own colour when that reads on this background; otherwise it takes the text colour
  const ownFill = logoSvg ? /fill="(#[0-9a-fA-F]{3,6})"/.exec(logoSvg.inner)?.[1] : undefined;
  const logoColor = p.logoColor ? b.color(p.logoColor) : ownFill && contrast(ownFill, bg) >= 2.2 ? null : color;
  const titleWeight = wm ? wm.weight : undefined;
  const aspectReal = p.aspect ?? (logoSvg ? logoSvg.viewBox[3] / logoSvg.viewBox[2] : aspect);
  // Never icon-only: a square-ish mark gets the brand name beside it, as one large lockup (about half the frame wide)
  const name = wordmarkOf(b, typeof p.name === "string" ? p.name : undefined);
  const lockup = !!logoFile && aspectReal >= 0.6 && !title && p.name !== false && !!name.text;
  let lockH = logoH, namePx = 0, nameW = 0;
  if (lockup) {
    let w100 = 55 * name.text!.length;
    try {
      const ctx = document.createElement("canvas").getContext("2d")!;
      ctx.font = `${name.style === "italic" ? "italic " : ""}${name.weight} 100px ${name.family}`;
      w100 = ctx.measureText(name.text!).width;
    } catch {}
    const k = 1 / aspectReal + 0.28 + (0.78 * w100) / 100; // lockup width per px of mark height
    lockH = p.logoHeight != null ? p.logoHeight * u : Math.min(L.h * 0.26, ((p.lockupWidth ?? 0.52) * L.w) / k);
    namePx = lockH * 0.78;
    nameW = (w100 * namePx) / 100;
  }
  const W = logoFile ? (lockup ? lockH : logoH) / aspectReal : 0;
  // Keeps moving until the music hit (`hitAt`, frames), then lands with a small settle; without one, a slow push
  const hitAt = p.hitAt as number | undefined;
  const pre = hitAt != null ? prog(f, at, hitAt, m.ease("linear")) : prog(f, at, dur ?? at + 90, m.ease("linear"));
  const land = hitAt != null ? prog(f, hitAt, hitAt + m.dur("base"), m.ease("enter")) : 0;
  const groupScale = hitAt != null ? (f < hitAt ? mix(0.95, 0.99, pre) : mix(1.035, 1, land)) : mix(0.97, 1.02, pre);
  if (lockup) {
    const gap = lockH * 0.28;
    const totalW = W + gap + nameW;
    const lx = L.cx - totalW / 2;
    const ly = (p.y != null ? L.sy(p.y) : L.cy - (lockH + (subtitle ? g2 + subPx * 1.12 + 20 * u : 0)) / 2);
    const nameIn = f < at ? 0 : 0.45 + 0.55 * m.enter(f, at + m.dur("micro"), "slow");
    return (
      <AbsoluteFill style={{ background: bg }}>
        <div style={{ position: "absolute", inset: 0, transform: `scale(${groupScale})` }}>
          <div style={{ position: "absolute", left: lx, top: ly, width: W, height: lockH, overflow: "hidden" }}>
            {logoColor ? (
              <div style={{ position: "absolute", width: W, height: lockH, background: logoColor, WebkitMaskImage: `url(${src(logoFile!)})`, WebkitMaskSize: "contain", WebkitMaskRepeat: "no-repeat", WebkitMaskPosition: "center", transform: `translateY(${(1 - me) * 105}%)` }} />
            ) : (
              <img src={src(logoFile!)} style={{ position: "absolute", width: W, height: lockH, objectFit: "contain", transform: `translateY(${(1 - me) * 105}%)` }} />
            )}
          </div>
          <div style={{ position: "absolute", left: lx + W + gap, top: ly + (lockH - namePx * 1.2) / 2, height: namePx * 1.25, overflow: "hidden" }}>
            <div style={{ fontFamily: name.family, fontWeight: name.weight, fontStyle: name.style, fontSize: namePx, lineHeight: 1.2, letterSpacing: "-0.02em", color, whiteSpace: "nowrap", transform: `translateY(${(1 - nameIn) * 110}%)` }}>{name.text}</div>
          </div>
          {subtitle ? <Words text={subtitle} at={p.subtitleAt ?? p.urlAt ?? at + m.dur("base")} size={subPx / u} reveal="mask-up" stagger_ms={0} color={color} align="center" style={{ left: 0, width: L.w, top: ly + lockH + g2 + 20 * u, opacity: 0.85 }} /> : null}
        </div>
      </AbsoluteFill>
    );
  }
  return (
    <AbsoluteFill style={{ background: bg, transform: `scale(${1 + Math.max(0, groupScale - 0.95)})` }}>
      {logoFile ? (
        <div style={{ position: "absolute", left: L.cx - W / 2, top: y0, width: W, height: logoH, overflow: "hidden" }}>
          {logoColor ? (
            <div style={{ position: "absolute", width: W, height: logoH, background: logoColor, WebkitMaskImage: `url(${src(logoFile)})`, WebkitMaskSize: "contain", WebkitMaskRepeat: "no-repeat", WebkitMaskPosition: "center", transform: `translateY(${(1 - me) * 105}%)` }} />
          ) : (
            <img src={src(logoFile)} style={{ position: "absolute", width: W, height: logoH, objectFit: "contain", transform: `translateY(${(1 - me) * 105}%)` }} />
          )}
        </div>
      ) : wm?.text ? (
        <div style={{ position: "absolute", left: 0, width: L.w, top: y0, height: topH + 0.15 * wmPx, overflow: "hidden", textAlign: "center" }}>
          <div style={{ fontFamily: wm.family, fontWeight: wm.weight, fontStyle: wm.style, fontSize: wmPx, lineHeight: 1.2, color, whiteSpace: "nowrap", transform: `translateY(${(1 - me) * 115}%)` }}>{wm.text}</div>
        </div>
      ) : null}
      {title ? <Words text={title} at={at + (topH ? m.dur("micro") : 0)} reveal="mask-up" weight={p.titleWeight ?? titleWeight} size={p.titleSize} defaultSize="display" color={color} align="center" style={{ left: 0, width: L.w, top: y0 + topH + g1 }} /> : null}
      {subtitle ? <Words text={subtitle} at={p.subtitleAt ?? p.urlAt ?? at + m.dur("base")} size={subPx / u} reveal="mask-up" stagger_ms={0} color={color} align="center" style={{ left: 0, width: L.w, top: y0 + topH + g1 + (title ? titlePx * 1.12 : 0) + g2, opacity: 0.85 }} /> : null}
    </AbsoluteFill>
  );
};

export const WordmarkScene: React.FC<SceneProps> = (props) => <EndCardStack {...props} forceWordmark={!props.props.logo} />;

/** The end card's form: the logo build with shapes (Preamb-style) when the brand has a logo build and the shot sets
 *  no title, subtitle or wordmark; otherwise the stacked card. */
export const useStacked = (p: Record<string, any>, hasBuild: boolean) => !!(p.title || p.subtitle || p.wordmark || (p.logo && p.logo !== "build")) || !hasBuild;

export const moreScenes = {
  "ui-screens": UiScreens,
  "cards-pick": CardsPick,
  "typed-prompt": TypedPrompt,
  wordmark: WordmarkScene,
};
