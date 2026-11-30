# The video board (Ideas and My videos)

Built into RAIO on 2026-11-30. It replaces the separate Sceneboard app (`E:\Sacred\ai slop\video ideas`): same data,
same features, one app.

## What moved

| Sceneboard | RAIO |
|---|---|
| `data.json` | `data/board.json` (imported once, byte-identical: 190 ideas, 112 videos, 11 links, settings) |
| `data.backup.json`, `backups/` (14 daily) | `data/board.backup.json`, `data/board_backups/` (14 daily, plus a copy before any import) |
| `media/thumbs/` | `data/thumbs/` (copied) |
| `downloads/` | stays where it is; Settings → Folders → "Board downloads folder" |
| `server.py` (yt-dlp bridge, stat log, links, media) | `raio/board.py` (ported, same rules) |
| the API on `localhost:6767` | still there: RAIO answers it (`raio/compat.py`), so scripts, Blender code and notes that used it keep working |
| `index.html` / `app.js` | RAIO's Ideas and My videos pages, Analytics, Settings → Video board |

Not carried over (obsolete in RAIO): the page's theme/density/visible-field settings (RAIO has its own layout), the
browser offline copy and whole-file page saves (`POST /api/data` answers 410), the "Next up" screen (RAIO's Today shows
the next ideas), `v2/`, `PLAN.md`, `SKILL.md`, old backups.

## Features

Two shelves, thumbnail wall or table, search (title, channel, tag, note), filters (status, Shorts/long, hidden,
partial), sort (upload, added, views, views/day, like rate, title). Add any number of links (one per line or spaced;
`watch`, `shorts`, `youtu.be`, `embed`, `live`, bare ids), list a whole channel first, three fetches at a time, a
failed fetch becomes a partial card with the reason, **Retry partial**. Card drawer: watch in RAIO (YouTube embed) or
the local download, stats and stat-log chart, status, scene plan / production note, your tags, hide, link / unlink
(1:1, linking moves an idea from the first status to the last), resync, download best / 720p / audio, copy title /
tags / description / SEO pack / JSON, add to compare, delete. **Compare** up to 4 cards (best values green). **Export
stats** (text, per shelf) and a full JSON backup / import in Settings. Status editor per shelf (label, colour,
order, add, remove: cards on a removed status move to the first), custom tags, Shorts threshold (75 s), download
quality, yt-dlp health.

Shorts: Sceneboard flagged a Short only when it was added with a `/shorts/` link; RAIO also counts anything up to the
threshold (75 s) as a Short (`isShortsFlag` keeps the original flag).

## The old API (port 6767)

`GET /api`, `/api/health`, `/api/data`, `/api/links`, `/api/cards` (shelf, q, status, unlinked, sort, limit, full),
`/api/cards/<id>`, `/api/cards/<id>/thumbnail`, `/api/cards/<id>/video`; `POST /api/cards/<id>/media`,
`/api/cards/<id>/resync`, `/api/channel`, `/api/ideas`, `/api/videos`, `/api/links`; `DELETE /api/links`. Local hosts
only, no browser origins, no token, exactly as before. It runs while RAIO runs; if the old Sceneboard app is still
running on 6767, RAIO's Settings says so and offers to stop it.

## RAIO's own routes

`/api/sb/cards?shelf=`, `/api/sb/meta`, `/api/sb/card/<id>` (+ `/edit`, `/delete`, `/resync`, `/media`), `/api/sb/add`,
`/api/sb/retry-partial`, `/api/sb/resync`, `/api/sb/channel`, `/api/sb/links` (POST/DELETE), `/api/sb/settings`,
`/api/sb/health`, `/api/sb/export.txt`, `/api/sb/export.json`, `/api/sb/import`. Thumbnails: `/media/sb/thumb/<id>`,
downloads: `/media/sb/video/<id>`.
