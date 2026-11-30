# RAIO

One tool for reviewing and managing the SVLAB videos: watch what the AI built, leave timestamped notes it can act on,
decide what goes to BRM, start BRM and Sceneboard, cut video, capture YouTube stats from Brave, and see the analytics.

## Status (2026-11-28, second pass)

**Built:** M0, M1, M2, M4 (Brave extension, Manifest V2), M5 (analytics with time ranges + Studio numbers), plus BRM
and Sceneboard merged into RAIO. **Not built:** the editor's proposal preview and quick cut (M3), Meta capture.

| Page | What it does |
|---|---|
| Today | what waits for you and for Claude, live render, views of the last 20 uploads, fastest recent uploads, next ideas, activity |
| Review | every submitted cut with posters; the review screen (player, notes, montage strip, verdicts, Send to Claude, Queue in BRM) |
| Projects | every project folder, cross out / recover, notes, cuts, files in `edit/`, its uploads, its `.blend` files → add to BRM |
| Render | **all of BRM**: live progress, start / pause / stop, filter, multi-select (Ctrl/Shift), drag-and-drop reorder (also while rendering, for jobs after the current one), enable/disable, render again, duplicate, move, re-read, make MP4, remove, clear finished, per-job settings editor (frames, samples, resolution, engine, format, camera, output…), add files or folders, "when the queue finishes", BRM settings, the BRM log |
| Ideas / My videos | **the video board, built in (replaces the Sceneboard app; see docs/BOARD.md)**: thumbnail wall or table, search, status / Shorts / hidden filters, sort, detail drawer (local video or thumbnail, stats, stat-log chart, status, scene plan, hide, link / unlink, resync, download best / 720p / audio, copy title / tags / description / SEO pack / JSON), add any number of links, list a channel, resync everything shown |
| Analytics | ranges 24 h–all, views gained per hour/day (measured vs estimated), videos over time, top in range, channel total, views by age, retention, same age, uploads per week, every video (+ Studio columns), crosshair hover, drag-to-zoom, hourly auto-sync |
| Brave extension | `extension/` (MV2): reads YouTube Studio pages (cards + charts), saves to RAIO, writes the video's Obsidian note (`## Studio stats`) and resyncs Sceneboard. Pair in Settings |
| Activity / Settings | the full log with filters; services, folders, Claude prompt |

Speed: service status is checked in the background every 3 s (pages never wait on it; Sceneboard is reached at
127.0.0.1, which removed a 2 s IPv6 fallback per call); pages render from the last data and refresh behind it.

Search: `/` from anywhere finds projects, ideas and videos.

## Start

```powershell
py "E:\Sacred\ai slop\RAIO\RAIO.pyw"
```

Register the tools for Claude Code once:

```powershell
claude mcp add raio -s user -- py "E:\Sacred\ai slop\RAIO\raio_mcp.py"
```

Tests: `py -m unittest discover -s tests` (runs in a temp folder; never touches `data/` or the projects).

## Review keys

`Space` play/pause · `,` `.` one frame · `←` `→` one second (`Shift` five) · `J` `K` `L` · `I` mark a span start ·
`N` note (from the mark to here when a mark is set) · `↑` `↓` previous/next note · `PageUp` `PageDown` previous/next
cut waiting for review · `E` edit the cut · `Alt+←` back · `?` all keys · `Esc` cancel

On the strip: drag a note to move it, drag its ends to resize it, Shift+drag a point note to stretch it into a span;
"Start here" / "End here" on a note set its times from the playhead. **Edit cut** trims (drag clip ends) and reorders
(drag clips) and saves the result as an edit proposal with a ready EDL for Claude. Each version gets a smooth-scrub copy
(keyframe every 6 frames) made in the background on first open.

## Docs

| Doc | What |
|---|---|
| [docs/PLAN.md](docs/PLAN.md) | goals, features, milestones |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | stack, processes, folders, data model, security |
| [docs/API.md](docs/API.md) | the HTTP API (also the CLI and MCP) |
| [docs/TIMELINE.md](docs/TIMELINE.md) | `timeline.json`: how the AI's montage is described and how notes map to source frames |
| [docs/CLAUDE.md](docs/CLAUDE.md) | Claude Code: MCP tools, the review loop, the feedback document |
| [docs/EXTENSION.md](docs/EXTENSION.md) | the Brave extension (planned) |
| [docs/ANALYTICS.md](docs/ANALYTICS.md) | the analytics page (planned) |
| [docs/BOARD.md](docs/BOARD.md) | the built-in video board (was Sceneboard) and the old API on port 6767 |
| [docs/ANALYSIS.md](docs/ANALYSIS.md) | the plan checked against this PC, with the risks and decisions |

`data/` (DB, config with the token, snapshots, stills, logs) and `yt/` (saved Studio pages with channel data) are
local only.
