# Plan analysis (2026-11-28)

A check of the plan against this PC and the real BRM / Sceneboard / project files, before any code. Each finding has the
decision taken; the docs already include it.

## Checked on the PC

| What | Found | OK? |
|---|---|---|
| Python | `py` = 3.14.7 (default), 3.12 also present; `pyw -3.14` exists | ✔ stdlib only, no installs |
| ffmpeg / ffprobe / yt-dlp | `C:\ffmpeg\bin` (ffmpeg 9.0.1), yt-dlp in Python314\Scripts | ✔ |
| Brave | `C:\Program Files\BraveSoftware\Brave-Browser\Application\brave.exe` | ✔ app window + extension |
| `wt`, `claude` | both on PATH | ✔ "Send to Claude" |
| Disk | E: 1.2 TB free, F: 638 GB free | ✔ snapshots are small (P11 cuts 16–89 MB) |
| Cut codecs | P11 finals and EEVEE review: H.264 High, yuv420p, 60 fps | ✔ the browser plays them without proxies |
| BRM | API on 8765, token in `blender_monitor_config.json`, refuses browser Origins | ✔ server-side bridge only |
| Sceneboard | `server.py` reads `PORT` (default 6767), refuses non-local Origins/Hosts, `start.bat` only adds a browser tab and a stale-server kill | ✔ RAIO runs `py -3 server.py` directly |
| Project layout | `edit/P<nn>_final_Short_9x16.mp4`, `_final_4K_16x9`, `_long_4K_16x9`, `_review_EEVEE_Short`, thumbnails; frames `renders4k/L<n>/f_####.png`, EEVEE `qa/preview/…`; EDL in `scripts/p<nn>_montage.py` | ✔ matches TIMELINE.md |
| Vault video notes | `Claude/Videos/<title> (<id>).md`, frontmatter stats, `## Stat log`, `## My notes` | ✔ with finding F2 |

## Findings and decisions

| # | Risk | Decision |
|---|---|---|
| F1 | The AI overwrites the same `edit/*.mp4` on every rebuild, so notes on v1 would point at v2's picture | Snapshot every submit into `data/media/` with sha1 (all cuts are < 100 MB) |
| F2 | `import_videos.py` keeps only `## My notes` when it rewrites a note, so RAIO's stats section would be erased | Patch it to keep `## Studio stats` (backup first); RAIO rewrites the block from its DB anyway |
| F3 | Importing a montage script to read its EDL runs its module code (numpy, other projects' helpers) | Read `EDL` with `ast.literal_eval`; never import the script |
| F4 | BRM rewrites its config right after `add_files` (token race, 401) | Read the token per call, retry once after 1.5 s, space calls 1.6 s |
| F5 | `on_complete` set before the last job is queued can shut the PC down early | RAIO applies `on_complete` only after the last `add_files` of a spec succeeds |
| F6 | A dragged cut point can move past the rendered frames (renders have handles only sometimes) | The editor shows the not-rendered part hatched and marks the proposal "needs render" |
| F7 | HTML5 `currentTime` is not frame-exact | Use `requestVideoFrameCallback` for the shown frame; seek to `(f + 0.5) / fps` |
| F8 | Proposal preview has no final audio mix | Play each clip's level stem (`audio/L<n>.wav`) under it and say "preview audio" on screen |
| F9 | Studio's page data is not documented and changes | **Mostly settled by the 7 pages the user saved (2026-11-28, `yt/`)**: every metric is in a generic `yt-card-view-model` card, read by one card parser + a mapper per card title; charts are SVG paths + axis ticks. Values mix English labels with Polish number formats (`60.2 tys.`). Still missing: the Earn page (YPP) and the Content list. The saved pages become offline test fixtures |
| F10 | The extension calling RAIO hits CORS | Fetch from the extension's service worker (host permission for 127.0.0.1:6790) and accept only the paired extension origin |
| F11 | CSRF from any web page to 127.0.0.1 | Token header on every call (forces a preflight that RAIO refuses for foreign origins), Host check, Origin check |
| F12 | Claude Code may call RAIO while it is closed | `raio_mcp.py` starts the server headless (`RAIO.pyw --no-window`) and waits for `/ping` (10 s) |
| F13 | Two RAIO servers / two Sceneboards | Every start checks the port first; RAIO is single-instance (second launch only opens the window) |
| F14 | SQLite from many threads | A connection per request, WAL mode, `busy_timeout` 5 s |
| F15 | `claude "<prompt>"` starts working at once (not after Enter) | Docs say so; the button opens it in a visible terminal so the user can steer or stop it |
| F16 | "Engaged views" are not in public counts or Sceneboard | Mission tiles use Studio captures only and show their age; no guessing |
| F17 | Striking a project must not lose work | Strike is a DB flag only; no file is moved or deleted; recover restores the exact state |
| F19 | (found while building) On Windows a second server could bind 6790 next to the first (SO_REUSEADDR) and tests reached the live RAIO | `allow_reuse_address = False`; tests bind port 0 |
| F20 | (found while building) A frame's start time f/fps comes back as 451.99998 frames | Frame = floor(t·fps + 0.01) on both the server and the page |
| F18 | The AI could queue renders the user did not approve | `queue` returns 409 without an `approved` verdict; only the user's `force` overrides it |

## Out of scope for v1 (noted, not planned)

- Uploading to YouTube/TikTok/Meta from RAIO (the user uploads).
- Upload packs (titles, descriptions, hashtags per platform) and a posting calendar: a good M6+ candidate since the user
  posts daily from 2026-11-29.
- TikTok capture (same extension pattern as Meta, later).
- Driving Blender itself from RAIO (the Blender MCP already does it).

## Verdict

The plan works with what is on this PC, with no new installs. F9 (Studio's page data) was the main uncertainty; the
saved pages showed a clean card structure, so the Studio reader can be built and tested offline. Only the Earn page
and the Content list remain unseen.
