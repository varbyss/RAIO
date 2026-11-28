# RAIO — plan

RAIO is one desktop tool for the SVLAB channel's review and management work. It does not make videos. It is where the
user watches what the AI built, says what is wrong (with timestamps), decides what goes to the render queue, and where
the stats come back after upload.

Written 2026-11-28. Status: M0, M1, M2 and M5 (Sceneboard data) built 2026-11-28, with BRM's and Sceneboard's whole UIs merged into RAIO (Render, Ideas, My videos pages; user: "we want all in one"); M3, M4, M6 to do. Read with [ARCHITECTURE.md](ARCHITECTURE.md).

## Goals (from the user, 2026-11-28)

| # | The user asked for | What RAIO does |
|---|---|---|
| G1 | Watch material made in another chat before it goes to the queue; timestamped notes on what's wrong; extra notes per video; cross a project out and recover it | **Review** module (§1) |
| G2 | Access to the BRM and Sceneboard APIs, plus its own API so the AI can put videos in the queue | **Bridges** + **RAIO API** (§2) |
| G3 | A Brave extension that copies YouTube (and Meta) stats with one click into Sceneboard / Obsidian for that video | **Extension** (§3) |
| G4 | Start BRM and Sceneboard by itself, so the user doesn't click them before the AI works | **Services** (§4) |
| G5 | A lightweight video editor (LosslessCut-like, easier) that shows the AI's whole montage | **Editor** (§5) |
| G6 | Claude Code integration comes first | **Claude** (§6) |
| G7 | Built on something light (Python, like BRM and Sceneboard) | Python stdlib server + plain HTML/JS UI (ARCHITECTURE) |
| G8 | Plan, features and docs first, analyse, then build | this file, [ANALYSIS.md](ANALYSIS.md) |
| G9 | A detailed analytics page (added mid-planning) | **Analytics** (§7) |

The loop RAIO closes:

```
AI builds a cut ──submit──▶ RAIO Review ──user notes──▶ AI reads feedback (MCP) ──fixes .blend / re-edits──▶ new version
                                │ approve
                                ▼
                      "Queue in BRM" (user or AI, explicit) ──▶ BRM renders ──▶ final ──▶ upload (user)
                                                                                        │
                Brave extension ◀── Studio page ◀───────────────────────────────────────┘
                     │ capture
                     ▼
            RAIO stats store ──▶ Sceneboard card + Obsidian video note + Analytics page
```

## 1. Review (G1)

**Projects.** RAIO scans the project roots (default `F:\ContentCreation\Blender\tmp\ALL\SZN3\projects`) and lists every
folder (`P01_…` … `P13_…`, `EXP01_…`). Each project shows its id, name, state, versions, open notes, and its BRM jobs.

- **Cross out / recover.** A project can be *struck* (crossed out, greyed, moved to the bottom, hidden by the default
  filter) with an optional reason, and *recovered* later. Striking never deletes or moves files. Both are logged.
- Extra per-project notes (free text, markdown).

**Review items and versions.** A review item is one video (a Short cut, the 4K long cut, an EEVEE review…). Each submit
creates an immutable **version** (v1, v2…). On submit RAIO **snapshots** the file into its own media store, because the
AI overwrites `edit/P11_final_Short_9x16.mp4` on every rebuild and the notes on v1 must keep pointing at v1's picture.

- Sources: the AI submits through the API/MCP (with a `timeline.json`, see [TIMELINE.md](TIMELINE.md)); the user can
  also add any file from a project's `edit/` folder (RAIO lists the ones not yet submitted).
- Item states: `in_review` → `changes_requested` | `approved` → `queued` → `rendered` → `published`. `rejected` is the
  per-item cross-out (recoverable).

**Player.** Frame-accurate playback (60 fps): play/pause (Space), frame step (`,` `.`), ±1 s (`←` `→`), J/K/L shuttle,
speed 0.25×–2×, loop a range, A/B compare two versions side by side or with a wipe, mute/solo the audio, full screen.
The timecode shows `mm:ss.ff`, the output frame, and, when there is a timeline, the clip and its **source frame**
(`L2 f140`).

**Notes.**
- `N` (or a click on the timeline) drops a note at the playhead; drag on the timeline for a range note.
- Each note has a tag: `picture`, `camera`, `motion`, `sound`, `timing`, `label`, `brand`, `other`; a severity
  (`must` / `nice`); text; optional still (RAIO grabs the frame as a PNG so the AI sees exactly what was meant).
- With a timeline, a note is stored with its clip, level, `.blend` path and source frame, so the AI knows which file and
  frame to fix (see TIMELINE.md §Mapping).
- Notes are `open` → `resolved` (by the AI, with a reply line, e.g. "fixed in v3: camera lowered 0.4 m") → the user can
  `reopen`. A new version inherits open notes, shown as "carried over from v2".
- General notes per version (not tied to a time) and a verdict: *changes requested* / *approved*.

**Review checklist.** Optional per-project checklist the user ticks (e.g. Rulebook review gates); shown read-only to the AI.

## 2. Bridges and the RAIO API (G2)

**BRM bridge** (server-side, BRM's own token from `C:\Users\var\blender_monitor_config.json`, never sent to the browser):
status, list jobs, add files with settings, update jobs, start/stop, `on_complete`, log tail. Every call retries once on
`401` after 1.5 s (BRM's known token race) and calls are spaced ≥ 1.5 s apart.

- A submission may carry a **render spec** (the `.blend` files, frames, settings, output) — what BRM should render if
  the version is approved. "Queue in BRM" sends exactly that spec. Approval alone never queues anything.
- Queue view in RAIO: BRM jobs grouped by project, progress, ETA, and which review version each job belongs to.

**Sceneboard bridge** (`http://localhost:6767`): read cards, add My Videos / Ideas, links, resync, media. Called
server-side (Sceneboard refuses browser origins).

**RAIO API** (`http://127.0.0.1:6790/api`, token) — everything the UI does, the AI can do. Full list in [API.md](API.md).
Every call by an agent is written to the **activity log** that the UI shows ("Claude submitted P11 v3", "Claude queued
5 jobs in BRM").

## 3. Brave extension (G3)

A Manifest V3 extension ("RAIO Capture"), loaded unpacked in Brave once. Details: [EXTENSION.md](EXTENSION.md).

- On a YouTube Studio page (video analytics: Overview / Reach / Engagement / Audience; channel analytics; the Earn page)
  the popup shows what it read: video id, title, the metrics with their values, the date range, the retention curve when
  visible. One click **Save** sends it to RAIO.
- RAIO stores the snapshot, then (per the settings) writes the stats to the **Sceneboard** card (resync + a note) and to
  the video's **Obsidian** note (a `## Studio stats` section RAIO owns; `## My notes` is never touched), and links the
  video to its project.
- On a public YouTube watch / Shorts page: views, likes, comments, title (no Studio needed).
- **Meta** (best effort, later milestone): Meta Business Suite insights for a reel: plays, reach, average watch time,
  likes, shares.
- Reads only what is on the open page. No logins, no passwords, no API keys, no background crawling.

## 4. Services (G4)

RAIO starts, watches and stops the other apps:

| Service | Start | Healthy when |
|---|---|---|
| BRM | `pythonw` 3.14 `BRM_opencode.pyw` (in its repo folder), a visible window | `GET /api/ping` on 8765 answers |
| Sceneboard | `py -3 server.py` in `E:\Sacred\ai slop\video ideas`, no console window | `GET /api` on 6767 answers |
| Blender (optional, later) | — | the Blender MCP port answers |

- A Services bar shows each one green/red, with Start / Restart / Stop and the last log lines (RAIO keeps Sceneboard's
  stdout; BRM writes its own log).
- **Ensure** = start whatever is down and wait until it is healthy (timeout 30 s). The AI calls `raio_ensure_services`
  before it works; the user can tick "start BRM + Sceneboard when RAIO starts".
- RAIO never starts a second copy: it checks the port first.
- RAIO itself can be added to Windows startup (a shortcut in the Startup folder; the user turns it on in Settings).

## 5. Editor (G5)

Two modes, one screen. Inspired by LosslessCut, but simpler: big buttons, one timeline, no hidden menus.

**Montage view (the AI's edit).** When a version has a `timeline.json`, the timeline shows what the AI built: video
clips as blocks (`L5 1000 · f124–245`), label overlays, the audio master waveform, and markers for the stage sounds
(swoosh/notify) on each cut. Playing the version shows the playhead moving over the blocks; hovering a block shows the
source file and `.blend`. Notes sit on the same timeline.

**Edit proposals.** The user can drag a cut point, trim a clip's in/out, reorder clips, or remove one. RAIO previews the
change at once from per-level proxies (all-intra 720p MP4s it makes from the frame sequences, so seeking is exact; two
`<video>` elements swap at cuts). The result is saved as a **proposal** (a changed EDL with the diff: "L1 in 66 → 80")
attached to the version. The AI reads it, puts it into its montage script, and builds the real cut with audio. The
preview has no remixed audio (it plays each clip's source stem where one exists, otherwise silent) — it is said on screen.

**Quick cut (any file).** For any MP4/MOV (iPhone clips, a downloaded reference): set segments with `I`/`O`, keep or
delete them, export **lossless** (`ffmpeg -c copy`, cuts snap to keyframes, RAIO shows where they land) or **exact**
(re-encode the kept segments with x264 CRF 16; smart re-encode of only the cut GOPs is a later idea), merge segments,
extract a frame as PNG, extract audio. Output goes next to the source with a suffix; never overwrites.

## 6. Claude Code integration (G6, first priority)

Details: [CLAUDE.md](CLAUDE.md).

- **MCP server** (`python raio_mcp.py`, stdio, stdlib only) registered once with `claude mcp add raio …`. Tools:
  `raio_status`, `raio_ensure_services`, `raio_projects`, `raio_submit`, `raio_feedback`, `raio_resolve_note`,
  `raio_reply`, `raio_queue_brm`, `raio_brm_status`, `raio_capture_stats`, `raio_stats`, `raio_strike` / `raio_recover`,
  `raio_log`. If RAIO is closed, the MCP server starts it.
- **Feedback for the AI** is one compact document per version: verdict, general notes, then each open note as
  `[must][camera] 0:07.32 out f452 → L2 (blend/P11_L2.blend) src f140: "camera dips"` plus the still's path, plus any
  edit proposal as an EDL diff. Also written as `review/<version>.md` in the project folder so a chat without the MCP can
  read it.
- **"Send to Claude"** button on a version: opens Windows Terminal in the project folder with `claude` and a ready prompt
  ("Read the RAIO feedback for P11 v3 with raio_feedback and fix every open must-note…"). The user still presses Enter.
- **Inbox**: when the user finishes a review, RAIO marks it "waiting for AI"; `raio_status` lists those first, so a new
  Claude session sees what is waiting.
- A Claude Code **skill** (`skills/raio/SKILL.md` in this repo) teaches any session the loop: ensure services → submit
  with timeline → read feedback → fix → resolve notes with replies → resubmit → queue only after approval.
- A `raio_timeline.py` helper the montage scripts import to write `timeline.json` in one call.

## 7. Analytics (G9)

Details: [ANALYTICS.md](ANALYTICS.md).

- **Mission panel**: the YPP numbers (valid public Shorts views in the last 90 days vs 10M, from the Earn page capture),
  the 3M-engaged-views target by 2026-12-25, the pace needed per day vs the current pace, and the date the September
  spike rolls off.
- **Per video**: views and engaged views over time (Sceneboard statLog + Studio snapshots), stayed-to-watch %,
  average % viewed, average view duration, likes / comments / shares / subs per 1k views, retention curve (when
  captured), traffic sources.
- **Compare at the same age**: day 1 / 2 / 3 / 7 / 14 views for every upload, so a new video is judged against the old
  ones at the same age (the user's rule).
- **By project**: each project's video(s) on YouTube / TikTok / Meta side by side, linked to its review history
  (how many versions, which notes) — what we changed vs how it did.
- **Table** of all videos with sorting and filters (Shorts / long, date range, project, platform), CSV export.
- Charts are hand-made SVG (no chart library), following the `dataviz` skill.

## Milestones

| M | Scope | Done when |
|---|---|---|
| M0 | Skeleton: server, config, DB, UI shell, Services (start/health BRM + Sceneboard), activity log, Windows window | double-click `RAIO.pyw` → window opens, BRM and Sceneboard go green after Ensure |
| M1 | Review: projects scan, strike/recover, submit + snapshot, player, notes with stills, verdicts, timeline mapping; MCP + CLI; `review/<v>.md`; `raio_timeline.py`; skill | a Claude session submits P11 with a timeline, the user leaves 3 notes, the session reads them via MCP with clip + source frame, resolves one with a reply |
| M2 | BRM bridge: render spec, Queue in BRM, queue view; Sceneboard bridge | an approved version queues its jobs in BRM and the queue view shows them |
| M3 | Editor: montage view, proposals with proxy preview, quick cut | dragging a cut point shows the new edit at once and the AI gets the EDL diff; a lossless cut of a test MP4 exports |
| M4 | Extension: Studio + public page capture → RAIO → Sceneboard + Obsidian | one click on a Studio video page writes the stats to the card and the note |
| M5 | Analytics page | mission panel + per-video + same-age compare show real data |
| M6 | Meta capture, Windows startup, polish | — |

Every milestone ends with tests (`py -m unittest`), a run of the real app, and a vault update.
