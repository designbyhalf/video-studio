/**
 * The studio page for one project: a persistent server (`serve`) and the `wait` command Claude runs in the background.
 *
 *   node studio.mjs serve --project Projects/<slug> [--port n] [--no-open] [--root dir] [--hours 12]
 *   node studio.mjs wait  <brief|brand|script|feedback|final> --project Projects/<slug> [--timeout min] [--fresh]
 *
 * serve   One page with a step rail. Streams events.jsonl and the project files to the page over SSE.
 *         Answers are written to Projects/<slug>/answers/<page>.json plus an `answered` event.
 *         Writes Projects/<slug>/.studio.json { port, pid, url } so hooks and `wait` can find it.
 *         A second `serve` for the same project prints the running page's URL and exits.
 * wait    Blocks until answers/<page>.json is newer than the request, prints a markdown summary, exits 0.
 *         The request is answers/<page>.request: made on the first wait, kept until answered, so a wait that
 *         timed out (exit 2) can simply run again and still sees an answer sent in between.
 *
 * Endpoints: GET /api/project (snapshot), GET /api/stream (SSE: snap, history, ev), POST /api/answer/<page>,
 * POST /api/text { edits: [{ shot, field, value }] } (change on-screen words and re-render those scenes; text-edit.mjs),
 * POST /api/notify (Claude Code Notification hook), GET /api/probe?p= (ffprobe), GET /api/thumbs?p=,
 * POST /api/upload?name=, GET /file?p=, GET /asset?p= (brand files), GET /api/ping.
 * Never requires npm packages. Listens on 127.0.0.1 only.
 */
import http from "node:http";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createTextJobs } from "./text-edit.mjs";
import { createBoardJobs } from "./board-edit-job.mjs";
import { IMAGE_EXT, IMAGE_MAX, IMAGE_COUNT } from "./attach.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const PAGES = ["brief", "brand", "script", "feedback", "final"];

const studioHome = () => process.env.VIDEO_STUDIO_HOME || path.join(os.homedir(), ".video-studio");

/** The only notification that raises the page's banner: a real permission prompt (the hook sends nothing else). */
export function wantsBanner(b = {}) {
  return String(b.notification_type || b.type || "").toLowerCase() === "permission_prompt";
}

/* ------------------------------------------------------------ security */

/**
 * Every request: Host must be this server (127.0.0.1:<port> or localhost:<port>), which stops DNS rebinding.
 * POSTs and the event stream: an Origin, when sent, must be this same host. Returns true when the request may go on.
 */
export function guard(req, res, port) {
  const okHosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  const host = String(req.headers.host || "").toLowerCase();
  let ok = okHosts.includes(host);
  const origin = req.headers.origin;
  if (ok && origin && (req.method !== "GET" || req.url.startsWith("/api/"))) {
    try { ok = okHosts.includes(new URL(origin).host.toLowerCase()) && new URL(origin).host.toLowerCase() === host; } catch { ok = false; }
  }
  if (!ok) { res.writeHead(403, { "Content-Type": "text/plain" }); res.end("forbidden"); }
  return ok;
}

/**
 * A file the page may read: it and its real path (after symlinks) inside one of `bases`, no dot-named folder or file
 * on the way (.studio.json, .env, .git, .ssh), and a regular file. Returns the path, or null.
 */
export function safeFile(f, bases) {
  const inside = (p, base) => p === base || p.startsWith(base + path.sep);
  let real;
  try { real = fs.realpathSync(f); } catch { return null; }
  const realBases = bases.filter(Boolean).map((b) => { try { return fs.realpathSync(b); } catch { return path.resolve(b); } });
  const hit = (p, list) => list.find((b) => inside(p, b));
  const base = hit(path.resolve(f), bases.filter(Boolean).map((b) => path.resolve(b))) || hit(real, realBases);
  const realBase = hit(real, realBases);
  if (!base || !realBase) return null;
  if (path.relative(realBase, real).split(path.sep).some((s) => s.startsWith("."))) return null;
  if (path.relative(base, path.resolve(f)).split(path.sep).some((s) => s.startsWith(".") && s !== "")) return null;
  try { return fs.statSync(real).isFile() ? path.resolve(f) : null; } catch { return null; }
}

const exists = (p) => { try { fs.accessSync(p); return true; } catch { return false; } };
const mtime = (p) => { try { return fs.statSync(p).mtimeMs; } catch { return 0; } };
const stamp = () => new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "").replace("T", "-");
const fmt = (t) => {
  if (t == null || Number.isNaN(t)) return "";
  const m = Math.floor(t / 60), s = t - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, "0")}`;
};

/* ------------------------------------------------------------ attached images */

/** Does the file's start match what its extension says it is? */
function isImage(buf, ext) {
  const at = (i, s) => buf.subarray(i, i + s.length).toString("latin1") === s;
  if (ext === "png") return at(0, "\x89PNG");
  if (ext === "jpg" || ext === "jpeg") return at(0, "\xff\xd8\xff");
  if (ext === "gif") return at(0, "GIF8");
  if (ext === "webp") return at(0, "RIFF") && at(8, "WEBP");
  const head = buf.toString("utf8").replace(/^\uFEFF/, "").trimStart();
  return head.startsWith("<") && /<svg[\s>]/i.test(head);
}

/** The `images` of a comment or request, keeping only real images directly in the project's public/uploads/. */
export function cleanImages(projectDir, list) {
  const dir = path.join(projectDir, "public", "uploads");
  const out = [];
  for (const x of Array.isArray(list) ? list : []) {
    const file = typeof x?.file === "string" ? x.file : "";
    const base = file.match(/^uploads\/([^/\\\u0000-\u001f]+)$/)?.[1];
    if (!base || !IMAGE_EXT.test(base)) continue;
    const full = safeFile(path.join(dir, base), [dir]);
    if (!full || fs.statSync(full).size > IMAGE_MAX) continue;
    out.push({ file: `uploads/${base}`, name: String(x.name || base).replace(/[\u0000-\u001f\u007f]+/g, " ").slice(0, 120) });
    if (out.length === IMAGE_COUNT) break;
  }
  return out;
}
const withImages = (projectDir, item) => {
  if (!item || typeof item !== "object" || !("images" in item)) return item;
  const { images, ...rest } = item;
  const clean = cleanImages(projectDir, images);
  return clean.length ? { ...rest, images: clean } : rest;
};
const imageLines = (item, projectDir) => (Array.isArray(item?.images) ? item.images : [])
  .map((i) => `  image: ${path.join(projectDir || "", "public", i.file)} (attached by the user: do with it what their words say, place it in the shot or take it as a reference)`);

/* ------------------------------------------------------------ ffmpeg / ffprobe */

/** $FFPROBE_PATH, a sibling of $FFMPEG_PATH, the full Homebrew build, then PATH. null when none is found. */
export function findBin(name) {
  const exe = process.platform === "win32" ? ".exe" : "";
  const env = process.env[`${name.toUpperCase()}_PATH`];
  const cands = [];
  const home = studioHome();
  if (env) cands.push(env);
  // What `tools.mjs check|install` recorded, first after the env override.
  try {
    const t = JSON.parse(fs.readFileSync(path.join(home, "tools.json"), "utf8"));
    const rec = name === "ffmpeg" ? (t.ffmpeg?.path || t.ffmpeg) : (t.ffprobe?.path || t.ffprobe);
    if (typeof rec === "string") cands.push(rec);
  } catch {}
  if (process.env.FFMPEG_PATH) cands.push(path.join(path.dirname(process.env.FFMPEG_PATH), name + exe));
  cands.push(`/opt/homebrew/opt/ffmpeg-full/bin/${name}`, `/opt/homebrew/bin/${name}`, `/usr/local/bin/${name}`);
  for (const d of (process.env.PATH || "").split(path.delimiter)) if (d) cands.push(path.join(d, name + exe));
  // What `tools.mjs install` puts in ~/.video-studio for people without a system ffmpeg.
  if (name === "ffmpeg") cands.push(path.join(home, "ffmpeg", "node_modules", "ffmpeg-static", `ffmpeg${exe}`));
  if (name === "ffprobe") cands.push(path.join(home, "ffmpeg", "node_modules", "ffprobe-static", "bin", process.platform, process.arch, `ffprobe${exe}`));
  return cands.find((c) => { try { fs.accessSync(c, fs.constants.X_OK); return fs.statSync(c).isFile(); } catch { return false; } }) || null;
}
const run = (cmd, args) => new Promise((res) => execFile(cmd, args, { maxBuffer: 1 << 24 }, (e, out) => res(e ? null : out)));

/* ------------------------------------------------------------ events */

export function appendEvent(projectDir, ev) {
  const line = JSON.stringify({ ts: new Date().toISOString(), ...ev });
  fs.mkdirSync(projectDir, { recursive: true });
  fs.appendFileSync(path.join(projectDir, "events.jsonl"), line + "\n");
}

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

/* ------------------------------------------------------------ summaries (what `wait` prints) */

const list = (v) => (Array.isArray(v) ? v.join(", ") : v);
export function summarise(page, a, snap = {}) {
  const L = [];
  if (a.mode === "chat") {
    return `# ${page}: the user chose chat\n\nThe user pressed "Use chat instead" on the ${page} page. Ask the ${page} questions in chat (buttons where possible) instead of the page.`;
  }
  if (page === "brief") {
    L.push("# New video brief", "");
    for (const [k, v] of Object.entries(a.brief || a)) if (!["page", "at", "mode"].includes(k) && v !== "" && v != null && (!Array.isArray(v) || v.length)) L.push(`- **${k}:** ${list(v)}`);
    return L.join("\n");
  }
  if (page === "brand") {
    L.push(`# Brand, direction and music: ${a.decision === "changes" ? "CHANGES REQUESTED" : "APPROVED"}`, "");
    const dir = (snap.directions || []).find((d) => d.id === a.direction);
    if (a.direction != null) L.push(`- **Direction:** ${dir ? `${dir.name} (${a.direction})` : a.direction}${dir?.recommended ? " (the recommended one)" : ""}`);
    if (a.track) L.push(`- **Music:** ${a.track.title || a.track.id}${a.track.changed ? " (changed from the pick)" : " (kept the pick)"}`);
    for (const e of a.edits || []) L.push(`- Change colour ${e.name}: ${e.from} -> ${e.to}`);
    for (const c of a.removedColors || []) L.push(`- Remove colour ${c.name} ${c.hex}`);
    for (const c of a.addedColors || []) L.push(`- Add colour ${c.name || "(no name)"} ${c.hex}`);
    for (const u of a.uploads || []) L.push(`- Uploaded ${u.file}: add it to brand.json`);
    if (a.colors) L.push("", `Final colours (apply to brand.json): ${a.colors.map((c) => `${c.name} ${c.hex}`).join(", ")}`);
    if (a.general?.trim()) L.push("", `Note: ${a.general.trim()}`);
    return L.join("\n");
  }
  if (page === "script" && (a.text != null || a.decision === "note")) {
    if (a.text != null) {
      L.push("# Script edited on the build page", "", "The on-screen words as the user left them (a beat's words were one line each; a beat may now span two lines). Rebuild only the shots whose words changed:", "", "```", a.text, "```");
      if (a.previous != null) L.push("", "Before:", "", "```", a.previous, "```");
    }
    else L.push("# Note on the build" + (a.id ? ` (script request ${a.id})` : "") + (a.shot != null ? `, about shot ${a.shot}` : ""));
    if (a.general?.trim()) L.push("", `Note: ${a.general.trim()}`);
    L.push(...imageLines(a, snap.projectDir));
    return L.join("\n");
  }
  if (page === "script") {
    L.push(`# Script: ${a.decision === "changes" ? "CHANGES REQUESTED" : "APPROVED"}`, "");
    for (const e of a.edits || []) L.push(`- Scene ${e.beat} ${e.field === "story" ? "story" : "on-screen words"}: "${e.from}" -> "${e.to}"`);
    for (const [k, v] of Object.entries(a.notes || {})) if (v?.trim()) L.push(`- Note on scene ${k}: ${v.trim()}`);
    if (a.general?.trim()) L.push("", `Note: ${a.general.trim()}`);
    if (!(a.edits || []).length && !Object.values(a.notes || {}).some((v) => v?.trim()) && !a.general?.trim()) L.push("Approved as written.");
    return L.join("\n");
  }
  if (page === "feedback") {
    L.push(a.action === "final" ? `# Make the final video (${a.video || "latest preview"})` : `# Notes on ${a.video || "the preview"}`, "");
    (a.comments || []).forEach((c, i) => L.push(`${c.n ?? i + 1}. ${c.by === "claude" ? "(Claude's note, kept by the user) " : ""}[${c.t == null ? "whole video" : c.t2 != null ? `${fmt(c.t)}-${fmt(c.t2)}` : fmt(c.t)}]${c.shot_id != null ? ` (shot ${c.shot_id}${c.shot ? `, ${c.shot}` : ""})` : c.beat ? ` (beat ${c.beat})` : ""} ${c.text}`, ...imageLines(c, snap.projectDir)));
    if (a.general?.trim()) L.push("", `General: ${a.general.trim()}`);
    if (a.dismissed_claude_notes?.length) L.push("", `The user removed these of Claude's notes (don't fix them): ${a.dismissed_claude_notes.join(", ")}`);
    if (a.action === "final") L.push((a.comments || []).length ? "\nApply these small notes in the final render." : "No notes: render the final video at full quality.");
    else if (!(a.comments || []).length) L.push("No comments.");
    return L.join("\n");
  }
  if (page === "final") {
    if (a.action === "format") return `# Make another format\n\n- **Ratios:** ${list(a.ratios)}\n\nLay each one out on its own (not a crop of the 16:9).`;
    return `# Final: ${a.action || "done"}`;
  }
  return `# ${page}\n\n${JSON.stringify(a, null, 2)}`;
}

/* ------------------------------------------------------------ the project snapshot */

function listBrands(root) {
  const out = [];
  const add = (folder) => {
    let j = null;
    try { j = JSON.parse(fs.readFileSync(path.join(folder, "brand.json"), "utf8")); } catch {}
    if (!j && !exists(path.join(folder, "BRAND.md"))) return;
    out.push({ slug: path.basename(folder), name: j?.name || path.basename(folder), status: j?.status || (j ? "draft" : "kit") });
  };
  const d = path.join(root, "brands");
  if (exists(d)) for (const e of fs.readdirSync(d, { withFileTypes: true })) if (e.isDirectory() || e.isSymbolicLink()) add(path.join(d, e.name));
  if (exists(path.join(root, "Brand"))) add(path.join(root, "Brand"));
  const seen = new Set();
  return out.filter((b) => b.slug !== "example" && !seen.has(b.name) && seen.add(b.name));
}

function makeSnapshotter(projectDir, root) {
  const last = new Map(); // file -> last good parsed value (writers may be mid-write)
  let unsettled = false;
  const readJson = (rel) => {
    const f = path.join(projectDir, rel);
    if (!exists(f)) { last.delete(rel); return null; }
    try { const v = JSON.parse(fs.readFileSync(f, "utf8")); last.set(rel, v); return v; } catch { return last.get(rel) ?? null; }
  };
  const readText = (rel) => { try { return fs.readFileSync(path.join(projectDir, rel), "utf8"); } catch { return null; } };
  const outFiles = () => {
    const d = path.join(projectDir, "out");
    if (!exists(d)) return [];
    // Leave out files still being written (changed in the last 1.5 s, or temp names); the poll looks again.
    const now = Date.now();
    return fs.readdirSync(d).filter((f) => /\.(mp4|mov|webm)$/i.test(f) && !/\.(tmp|part)\b|\.tmp\./i.test(f)).map((f) => {
      const st = fs.statSync(path.join(d, f));
      if (now - st.mtimeMs < 1500 || st.size === 0) { unsettled = unsettled || now - st.mtimeMs < 60000; return null; }
      return { name: f, file: path.relative(root, path.join(d, f)), mtime: st.mtimeMs, size: st.size };
    }).filter(Boolean).sort((a, b) => b.mtime - a.mtime);
  };
  const timings = () => {
    const g = (() => { try { return JSON.parse(fs.readFileSync(path.join(studioHome(), "timings.json"), "utf8")); } catch { return null; } })();
    return { global: g, project: readJson("timeline.json") };
  };
  const watched = ["brief.json", "brand.json", "directions.json", "script.json", "music/track.json", "music/alternatives.json", "music/candidates.json", "state.json", "credits.txt", "music/credits.txt", "timeline.json", "video.json", "shots.json", "review-notes.json", "review.json", "board.json"];
  const signature = () => {
    const parts = watched.map((f) => mtime(path.join(projectDir, f)));
    const ans = path.join(projectDir, "answers");
    if (exists(ans)) for (const f of fs.readdirSync(ans).sort()) parts.push(f, mtime(path.join(ans, f)));
    const out = path.join(projectDir, "out");
    if (exists(out)) for (const f of fs.readdirSync(out).sort()) parts.push(f, mtime(path.join(out, f)));
    const mu = path.join(projectDir, "music");
    if (exists(mu)) parts.push(fs.readdirSync(mu).sort().join(","));
    const st = path.join(projectDir, "out", "stills");
    if (exists(st)) for (const f of fs.readdirSync(st).sort()) parts.push(f, mtime(path.join(st, f)));
    return parts.join("|");
  };
  const build = () => {
    unsettled = false;
    const track = readJson("music/track.json");
    let alternatives = track?.alternatives || readJson("music/alternatives.json") || readJson("music/candidates.json") || [];
    if (!Array.isArray(alternatives)) alternatives = alternatives.alternatives || alternatives.tracks || [];
    alternatives = alternatives.filter((t) => t && (!track || String(t.id) !== String(track.id)));
    // Claude's own options stay at four; tracks found by a "Find tracks" request (named by state.json music_search.added,
    // or carrying their `query`) come on top of those.
    const searched = new Set([].concat(readJson("state.json")?.music_search?.added || []).map(String));
    const isFound = (t) => !!t.query || searched.has(String(t.id));
    alternatives = [...alternatives.filter((t) => !isFound(t)).slice(0, 4), ...alternatives.filter(isFound)];
    // Every option should be playable on the page: when a track names no sound but its file is already in
    // music/ (<id>.mp3 and the like), point at it.
    const withSound = (t) => {
      if (!t || t.file || t.preview || t.preview_url || t.preview_file || t.audio) return t;
      const hit = ["mp3", "m4a", "wav", "ogg"].map((x) => `music/${t.id}.${x}`).find((rel) => exists(path.join(projectDir, rel)));
      return hit ? { ...t, file: hit } : t;
    };
    alternatives = alternatives.map(withSound);
    const answers = {};
    for (const p of PAGES) {
      const a = readJson(`answers/${p}.json`);
      if (a) answers[p] = a;
    }
    // A page is pending while its request is newer than its answer (wait removes the request once it hands over).
    const pending = PAGES.filter((p) => {
      const r = mtime(path.join(projectDir, "answers", `${p}.request`));
      return r && r > mtime(path.join(projectDir, "answers", `${p}.json`));
    });
    const brand = readJson("brand.json");
    const out = outFiles();
    const previews = out.filter((f) => /^preview/i.test(f.name));
    const latest = previews.find((f) => f.name === "preview-latest.mp4") || previews[0] || null;
    const finals = out.filter((f) => /^final/i.test(f.name));
    let directions = readJson("directions.json");
    if (directions && !Array.isArray(directions)) directions = directions.directions || [];
    return {
      slug: path.basename(projectDir),
      project: path.relative(root, projectDir) || ".",
      brief: readJson("brief.json"),
      // answers/brief-prefill.json, written by the director from the /start chat: { idea?, url?, brand?, type?, format?, length_s?, sound?, references?, footage? }
      briefPrefill: readJson("answers/brief-prefill.json"),
      brand,
      directions,
      script: readJson("script.json"),
      track: withSound(track),
      alternatives,
      state: readJson("state.json"),
      stateMtime: mtime(path.join(projectDir, "state.json")),
      video: readJson("video.json"),
      shots: readJson("shots.json"),
      reviewNotes: readJson("review.json") || readJson("review-notes.json"),
      credits: readText("credits.txt") || readText("music/credits.txt"),
      answers,
      musicRequest: readJson("answers/music-request.json"),
      // Every script request, with the shot and image a storyboard row sent.
      scriptRequests: (() => { const r = readJson("answers/script-requests.json"); return Array.isArray(r) ? r : []; })(),
      questions: (() => { const q = readJson("answers/questions.json"); return Array.isArray(q) ? q : []; })(),
      pending,
      previews,
      // Still frames from render.mjs --stills, one per scene, as they appear (half-written files left out).
      stills: (() => {
        const d = path.join(projectDir, "out", "stills");
        if (!exists(d)) return [];
        const now = Date.now();
        return fs.readdirSync(d).filter((f) => /\.(png|jpe?g|webp)$/i.test(f)).map((f) => {
          const m = mtime(path.join(d, f));
          if (now - m < 800) { unsettled = true; return null; }
          return { file: path.relative(root, path.join(d, f)), name: f, scene: Number(f.match(/(\d+)/)?.[1]) || null, mtime: m };
        }).filter(Boolean).sort((a, b) => (a.scene ?? 1e9) - (b.scene ?? 1e9) || a.name.localeCompare(b.name));
      })(),
      // The kit sheet and the dailies contact sheet the Build page shows (served by /file like the rest of the project).
      kitSheet: (() => { const f = path.join(projectDir, "out", "kit-sheet.png"); const m = mtime(f); return m ? { file: path.relative(root, f), mtime: m } : null; })(),
      look: (() => { const f = path.join(projectDir, "out", "look.jpg"); const m = mtime(f); return m ? { file: path.relative(root, f), mtime: m } : null; })(),
      dailies: (() => { const f = path.join(projectDir, "out", "dailies.jpg"); const m = mtime(f); return m ? { file: path.relative(root, f), mtime: m } : null; })(),
      board: readJson("board.json"),
      scriptMtime: mtime(path.join(projectDir, "script.json")),
      preview: latest,
      finals,
      timings: timings(),
      ffprobe: !!findBin("ffprobe"),
      brands: answers.brief ? [] : listBrands(root),
    };
  };
  return { build, signature, unsettled: () => unsettled };
}

/* ------------------------------------------------------------ http helpers */

const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".mp4": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".m4a": "audio/mp4", ".ogg": "audio/ogg", ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".otf": "font/otf", ".pdf": "application/pdf", ".txt": "text/plain; charset=utf-8" };

export function sendFile(req, res, file, { download = false } = {}) {
  const stat = fs.statSync(file);
  const type = TYPES[path.extname(file).toLowerCase()] || "application/octet-stream";
  const head = { "Cache-Control": "no-store", "Content-Type": type, "Accept-Ranges": "bytes" };
  // An SVG opened on its own must not run its scripts as this page.
  if (type === "image/svg+xml") head["Content-Security-Policy"] = "sandbox";
  if (download) head["Content-Disposition"] = `attachment; filename="${path.basename(file).replace(/"/g, "")}"`;
  const range = req.headers.range?.match(/bytes=(\d*)-(\d*)/);
  if (range && stat.size) {
    const start = range[1] ? Number(range[1]) : Math.max(0, stat.size - Number(range[2] || 0));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), stat.size - 1) : stat.size - 1;
    if (!(start <= end) || start >= stat.size) { res.writeHead(416, { "Content-Range": `bytes */${stat.size}` }); return res.end(); }
    res.writeHead(206, { ...head, "Content-Range": `bytes ${start}-${end}/${stat.size}`, "Content-Length": end - start + 1 });
    fs.createReadStream(file, { start, end }).pipe(res);
  } else {
    res.writeHead(200, { ...head, "Content-Length": stat.size });
    fs.createReadStream(file).pipe(res);
  }
}
const json = (res, obj, code = 200) => { res.writeHead(code, { "Content-Type": TYPES[".json"], "Cache-Control": "no-store" }); res.end(JSON.stringify(obj)); };
async function body(req, limit = 4 << 20) {
  let raw = "";
  for await (const c of req) { raw += c; if (raw.length > limit) throw new Error("too large"); }
  return raw;
}

export const pageHtml = (mode, title) => `<!doctype html>
<html lang="en" data-theme="${process.env.STUDIO_THEME || ""}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Brygada+1918:ital,wght@0,400..700;1,400..700&family=Familjen+Grotesk:ital,wght@0,400..700;1,400..700&display=swap">
<link rel="stylesheet" href="/ui/studio.css">
<script>try{var t=localStorage.getItem("studio-theme");if(t)document.documentElement.dataset.theme=t}catch(e){}</script>
</head>
<body data-mode="${mode}">
<div id="app"></div>
<script type="module" src="/ui/${mode === "serve" ? "app" : mode}.js"></script>
</body>
</html>`;

/* ------------------------------------------------------------ thumbnails for the feedback timeline */

const thumbCache = new Map(); // key -> { dir, data }
export async function thumbsFor(video) {
  const key = crypto.createHash("sha1").update(`${video}:${mtime(video)}`).digest("hex").slice(0, 12);
  if (thumbCache.has(key)) return thumbCache.get(key).data;
  const probeBin = findBin("ffprobe"), ffmpeg = findBin("ffmpeg");
  const probe = probeBin ? await run(probeBin, ["-v", "error", "-show_entries", "format=duration:stream=width,height", "-of", "json", video]) : null;
  const info = probe ? JSON.parse(probe) : {};
  const duration = Number(info.format?.duration) || 0;
  const v = (info.streams || []).find((s) => s.width);
  let thumbs = [];
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "studio-thumbs-"));
  if (duration && ffmpeg) {
    const count = Math.max(8, Math.min(40, Math.round(duration / 1.5)));
    const ok = await run(ffmpeg, ["-v", "error", "-i", video, "-vf", `fps=${count}/${duration},scale=-2:120`, "-frames:v", String(count), "-q:v", "5", path.join(dir, "t%03d.jpg")]);
    thumbs = ok === null ? [] : fs.readdirSync(dir).filter((f) => f.endsWith(".jpg")).sort().map((f) => `/thumbs/${key}/${f}`);
  }
  const data = { duration, width: v?.width, height: v?.height, thumbs };
  thumbCache.set(key, { dir, data });
  return data;
}
export function thumbFile(urlPath) {
  const [, , key, f] = urlPath.split("/");
  const c = thumbCache.get(key);
  if (!c) return null;
  const file = path.join(c.dir, path.basename(f || ""));
  return exists(file) ? file : null;
}
export function cleanThumbs() { for (const { dir } of thumbCache.values()) fs.rmSync(dir, { recursive: true, force: true }); }

export async function probe(file) {
  const bin = findBin("ffprobe");
  if (!bin) return { checked: false, reason: "ffprobe isn't installed, so the sound couldn't be checked." };
  const out = await run(bin, ["-v", "error", "-show_entries", "stream=codec_type,width,height:format=duration", "-of", "json", file]);
  if (!out) return { checked: false, reason: "ffprobe couldn't read this file." };
  const info = JSON.parse(out);
  const s = info.streams || [];
  const v = s.find((x) => x.codec_type === "video");
  return { checked: true, audio: s.some((x) => x.codec_type === "audio"), video: !!v, width: v?.width, height: v?.height, duration: Number(info.format?.duration) || 0 };
}

/* ------------------------------------------------------------ serve */

export async function serve({ root, project, port = 4321, noOpen = false, hours = 12, textRunner, exitOnStop = true }) {
  const PROJECT = path.resolve(root, project);
  if (!exists(PROJECT)) fs.mkdirSync(PROJECT, { recursive: true });
  const discovery = path.join(PROJECT, ".studio.json");

  // One server per project: if one is already up, hand back its address.
  const prev = (() => { try { return JSON.parse(fs.readFileSync(discovery, "utf8")); } catch { return null; } })();
  if (prev?.url) {
    const alive = await new Promise((res) => {
      const r = http.get(`${prev.url}api/ping`, { timeout: 800 }, (x) => { x.resume(); res(x.statusCode === 200); });
      r.on("error", () => res(false)); r.on("timeout", () => { r.destroy(); res(false); });
    });
    if (alive) { console.log(`Studio page (already running): ${prev.url}`); return; }
  }

  const snapper = makeSnapshotter(PROJECT, root);
  let snap = snapper.build();
  let sig = snapper.signature();
  const clients = new Set();
  const send = (res, event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const broadcast = (event, data) => { for (const c of clients) send(c, event, data); };

  // events.jsonl: polled by size (fs.watch is unreliable on iCloud folders), partial lines held until complete.
  const evFile = path.join(PROJECT, "events.jsonl");
  const history = [];
  let offset = 0, partial = "";
  const readEvents = () => {
    let size;
    try { size = fs.statSync(evFile).size; } catch { return; }
    if (size < offset) { offset = 0; partial = ""; history.length = 0; broadcast("history", []); }
    if (size === offset) return;
    const fd = fs.openSync(evFile, "r");
    const buf = Buffer.alloc(size - offset);
    fs.readSync(fd, buf, 0, buf.length, offset);
    fs.closeSync(fd);
    offset = size;
    const text = partial + buf.toString("utf8");
    const lines = text.split("\n");
    partial = lines.pop();
    for (const line of lines) {
      if (!line.trim()) continue;
      let ev;
      try { ev = JSON.parse(line); } catch { continue; }
      history.push(ev);
      if (history.length > 2000) history.shift();
      broadcast("ev", ev);
    }
  };
  readEvents();
  const poll = setInterval(() => {
    readEvents();
    const s = snapper.signature();
    if (s !== sig || snapper.unsettled()) { sig = s; snap = snapper.build(); broadcast("snap", snap); }
  }, 300);
  const beat = setInterval(() => { for (const c of clients) c.write(": ping\n\n"); }, 15000);

  // Files the page may read: anything in the studio folder or the project, plus the exact music files track.json names.
  // Files the page may read: the project, the brand folders, Output/ and Assets/ (never the whole root, which can be
  // the home folder), plus the exact music files track.json names.
  const allowed = (f) => {
    if (safeFile(f, [PROJECT, path.join(root, "brands"), path.join(root, "Brand"), path.join(root, "Output"), path.join(root, "Assets")])) return true;
    const named = [snap.track, ...(snap.alternatives || [])].filter(Boolean).flatMap((t) => [t.file, t.preview, t.audio]).filter(Boolean).map((p) => path.resolve(PROJECT, p));
    return named.includes(path.resolve(f)) && fs.existsSync(f) && fs.statSync(f).isFile();
  };
  // Brand files: relative to the project, its public/ folder, then brands/<slug>/ and Brand/.
  const brandBases = () => {
    const s = snap.brand?.slug;
    // Brand/ (the studio owner's own kit) only when it is this brand, so another brand never borrows its logo.
    const own = (() => { try { const j = JSON.parse(fs.readFileSync(path.join(root, "Brand", "brand.json"), "utf8")); return j.slug === s || (j.name && j.name === snap.brand?.name); } catch { return false; } })();
    return [PROJECT, path.join(PROJECT, "public"), snap.brand?.dir && path.resolve(root, snap.brand.dir), s && path.join(root, "brands", s), own && path.join(root, "Brand")].filter(Boolean);
  };

  // Text edits from the Feedback page: one job at a time, the commands from argv arrays (text-edit.mjs).
  const textJobs = createTextJobs({
    projectDir: PROJECT, ...(textRunner ? { runner: textRunner } : {}),
    emit: (kind, msg, extra = {}) => { appendEvent(PROJECT, { step: "text", kind, msg, ...extra }); readEvents(); },
  });

  // Keyframe and layer edits (board.json): the same protections, one job at a time (board-edit-job.mjs).
  const boardJobs = createBoardJobs({
    projectDir: PROJECT, ...(textRunner ? { runner: textRunner } : {}), otherBusy: () => textJobs.busy(),
    emit: (kind, msg, extra = {}) => { appendEvent(PROJECT, { step: "text", kind, msg, ...extra }); readEvents(); },
  });

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://x");
      const p = url.pathname;
      if (!guard(req, res, server.address().port)) return;
      if (p === "/") { res.writeHead(200, { "Cache-Control": "no-store", "Content-Type": TYPES[".html"] }); return res.end(pageHtml("serve", "Studio")); }
      if (p === "/api/ping") return json(res, { ok: true, project: snap.project });
      if (p === "/api/project") return json(res, snap);
      if (p === "/api/stream") {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
        res.write("retry: 1000\n\n");
        send(res, "snap", snap);
        send(res, "history", history);
        clients.add(res);
        req.on("close", () => clients.delete(res));
        return;
      }
      if (p.startsWith("/ui/")) {
        const f = path.join(HERE, path.basename(p));
        if (exists(f) && !f.endsWith(".mjs")) return sendFile(req, res, f);
      }
      if (p.startsWith("/thumbs/")) { const f = thumbFile(p); if (f) return sendFile(req, res, f); }
      if (p === "/file" || p === "/asset") {
        const q = url.searchParams.get("p") || "";
        let f = null;
        if (p === "/asset") f = path.isAbsolute(q) ? null : brandBases().map((b) => safeFile(path.resolve(b, q), [b])).find(Boolean);
        else f = path.resolve(root, q);
        if (f && (p === "/asset" || allowed(f))) return sendFile(req, res, f, { download: url.searchParams.has("download") });
        res.writeHead(404); return res.end("not found");
      }
      if (p === "/api/probe") {
        const f = path.resolve(root, url.searchParams.get("p") || "");
        if (!allowed(f) || !exists(f)) return json(res, { checked: false, reason: "File not found." }, 404);
        return json(res, await probe(f));
      }
      if (p === "/api/thumbs") {
        const f = path.resolve(root, url.searchParams.get("p") || "");
        if (!allowed(f) || !exists(f)) return json(res, { error: "not found" }, 404);
        const fbDir = path.join(PROJECT, "feedback");
        const hist = [];
        if (exists(fbDir)) for (const n of fs.readdirSync(fbDir).filter((n) => n.endsWith(".json")).sort().reverse()) {
          try { const r = JSON.parse(fs.readFileSync(path.join(fbDir, n), "utf8")); if (r?.comments?.length || r?.general) hist.push({ video: r.video || "", at: r.at || "", comments: r.comments || [], general: r.general || "" }); } catch {}
        }
        return json(res, { ...(await thumbsFor(f)), history: hist });
      }
      if (p === "/api/notify" && req.method === "POST") {
        let b = {};
        try { b = JSON.parse((await body(req)) || "{}"); } catch {}
        // {clear:true} lowers the banner. Anything else is a Claude Code Notification hook payload. Only a permission
        // prompt raises it; everything else (idle, questions, any other type) is ignored.
        if (!b.clear && !wantsBanner(b)) return json(res, { ok: true, ignored: b.notification_type || b.type || "no type" });
        if (b.clear) appendEvent(PROJECT, { step: snap.state?.step || "", kind: "clear", who: "chat", msg: "" });
        else appendEvent(PROJECT, { step: snap.state?.step || "", kind: "notification", who: "chat", msg: b.message || b.msg || b.title || "Claude needs your answer in chat.", type: b.notification_type || b.type || undefined });
        readEvents();
        return json(res, { ok: true });
      }
      if (p === "/api/upload" && req.method === "POST") {
        // kind=image (an image attached to a comment or a shot): images only, smaller, and the bytes must match.
        const image = url.searchParams.get("kind") === "image";
        const OK = image ? IMAGE_EXT : /\.(svg|png|jpe?g|webp|gif|pdf|ai|eps|woff2?|ttf|otf|mp4|mov|mp3|wav)$/i;
        const max = image ? IMAGE_MAX : 80 * 1024 * 1024;
        const tooBig = () => { res.writeHead(413); res.end(`${image ? "Images" : "Files"} up to ${max >> 20} MB.`); };
        const asked = path.basename(url.searchParams.get("name") || "").replace(/[^\w.\- ]+/g, "").trim();
        if (!asked || !OK.test(asked)) { res.writeHead(400); return res.end("That file type isn't supported here."); }
        // Never a dot file (the page could not read it back), and always something before the extension.
        const ext = asked.slice(asked.lastIndexOf("."));
        let stem = asked.slice(0, -ext.length).replace(/^[.\s]+/, "").slice(0, 80).trim() || (image ? "image" : "file");
        if (image) stem = stem.replace(/ +/g, "-");
        if (Number(req.headers["content-length"]) > max) { req.resume(); return tooBig(); }
        const chunks = []; let size = 0;
        for await (const c of req) { size += c.length; if (size <= max) chunks.push(c); }
        if (size > max) return tooBig();
        const data = Buffer.concat(chunks);
        if (image && !isImage(data, ext.slice(1).toLowerCase())) { res.writeHead(400); return res.end("That file isn't an image of that type."); }
        const dir = path.join(PROJECT, "public", "uploads");
        await fsp.mkdir(dir, { recursive: true });
        // "wx" never writes over a file or through a link, also when two uploads of one name arrive together.
        let file = path.join(dir, stem + ext);
        for (let n = 2; ; n++) {
          try { await fsp.writeFile(file, data, { flag: "wx" }); break; }
          catch (e) { if (e.code !== "EEXIST" || n > 999) throw e; file = path.join(dir, `${stem}-${n}${ext}`); }
        }
        return json(res, { ok: true, file: path.relative(PROJECT, file).split(path.sep).join("/") });
      }
      if (p === "/api/board-edit" && req.method === "POST") {
        let b;
        try { b = JSON.parse((await body(req, 1 << 20)) || "{}"); } catch { return json(res, { ok: false, rerender: [], errors: ["The request wasn't JSON."] }, 400); }
        const r = await boardJobs.submit(Array.isArray(b?.edits) ? b.edits : b && b.shot != null ? [b] : []);
        return json(res, r.body, r.code);
      }
      if (p === "/api/text" && req.method === "POST") {
        let b;
        try { b = JSON.parse((await body(req, 1 << 20)) || "{}"); } catch { return json(res, { ok: false, errors: [{ error: "The request wasn't JSON." }] }, 400); }
        if (boardJobs.busy()) return json(res, { ok: false, error: "The motion is being changed. Try again in a moment." }, 409);
        const r = textJobs.submit(Array.isArray(b?.edits) ? b.edits : b && b.shot != null ? [b] : []);
        return json(res, r.body, r.code);
      }
      if (p === "/api/question" && req.method === "POST") {
        let b;
        try { b = JSON.parse((await body(req, 8192)) || "{}"); } catch { return json(res, { ok: false, error: "The request wasn't JSON." }, 400); }
        const list = readQuestions(PROJECT);
        const q = list.find((x) => x.id === b?.id);
        if (!q) return json(res, { ok: false, error: "No such question." }, 404);
        if (q.status !== "open") return json(res, { ok: false, error: "That question was already answered." }, 409);
        if (!plain(b.answer, 2000)) return json(res, { ok: false, error: "Use plain words, up to 2000 characters." }, 400);
        if (b.option != null && !(q.options || []).includes(b.option)) return json(res, { ok: false, error: "That isn't one of the options." }, 400);
        Object.assign(q, { status: "answered", answer: b.answer.trim(), ...(b.option != null ? { option: b.option } : {}), answered_at: new Date().toISOString() });
        writeAtomic(questionsFile(PROJECT), JSON.stringify(list, null, 2));
        appendEvent(PROJECT, { step: "question", kind: "answered", who: "user", msg: "You answered Claude's question" });
        readEvents();
        snap = snapper.build(); sig = snapper.signature(); broadcast("snap", snap);
        return json(res, { ok: true });
      }
      if (p === "/api/music-request" && req.method === "POST") {
        let b;
        try { b = JSON.parse((await body(req, 4096)) || "{}"); } catch { return json(res, { ok: false, error: "The request wasn't JSON." }, 400); }
        const q = typeof b?.query === "string" ? b.query.replace(/\s+/g, " ").trim() : "";
        if (!q) return json(res, { ok: false, error: "Say what kind of music you want." }, 400);
        if (q.length > 200 || /[\u0000-\u001f\u007f]/.test(q)) return json(res, { ok: false, error: "Use plain words, up to 200 characters." }, 400);
        const r = { id: `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, query: q, ts: new Date().toISOString() };
        writeAtomic(path.join(PROJECT, "answers", "music-request.json"), JSON.stringify(r, null, 2));
        appendEvent(PROJECT, { step: "music", kind: "answered", who: "user", msg: `You asked for other music: ${q}` });
        readEvents();
        snap = snapper.build(); sig = snapper.signature(); broadcast("snap", snap);
        return json(res, { ok: true, id: r.id });
      }
      const m = p.match(/^\/api\/answer\/([a-z]+)$/);
      if (m && req.method === "POST") {
        const page = m[1];
        if (!PAGES.includes(page)) return json(res, { error: `unknown page ${page}` }, 400);
        const a = { ...JSON.parse((await body(req)) || "{}"), page, at: new Date().toISOString() };
        // Attached images are only ever real files in public/uploads/, whatever the request says.
        if (page === "feedback" && Array.isArray(a.comments)) a.comments = a.comments.map((c) => withImages(PROJECT, c));
        if (page === "script" && "images" in a) a.images = cleanImages(PROJECT, a.images);
        if (page === "brief" && a.mode !== "chat" && a.brief) {
          a.brief.slug = path.basename(PROJECT);
          writeAtomic(path.join(PROJECT, "brief.json"), JSON.stringify(a.brief, null, 2));
        }
        if (page === "feedback" && a.mode !== "chat") {
          const base = `${path.basename(a.video || "preview").replace(/\.[^.]+$/, "")}-${stamp()}`;
          writeAtomic(path.join(PROJECT, "feedback", `${base}.json`), JSON.stringify(a, null, 2));
          writeAtomic(path.join(PROJECT, "feedback", `${base}.md`), summarise(page, a, { ...snap, projectDir: PROJECT }) + "\n");
        }
        // Script requests ("Edit script" chat): answers/script.json holds the latest; every one is also kept in
        // answers/script-requests.json [{ id, text, ts }] so a second request never overwrites an unread first.
        if (page === "script" && a.decision === "note" && String(a.general || "").trim()) {
          const f = path.join(PROJECT, "answers", "script-requests.json");
          const list = (() => { try { const x = JSON.parse(fs.readFileSync(f, "utf8")); return Array.isArray(x) ? x : []; } catch { return []; } })();
          a.id = String(a.id || `s${Date.now().toString(36)}`).slice(0, 40);
          a.ts = a.ts || a.at;
          list.push({ id: a.id, text: String(a.general).trim(), ts: a.ts, at: a.at, ...(a.shot != null ? { shot: a.shot } : {}), ...(a.images?.length ? { images: a.images } : {}) });
          writeAtomic(f, JSON.stringify(list, null, 2));
        }
        writeAtomic(path.join(PROJECT, "answers", `${page}.json`), JSON.stringify(a, null, 2));
        const words = { brief: "You sent the brief", brand: "You approved the brand, direction and music", script: "You approved the script", feedback: a.action === "final" ? "You asked for the final video" : "You sent your notes", final: "You asked for another format" };
        appendEvent(PROJECT, { step: page, kind: "answered", who: "user", msg: a.mode === "chat" ? "You chose to answer in chat" : (a.decision === "changes" ? "You sent changes" : page === "script" && a.images?.length ? "You added an image" : words[page]) });
        readEvents();
        snap = snapper.build(); sig = snapper.signature(); broadcast("snap", snap);
        return json(res, { ok: true });
      }
      res.writeHead(404); res.end("not found");
    } catch (e) {
      if (!res.headersSent) res.writeHead(500, { "Content-Type": "text/plain" });
      res.end(String(e.message || e));
    }
  });

  const cleanup = () => {
    clearInterval(poll); clearInterval(beat);
    try { const d = JSON.parse(fs.readFileSync(discovery, "utf8")); if (d.pid === process.pid) fs.rmSync(discovery); } catch {}
    cleanThumbs();
  };
  if (exitOnStop) {
    for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { cleanup(); process.exit(0); });
    setTimeout(() => { cleanup(); process.exit(0); }, hours * 3600 * 1000).unref();
  }
  let ready;
  const listening = new Promise((r) => (ready = r));

  server.on("listening", () => {
    const url = `http://127.0.0.1:${server.address().port}/`;
    writeAtomic(discovery, JSON.stringify({ port: server.address().port, pid: process.pid, url, started: new Date().toISOString() }, null, 2));
    // The /start skill's Notification hook reads this to reach the open page from any folder.
    try { const h = process.env.VIDEO_STUDIO_HOME || path.join(os.homedir(), ".video-studio"); fs.mkdirSync(h, { recursive: true }); fs.writeFileSync(path.join(h, "studio-port"), String(server.address().port)); } catch {}
    console.log(`Studio page: ${url}`);
    ready({ port: server.address().port, url, textJobs, boardJobs, close: async () => { await textJobs.idle(); await boardJobs.idle(); cleanup(); for (const c of clients) c.end(); await new Promise((r) => server.close(r)); } });
    if (!noOpen) {
      const opener = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open";
      try { spawn(opener, [url], { stdio: "ignore", detached: true }).unref(); } catch {}
    }
  });
  const listen = (port, tries = 20) => {
    server.once("error", (e) => (e.code === "EADDRINUSE" && tries > 0 ? listen(port + 1, tries - 1) : (console.error(e.message), process.exit(1))));
    server.listen(port, "127.0.0.1");
  };
  listen(port);
  return listening;
}

/* ------------------------------------------------------------ wait */

/* ------------------------------------------------------------ questions (Claude asks, the page answers) */

const questionsFile = (projectDir) => path.join(projectDir, "answers", "questions.json");
const readQuestions = (projectDir) => { try { const x = JSON.parse(fs.readFileSync(questionsFile(projectDir), "utf8")); return Array.isArray(x) ? x : []; } catch { return []; } };
const plain = (v, max) => typeof v === "string" && v.trim().length > 0 && v.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(v);

/**
 * `studio.mjs ask`: add an open question to answers/questions.json and return it.
 * Shape: { id, about?: { comment_id?, shot?, t0?, t1? }, text, options?: [..], multi: false, status: "open", ts }.
 */
export function askQuestion({ root, project, text, options, multi = false, about, id }) {
  const PROJECT = path.resolve(root, project);
  if (!plain(text, 500)) throw new Error("A question needs plain text (up to 500 characters).");
  const opts = [].concat(options || []).map(String).map((x) => x.trim()).filter(Boolean).slice(0, 8);
  const list = readQuestions(PROJECT);
  const q = { id: String(id || `q${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`), ...(about && Object.keys(about).length ? { about } : {}), text: text.trim(), ...(opts.length ? { options: opts } : {}), multi: !!multi, status: "open", ts: new Date().toISOString() };
  if (list.some((x) => x.id === q.id)) throw new Error(`There is already a question ${q.id}.`);
  list.push(q);
  writeAtomic(questionsFile(PROJECT), JSON.stringify(list, null, 2));
  appendEvent(PROJECT, { step: "question", kind: "wait", who: "user", msg: "Claude has a question" });
  return q;
}

/** `studio.mjs wait question --id <id>`: blocks until the page answered it; prints { id, answer, option? } and exits 0 (2 on timeout). */
async function waitQuestion({ root, project, id, timeoutMin }) {
  const PROJECT = path.resolve(root, project);
  if (!id || id === true) { console.error("usage: studio.mjs wait question --project P --id <id> [--timeout min]"); process.exit(1); }
  const deadline = Date.now() + timeoutMin * 60 * 1000;
  while (Date.now() < deadline) {
    const q = readQuestions(PROJECT).find((x) => x.id === id);
    if (q?.status === "answered") {
      process.stdout.write(JSON.stringify({ id: q.id, answer: q.answer, ...(q.option != null ? { option: q.option } : {}) }) + "\n");
      process.exit(0);
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  console.log(`Question ${id} is not answered yet (the page still shows it). Run the same wait again.`);
  process.exit(2);
}

export async function wait({ root, project, page, timeoutMin = 30, fresh = false, id }) {
  if (page === "question") return waitQuestion({ root, project, id, timeoutMin });
  if (!PAGES.includes(page)) { console.error(`wait: page must be one of ${PAGES.join(", ")}`); process.exit(1); }
  const PROJECT = path.resolve(root, project);
  const ans = path.join(PROJECT, "answers", `${page}.json`);
  const req = path.join(PROJECT, "answers", `${page}.request`);
  const seen = path.join(PROJECT, "answers", `${page}.seen`);
  // An answer counts when it is newer than the last one a wait handed to Claude (answers/<page>.seen). So an answer
  // sent before the wait started, or between a timed-out wait and its rerun, is still picked up. --fresh ignores
  // whatever answer is already there.
  if (fresh) writeAtomic(seen, new Date().toISOString() + "\n");
  if (!exists(req)) {
    writeAtomic(req, new Date().toISOString() + "\n");
    // While the video builds the script is already on the Build page: the script wait says nothing then.
    const stage = (() => { try { return JSON.parse(fs.readFileSync(path.join(PROJECT, "state.json"), "utf8")).stage; } catch { return null; } })();
    if (!(page === "script" && ["build", "feedback", "final"].includes(stage))) appendEvent(PROJECT, { step: page, kind: "wait", who: "user", msg: { brief: "Waiting for your brief", brand: "Ready for you to check", script: "The script is ready for you", feedback: "The preview is ready for your notes", final: "Your video is ready" }[page] });
  }
  const asked = mtime(seen);
  const disc = (() => { try { return JSON.parse(fs.readFileSync(path.join(PROJECT, ".studio.json"), "utf8")); } catch { return null; } })();
  if (!disc) console.error(`No studio page is running for ${project}. Start it with: node studio.mjs serve --project ${project}`);
  const deadline = Date.now() + timeoutMin * 60 * 1000;
  while (Date.now() < deadline) {
    const t = mtime(ans);
    if (t && t > asked) {
      let a = null;
      for (let i = 0; i < 5 && !a; i++) { try { a = JSON.parse(fs.readFileSync(ans, "utf8")); } catch { await new Promise((r) => setTimeout(r, 100)); } }
      if (!a) break;
      try { fs.rmSync(req); } catch {}
      writeAtomic(seen, new Date().toISOString() + "\n");
      const snapDirs = (() => { try { const d = JSON.parse(fs.readFileSync(path.join(PROJECT, "directions.json"), "utf8")); return Array.isArray(d) ? d : d.directions; } catch { return []; } })();
      // Requests sent since the last hand-over that a newer one replaced in script.json (one per attached image).
      const earlier = page !== "script" ? [] : (() => { try { return JSON.parse(fs.readFileSync(path.join(PROJECT, "answers", "script-requests.json"), "utf8")).filter((r) => r.id !== a.id && Date.parse(r.at) > asked); } catch { return []; } })();
      const more = earlier.map((r) => "\n\n" + summarise("script", { decision: "note", id: r.id, general: r.text, shot: r.shot, images: r.images }, { projectDir: PROJECT })).join("");
      process.stdout.write(summarise(page, a, { directions: snapDirs, projectDir: PROJECT }) + more + `\n\nSaved: ${path.relative(root, ans)}\n`);
      process.exit(0);
    }
    // The user asked for other music on the brand page: hand it over at once (not an approval) so the director can
    // search, then wait again. A request already in the file when the wait starts is returned immediately; each
    // request id is handed over once (answers/music-request.seen), so the next wait re-arms for a newer one.
    if (page === "brand") {
      const mr = (() => { try { return JSON.parse(fs.readFileSync(path.join(PROJECT, "answers", "music-request.json"), "utf8")); } catch { return null; } })();
      const seenId = (() => { try { return fs.readFileSync(path.join(PROJECT, "answers", "music-request.seen"), "utf8").trim(); } catch { return ""; } })();
      if (mr?.id && mr.id !== seenId) {
        writeAtomic(path.join(PROJECT, "answers", "music-request.seen"), mr.id + "\n");
        process.stdout.write(`MUSIC REQUEST (not an approval; run the same wait again afterwards)\n${JSON.stringify({ event: "music-request", id: mr.id, query: mr.query })}\n`);
        process.exit(0);
      }
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  console.log(`No answer on the ${page} page yet (it is still open). Run the same wait again; an answer sent meanwhile is kept.`);
  process.exit(2);
}
