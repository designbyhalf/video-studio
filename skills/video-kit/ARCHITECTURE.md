# Video studio: the contract

How the studio's parts fit: file formats, script arguments and where things live. The director (`/start`), its workers, the scripts and both engines all follow this file. It ships with the skills, so read it from here: `SKILLS/video-kit/ARCHITECTURE.md`.

## Paths

`npx skills add` installs every skill folder as a sibling (for example `.claude/skills/video-kit`). The director writes three absolute paths into every worker prompt, and every skill file uses them as placeholders:
- `SKILLS`: the folder that holds the skills (`<this skill>/..`). The kit is `SKILLS/video-kit`.
- `ROOT`: the folder the user runs Claude in. Brand kits live in `ROOT/brands/<slug>/`, projects in `ROOT/Projects/<slug>/`.
- `P`: the project folder, `ROOT/Projects/<slug>`.

Workers don't share the director's working folder, so never use `../..` paths in a brief. Scripts find the kit themselves (`import.meta.url`) and accept absolute project paths.

```
skills/
  start/                  the director: SKILL.md, workers/ (worker briefs: film-author, film-helper and the scouts and writers), reference/ (handbook, chat mode), ui/ (studio page)
  brand/ storyboard/ music/ inspo/ make-video/ review/ feedback/ taste/ learn-taste/   still usable on their own
  video-kit/              shared kit, not user-invocable
    ARCHITECTURE.md       this file
    SKILL.md              what's here and how to call it
    scripts/*.mjs         Node scripts (below); scripts/lib/ shared helpers; scripts/test/ tests
    music/library.json    track catalogue (links and analysis, no audio)
    remotion/             the main engine: src/{lib,pieces,templates,custom}
    hyperframes/          the fallback engine: build.mjs + lib/
    pieces.md             every piece in plain words: what it is, props, which video types use it
```

## Per-machine state: `~/.video-studio/`

Override the folder with `$VIDEO_STUDIO_HOME`.

| File | What |
|---|---|
| `settings.json` | the user's step-0 answers (below). **Missing means first run.** |
| `tools.json` | what's installed and where (ffmpeg, engine, whisper, yt-dlp), plus `remotion.concurrency` from the one-time benchmark |
| `engine/remotion/` | the kit's `remotion/package.json` with its `node_modules`, installed once and shared by every project |
| `bundles/` | cached Remotion bundles, keyed by kit source plus a hash of the project's custom scenes (the newest 3 are kept) |
| `music/` | cached track MP3s, `used.json` (tracks used per brand) |
| `models/`, `bin/`, `ffmpeg/` | whisper models, compiled helpers (matte), ffmpeg-static |
| `studio-port` | the port of the running studio page, for the notification hook |
| `brands/<slug>/` | every approved brand kit (a copy of `ROOT/brands/<slug>/`), so a fresh folder knows the user's brands. The director looks here before scouting. |
| `taste/<name>.md` | a copy of the user's taste file (`/learn-taste` saves it), found when `ROOT/taste/` has none |
| `history.jsonl` | one line per final video: `{ date, brand, type, treatment, shots, output }` (`treatment` is the text of `treatment.md`, `shots` the path or the shots), read by look-scout and the director for that brand |

**`settings.json`:**
```json
{ "engine": "remotion", "company4plus": false, "mode": "studio", "asked": { "install": "2026-12-18T10:00:00Z", "licence": "2026-12-18T10:00:00Z" } }
```
- `engine`: `"remotion"` (default) or `"hyperframes"`. `render.mjs` hands everything to `render-hf.mjs` when it is `"hyperframes"`.
- `company4plus`: the user makes videos for a company of 4 or more people without a Remotion licence. `true` means `engine: "hyperframes"`.
- `mode`: `"studio"` (the page) or `"chat"`, once the user has chosen.
- `asked`: when each step-0 question was answered.
- Read and write it with `tools.mjs settings get [key]` and `tools.mjs settings set key=value ...`. Set merges, dotted keys nest (`asked.install=...`), and `true`/`false`/numbers are typed. Older files may carry other keys; leave them.

## A project: `P/`

| File | Written by | What |
|---|---|---|
| `brief.json` | studio page | what, brand, brand_source, type, ratios, length_s, voice, footage, references |
| `author-pack.md` | `author-pack.mjs` (by script, at approval) | the one file the film's author reads first: the brief, brand tokens and site motion, the taste rules that apply, the script with its text fields, the bar times, the material (saved site source, page text, images, recordings) and the engine cheat-sheet (below) |
| `helpers.json` | the film's author | `{ requests: [{ id, brief, reads: [paths], writes: [paths] }] }`: mechanical side jobs for Sonnet helpers; statuses in `logs/helpers.jsonl` through `helpers.mjs` |
| `notes-for-author.md` | director | script changes asked for in words that change a shot's structure, left while the author is writing; `look.mjs` tells the author when it changed |
| `custom/<name>.tsx`, `custom/scenes/<scene>.tsx` | the film's author | **the film**: the shared world (ground, type system, product UI rebuilt from the site, motif, shared moves) and one scene per shot; the engine registers them (`remotion/TOOLKIT.md`) |
| `out/look.jpg`, `out/look-<style\|mid\|full\|shots>.jpg`, `out/look/full/` | `look.mjs` | the author's looks at its own frames: the latest sheet, each kind's sheet, the one-still-a-second frames of the full look |
| `public/recordings/` | `site-record.mjs` (also in the brand folder's `recordings/`) | clips of the real site recorded on a virtual clock, with `recordings.json` `{ url, clips: [{ id, file, what, seconds, fps, size }] }` |
| `brand.json` | brand-scout, or copied from `ROOT/brands/<b>/` | the brand (below) plus `motion_tokens` |
| `look.md` | look-scout | style brief, at most 15 lines (always written) |
| `treatment.md` | director | the creative treatment, written before any shot: one concept derived from this brand, the bespoke hero moment, big idea, signature move, the motif and its job in every shot, the cut plan (each cut's named transition and shared element), pacing curve, borrowed real-film moves, how the taste file shapes it |
| `shots-lint.json` | shots-lint | `{ pass, problems, stats }`; the director builds only on a pass |
| `review.json` | picture-check (mode `dailies`); statuses by the director via `events.mjs review` | Claude's review of the cut, shown on the feedback page under "Claude review" (below) |
| `directions.json` | story-writer | `[{ id, name, logline, hook, beats: [string], tone, why, risk, recommended: bool }]`, exactly 3, exactly one recommended |
| `script.json` | story-writer | the script (below) |
| `board.json` | story-writer (mode `board`, Opus); key poses refined by animators; the page through `board-edit.mjs` | **the storyboard, the source of the film**: places, and per shot its place, layers of kit parts with keyframes, camera keyframes, words, facts and the exit to the next shot (below) |
| `kit-spec.json` | kit-spec worker (Opus) | the plan of the film's kit: its places and every part that recurs, with states, text slots, sizes, colours and the source to copy from (below) |
| `kit.json` | `check-kit.mjs` (never by hand) | the built kit: one entry per part in `custom/kit/` with its natural size, states, props and text props (below) |
| `custom/kit/<Part>.tsx` | kit-builders (Sonnet) | **the kit**: every place and every recurring part as a shared component. Data shots draw nothing else; custom scenes import them. A kit file re-renders only the shots that use it |
| `drafts/board-<direction>.json`, `drafts/anim/shot-<id>.json` | story-writer (draft board while the user is on the brand page); animators (each its own shot, merged by `board-shot.mjs`) | |
| `kit-notes.json` | picture-check mode `kit` | `{ pass, notes: [{ part, text }] }`: the one look at the kit sheet |
| `out/kit-sheet.png`, `out/dailies.jpg`, `out/dailies/` | `kit-sheet.mjs`, `dailies.mjs` | the two pictures Claude looks at (above) |
| `sources/` | the user's uploads as text (a PDF guide, documents) | the brand's own words for the density bar when there is no website |
| `logs/board-edits.jsonl` | `board-edit.mjs` | each keyframe or layer edit from the page: `{ ts, shot, layer, keyframe?, t?, field, value }` |
| `board-lint.json`, `script-lint.json` | `board-lint.mjs` | `{ pass, problems, notes, stats }`: the storyboard's checks and the content-density bar |
| `shots.json` | `script-shots.mjs` from `script.json` (seeded by script, then the film's author owns times, scenes, cuts and extra fields; words stay the script's text fields); in the storyboard flow `board-to-shots.mjs` | the engine's shot list (below) |
| `music/track.json` | music-pick; `preview` by `music-fetch --options` | `{ id, title, artist, url, file, preview, content_id_checked, bpm, end_hit_s, duration_s, reason, fit, fits, moods_matched, alternatives: [{ id, title, artist, url, preview, bpm, duration_s, fit, moods_matched }] }`. `preview` is a playable file in the project (`music/<id>.mp3`) on the pick and on every alternative, or `null` with `preview_error` when it could not be fetched |
| `beats.json` | beats / music-fit | `{ bpm, offset_s, beats: [s], bars: [s], hits: [s], end_hit_s, duration_s }` |
| `sfx.json` | director | `[{ t_s: seconds, kind: tap\|tick\|pop\|whoosh\|hit, db?, pan? }]` for `mix.mjs` |
| `video.json` | `remotion/shots-to-video.mjs` (run by the director) | everything the engine needs (below). Always regenerated from `shots.json`, never hand-patched |
| `custom/` | scene-builders | **every shot's scene**: one file per shot in `custom/scenes/<scene>.tsx`, checked and registered by `shots-to-video.mjs` (`remotion/TOOLKIT.md`). Only scene code (everything here is hashed into the engine bundle; dot folders are not) |
| `custom/cast/<Name>.tsx` | (older projects) cast-builders | **the cast**, the kit's older name: one shared component per recurring object of the site (its device, cards, logo lockup), built once from the saved source and imported by every scene that shows it (`import Device from "../cast/Device"`). A cast file changes only the cached segments of the scenes that import it, directly or through another file in `custom/` |
| `cast.json` | `check-cast.mjs` (never by hand) | `{ members: [{ name, file, import, what, source, size: [w, h], site_motion: [ids], props: { <prop>: { type, meaning, default?, role?, site_value? } }, text_props: [{ prop, role, site_value?, list? }] }] }`: the built cast, from each component's own `export const cast` description. A component that failed is not listed (`logs/cast-<Name>.broken.tsx`); its object is then drawn by the scenes |
| `site-source.json` | `site-source.mjs --project P` | `{ url, scanned, mode: browser\|static, brand_dir, cast_candidates: [... with source_abs] }` |
| `drafts/script-<direction>.json` | story-writer (mode `script`, before the user picks) | the script drafted for the recommended direction while the user is on the brand page; copied to `script.json` when that direction is approved, else ignored |
| `answers/music-request.json` | studio page | `{ id, query }`: the user typed the music they want on the brand page |
| `public/` | assets, music-fit, mix | images, screenshots, logos, fonts, `music.wav`, `mix.wav`, cut-outs; the engine's public folder |
| `events.jsonl` | everyone, via `events.mjs` | progress for the studio page (below) |
| `timeline.json` | `events.mjs` | `[{ step, who: "claude"\|"user", start, end }]` |
| `state.json` | director, through `events.mjs stage`, `build` and `state` | the stage, the build's steps and percent, and where the run is (below). The page only reads it |
| `answers/brief-prefill.json` | director, via `brief.mjs prefill` (before the Brief page opens) | `{ idea?, url?, brand?, type?, format?, length_s?, sound?, references?: [..], footage? }`: what the user already said with `/start` or in chat; the page shows the brief filled in |
| `answers/<page>.json` | studio page | the user's answers: brief, brand, feedback, final; `script` whenever the user edits the script on the build page (no stop) |
| `out/` | render | `preview-v<N>.mp4`, `final-<ratio>-v<N>.mp4`, `segments/`, `stills/`, `renders.jsonl`, `contact.jpg` |
| `scene-pack.md`, `pack/shot-<id>.md` | `scene-pack.mjs` | all a scene-builder reads: the shared pack (hard rules, brand tokens, treatment, look, taste rules, toolkit cheat-sheet, craft digest) and one file per shot (spec, words, beats, both cuts' hand-off specs, its file, one example) |
| `logs/timing.jsonl` | every script, `events.mjs` | the development log (below) |
| `logs/text-edits.jsonl` | studio page | each change the user made in the Text editor: `{ ts, shot, field, from, to }`. The director reads it before changing a shot |
| `checks.json`, `review.md` | checks, picture-check | the automatic checks; the fresh-eyes review in words |

**`script.json`** (story-writer; the build page shows the story as prose and the titles behind a Timeline button, and edits both; the director turns it into `shots.json`):
```json
{ "title": "Acme launch", "slug": "acme-launch", "direction": "d2", "template": "launch", "ratio": "16x9", "length_s": 25, "voice": "text",
  "story": "Three to five plain sentences: what the video says and how it flows from start to end.",
  "shots": [ { "id": 1, "start": 0, "end": 2.5, "story": "One plain sentence: what happens",
               "titles": [ { "text": "Say what you need", "t_s": 0.4 } ],
               "visual": "The subject and what it does", "media": "images/start.png",
               "voice": "", "sound": "Music bed, soft key clicks" } ] }
```
- `story` (string): the whole film as prose, 3 to 5 sentences, no shot numbers or times.
- `shots[].titles`: `[{ text, t_s }]`, every on-screen text of the shot in order; `text` is the exact words (`\n` for a line break), `t_s` the time it appears in seconds from the start of the film. `[]` for a shot without words.
- `start`/`end` in seconds, back to back from 0 to `length_s`; `media` is a path in `public/` or empty.
- Scripts written before this had `beats[]` with `onScreen` and `scene` in place of `shots[]` with `titles`; readers accept `beats` when `shots` is missing.

**`state.json`** (the director writes it only through `events.mjs`; the page reads it; a context reset carries on from it):
```json
{ "stage": "build", "step": "build",
  "build": { "kind": "first", "percent": 51,
             "scenes": [ { "id": "1", "label": "The ring rolls in", "status": "compiled", "pct": 90 },
                         { "id": "2", "label": "The comb opens", "status": "writing", "pct": 70 } ],
             "steps": [ { "id": "script", "label": "Script", "status": "done" },
                        { "id": "world", "label": "World", "status": "done" },
                        { "id": "scenes", "label": "Scenes", "status": "active", "n": 1, "of": 2 },
                        { "id": "check", "label": "Claude's look", "status": "pending" },
                        { "id": "preview", "label": "Preview", "status": "pending" } ] },
  "engine": "remotion", "brand": "acme", "direction_id": "d2", "track_id": "554832",
  "files": { "brief": "brief.json", "brand": "brand.json", "script": "script.json", "video": "video.json", "preview": "out/preview-v1.mp4" },
  "choices": { "music": true },
  "music_search": { "id": "m1", "query": "dreamy lo-fi with soft piano", "status": "searching", "added": ["240482"] },
  "updated": "2026-12-18T10:00:00Z" }
```
- `stage`: `brief`, `brand`, `build`, `feedback` or `final` (`events.mjs stage P <stage>`). **The page shows Feedback only when `stage` is `feedback`.** The stage only moves forward: a call for a stage behind the current one changes nothing and prints `ok stage: kept <stage>` (`--force` goes back). The script refuses `feedback` until every step in `build.steps` is `done` (and, for a first build of the storyboard flow, which has a `dailies` step, until `review.json` has a `round`). `step` is the old key and mirrors `stage`.
- `build.steps`: `[{ id, label, status: pending|active|done, n?, of?, pct? }]`, in order. Ids of a first build: `script` (Script; the director), `world` (World; the author's shared world and first scene), `scenes` (Scenes; `n`/`of` from the author's scenes, each marked done by `check-scene.mjs`), `check` (Claude's look; the author's look at the whole film and its fixes; `look.mjs full` sets it active), `preview` (Preview; the director's one render). The first scene the author starts (`build P scene <id> writing`) ends `world` and starts `scenes`. The optional storyboard flow uses `--steps script,board,kit,scenes,dailies,fixes,preview`; a footage-led video `--steps script,scenes,dailies,fixes,preview`; builds made before the storyboard used `shots`, `cut` and `review`. All these ids are still accepted, so an older project carries on. `pct` is an active step's own progress (`render.mjs` sets it on `kit`, `dailies`, `fixes`, `check` or `preview` while it renders). Setting a step `active` or `done` marks the earlier ones `done`. `events.mjs build P <step> active --model <model>` logs the model on the step's start in `logs/timing.jsonl`.
- **What the page shows per step:** during `world`, `scenes` and `check`, the scene stills in `out/stills/` as each look writes them (`scene-<id>-a-start.png`, `-b-mid.png`, `-c-end.png`) and the latest look's sheet `out/look.jpg` (during `check` it is the one-still-a-second contact sheet); `build.scenes` gives one bar per scene. In the storyboard flow: during `kit`, `out/kit-sheet.png`; during `dailies` and after it, `out/dailies.jpg`. There is no first-cut video before the preview: the looks are what Claude checks.
- `script_requests` (`events.mjs script-request P <id> <sent|working|done|failed> [--text] [--note] [--shots ids]`): script changes the user asked for in words on the build page, `[{ id, text, status, note?, shots?, ts }]`, upserted by id. The director picks each up between steps, a story-writer in mode `change` edits only the affected shots (never an `edited` text field), and those shots are rebuilt (before the cut by fix workers, after it as a revision). Timing marks `script-request <id>`.
- `music_search` (`events.mjs music-search P <id> <searching|done|none|failed> [--query] [--added ids] [--note]`): the user's own music request on the brand page. `added`: the track ids appended to `music/track.json` → `alternatives` (library matches from `music-pick --query`, then Pixabay finds from music-search mode `query`, each with `source`: `query` or `search`, and `preview`). `note`: why nothing was found, in plain words. Timing marks `music search-<id>`.
- No step ends and no cut renders while a scene is being written: `events.mjs build` refuses `scenes done`, `check done`, `fixes done`, `dailies active` (and `cut active` in an older build) and `preview active|done`, and `render.mjs` refuses a cut, while `logs/timing.jsonl` has a `scene` or `fix` start without its end (a scene set aside as `logs/<scene>.broken.*` counts as ended). `render.mjs --segments` is refused only when one of its own scenes is open. `--force` only for a worker that died. `events.mjs heartbeat P --watch` tells the page what is still at work whenever it has been quiet for 60 s: the scenes being written, else the active step ("Still building the film's world (2 min)"); it ends when the build is over.
- `build.scenes`: `[{ id, label, status, pct }]`, one per shot (`id` is the shot id as a string; `scene-pack.mjs` lists them). `status` → `pct`: `pending` 0, `reading` 25, `writing` 70, `compiled` 90, `rendered` 100. Scene-builders report `reading` and `writing` (`events.mjs build P scene <id> <status>`, safe from parallel workers), `check-scene.mjs` sets `compiled`, `render.mjs` sets `rendered`. A scene being fixed goes back to `writing`.
- `build.percent`: 0 to 100, computed on every change from the step weights (script 6, world 14, scenes 30, check 12, preview 12; the storyboard flow's board 10, kit 14, dailies 12, fixes 16; older ids shots 7, cut 12, review 10): a done step counts whole, the scenes step by the mean of the scenes' `pct`, another active step by its `pct` or `n/of`, else a tenth. It is at least 1 once anything has started and never runs backwards inside one build. 100 means the build is over and the page stops its loader.
- `build.kind`: `first` (the five steps) or `revision` (after the user's notes: `board` labelled "Your notes", `scenes`, `preview` labelled "New cut"; `events.mjs build P start --kind revision [--steps ...]`). During a revision `stage` stays `feedback`.
- `build.scenes`: one per shot, as before; an animator's `board-shot.mjs` (data shot) or `check-scene.mjs` (custom shot) marks it `compiled`.
- `choices.music: false` means the user wants no music. `updated` is set on every write. Other keys: `events.mjs state P key=value ...` (dotted keys nest).

**`logs/timing.jsonl`** (development log; one JSON object per line, written without anyone having to remember):
```json
{ "ts": "2026-12-18T10:00:00.000Z", "what": "script", "id": "render", "phase": "end", "ms": 41200, "mode": "render", "quality": "preview",
  "bundle_ms": 21000, "render_ms": 17800, "frames": 900, "fps": 50.6, "concurrency": 6, "segments": 11, "cache_hits": 0, "cache_misses": [1, 2, 3], "scene_ms": { "1": 1500 } }
```
- `{ ts, what, id, phase: start|end, ms }`; an `end` carries `ms` since its `start`. `who: "user"` marks the user's own time.
- `what`: `stage` (id = the stage), `build` (a build step; `first`/`revision` for the build itself), `stop` (a user stop: `who: "user"`, from `events.mjs start/end --who user`), `step` (an event step's start and done), `worker` (each worker's first and last command: `events.mjs time P worker <name> start|end`), `scene` and `fix` (one per shot id, from the scene statuses), `helper` (one per helper request, from `helpers.mjs`), `script` (every kit script logs its own run through `cli()` in `lib/json.mjs`; `render`, `render-stills`, `render-segments`, `render-warm` with the facts above and `reason`; a failed run has `error`), `bundle` (id `engine`; `key`, `reason`; `cached: true` when reused).
- **Every render and every bundle carries a reason** (`render.mjs --reason "<why>"`: `look: style`, `pre-render: scenes finished at the midpoint look`, `first cut`, `revision 2: shots 3,4`, `dailies: three stills a shot`, `kit sheet`; the warm-up is `warm-up`), so a repeat is explainable. `timing.mjs` prints a `no reason:` line for every bundle built or render run without one.
- `timing.mjs P` prints the total, machine against user time, the time per stage, every task sorted by time and a `repeat:` line for anything run twice (a build step, worker or scene started twice, the same code bundled twice, more than 3 renders); it also writes one line per run to `~/.video-studio/timings.jsonl`: `{ run, date, project (a hash), shots, video_s, total_ms, machine_ms, user_ms, stages, build, scripts, workers, scenes_ms, bundle_ms, repeats }`, with no names in it.
- `remotion/shots-to-video.mjs` is the one script outside `scripts/` and logs through `scriptTimer()` in `scripts/lib/timing.mjs`.

**`review.json`** (picture-check writes it in mode `dailies`; a note may carry `fix`: `data`, `custom` or `kit:<Part>`, who fixes it; notes with ids starting `kit-` are written by `check-kit.mjs --give-up` before the round and kept; the director sets `status` with `events.mjs review P fixed <ids|must|all>`):
```json
{ "round": 1, "version": "preview-v1", "pass": false,
  "notes": [ { "id": "r1-1", "t0": 3.9, "t1": 5.2, "shot": 2, "text": "The ring is 8% lower after the cut, so it jumps", "status": "fixed",
               "must_fix": true, "kind": "transition" } ] }
```
- `round`: 1 is the review inside the first build; each revision adds one. A new round keeps earlier `fixed` notes and replaces the open ones.
- `notes[]`: `id` (unique), `t0`/`t1` (seconds on the cut; equal for a moment), `shot` (shot id), `text` (one concrete change, plain words), `status`: `open` (still to do; listed for the user) or `fixed` (dealt with in the fix round). Also `must_fix` and `kind` (`slideshow`, `transition`, `motif`, `generic`, `taste`, `checklist`, `technical`).
- `pass`: no must-fix note is open. `events.mjs review P normalize` brings an older file (`t`, `t2`, no ids) to this shape.
- While the look runs, picture-check's events are on step `dailies`; in a first build `build.steps` → `dailies` is `active`.

**Events** (`events.jsonl`, one JSON object per line):
```json
{ "ts": "2026-12-18T10:00:00.000Z", "step": "brand", "kind": "progress", "msg": "Found 6 colours", "pct": 40, "eta": 30, "who": "claude" }
```
- `kind`: start, progress, done, error, wait, ask. The page server also writes answered, notification and clear.
- `who`: `claude` (default), `user` (a user stop: the page shows it as the user's turn, not as work), `chat` (a question asked in chat; the page shows a banner).
- Older lines used `t` instead of `ts`; readers accept both (`readEvents()` in `scripts/lib/events.mjs`).
- Write events only through `events.mjs` (never by hand). Workers use step names the page maps to its steps: `brand-scout`, `directions`, `look`, `music` (brand step); `story-writer`, `build`, `checks` (build step). No event says a preview is ready: the page moves to Feedback on `state.json` → `stage` alone. The director marks a user stop with `events.mjs start P <brief|brand|feedback|final> --who user` (the script is no longer a stop).

## brand.json

The brand skill's format, plus these keys the engines read:
```json
{ "name": "Acme", "url": "acme.com",
  "colors": [ { "name": "Paper", "hex": "#f4f1ea", "role": "bg" }, { "name": "Ink", "hex": "#161616", "role": "fg" }, { "name": "Violet", "hex": "#6b4eff", "role": "accent" } ],
  "roles": { "bg": "Paper", "fg": "Ink", "accent": "Violet", "secondary": "#e9e4ff", "on_dark": "Paper", "on_light": "Ink" },
  "fonts": [ { "family": "Inter", "role": "display", "weights": [400, 600], "file": "fonts/Inter.woff2", "google": false } ],
  "type_scale": [ { "name": "display", "size": 96, "weight": 600, "tracking": -0.02 } ],
  "logos": [ { "file": "logos/logo-dark.svg", "on": "light" }, { "file": "logos/logo-light.svg", "on": "dark" } ],
  "logo_build": { "h": 910, "parts": [ { "src": "logos/mark.svg", "w": 600, "keep": true }, { "src": "logos/word.svg", "w": 1400 } ] },
  "devices": { "laptop": { "shape": "illustrations/laptop.svg", "screen": [120, 80, 1680, 1050], "radius": 12 } },
  "radius": 12,
  "signature_motion": "pretty ambitious closes up into preamb; paper shapes drop and settle at a 2° lean, 640 ms ease-out",
  "site_motion": [ { "id": "kf-marquee", "what": "a marquee of client logos under the hero", "where": { "url": "https://acme.com", "selector": ".logos__row" },
                     "trigger": "loop", "duration_ms": 18000, "easing": "linear", "properties": ["transform"], "impact": "high",
                     "frames": ["refs/motion/kf-marquee-1.png"], "recreate": "a row of the real logos moving sideways at a constant speed, two copies end to end" } ],
  "cast_candidates": [ { "id": "device", "name": "Device", "what": "the handheld console", "kind": "html", "source_dir": "refs/source/device",
                         "size": [360, 600], "motion": ["kf-idle", "device-tilt"], "texts": ["Press start"], "selector": ".device" } ],
  "motion_tokens": { }, "notes": { "hide": [], "missing": [] } }
```
- `roles`: role name to a colour name or hex. Roles the engine asks for: `bg`, `fg`, `accent`, `secondary`, `on_dark`, `on_light`. Without `roles`, `colors[].role` is used, then a guess from luminance and saturation.
- `url`: shown on the end card.
- `logo_build`: the logo in parts for the LogoBuild piece; `h` is the parts' common height in their own units, `w` each part's width, `keep` the part that stays when the logo closes.
- `devices`: the brand's own device drawings; `screen` is `[x, y, w, h]` in the SVG's viewBox units. Without them, a clean frame is drawn in brand colours.
- All file paths are relative to the brand folder, and so to `P/public/`: `assets.mjs P` copies the brand folder's files there with the same paths.
- `signature_motion`: the site's own signature animation in a sentence or two (loaders, hero, hover, `@keyframes`, GSAP/Framer configs), with timings. The first candidate for the video's signature move.
- `site_motion`: how the site itself moves, as data, strongest first (at most 8; `[]` when nothing is worth using). `id`; `what` in plain words; `where` (`url`, `selector`); `trigger` (`load`, `loop`, `scroll`, `hover`, `pointer`); `duration_ms`; `easing`; `properties`; `impact` (`high`, `medium`, `low`); `frames` (optional screenshots across the animation, in the brand folder's `refs/motion/`, which is not copied into `public/`); `recreate` (how to rebuild it in Remotion); `keyframes` (optional, the CSS). brand-scout builds it from `site-motion.mjs` plus what it sees in the browser. The story pass casts the `high` ones into shots (`shots.json` → `"site_motion": "<id>"`), `scene-pack.mjs` puts the list in the pack and the full entry in the cast shot's file, the scene-builder rebuilds it in code, the dailies look fails a flat screenshot where the site moves. `signature_motion` is its one-line summary.
- `kit_version`: `2` for a kit with `site_motion` and `cast_candidates` (`brand-kit.mjs stamp`). `brand-kit.mjs check` reports what an older approved kit lacks; the director tops it up in the background (brand-scout mode `top-up`: only those fields, never the approved colours, fonts or logo) and does not ask the user to approve it again.
- `cast_candidates`: the site's 3 to 6 most important visual objects, saved as source by `site-source.mjs` so kit-builders can rebuild the ones the kit-spec names once as kit parts (`P/custom/kit/<Part>.tsx`). `id`; `name` (the component name); `what` in plain words (brand-scout corrects it); `kind` (`html`, `svg`, `image`, or `canvas` for canvas, WebGL and video, which get only a screenshot and a note); `source_dir` (in the brand folder: `element.html` with every node tagged `data-cs`, `styles.css` the author rules that match it with the variables and keyframes they use, `computed.css` the computed style per node, `notes.md`, `shot.png`, `assets/`; under `refs/`, so not copied into `public/`); `size` on the page at a 1440 px window; `motion` (the `site_motion` ids it carries); `texts` (its words, which become text props); `selector`.
- `wordmark`: `{ text, font, weight, style }` when the logo is the name set in type; `logos` then lists only real files (or none).
- `images`: product screenshots (`[{ file, label }]` or paths).
- `notes.hide`: screenshots showing test or personal data, for the assets script to blur or relabel. `notes.missing`: what brand-scout looked for and didn't find.

**`motion_tokens`** (brand-scout derives them with `SKILLS/start/reference/handbook/brand-motion.md`; anything missing falls back to the engine defaults):
```json
{ "personality": ["calm","premium"],
  "ease": { "enter": [0.16,1,0.3,1], "exit": [0.7,0,0.84,0], "move": [0.65,0,0.35,1], "drop": [0.3,0,0.2,1] },
  "spring": { "damping": 18, "stiffness": 140 },
  "dur_ms": { "micro": 150, "base": 450, "slow": 750, "hero": 1100 },
  "distance_px": 40, "stagger_ms": 60, "overshoot": 0,
  "cut_pace_s": [1.5, 3], "transition": "wipe-linear", "transitions_ok": ["push","match-cut","cut"],
  "type_reveal": "mask-up", "texture": "none", "grain": 0.06,
  "shapes": ["shapes/arc.svg"], "shape_colors": ["accent","secondary"], "tilt_deg": 0,
  "dont": ["glitch","crossfade"] }
```
- `texture`: `none`, `grain`, `paper` or `noise`. `grain` is the grain's strength (0 to 1, default 0.06), used only when texture is not `none`.
- `shapes`: the brand's own SVGs (paths in `public/`); `shape_colors`: colours (role, name or hex) shapes may take, default every brand colour that stands out against `bg`.
- `tilt_deg`: the brand's resting tilt for stamped type and cards (0 = straight).

## The storyboard: board.json, kit-spec.json, kit.json (optional tools)

**Not part of a normal build** (see "Optional tools" below). A film made this way is built like a studio builds one: a **storyboard** (Opus decides what happens, where and with what), a
**kit** of everything that recurs (Sonnet builds it once, in parallel, and it is looked at once on one sheet),
**assembly** (shots are data placing kit parts; hand-written code only where data cannot say it) and **dailies**
(three stills per shot on one contact sheet, looked at once). Nothing here assumes a kind of film: the places and
parts are whatever this brand and this direction need.

**Principles the checks enforce** (`board-lint.mjs`, `check-scene.mjs`, `check-kit.mjs`):
- Anything that recurs looks identical everywhere because it is drawn by its kit part, never redrawn.
- Within a place, a cut is the camera or the parts moving (`camera`, `parts`), or a plain cut to another framing.
- Between places, the transition is designed and motivated: a layer carried across (`carry`), a `match-cut`, a
  `zoom-through` a layer, a `mask-reveal` out of a layer. A whole picture sliding, pushing or wiping off for another
  (`slide`, `push`, `wipe`, `swipe`, `whip`, `crossfade`, `fade`) only when the chosen direction says
  `"hard_change_of_place": true`.
- Every shot shows concrete content from this brand, and the film meets the density bar (below).
- Nothing is empty, black, flat or still by accident: every frame shows a layer, the camera never shows past the edge
  of a place, no layer is still for more than 2 s unless it says `"hold": true`, and every shot moves.

**Why `shots.json` stays:** `shots-to-video.mjs`, the per-scene render cache, the page's Text editor,
`logs/text-edits.jsonl` and the review's time-to-shot mapping all read it. `board-to-shots.mjs` writes it from the
board by script (deterministic; continuity resolved; the user's edited words merged back), so no model ever writes
the engine's input and nothing downstream changed.

### `board.json`

Two short examples, deliberately unlike each other. A product dashboard, one place the camera travels over:
```json
{ "version": 1, "brand": "ledgerly", "direction": "d2", "template": "launch", "ratio": "16x9", "fps": 30, "length_s": 24,
  "facts": [ { "id": "f1", "text": "4,200 finance teams", "source": "site home, under the hero" },
             { "id": "f2", "text": "Invoices match bank lines automatically", "source": "site /features" } ],
  "places": [ { "id": "app", "part": "Workspace", "what": "the workspace on its paper ground", "size": [2400, 1350] } ],
  "shots": [
    { "id": 1, "start_s": 0, "end_s": 2.5, "place": "app", "story": "The revenue card fills in", "facts": ["f1"],
      "text": { "mrr": { "value": "Monthly recurring revenue", "role": "ui" }, "v": { "value": "4,200", "role": "number" } },
      "camera": [ { "t": 0, "x": 1200, "y": 675, "zoom": 0.9 }, { "t": 2.5, "x": 1100, "y": 600, "zoom": 1.1, "ease": "move" } ],
      "layers": [ { "id": "chart", "part": "RevenueChart", "state": "empty", "bind": { "label": "mrr", "value": "v" }, "z": 2,
                    "keyframes": [ { "t": 0, "x": 1100, "y": 600, "opacity": 0.3 }, { "t": 0.4, "opacity": 1, "ease": "enter" }, { "t": 1.2, "state": "filled" } ],
                    "behaviours": [ { "kind": "count-up", "prop": "value", "t": 0.6, "dur": 1.2 } ] } ],
      "exit": { "move": "camera" } } ] }
```
A consumer app in 9:16, two places, the phone carried from one to the other:
```json
{ "ratio": "9x16", "places": [ { "id": "sill", "part": "Sill", "what": "a sunny window sill" }, { "id": "screen", "what": "the app full frame on cream" } ],
  "shots": [
    { "id": 1, "start_s": 0, "end_s": 2.5, "place": "sill", "facts": ["f1"], "text": { "snap": { "value": "Snap a photo", "role": "headline" } },
      "layers": [ { "id": "phone", "part": "Phone", "state": "camera", "keyframes": [ { "t": 0, "x": 540, "y": 1100, "rotate": -4 }, { "t": 1.2, "rotate": 0, "ease": "drop" } ] },
                  { "id": "snap", "text": "snap", "box": [800, 160], "size": 96, "keyframes": [ { "t": 0.2, "x": 540, "y": 420, "opacity": 0 }, { "t": 0.7, "opacity": 1 } ] } ],
      "exit": { "move": "carry", "layer": "phone" } },
    { "id": 2, "start_s": 2.5, "end_s": 5.5, "place": "screen", "facts": ["f2"],
      "layers": [ { "id": "phone", "part": "Phone", "state": "result", "keyframes": [ { "t": 1.0, "x": 540, "y": 960, "scale": 1.4 } ] } ] } ] }
```
- **Coordinates:** each place has its own coordinate system, `size` [w, h] in place px (default: the frame of the
  ratio: 1920×1080, 1080×1350 for 4:5, 1080×1920 for 9:16). A layer's `x`, `y` is its **centre** in place px; `w` is
  its width (default the part's natural width), `scale` multiplies it. The camera's `x`, `y` is the place point at
  the frame's centre and `zoom` is frame px per place px (default: the whole place fitted in the frame). A place may
  be bigger than the frame (the camera travels) and may be `"infinite": true` when its ground repeats.
- **Places:** `{ id, what, part?, size?, infinite? }`. `part` is the kit part that draws it (kind `place`); without
  one the engine draws the brand ground. One place is just the case of length one; a place can be as light as
  "the brand colour and its type".
- **Shots:** `id`, `start_s`/`end_s` (back to back from 0 to `length_s`), `place`, `story` (one plain sentence),
  `facts` (ids), `text` (every word, as in shots.json: `{ field: { value, role } }`), `camera` (keyframes), `layers`,
  `exit` (`{ move, layer?, why? }`, the cut to the next shot), and optionally `hero`, `signature`, `site_motion`,
  `sound`. `custom: { scene, why }` makes the shot hand-written code (`custom/scenes/<scene>.tsx`); `why` is one line
  on what data cannot express (a fluid, a particle field, a bespoke procedural effect). Data shots are the default.
- **Layers:** `{ id, part | text, state?, props?, bind?, z?, keyframes, behaviours?, hold?, offstage? }`. `part` is a
  kit part; `text` a text field drawn in the brand's type (with `box` [w, h] and `size` px at a 1080 frame);
  `bind` maps a part's text props to the shot's text fields (`{ "label": "mrr" }`), so words stay editable; `props`
  are the part's other props (numbers, `src` for media in `public/`). `z` orders layers (default their order).
- **Keyframes:** `{ t, x?, y?, w?, scale?, rotate?, opacity?, state?, props?, ease?, offstage? }`, sparse: a key
  keeps every field it does not set from the key before. `t` is seconds from the shot's start; `ease` is how the
  move *into* this key goes: `linear`, `enter`, `exit`, `move`, `drop` (the brand's `motion_tokens.ease`),
  `spring` (critically damped from the brand's stiffness) or `hold` (a jump on the key). `state` switches on its key
  and the part receives `stateT` (seconds in that state) to animate the change itself. Numbers inside `props`
  interpolate.
- **Behaviours** (a fixed set, `remotion/src/lib/keyframes.mjs` → `behave`): `type-on { prop, t, dur | cps }`,
  `count-up { prop, from?, to?, t, dur, decimals? }` (to: the bound field's number), `draw-on { prop?: "draw", t, dur }`,
  `stagger { prop?: "reveal", t, dur }` (the part brings its children in one after another from that 0..1),
  `drift { amp?, period?, rotate? }`, `pulse { amp?, decay? }` (on the music's beats).
- **Continuity:** a layer with the same `id` in the next shot of the same place starts exactly where it ended
  (position, size, state), and the camera carries on, unless the exit is a `cut`. Leave out its `t: 0` key to get
  this; a `t: 0` key somewhere else is a jump and fails the lint. On a `carry` between places, the carried layer
  keeps its place on the frame through both cameras. `board-to-shots.mjs` resolves this before the engine sees it.
- **The engine:** a data shot renders with the built-in `timeline` scene: it mounts the place part with the camera,
  then each layer's kit part at its sampled pose with its state, props and behaviours. The maths is one shared
  module (`remotion/src/lib/keyframes.mjs`), used by the engine and by every script, so what the lint checks is what
  renders. HyperFrames does not play data shots (it draws their fallback).
- **Later:** every value a viewer can see is a field of a keyframe, so the page edits a keyframe or a layer's time
  without Claude (`board-edit.mjs`, below), exactly like text edits.

**The content-density bar** (`DENSITY` in `scripts/lib/board.mjs`; script.json and board.json both carry
`facts: [{ id, text, source }]` and `shots[].facts`): a **fact** is one concrete thing from this brand (a product or
feature named as the site names it, a number, a place, a date, a real line of its copy). A fact is **grounded** when
every number in it and at least half of its other words (3 letters or more, not stop words) appear in the brand's own
sources: `brand.json`, `brief.json`, `site-source.json`, the brand folder's `refs/` (saved site source and page
text, PDF text), `P/sources/` (the user's uploads as text) and the file names in `public/`. The film needs at least
`max(3, ceil(length_s / 3))` distinct grounded facts on screen (30 s → 10), and every shot shows concrete content
(a grounded fact, a grounded text field, or a real media file). A brand with no website still passes from its kit
and uploads. A drafted script is used only when it passes (`board-lint.mjs P --script <file>`).

### `kit-spec.json` (Opus, short)

```json
{ "film": "sprout-launch", "direction": "d1",
  "places": [ { "id": "sill", "part": "Sill", "what": "a sunny window sill where the phone rests" } ],
  "parts": [ { "name": "Phone", "kind": "device", "what": "the phone with the app on screen", "size": [520, 1060],
               "states": ["camera", "result"], "slots": [ { "prop": "plant", "role": "ui", "site_value": "Monstera", "max_chars": 22 } ],
               "colours": ["Leaf", "Cream"], "source": "refs/source/app-screen", "from": "site", "used_in": [1, 2] } ] }
```
- `kind`: `place`, `ui`, `device`, `logo`, `illustration`, `type`, `shape`, `photo`, `background`, `chart`, `other`.
  A place is a part of kind `place`; its component draws the world and takes the camera.
- `states`: names the board uses (at least one). `slots`: the part's words, each a text prop with `role` and
  `max_chars`. `colours`: brand colour names or roles. `source`: the saved site source to copy (`site-source.mjs`),
  or null for a part drawn from the brand kit alone (a brand from a PDF or uploads). `from`: `site`, `brand`,
  `upload` or `drawn`. 12 parts at most: only what recurs.

### `kit.json` (written by `check-kit.mjs`)

`{ parts: [ { name, kind, file, import, what, source, size: [w, h], place: bool, states: { <name>: { <prop>: value } },
props: { <prop>: { type, meaning, default?, role?, site_value?, max_chars?, hard_max_chars?, max_lines? } },
text_props: [ { prop, role, max_chars, hard_max_chars, max_lines, site_value? } ], site_motion: [ids] } ] }`, from
each component's own `export const kit = { ... }` (older files: `export const cast`). `cast.json` from older
projects is read as part of the kit.

## shots.json

The engine's shot list, generated from `board.json` (`"from_board": true`). Data shots have `"scene": "timeline"`,
`"data": true`, `kit` (the parts they use), `place`, `props.board` (the resolved place, camera and layers),
`camera: { push: 1, drift: [0, 0] }` (the engine adds no camera of its own) and an explicit `in`: `stage` (a plain
cut inside one place) or the board's designed move with its `handoff`. Older projects wrote it by hand: written after `treatment.md` and checked by `shots-lint.mjs`; `remotion/shots-to-video.mjs` turns it into `video.json`. **Every shot is a custom scene and every cut a named transition with a shared hand-off element.**
```json
{ "fps": 30, "ratio": "16x9", "template": "launch", "brand": "acme",
  "shots": [ { "id": 3, "scene": "acme-screen-opens", "fallback": "device", "start_s": 5.5, "end_s": 8.2,
               "text": { "headline": { "value": "Legal research\nfor Nepali lawyers", "role": "headline",
                                       "max_chars": 34, "hard_max_chars": 48, "max_lines": 2, "box_px": [960, 300], "size_px": 120 } },
               "media": "public/app.png", "props": { "bg": "secondary" },
               "in": { "move": "object-carry", "ms": 600 },
               "handoff": { "id": "laptop", "rect": [560, 230, 800, 540], "r": 24, "color": "fg" },
               "type": { "reveal": "word-stagger", "stagger_ms": 60 }, "camera": { "push": 1.045 },
               "sound": ["tap@in"], "note": "the laptop lands from shot 2, its screen fills the frame as the ground turns indigo",
               "signature": true } ] }
```
- `scene`: the shot's own scene id, written by a scene-builder in `P/custom/` (never a stock piece). `fallback`: the stock piece (`pieces.md`) drawn only when that scene fails to compile.
- `in.move` (from the second shot on): the designed transition, one of `object-carry`, `match-cut`, `push-shared`, `colour-wipe`, `mask-reveal`, `camera-through`. `shots-to-video` picks the engine transition it runs on (`in.type` overrides it; `ms` its length).
- `handoff` (on the incoming shot): the element both shots share and where it sits on the cut frame: `{ id, rect: [x, y, w, h] | "full", r?, rotate?, color? }` (frame px, top-left corner; a list for several elements). The outgoing shot ends with the element in that rect and the incoming shot starts from it; the engine gives it to the outgoing scene as `handoff.out` and the incoming one as `handoff.in` (`remotion/TOOLKIT.md`). The scene-builders on both sides of the cut get this one spec.
- A hard cut or cross-fade has no `in.move` and says why in `in.props.why`, only where the treatment asks for it.
- `text`: **every word the shot shows, as data**: `{ <field>: { value, role, max_chars, hard_max_chars, max_lines, box_px?, size_px?, original?, edited? } }`; `{}` for a shot without words. Words are never a plain string, `title`, `subtitle` or `props`.
  - `value` (a line break is `\n`) and `role` (`headline`, `sub`, `label`, `ui`, `number`, `url`, `caption`) are written by the story pass.
  - `max_chars` (the longest text that renders exactly as designed: the recommended maximum the editor shows), `hard_max_chars` (the most the box takes at the role's smallest size; the editor blocks beyond it), `max_lines`, and optionally `box_px` `[w, h]` and `size_px` (the designed size at a 1080 frame) come from the scene: it declares `export const text = { <field>: { ... } }` and `check-scene.mjs` writes them here (under a lock; parallel workers never edit `shots.json` themselves).
  - `original` and `edited: true` are set by the page's Text editor on the first change. **A field with `edited: true` is the user's: no revision, fix round or review note changes its words.** The page appends each change to `P/logs/text-edits.jsonl` (`{ ts, shot, field, from, to }`); the director reads it before changing a shot.
  - Scenes read fields with the toolkit's `useText(field)` and `<FitText field>` and never type words (`remotion/TOOLKIT.md` → "Text is data").
- **Text sizes depend on the kind of video** (`scripts/lib/text-rules.mjs`; the type is `shots.json` → `template`, else `brief.json` → `type`). A launch film or other voiceless piece sizes text by the design, down to the engine's `<FitText>` minimum per role (share of the frame's short side: headline and number 6 %, sub 3.7 %, caption 3.4 %, url 3 %, label 2.6 %, ui 2.2 %); nothing forces supporting text large. Voice-led videos (`talking-head`, `testimonial`, `reel`, shorts) need it big: headline and number 6.5 %, sub 4.5 %, caption 5 %, url 3.2 %, label 3 %, ui 2.6 %, a statement 8 %. The taste file wins over both.
- `cast` (optional): the cast members the shot shows (`["Device"]`, names from `cast.json` or `brand.json` → `cast_candidates`). The scene imports them instead of drawing them; `scene-pack.mjs` lists them in the shot's file (or says to draw one that was not built), `check-scene.mjs` and `shots-lint.mjs --built` note a listed member the scene does not import, and `shots-lint.mjs` fails a name that is neither built nor planned.
- `site_motion` (optional): the id (or ids) of a `brand.json` → `site_motion` entry this shot rebuilds in code. shots-lint notes when the brand has `high` entries and no shot uses one, and fails an id that is not there. (`shots-to-video` copies the field into the scene's props.)
- `start_s`/`end_s` (or `beats`) time the shot. `signature: true` marks the shot(s) that carry the treatment's signature move; `hero: true` the one bespoke hero moment. Top level: `"brand": "<slug>"`, and `"series": true` when the brief asks for a series.
- `carry` (optional, the kit's continuity layer): an object that survives the cut into this shot; it must name an object defined with a `kind` (top-level `"carry": [{ id, kind: shape|device|word|image, ... }]` or inline), or be one of the named moves (`pieces.md`).
- **shots.json from the board** (`"from_board": true`): `board-lint.mjs` owns the structure, so shots-lint checks only the words (as data, with limits under `--built`) and that a custom shot has its own scene and a fallback; originality compares what the shots show (place and kit parts) instead of the scene name `timeline`.
- **shots-lint** fails when on-screen words sit outside `text`, a text field has no `value` or `role`, with `--built` (after the scenes are written) a field lacks `max_chars`, `hard_max_chars` or `max_lines` or its words pass the hard limit, a shot is not custom (a stock `scene`, or no `fallback`), a cut has no `in.move` from the list or its shot no complete `handoff` (a plain cut without `in.props.why`), more than half the shots share one camera move or have no motion, shot lengths are near-uniform (stddev under 25% of the mean), a launch of 15 s or more has fewer than 2 carries or hand-offs, no shot is `signature`, no shot is `hero`, one layout repeats more than twice in a row, the end card holds more than 2.5 s after the later of its last element landing and the music end hit (`beats.json` `end_hit_s`), a carry has no kind, or sizes are too small for the kind of video (from numeric props and `text.<field>.size_px`, judged as the shot's `fallback` kind, px at a 1080-high frame: a device's `size` (its width) under 45% of the frame width, a phone's height (2.05 x size) under 45% of the frame height, a non-text hero's `size` under 45% of the short side, text under its role's floor above; in a voice-led video also a statement's `size` under 8% or its `fill` under 0.5). It exits 1 on any problem. **Originality** (against `~/.video-studio/history.jsonl`, `--history` to override): it fails when the ordered scene-and-transition sequence overlaps more than 60% (longest common subsequence over the longer list) with a video of a different brand, or reuses another brand's hero or signature shot; it notes an over-60% overlap with an earlier video of the same brand unless `series` is true.

## video.json

The engine's whole input: complete and self-contained, times in frames. Both engines read the same file.
```json
{ "fps": 30, "width": 1920, "height": 1080, "duration": 900,
  "brand": { "...": "brand.json incl. motion_tokens, file paths relative to public/" },
  "template": "launch",
  "scenes": [ { "id": 3, "scene": "device", "from": 243, "dur": 100, "props": {},
                "in": { "type": "match-cut", "dur": 18, "props": {} }, "type": {}, "camera": { "push": 1.045 } } ],
  "beats": { "beats": [0, 16, 32], "bars": [0, 64], "hits": [243] },
  "text": { "noPeriods": true },
  "audio": { "src": "mix.wav" },
  "sfx": [ { "t": 243, "kind": "tap" } ],
  "quality": "preview" }
```
- `scenes[].props` are exactly the props of the scene named by `scene` (see `pieces.md`). Unknown keys are ignored. Every scene renders with only `brand` plus its props.
- `scenes[].in`: the transition into the scene, run over its first `dur` frames while the previous scene keeps playing underneath. Types: `cut`, `color-flip`, `wipe-linear`, `wipe-radial`, `wipe-iris`, `iris`, `wipe-shape`, `wipe-torn`, `push`, `soft-push`, `match-cut`, `object`, `zoom-through`, `morph`, `mask-reveal`, `light-streak`, `whip`, `flip`, `glitch`, `over`. `over`: the new scene simply draws over the old one, which keeps playing for `dur` (the new scene's own pieces do the entrance; use it with shape wipes). HyperFrames supports `cut`, `match-cut`, `over`, `wipe-linear`, `wipe-torn`, `wipe-radial`, `iris`, `wipe-shape`, `push`, `soft-push`, `mask-reveal`, `morph`; the others are drawn as the nearest of these, with a warning in `out/hf-render.json`.
- `beats`: the music grid in frames (from `beats.json`), for pieces that move on the beat.
- `text`: on-screen text rules from the taste file. `noPeriods` drops sentence periods (decimals and addresses stay).
- `audio.src` is relative to `public/`; it is muxed after the picture.

## Scripts (`SKILLS/video-kit/scripts`)

Call them as `node SKILLS/video-kit/scripts/<name>.mjs ...`. Each has `--help`, prints one `ok <what>: <facts>` line on success (stills also list their paths, one per line), or `error: ...` and exit code 1. Unknown flags are errors in the render scripts.

| Script | Args | Output |
|---|---|---|
| `tools.mjs` | `check` \| `install [--need captions,footage,refs] [--yes]` \| `which <ffmpeg\|ffprobe\|whisper\|yt-dlp>` \| `settings get [key]` \| `settings set key=value ...` | `tools.json`, `settings.json`. `check` says `first run yes` when settings.json is missing. Install: the engine (`npm ci` when `remotion/package-lock.json` exists, else `npm install`), ffmpeg (a system one with the needed filters, looked for on PATH and in `/opt/homebrew/opt/ffmpeg-full/bin`, `/opt/homebrew/bin`, `/usr/local/bin`; only without one, ffmpeg-static), ffprobe (the one beside ffmpeg, the system's, then Remotion's own; ffprobe-static is installed only when the Remotion engine is absent), the browser. brew/winget commands are printed, never run. |
| `site-source.mjs` | `<url> --brand-dir DIR [--project P] [--pick id=selector ...] [--max 6] [--budget 60] [--scheme light\|dark] [--static]` | the real source of the site's key objects under `DIR/refs/source/<id>/` and `cast_candidates` in both `brand.json` files (above), and the page's visible words in `DIR/refs/text/<host-path>.md` (the facts' ground truth). A headless browser (the engine's headless shell, else Chrome) over the DevTools protocol: picks from `--pick`, the `site_motion` selectors, the hero visual, the logo lockup and repeated cards; a part inside a kept object (a device's screen) is folded into it with its motion. Without a browser, a static pass for simple selectors. About 5 s on a real site |
| `script-shots.mjs` | `P [--seed]` | `shots.json` from `script.json`: one custom scene per script shot (`s01`..., fallback `statement`), the script's cuts moved onto the music (the nearest bar within 0.35 s, else the nearest beat within 0.3 s), text fields `t1`, `t2`.. from the titles with a guessed role, the story as the note; lists `build.scenes`. Later runs sync the script's words into those fields (never an `edited` one), keep everything the author changed, and print the shots whose words changed and those whose structure no longer matches the script |
| `author-pack.mjs` | `P [--taste file] [--brand-dir DIR] [--out file]` | `author-pack.md` (above), in about a second; run again when the script, music or material change |
| `look.mjs` | `P <style\|mid\|full\|shots> [--scenes ids] [--plan] [--no-prerender]` | the author's look: `shots-to-video.mjs`, then ONE `render.mjs --stills` call with a reason (`style`/`mid`/`shots`: start, middle and end of the given or finished scenes into `out/stills/`; `full`: one still a second with shot numbers into `out/look/full/`, and the `check` step goes active), tiled into `out/look-<kind>.jpg` and `out/look.jpg`. It costs one bundle at most and reuses it while `custom/` is unchanged (`lib/bundle.mjs`: the key is the kit's engine source plus every file in `custom/`, dot folders left out). `mid` then starts the finished scenes' segments rendering in the background (`render.mjs --segments`). `--plan` prints `{ kind, scenes, render, sheet, bundle: reused\|new, key }` without rendering. Prints `notes from the director:` when `notes-for-author.md` changed since the last look |
| `helpers.mjs` | `P list` \| `P wait [--timeout 30]` \| `P start <id> [--model sonnet]` \| `P done <id> [--failed "why"]` | the author's helper requests (`helpers.json`), statuses appended to `logs/helpers.jsonl`; `wait` prints `requests: <ids>` for requests nobody started or `done: the author is finished` once the author's `check` step has started (both exit 0), exit 2 on timeout |
| `site-text.mjs` | `<url> --project P [--out file] [--budget 8]` | the page's words by plain fetch, no browser, in about a second: `P/site-text.md` (title, description, visible text, headings as `#`). The directions are written from it at once; `thin` (under 80 words) means a page drawn by JavaScript, so the writer uses the sections' text instead |
| `site-record.mjs` | `<url> [--project P] [--brand-dir DIR] [--out DIR] [--clips hero,scroll,interact] [--seconds 3] [--fps 30] [--size 1440x900] [--scale 1] [--interact hover:<sel>\|click:<sel>] [--budget 60]` | 1 to 3 clips of the real site, recorded frame by frame on a virtual clock (a script injected before the page's own replaces `performance.now`, `Date`, timers and `requestAnimationFrame`, and pauses and seeks every CSS animation; the recorder steps 1/fps s and screenshots each frame) with the engine's headless browser; `hero` (the load), `scroll` (an eased scroll down the page), `interact` (one hover or click). Into `<brand-dir>/recordings/` (copied to `public/` by `assets.mjs`) and `P/public/recordings/`, with `recordings.json`. Skips quietly (`ok site-record: skipped (why)`) when the site will not record. About 10 to 30 s |
| `board-shot.mjs` | `P <shot id> <shot.json> [--no-mark]` \| `P <shot id> --give-up` | an animator's refined shot into `board.json` under a lock: only `camera` and `layers` are taken (times, place, exit, words and facts stay the storyboard's), the board is linted with it and the shot's problems (or a jump it causes at the next cut) fail it; on a pass it is written and the shot marked `compiled`. `--give-up` keeps the storyboard's own key poses and marks it compiled |
| `resume.mjs` | `P [--json]` | where a run stopped: `ok resume: next <step>; done ...; skip ...; todo ...; stale ...` from `state.json` and the files on disk (the author's build: script and its density, the shot list, the shared world in `custom/`, the scenes marked done, the check, the preview; the storyboard flow: board and its lint, kit parts, the kit sheet, shots compiled, `review.json` round, fixes, preview). Steps: `brief`, `brand`, `script`, `world`, `scenes`, `check`, `preview`, `feedback`, `revision`, `final`, `done` (storyboard flow: `board`, `kit`, `dailies`, `fixes`). Changes nothing |
| `brief.mjs` | `prefill P [--idea] [--url] [--brand] [--type] [--format 16x9] [--length 30] [--sound] [--reference url]... [--footage]` | `answers/brief-prefill.json`, only the fields given, merged; `--x ""` removes one |
| `brand-kit.mjs` | `check <brand.json>`; `stamp <brand.json> [...]` | `ok brand-kit: current`, or `needs site_motion,cast_candidates (url ...)` / `(no url: skip)`; `stamp` sets `kit_version` |
| `check-kit.mjs` | `P <Part> [--give-up]` | compiles `custom/kit/<Part>.tsx` (or `custom/cast/`); fails on typed words, a brand colour typed as hex, a network URL, a place not drawn through `PlaceView` with its `children`, a missing or malformed `export const kit` (kind, what, size, at least one state, props with type and meaning; a text prop needs `role` and `max_chars`); on a pass writes its entry in `kit.json` under a lock. `--give-up` sets the file aside (`logs/kit-<Part>.broken.tsx`), drops it from `kit.json`, the engine draws a stand-in block where it appears, and `review.json` gets an open note (`kit-<Part>`) without starting a round |
| `kit-sheet.mjs` | `P [--plan]` | every kit part in every state (with the words the site shows) on one labelled still, `out/kit-sheet.png`: a one-frame video of the engine's `__kit-sheet` scene (`out/kit-sheet.video.json`) through `render.mjs --stills`. About 15 s with a new bundle. `--plan` writes the layout only |
| `dailies.mjs` | `P [--tile-only]` | three stills per shot (start just after its entry, middle, end a few frames before the cut) from one bundle, shot numbers burned in (`render.mjs --stills --at start,mid,end --dir dailies --labels`), tiled in film order into `out/dailies.jpg` (one shot a row; two for vertical films). About 15 s plus 0.3 s a still |
| `check-cast.mjs` | `P <Name> [--give-up]` | (older projects; the cast is now the kit) | compiles `custom/cast/<Name>.tsx`; fails on typed words, a brand colour typed as hex, a network URL, a missing `export const cast` (props need `type` and `meaning`; a `text` prop needs a `role`); on a pass writes the entry in `cast.json` under a lock. `--give-up` sets the file aside and drops it from `cast.json` |
| `site-motion.mjs` | `<url> [--project P] [--out file] [--budget 45]` | `P/site-motion.json`: `{ url, libraries, keyframes, animations, transitions, hovers, eases, media, site_motion }` from one fetch of the page, its stylesheets and scripts (each request 8 s at most, the pass 45 s). `site_motion` is the candidate list in brand.json's shape |
| `timing.mjs` | `P [--json] [--no-save]` | where the time went (above); one line per run in `~/.video-studio/timings.jsonl` |
| `scene-pack.mjs` | `P [--taste file]` | `scene-pack.md` and `pack/shot-<id>.md`; lists `build.scenes`. Run after the lint passes and whenever `shots.json` changes |
| `check-scene.mjs` | `P <scene> [--no-mark]` | **a custom shot from the board fails** when it does not import every kit part its shot names (`kit`), does not render its place part (it would be drawing its own world), paints a full-frame background over a place, or declares its own component under a kit part's name (re-implementing it); limits come from the board when the scene declares none; fails a text field whose `size_px` is under the role's smallest size for the kind of video; warns about a listed cast member the scene does not import; compiles `custom/scenes/<scene>.tsx` with esbuild alone (about a second; no bundle, no render), checks the default export, fails on words typed into the scene (`findLiteralText` from `remotion/custom-scenes.mjs`) and on a text field without limits, writes the scene's declared limits (`export const text`) into the shot's `text` fields, warns about hard-coded colours, marks the scene `compiled`. The only check a scene-builder runs |
| `events.mjs` | `emit P <step> <kind> "<msg>" [--pct n] [--eta s] [--who claude\|user\|chat]`; `start P <step> [--who user]`; `end P <step>` | `events.jsonl`, `timeline.json` |
| | `stage P <brief\|brand\|build\|feedback\|final>`; `build P start [--kind first\|revision] [--steps ids]`; `build P <step id> <pending\|active\|done> [--n 3 --of 9] [--pct 40]`; `build P scene <id> <reading\|writing\|compiled\|rendered> [--label ..]`; `state P key=value ...`; `time P <what> <id> <start\|end>` | `state.json` (above). `stage feedback` errors until the build and the review round are done |
| | `review P <fixed\|open> <ids\|must\|all>`; `review P normalize` | `review.json` note statuses and shape |
| `board-lint.mjs` | `P [--board file] [--script [file]] [--kit-spec] [--no-density]` | the storyboard's checks above (places, same-place and between-place cuts, layers through the camera, the ratio's safe area, motion, empty frames, custom shots with a reason, kit-spec) and the density bar; `--script` only the density bar on a script; `board-lint.json` / `script-lint.json` |
| `board-to-shots.mjs` | `P [--board file] [--out file]` | `shots.json` from `board.json`: continuity resolved, every cut's engine move, text limits from the layer that draws the words, the user's edited words kept |
| `board-edit.mjs` | `P --edits '<json>' \| --file f [--dry-run]` | the page's keyframe and layer edits: `[{ shot, layer? ("camera"), keyframe?: index, t?: s, field: x\|y\|w\|scale\|rotate\|opacity\|t\|ease\|state\|props.<name>\|zoom\|start, value }]`, validated and linted (nothing is written when one fails), then `board.json`, `shots.json` and `logs/board-edits.jsonl`; prints `ok board-edit: N edits, re-render <ids>` (shots that carry on from an edited one in the same place are included). The page's endpoint: `POST /api/board-edit { edits: [...] }` → `{ ok, rerender: [ids], errors: [string] }`, then the page re-renders those shots as it does for text edits |
| `shots-lint.mjs` | `P` or `shots.json`, `[--built] [--type launch]` | the lint above (custom scenes, named cuts with hand-offs, variety, originality); `ok shots-lint: ...` or `error: shots-lint: N problems: ...`; `shots-lint.json` |
| `music-pick.mjs` | `--type launch --length 30 --mood calm,warm [--genre funk] --brand x [--exclude ids] [--project P] [--reuse]`; `--query "<the user's words>" --project P [--max 3]` | `P/music/track.json`. `--query`: up to 3 library tracks that share words with the request (moods and genres weigh most; Content ID and tracks already offered left out) appended to `alternatives` with `source: "query"`; the pick is kept. Prints `fit 0.6, fits yes`. `fits: false` means no library track matches even one requested mood: then run music-search. Tracks that match a mood always rank above those that don't. `--genre` is a hard filter (the taste file's HARD music rules); nothing in that genre is an `error:`. |
| `music-fetch.mjs` | `<track id> --project P`; `--options --project P` | cached MP3, copy in `P/music/`. `--options` fetches the pick and every alternative in `music/track.json` and writes `preview` on each, so every track offered can be played |
| `beats.mjs` | `<audio> --out beats.json` | tempo, beats, bars, hits, end hit |
| `music-fit.mjs` | `<track.json> --length 30 --out P/public/music.wav [--beats beats.json]` | fitted WAV (whole bars cut, the track's own ending on the end hit, tempo within 8 %) + `beats.json` for the new timeline |
| `mix.mjs` | `--music public/music.wav --sfx sfx.json [--voice voice.wav] --out public/mix.wav` | synthesised SFX, voice ducking, -14 LUFS / -1 dBTP, `credits.txt` |
| `assets.mjs` | `P [--brand dir]` | creates `public/`, copies every file brand.json names and every sub-folder of the brand kit (from `ROOT/brands/<slug>/`, except `refs/`) into it with the same paths, shrinks images to 2400 px, webp/heic to png; `assets.json` `{ brand: { dir, copied, missing }, files }` |
| `render.mjs` | `P [--quality preview\|final] [--scenes 3,4] [--ratio 16x9] [--fresh] [--frames a-b] [--reason "why"]` | `out/preview-v<N>.mp4` or `out/final-<ratio>-v<N>.mp4`. **One render at a time per project** (`P/out/.render.lock`; a second call waits for the first, a lock whose process is gone is taken over). `--reason` is logged with the run and its bundle. Segments cached per scene (keyed by what the segment shows: the scene's own file plus the shared files it uses, its neighbours under a transition, the brand, `public/` except `mix.wav` and `music.wav`), only changed scenes re-render. Preview 720p crf 26, final full size crf 17. Emits `render` progress ("Preparing the engine" once per new bundle, then scenes; it ends with "Cut rendered", never "preview ready") and moves the page's build bar (`build.steps[].pct`, scenes `rendered`). |
| | `[P] --warm` | bundle, browser and the one-time concurrency benchmark, with a built-in sample (no video.json needed). Prints `warm skipped` if the engine isn't installed yet. Silent on the page. |
| | `P --segments 1,2 [--reason "why"]` | renders those scenes' preview segments into the cache and stops (no cut, silent on the page): the midpoint look's pre-render. Refused only while one of those scenes is being written; a scene whose file changed while bundling is left for the preview |
| | `P --stills [--at start,mid,end,transitions \| --every 1] [--scenes ids] [--dir sub] [--labels] [--video file]` | PNGs at each scene's middle and each transition's midpoint in `out/stills/` (cleared first), named `scene-<id>-mid.png` and `scene-<id>-in-<type>.png` (the page reads the first number as the scene); with `start`/`end`, `scene-<id>-a-start.png`, `-b-mid`, `-c-end`. `--dir` writes into `out/<sub>/` instead, `--labels` burns each shot's number in, `--video` renders another input file (the kit sheet). `--every s` takes one still every s seconds over the whole film instead (`t-0012.0.png`). Prints the paths. |
| `render-hf.mjs` | the same arguments, plus `--out file.mp4 --keep` | HyperFrames fallback: builds HTML/GSAP from `video.json` in a temp folder and renders with the pinned `hyperframes` CLI, audio muxed last, same output names. `--warm` fetches the CLI; `--stills` uses `hyperframes snapshot`. `--frames` is Remotion only. Needs Node 22+. |
| `checks.mjs` | `<video.mp4> [--expect-duration s] [--expect-size WxH] [--static-threshold 1] --out checks.json` | black and empty frames, frozen stretches, near-static stretches (under the threshold one second apart for more than 2 s, outside the last 3 s; a slow push on a still counts), one-frame glitches, audio, loudness, specs, `contact.jpg` |
| `matte.mjs` | `<video> --out public/presenter.webm` | alpha cut-out (macOS Vision); elsewhere an `error:` and the template uses a framed presenter |
| `transcribe.mjs` | `<audio> --out words.json [--lang en]` | word timings via whisper.cpp, or an `error:` with the install hint |

Tests: `node SKILLS/video-kit/scripts/test/run-tests.mjs` (plain `node --test <dir>` fails on Node 22). Fixtures are generated with ffmpeg; no binary fixtures.

## The Remotion engine (`video-kit/remotion`)

- Entry `src/index.ts` registers one composition, `Video`, sized by `calculateMetadata` from the `video.json` passed as input props. The public folder is the project's `public/`.
- `src/lib`: `brand.ts` (`useBrand()`: colours by role or name, fonts, tokens with defaults, shapes, devices, logo build), `motion.ts` (`ease()`, `dur()`, `enter()`, `exit()`, `springIn()`, `stagger()`, `useBeat()`), `layout.ts` (safe areas and type scale per ratio), `text.ts` (the `text` rules).
- `src/pieces`: type, objects, screens, transitions, people, endings, texture. Each has a comment header with its props and the video types that use it; `pieces.md` lists them in plain words.
- `src/templates`: `launch`, `feature`, `explainer`, `talking-head`, `testimonial`, `reel`, plus shared scenes (`pile`, `statement`, `device`, `flip`, `cards`, `number`, `team`, `logo-build`, `end-card`, `quote`, `step`). Every scene takes `{ brand, props, dur, enter, spec }`. Lookup order: the project's custom scenes, the template, the shared scenes.
- `src/custom/index.ts`: an empty registry. A project adds scenes in `P/custom/index.ts`; `render.mjs` points the `@project` alias at it, and only then builds a new bundle.
- **Everything reads brand and motion tokens.** No hard-coded colours, fonts or durations outside the defaults in `lib`. A brand's look comes from its `brand.json`, never from brand-specific code.

## The HyperFrames fallback (`video-kit/hyperframes`)

Reads the same `video.json`, covers the templates with a smaller piece set (statement, line reveal, device, wipes, push, captions, presenter, end card, pile, logo build) and the transitions listed above. Used when `settings.json` says `hyperframes`, or when Remotion can't install or render.

## The studio page (`start/ui`)

- `node SKILLS/start/ui/studio.mjs serve --project P [--port n] [--no-open]`: one page for the whole video. Writes `P/.studio.json {port, pid, url}` and `~/.video-studio/studio-port`, streams `events.jsonl`, `state.json` and the project files over SSE. A second `serve` for the same project prints the running URL.
- `node SKILLS/start/ui/studio.mjs wait <brief|brand|script|feedback|final> --project P [--timeout min]`: exits 0 with a summary of `P/answers/<page>.json`, or 2 on timeout (run it again; answers are kept). An answer sent before the wait still counts. Run it in the background.
- `POST /api/notify` takes a Claude Code hook payload, or `{clear: true}`.
- The one-shot modes (`start|brand|script|feedback`) still work for the standalone skills.

## The director

`SKILLS/start/SKILL.md`, with worker briefs in `SKILLS/start/workers/` and the handbook in `SKILLS/start/reference/handbook/`.

**While the user is on the brief and brand pages** (everything the author needs is ready at approval): `site-sections.mjs` saves the whole home page section by section (`refs/sections/<id>/`: `shot.png`, `text.md`, `element.html`, `styles.css`, `computed.css`, `assets/`; listed in `brand.json` → `sections` and, for the project, `P/site-sections.json` then `P/sections.json` with paths under `public/sections/`); the story-writer looks at every section and writes `P/brand-read.md` (what the brand is, how its site tells it, its visual vocabulary, and its world: **the world is the brand itself, never one asset of it**), then the directions, then the storyboard: `script.json` with a top-level `world` and a `picture` per shot (`uses: [{ kind: section|recording|image|object|logo|type, ref, how }]`, `frame`, `layout`, `ground`, `moves`, `in`, `out`, `from_site`), checked by `storyboard-lint.mjs` (real material in at least half the shots, several sections, no repeated or dominant composition, every ref exists); brand-scout saves the brand kit, the site's key objects as source (`site-source.mjs`) and its words; `site-record.mjs` records the site on a virtual clock; music is picked and fitted (beats); the story-writer drafts the script for the recommended direction (density-checked); the engine is warmed.

**Build order** (after the brand stop; `SKILLS/start/SKILL.md` has the exact commands): script (the draft when it was a hit) → `script-shots.mjs` (the shot list, cuts on the music) and `author-pack.mjs` (seconds) → ONE `film-author` (Opus) builds the storyboard in `custom/`: the first two scenes, a style look, the other scenes in story order with a midpoint look (which starts the finished scenes pre-rendering), a full look with its fixes, `review.json` with what it saw → one preview render (`render.mjs --reason "first cut"`, the pre-rendered scenes from the cache) → `stage feedback`. After the user's notes: `build.kind` `revision`, steps `board` ("Your notes"), `scenes`, `preview` ("New cut"): notes mapped to shots by time and grouped by shot go back to the same author (resumed), which edits only what they touch and looks at those shots; one render of the changed shots. Footage-led videos keep the older shot-list path. A session that stops is picked up by `resume.mjs`.

**Who writes the film, and why a worker.** The film is written by one `film-author` worker on Opus, not by the main session. The skill can pin a worker's model, but not the model the user runs the main session on, and authorship is where the model matters most. The director must also stay responsive while the film is written: it keeps the page's script wait, the heartbeat and the helper waiter running, and it answers script requests. Keeping scene code and frames out of the director's context keeps it small over a long run. A worker gives up nothing here. It holds the whole film in its own context, so feedback rounds resume the same agent (SendMessage, after it has returned, never mid-turn). When that agent is gone, a fresh author is told to read the code first and change as little as possible. **Helpers** follow one file protocol that works whether or not a worker can start workers in the harness: the author lists mechanical jobs in `helpers.json`. If it has the Agent tool it starts the Sonnet helpers itself. If not, the director's background `helpers.mjs wait` sees the requests and starts them. Helpers mark themselves done on disk, and the author picks their files up at its next look. Nothing depends on a message reaching a busy agent.

**Bundles and renders:** the engine bundle is keyed by the kit source and every file in `custom/`, so it is built once per version of the code at most and every look reuses it while nothing changed (`look.mjs --plan` says which). A scene's segment is keyed by its own file plus the shared files it uses, so a change to one scene re-renders only that shot, and a change to the shared world re-renders every scene. That is why shared code stays small and the pre-render waits for the midpoint. One render at a time per project (`out/.render.lock`). Every bundle and render is logged with its reason; `timing.mjs` flags one without a reason, and the same code bundled twice.

## Optional tools (in the repo, tested, not in the default flow)

Kept working for a user who asks for them by name and for footage-led videos; the director's build path does not use them:
- **The storyboard flow:** `board.json` (`story-writer` mode `board`), `board-lint.mjs`, `board-to-shots.mjs`, `board-shot.mjs` and `board-edit.mjs` (the page's keyframe edits), with `events.mjs build P start --steps script,board,kit,scenes,dailies,fixes,preview`.
- **The kit:** `kit-spec.json` (worker `kit-spec`), kit parts in `custom/kit/` (workers `kit-builder`), `check-kit.mjs`, `kit-sheet.mjs`. The author may still write or import kit parts; `check-kit.mjs` checks one.
- **The timeline player:** data shots (`"scene": "timeline"`) played from keyframes by the engine (`remotion/src/lib/keyframes.mjs`); the author may use `useBoardShot`, `useLayer`, `<PlaceView>`, `<Placed>` in its own scenes.
- **Animators and scene-builders** (`workers/animator.md`, `workers/scene-builder.md`), `scene-pack.mjs` (their packs), `shots-lint.mjs`.
- **Dailies and the separate look:** `dailies.mjs` (three stills a shot, one bundle) and the `picture-check` worker; the footage-led path still uses them.

**Updates:** `update.mjs` (the first command of `/start`) compares `video-kit/VERSION` with the same file on the repo's `main` and, when behind, replaces every installed copy of the skills from the `main` tarball (keeping `node_modules` and `.nosync` folders), then tells the director to read `SKILL.md` again. It never touches a git checkout and never stops a run. **Bump `video-kit/VERSION` on every push to `main`.**

## Changing the kit

- No runtime dependencies in scripts beyond Node 18+ built-ins (the engines have their own).
- Scripts print one short line, or `error:` and exit 1. Details go into the output file.
- Keep test renders small and clean temp files. Run the tests before committing.
- No AI-slop copy in anything a viewer sees: no em dashes, no hype words, no periods in on-screen text.
