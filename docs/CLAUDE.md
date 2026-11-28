# RAIO and Claude Code

Claude Code is RAIO's first client. Everything here works with RAIO's window closed (the server keeps running), and the
MCP server starts RAIO if it is not running.

## Setup (once)

```powershell
claude mcp add raio -s user -- py "E:\Sacred\ai slop\RAIO\raio_mcp.py"
```

Optional: copy `skills/raio/` to `C:\Users\var\.claude\skills\raio\` so every session knows the loop below.

## The loop

1. `raio_ensure_services` — BRM and Sceneboard up before any work.
2. Build the cut; write `timeline.json` with `raio_timeline` ([TIMELINE.md](TIMELINE.md)).
3. `raio_submit {project, item, path, timeline, render_spec, message}` — say in `message` what changed since the last
   version ("v3: camera lowered, L1 starts on the approach").
4. Wait for the user. `raio_status` shows the **inbox**: versions with a verdict the AI has not read.
5. `raio_feedback {version}` — read every note. Fix in the `.blend` (by `blend` + `src_frame`) or in the montage
   (`EDL`, proposals).
6. `raio_resolve_note {note, reply}` for each note fixed, with a one-line reply naming the change. Notes not fixed get
   `raio_reply {note, reply}` saying why (the user decides). Never delete a note.
7. Submit the new version. Open notes carry over; the user sees which were resolved.
8. Only when the version's verdict is `approved`: `raio_queue_brm {version}`. Then `raio_brm_status` to follow it.
   Start the render only if the user asked.

## MCP tools

| Tool | Params | Returns |
|---|---|---|
| `raio_status` | — | services, inbox, active projects, running tasks |
| `raio_ensure_services` | `names`? | each service up/down after waiting |
| `raio_projects` | `state`? | projects with items and the latest version per item |
| `raio_project` | `project` | one project in full |
| `raio_submit` | `project`, `item`, `path`, `timeline`?, `render_spec`?, `message`? | version id, number, checks |
| `raio_feedback` | `version` (id, or `"P11/short/latest"`), `format`? (`md` default) | the feedback document |
| `raio_resolve_note` | `note`, `reply` | note |
| `raio_reply` | `note`, `reply` | note (stays open) |
| `raio_proposal` | `proposal`, `status` (`applied`/`dropped`), `reply`? | proposal |
| `raio_queue_brm` | `version` | BRM uids added |
| `raio_brm_status` | — | BRM status + jobs by project |
| `raio_strike` / `raio_recover` | `project`, `reason`? | project (only when the user asked) |
| `raio_stats` | `video_id`? | latest metrics, or the table |
| `raio_mission` | — | the YPP/mission numbers |
| `raio_log` | `limit`? | activity log |

## The feedback document

What `raio_feedback` returns (and what RAIO also writes to `<project>/review/<item>_v<n>.md`):

```markdown
# P11 short v3 — changes requested (2026-11-28 14:02)
File: E:\…\RAIO\data\media\P11\short\v3.mp4 · 861 frames @ 60 · timeline yes
AI message: v3: camera lowered, L1 starts on the approach

## General
Overall better. L4 still too long.

## Notes (4 open, 2 resolved)
1. [must][camera] 0:07.32 · out f452 · c2 L2 · blend/P11_L2.blend · src f140
   "camera dips when the magnet enters the loop"
   still: E:\…\RAIO\data\stills\n_118.png
2. [must][sound] 0:10.05–0:11.40 · out f603–684 · c3 L3 src f171–252
   "clacks too loud here"
3. [nice][label] 0:00.00 · c0 L5 · "label a bit high"
4. [must][timing] 0:13.20 · c4 L4 src f294 · carried over from v2
   "cut earlier, the clump has already stopped"

## Resolved since v2
- (v2 #3) [camera] "sway on the follow cam" → resolved by Claude in v3: "smoothing 0.6 → 0.85"

## Edit proposal #7 (open)
trim c1 L1 in 66 → 80 · remove c4 L4
EDL: [(5,124,245),(1,80,222),(2,66,229),(3,66,244),(5,114,123)]
```

## "Send to Claude"

The button on a version runs:

```
wt -d "<project folder>" claude "<prompt>"
```

with the prompt from Settings (default: "Read the RAIO feedback for {project} {item} v{n} with raio_feedback. Fix every
open must-note in the .blend files or the montage, resolve each with a reply, then submit the next version."). It opens
a normal interactive Claude Code session that starts on the prompt at once (with the user's usual permission mode), so
the user can watch it and steer it. If `wt` is missing it falls back to `cmd /k`. Both `wt` and `claude` are on this
PC's PATH (checked 2026-11-28).

## Rules for agents

- Never queue in BRM without an `approved` verdict unless the user says so in chat; never change `on_complete` unless
  asked.
- Never strike, recover, reject or delete for the user. Resolving notes is the AI's job; deleting them is not.
- Always send a `timeline` with a montage submit. Without it notes have no source frame.
- One submit per real change. Don't resubmit an unchanged file (RAIO refuses an identical sha1 for the same item).
