# RAIO API

Base: `http://127.0.0.1:6790/api`. JSON in, JSON out: `{"ok": true, "result": …}` or `{"ok": false, "error": "…"}`.
Header `X-RAIO-Token: <token>` on every call except `GET /api/ping` (token in `data/config.json`).
The CLI (`py raio.py <action> key=value …`) and the MCP tools (`raio_<action>`) map 1:1 to these routes.

Errors: 400 bad input · 401 token · 403 origin/host · 404 not found · 409 not possible now (e.g. BRM down, version not
approved) · 502 a bridged app failed (the message says which) · 504 timeout.

## System

| Method + route | What |
|---|---|
| `GET /ping` | name, version (no token) |
| `GET /status` | services, inbox (versions waiting for the AI), counts, running tasks |
| `GET /services` | BRM / Sceneboard: `up`, `pid`, `started_by_raio`, `url`, last log lines |
| `POST /services/ensure` | `{"names": ["brm","sceneboard"]?, "timeout": 30}` start what is down, wait healthy |
| `POST /services/<name>/start` · `/stop` · `/restart` | one service |
| `GET /activity?limit=&actor=` | activity log |
| `GET /tasks` · `GET /tasks/<id>` | background jobs (snapshot, proxy, export) |
| `GET/POST /settings` | read / change config (token never returned) |

## Projects

| Method + route | What |
|---|---|
| `GET /projects?state=active\|struck\|all` | list with counts (versions, open notes, BRM jobs) |
| `POST /projects/rescan` | rescan the project roots |
| `GET /projects/<id>` | project, items, versions, unsubmitted `edit/` files |
| `POST /projects/<id>/strike` | `{"reason"?}` cross out (no files touched) |
| `POST /projects/<id>/recover` | undo strike |
| `POST /projects/<id>/notes` | `{"markdown"}` project notes |

## Review

| Method + route | What |
|---|---|
| `POST /submit` | `{"project", "item": "short"\|"long"\|"review"\|<name>, "path", "timeline"? (object or path), "render_spec"?, "message"?}` → new version, snapshot task id |
| `GET /versions/<id>` | version with notes, proposals, timeline, render spec, BRM links |
| `GET /versions/<id>/media` | the snapshot (Range supported) |
| `POST /versions/<id>/verdict` | `{"verdict": "changes"\|"approved"\|"none", "general_notes"?}` |
| `POST /versions/<id>/notes` | `{"t0", "t1"?, "tag", "severity", "text", "still": true}` → note with mapping |
| `PATCH /notes/<id>` | edit text/tag/severity; `{"status": "resolved", "reply"}` resolve; `{"status": "open"}` reopen |
| `DELETE /notes/<id>` | remove (user only; the AI resolves, never deletes) |
| `GET /versions/<id>/feedback?format=json\|md` | the AI-ready feedback (see CLAUDE.md) |
| `POST /items/<id>/reject` · `/restore` | cross out / recover one item |
| `POST /items/<id>/youtube` | `{"video_id"}` link the published video |

## Editor

| Method + route | What |
|---|---|
| `POST /versions/<id>/proxies` | make the per-level proxies for the timeline (task) |
| `POST /versions/<id>/proposals` | `{"clips"}` save a proposal; RAIO computes `diff` and `edl` |
| `PATCH /proposals/<id>` | `{"status": "applied"\|"dropped", "reply"?}` |
| `POST /cut/probe` | `{"path"}` → duration, streams, keyframe times |
| `POST /cut/export` | `{"path", "segments": [[t0,t1]…], "mode": "lossless"\|"exact", "merge": true}` (task) |
| `POST /cut/frame` | `{"path", "t"}` → PNG path |

## BRM bridge

| Method + route | What |
|---|---|
| `GET /brm/status` · `GET /brm/jobs` | passthrough (jobs tagged with their RAIO version when known) |
| `POST /versions/<id>/queue` | send the version's `render_spec` to BRM (`add_files`, 1.6 s apart). 409 unless approved, or `{"force": true}` from the user |
| `POST /brm/start` · `/brm/stop` | start/stop the render |
| `POST /brm/settings` | `{"on_complete": …}` etc. |

## Stats and analytics

| Method + route | What |
|---|---|
| `POST /stats/capture` | from the extension: `{"platform", "video_id"?, "page", "range_label", "metrics": {…}, "series"?: {…}, "raw"?, "url", "title"}` → stored, then written to Sceneboard/Obsidian per settings |
| `GET /stats/videos` | all videos with their latest metrics |
| `GET /stats/videos/<id>` | snapshots + Sceneboard statLog merged into series |
| `POST /stats/sync-sceneboard` | pull every My Videos card's statLog into RAIO |
| `GET /analytics/mission` · `/analytics/same-age?days=1,2,3,7,14` · `/analytics/projects` | analytics page data |
| `GET /analytics/export.csv` | table export |

## Render spec (in `submit`)

```json
{"jobs": [
  {"blend": "blend/P11_L1_final4k.blend", "frames": "66-222",
   "settings": {"samples": 32, "res_x": 3840, "res_y": 2160, "res_pct": 100, "file_format": "PNG", "color_mode": "RGB",
                "fps": 60, "output": "renders4k/L1/f_"}}
], "on_complete": "Do nothing"}
```

`blend` and `settings.output` may be relative to the project folder; RAIO makes them absolute before sending (BRM
needs absolute paths, and a `.blend`'s own output path is often stale). The other settings are BRM job fields
(BRM `API.md`) and are sent unchanged. `on_complete` is applied only after the last job is added (BRM note 2026-11-27).
