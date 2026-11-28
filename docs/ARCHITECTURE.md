# RAIO — architecture

## Stack

| Part | Choice | Why |
|---|---|---|
| Server | Python 3.14 (`py`), **stdlib only**: `http.server.ThreadingHTTPServer`, `sqlite3`, `subprocess`, `json` | same as BRM and Sceneboard; nothing to install; starts in < 1 s |
| UI | one page of plain HTML + CSS + ES modules served by the server; no framework, no build step | light, fast, editable by any session |
| Window | Brave in app mode: `brave.exe --app=http://127.0.0.1:6790/` (own window, no tabs, no address bar). Fallback: the default browser | Brave is installed and the extension lives there; no pywebview dependency |
| Video | the browser's `<video>` (all finals are H.264 High yuv420p 60 fps, checked on P11) + ffmpeg/ffprobe from `C:\ffmpeg\bin` | plays 4K 60 natively; ffmpeg does proxies, stills, cuts |
| Charts | hand-made SVG | no library to vendor |
| MCP | `raio_mcp.py`, JSON-RPC over stdio, stdlib only (same pattern as `brm_api.py mcp`) | works with `claude mcp add` |
| Extension | Manifest V3, plain JS | loads unpacked in Brave |

## Processes

```
RAIO.pyw ─┬─ starts raio server (if port 6790 is free) ── HTTP :6790 ── UI window (Brave --app)
          │                                              ├─ /api/*  ◀── raio_mcp.py (Claude Code) / raio.py CLI / extension
          │                                              ├─ BRM bridge  ──▶ 127.0.0.1:8765 (token from BRM config)
          │                                              └─ Sceneboard bridge ──▶ localhost:6767
          └─ Services: spawns BRM (pythonw BRM_opencode.pyw) and Sceneboard (py server.py) on Ensure
```

- One server process. Closing the window does not stop the server (the MCP may be using it); the tray-less way to quit
  is Settings → Quit RAIO, or `py raio.py quit`.
- Services started by RAIO are detached (`DETACHED_PROCESS`, Sceneboard with `CREATE_NO_WINDOW`), so they keep running
  if RAIO restarts. RAIO remembers their PIDs to offer Stop.
- Long jobs (snapshot copy, proxy encode, ffmpeg export) run in a small worker pool (2 threads) with a job table the UI
  polls (`GET /api/tasks`).

## Folders

```
RAIO/
  RAIO.pyw              double-click: server + window
  raio.py               CLI (status, ensure, submit, feedback, quit…)
  raio_mcp.py           MCP server for Claude Code
  raio_timeline.py      helper for montage scripts: write timeline.json
  raio/                 the server package
    server.py  api.py  db.py  config.py  services.py  brm.py  sceneboard.py
    projects.py  review.py  media.py  editor.py  stats.py  obsidian.py  analytics.py  activity.py
  web/                  index.html, app.css, tokens.css, js/*.js
  extension/            manifest.json, popup.*, content/*.js, options.*
  skills/raio/SKILL.md  the Claude Code skill
  docs/                 these docs
  tests/
  data/                 (git-ignored) raio.db, config.json, media/, proxies/, stills/, logs/
```

## Data model (SQLite `data/raio.db`)

| Table | Key fields |
|---|---|
| `projects` | `id` ("P11"), `folder`, `name`, `state` (`active`/`struck`), `struck_reason`, `struck_at`, `notes_md`, `checklist_json`, `created_at` |
| `items` | `id`, `project_id`, `kind` (`short`, `long`, `review`, `other`), `title`, `state`, `rejected` (bool), `youtube_id`, `created_at` |
| `versions` | `id`, `item_id`, `n` (1, 2…), `source_path`, `media_path` (the snapshot), `sha1`, `size`, `duration`, `fps`, `width`, `height`, `timeline_json`, `render_spec_json`, `submitted_by` (`user`/`claude`), `message`, `verdict` (`none`/`changes`/`approved`), `verdict_at`, `general_notes_md`, `created_at` |
| `notes` | `id`, `version_id`, `t0`, `t1` (null = point), `frame0`, `frame1`, `clip_id`, `level`, `blend`, `src_frame`, `tag`, `severity`, `text`, `still_path`, `status` (`open`/`resolved`/`wontfix`), `reply`, `resolved_by`, `resolved_in_version`, `carried_from`, `created_at` |
| `proposals` | `id`, `version_id`, `edl_json`, `diff_json`, `status` (`open`/`applied`/`dropped`), `created_at` |
| `brm_links` | `version_id`, `brm_uid`, `blend`, `queued_at` |
| `stat_snapshots` | `id`, `platform` (`youtube`/`meta`/`tiktok`), `video_id`, `source` (`studio`/`public`/`sceneboard`/`manual`), `page` (`overview`/`reach`/`engagement`/`audience`/`earn`/`watch`), `range_label`, `captured_at`, `metrics_json`, `series_json`, `raw_json` |
| `videos` | `video_id`, `platform`, `title`, `published_at`, `is_short`, `project_id`, `item_id` |
| `activity` | `id`, `at`, `actor` (`user`/`claude`/`extension`/`raio`), `action`, `target`, `detail_json` |
| `tasks` | `id`, `kind`, `state`, `progress`, `result_json`, `error` |

Schema changes go through numbered migrations in `db.py`. The DB is backed up to `data/backups/` once a day (last 14).

## Media store

- `data/media/<project>/<item>/v<n>.<ext>` — snapshot copy made on submit (sha1 recorded). If the source is over
  2 GB (a raw 4K master), RAIO references it instead of copying and warns when its sha1/mtime changes later.
- `data/proxies/<project>/L<n>.mp4` — 720p all-intra (`-g 1`) proxies made from frame sequences for the editor.
- `data/stills/<note id>.png` — the frame grabbed for a note (`ffmpeg -ss <t> -frames:v 1`, exact seek).
- Files are served with HTTP Range support (needed for `<video>` seeking).

## Security

- Listens on **127.0.0.1 only**. `Host` must be `127.0.0.1:6790` or `localhost:6790` (blocks DNS rebinding).
- A random **token** in `data/config.json` (made on first start). Every `/api` call needs `X-RAIO-Token`, except
  `GET /api/ping`. The UI gets it inside the served `index.html` (only a same-origin page can read it). The CLI and MCP
  read it from the config file.
- Browser `Origin`s other than RAIO itself are refused, except the paired extension's `chrome-extension://<id>`. The
  extension is paired once: Settings → Pair extension shows a one-time code; the extension stores the token it gets.
- The BRM token stays server-side. Nothing secret goes into the Obsidian vault or the project folders.
- File routes serve only files under the media store, the project roots, or paths registered as versions — never an
  arbitrary path from a query string.

## Config (`data/config.json`)

`port` (6790), `token`, `project_roots` (list), `brm` (`repo`, `pyw`, `python`, `config_path`), `sceneboard`
(`folder`, `url`), `obsidian` (`vault`, `videos_dir` = `Claude/Videos`), `ffmpeg_dir`, `brave_path`,
`autostart_services` (bool), `snapshot_max_gb` (2), `claude` (`terminal` = `wt`, `prompt_template`).
Settings page edits it; paths are checked to exist.
