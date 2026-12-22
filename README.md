# video-studio

**Docs and walkthrough: [designbyhalf.com/lab/video-studio](https://designbyhalf.com/lab/video-studio)**

A video studio for Claude Code. Add the skills, type `/start`, and Claude takes a website or an idea all the way to
finished, checked video files for Reels, TikTok, YouTube or your site. Your feedback is turned into a taste file,
so each video gets closer to how you like things.

## Quick start

```bash
npx skills add designbyhalf/video-studio
```

Then open Claude Code and type:

```
/start
```

Or skip the command and say what you want: "make a launch video for my app".

**Updates.** `/start` checks this repository first and updates the installed skills when they are behind, so you
always run the latest version.

The studio page opens by itself. Every message from Claude during a video ends with its link (`Studio: http://127.0.0.1:…`), and typing `/start` again reopens the video you were working on.

**First run.** `/start` asks once before installing the tools it needs, and once whether you make videos for a
company of 4 or more people without a Remotion licence (that picks the engine). On yes it installs in the
background and carries on with your brief while it works, into `~/.video-studio`: the video engine (Remotion) and
a headless Chrome for it. For ffmpeg it uses a full ffmpeg already on your machine when it finds one, and
otherwise installs `ffmpeg-static`. Nothing else on your machine changes. Extras such as speech transcription or
downloading reference videos are only offered when a video needs them.

## The studio page

`/start` opens one local page that stays open for the whole video. You go through it in order:

1. **Brief.** What the video is for, who it is for, the length and the format.
2. **Brand, direction and music.** One approval. The brand's colours, fonts and logo and three directions appear
   within a minute or two, with music to pick from. If none of the tracks fits, describe the music you want and
   the studio searches for it.
3. **Build.** Progress by step (Storyboard, Building the pieces, Scenes, Claude's look, Preview) and by scene. The
   storyboard shows every shot with the part of your site it uses. You can ask for script changes in words, and
   add images to a shot with a line on what to do with them, any time before the final video.
4. **Feedback.** A preview Claude has already reviewed and fixed once. Leave timeline comments on moments and
   ranges, with images if you like: Claude places them or takes them as a reference, as your words say. The Text
   tab changes on-screen words without Claude, within the length each text field allows. Notes are applied in
   place and the new preview swaps in.
5. **Final.** The finished files.

Prefer the terminal? Say so and Claude asks the same questions in chat.

## Taste

Your taste file wins over the studio's defaults. It lives in `taste/<name>.md` in your studio folder (or
`~/.video-studio/taste/`); until you have one, the starter taste in `skills/taste/starter.md` is used.
`/learn-taste` turns your feedback into rules in that file.

## Engines

- **Remotion** (default): React motion graphics. Free for individuals, non-profits and companies up to 3 people;
  larger companies need a Remotion licence.
- **HyperFrames**: HTML and GSAP. Used when you say you are a company of 4 or more without a Remotion licence.
  It needs Node 22 or newer.

## Requirements

- The Claude Code desktop app. It also runs in a terminal, where Claude reads your site with scripts but cannot
  browse it or search for new music; put brand files (a PDF guide, logos, screenshots) in an `Assets` folder there.
- Node 18 or newer (22 or newer for HyperFrames).
- macOS, Linux or Windows.
- About 850 MB of disk space for free tools, installed by `/start` on the first run after it asks.

## Tests

```bash
node skills/video-kit/scripts/test/run-tests.mjs
```

```bash
node --test skills/start/ui/test/*.test.mjs
```

## Other ways to install

Claude Code plugin:

```
/plugin marketplace add designbyhalf/video-studio
/plugin install video-studio@video-studio
```

The full studio folder (footage, projects, outputs, taste file, setup scripts):

```bash
git clone https://github.com/designbyhalf/video-studio.git my-studio
cd my-studio
./scripts/setup.sh          # installs the core tools and links the skills
./scripts/doctor.sh         # checks everything is ready
claude
```

or `npx github:designbyhalf/video-studio --full`. To use the cloned skills in any folder, run
`./scripts/install-skills.sh` once.

## The flow

```
/start: brief -> /brand -> /storyboard -> /music + /inspo -> /make-video -> /review -> /feedback
                 you approve  you approve                                              you comment
                                                  /taste  <-  /learn-taste  <--------------+
```

You do not need to type the skills. `/start` runs them in order and stops where you should decide. Each skill also
works on its own.

| Command | What it does |
|---|---|
| `/start [idea or url]` | The guided way in: brief, then every step below in order, stopping for your approval |
| `/brand <url, pdf or guideline>` | Reads real colours, fonts, logo, patterns, voice and motion style into `brands/<brand>/` |
| `/storyboard <url or idea> [type] [genre] [ratio] [length]` | Offers 3 directions, writes a timed beat sheet and hands the script back for your approval |
| `/music [mood] [bpm]` | Picks a track from the built-in library, cuts it so its own ending lands on the end card, writes credits |
| `/inspo [feel] [urls]` | Turns reference sites and films into a short style brief |
| `/make-video` | Turns the script into a shot list, builds it with the engine and renders versioned files |
| `/review` | Automatic checks (blank frames, loudness, specs, contact sheet) and a taste check; thumbnails and zips on request |
| `/feedback [video]` | Timeline comments on moments and ranges; Claude fixes every note in the next version |
| `/learn-taste [name]` | Turns your feedback into rules in `taste/<name>.md` |
| `/taste [name] [check file]` | Loads your rules before work, or grades a storyboard or cut against them |

Types: `launch`, `feature`, `explainer`, `reel`, `mockumentary`, `testimonial`, `teaser`.
Genres: `calm-premium`, `punchy`, `documentary`, `comedy`, `cinematic`, `kinetic-type`.
