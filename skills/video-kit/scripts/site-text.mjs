#!/usr/bin/env node
// site-text.mjs <url> --project P : the words of a page in two or three seconds, with no browser, so the directions can
// be written at once while the slower passes (section pictures, source, motion, recordings) run behind them.
// Writes P/site-text.md: the title and description, then the page's visible text in reading order, headings as #.
// A page that draws itself with JavaScript gives few words: it prints "thin", and the writer waits for the sections.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs, cli } from './lib/json.mjs';
import { isMain, projectDir } from './lib/paths.mjs';
import { scriptTimer } from './lib/timing.mjs';
import { get } from './site-motion.mjs';

const HELP = `usage: site-text.mjs <url> --project P [--out file] [--budget 8]
  the page's words by plain fetch (no browser): title, description, then the visible text with headings as #.
  Prints "ok site-text: N words -> file" or "ok site-text: thin (N words) -> file" (under 80 words: a page drawn by
  JavaScript; wait for site-sections) or "ok site-text: skipped (why)". Always exits 0.`;
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', copy: '©', times: '×' };
const decode = (s) => s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => {
  if (e[0] === '#') { const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ' '; }
  return ENT[e.toLowerCase()] ?? m;
});
const meta = (html, re) => { const m = re.exec(html); return m ? decode(m[1]).replace(/\s+/g, ' ').trim() : ''; };

/** HTML -> { title, description, text, words }. Pure, tested. */
export function pageText(html) {
  const src = String(html ?? '');
  const title = meta(src, /<title[^>]*>([\s\S]*?)<\/title>/i);
  const description = meta(src, /<meta[^>]+name=["']description["'][^>]*content=["']([^"']*)["']/i) || meta(src, /<meta[^>]+content=["']([^"']*)["'][^>]*name=["']description["']/i)
    || meta(src, /<meta[^>]+property=["']og:description["'][^>]*content=["']([^"']*)["']/i);
  let body = (/<body[^>]*>([\s\S]*)<\/body>/i.exec(src)?.[1] ?? src)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|svg|noscript|template|iframe|head)\b[\s\S]*?<\/\1>/gi, ' ');
  body = body
    .replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (m, n, t) => `\n\n${'#'.repeat(Math.min(3, Number(n)))} ${t.replace(/<[^>]+>/g, ' ')}\n\n`)
    .replace(/<(br|hr)\b[^>]*>/gi, '\n')
    .replace(/<\/(p|div|section|article|header|footer|main|li|ul|ol|tr|table|blockquote|figure|figcaption|nav|form|button|a)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  const lines = decode(body).split('\n').map((l) => l.replace(/[ \t\u00a0]+/g, ' ').trim()).filter(Boolean);
  const out = [];
  for (const l of lines) if (out[out.length - 1] !== l) out.push(l); // a line repeated right after itself (marquees, duplicated nav)
  const text = out.join('\n').replace(/\n(#+ )/g, '\n\n$1').trim();
  return { title, description, text, words: (text.match(/\S+/g) || []).length };
}

if (isMain(import.meta.url)) cli(async (argv) => {
  const a = parseArgs(argv);
  if (a.help || a.h || !a._[0]) { console.log(HELP); return; }
  const url = /^https?:\/\//.test(a._[0]) ? a._[0] : `https://${a._[0]}`;
  const proj = a.project ? projectDir(a.project) : null;
  const out = a.out ? path.resolve(a.out) : proj ? path.join(proj, 'site-text.md') : null;
  if (!out) { console.log(HELP); return; }
  const { done } = scriptTimer('site-text', argv, proj);
  const html = await get(url, Date.now() + (Number(a.budget) || 8) * 1000);
  if (!html) { done({ skipped: true }); console.log('ok site-text: skipped (the page did not answer a plain fetch; the sections capture will have its words)'); return; }
  const t = pageText(html);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, `<!-- ${url} -->\n${t.title ? `title: ${t.title}\n` : ''}${t.description ? `description: ${t.description}\n` : ''}\n${t.text}\n`);
  done({ words: t.words });
  console.log(`ok site-text: ${t.words < 80 ? `thin (${t.words} words)` : `${t.words} words`} -> ${out}`);
}, HELP);
