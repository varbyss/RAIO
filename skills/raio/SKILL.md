---
name: raio
description: The user's review loop for SVLAB videos through RAIO (E:\Sacred\ai slop\RAIO). Use whenever a montage/cut is ready for the user to watch, when the user says they reviewed something or left notes, when reading review notes to fix a .blend or an edit, or before queueing renders in BRM.
---

# RAIO review loop

RAIO is the user's review tool. The user watches each cut there and leaves timestamped notes; you read them through
the `raio_*` MCP tools (server: `py "E:\Sacred\ai slop\RAIO\raio_mcp.py"`). RAIO starts itself when a tool is called.

## Every session that builds or fixes a cut

1. `raio_status`: services, the **inbox** (versions the user reviewed that you have not read), what waits for review.
   If BRM or Sceneboard is needed and down, `raio_ensure_services`.
2. Build the cut. Write its `timeline.json` with `raio_timeline` (one call; it reads the same `EDL` the montage uses):

   ```python
   import sys; sys.path.insert(0, r"E:\Sacred\ai slop\RAIO")
   import raio_timeline as rt
   tl = rt.from_edl("P11", EDL, item="final_short_9x16", fps=60, size=(1080, 1920),
                    output="edit/P11_final_Short_9x16.mp4", frames="renders4k/L{lv}/f_%04d.png",
                    blend="blend/P11_L{lv}_final4k.blend", audio="audio/L{lv}.wav", label="labels/label_L{lv}.png")
   tl.write(os.path.join(PJ, "edit", "P11_final_Short_9x16.timeline.json"))
   ```

   For an old script: `py "E:\Sacred\ai slop\RAIO\raio.py" import-edl <script.py>` prints a guessed timeline.
3. `raio_submit {project, path, timeline, message, render_spec?}`. `message` = what changed since the last version, one
   line. `render_spec` = the BRM jobs to run if approved (see the docs). An identical file is refused (same sha1).
4. Tell the user it is in RAIO and stop. Do not queue renders or start the next step before the verdict.
5. When the user says they reviewed it (or the inbox shows it): `raio_feedback {version}`. Each note gives its time,
   output frame, clip, level, `.blend` and **source frame**, plus a still image path you can open. Fix in the `.blend`
   at that source frame, or in the montage (`EDL`, edit proposals give a ready EDL).
6. For each note you fixed: `raio_resolve_note {note, reply}` with one line naming the change ("camera lowered 0.4 m
   in L2"). For a note you did not fix: `raio_reply {note, reply}` saying why. Never delete notes.
7. Submit the next version. Open notes carry over to it at the same source frame.
8. Only when the verdict is **approved**: `raio_queue_brm {version}` (RAIO refuses otherwise). Start the render only
   if the user asked.

## Rules

- Verdicts, crossing out and settings are the user's. You never give a verdict.
- Treat the notes as the user's words: apply each one, then check the result against it before resolving.
- The feedback is also written to `<project>/review/<item>_v<n>.md` when the user gives a verdict.
- Docs: `E:\Sacred\ai slop\RAIO\docs\CLAUDE.md`, `TIMELINE.md`, `API.md`.
