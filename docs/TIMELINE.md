# timeline.json — the AI's montage, readable by RAIO

A montage script writes `timeline.json` next to the cut it builds (e.g. `edit/P11_final_Short_9x16.timeline.json`)
and passes it with the submit. It is what lets RAIO draw the AI's edit and lets a note at 0:07.32 say
"L2, `blend/P11_L2.blend`, source frame 140".

Frames are integers at the timeline's `fps`. Output frames start at 0. Source frames are the level's own frame numbers
(the numbers in the EDL and in the `f_####.png` names).

## Format (version 1)

```json
{
  "raio_timeline": 1,
  "project": "P11",
  "item": "short",
  "fps": 60,
  "width": 1080, "height": 1920,
  "duration_frames": 861,
  "output": "edit/P11_final_Short_9x16.mp4",
  "build": {"script": "scripts/p11_montage.py", "args": ["video"], "env": {}},
  "clips": [
    {
      "id": "c0",
      "start": 0,
      "length": 122,
      "level": "L5",
      "title": "1000 cold open",
      "source": {
        "kind": "frames",
        "pattern": "renders4k/L5/f_%04d.png",
        "in": 124, "out": 245,
        "blend": "blend/P11_L5_final4k.blend",
        "audio": "audio/L5.wav"
      },
      "speed": 1.0,
      "overlays": [{"kind": "image", "path": "labels/label_L5.png", "start": 0, "length": 122}]
    }
  ],
  "audio": [
    {"kind": "master", "path": "audio/P11_montage_master.wav", "start": 0},
    {"kind": "sfx", "name": "swoosh", "start": 0, "pitch_st": 0},
    {"kind": "sfx", "name": "notify", "start": 0, "pitch_st": 0}
  ],
  "markers": [{"frame": 61, "label": "L5 reverses (src f183)"}],
  "notes": "free text from the AI about this cut"
}
```

Rules:

- Paths are relative to the project folder (absolute paths are allowed).
- `clips` are in output order, without gaps or overlaps: `clips[k].start == clips[k-1].start + clips[k-1].length`.
- `length == (out - in + 1) / speed` (speed 1.0 for every SVLAB cut today, Rulebook E10).
- `source.kind`: `frames` (an image sequence, `pattern` with `%04d`), `video` (a file, `in`/`out` as frames of it), or
  `still`.
- Unknown keys are kept and ignored, so scripts may add their own.

RAIO checks the file on submit (ordering, lengths vs the video's real duration ±1 frame, the source files exist) and
shows any problem on the version instead of refusing it.

## Writing it from a montage script

```python
import sys; sys.path.insert(0, r"E:\Sacred\ai slop\RAIO")
import raio_timeline as rt

tl = rt.Timeline(project="P11", item="short", fps=60, size=(1080, 1920), output="edit/P11_final_Short_9x16.mp4",
                 build={"script": "scripts/p11_montage.py", "args": ["video"]})
for lv, a, b in EDL:
    tl.clip(level=f"L{lv}", src_in=a, src_out=b, pattern=f"renders4k/L{lv}/f_%04d.png",
            blend=f"blend/P11_L{lv}_final4k.blend", audio=f"audio/L{lv}.wav", label=f"labels/label_L{lv}.png")
tl.audio_master("audio/P11_montage_master.wav")
tl.write(os.path.join(PJ, "edit", "P11_final_Short_9x16.timeline.json"))
```

`raio_timeline.from_edl(project, edl, **paths)` builds the same thing from an `[(level, first, last)]` list, which is
the shape every SVLAB montage script uses; `raio.py import-edl <script.py>` uses it to make timelines for old projects.
It reads `EDL` with `ast.literal_eval` from the script's source (it never imports or runs the script, whose
module-level code loads numpy and other projects' helpers) and guesses the paths from the project's folders
(`renders4k/L<n>` or `renders/L<n>`, `blend/P<nn>_L<n>*.blend`, `audio/L<n>.wav`, `labels/label_L<n>.png`); the user or
the AI confirms them in the submit.

## Mapping a note to its source

For an output frame `f`:

1. find the clip with `start <= f < start + length`;
2. `src_frame = in + floor((f - start) * speed)`;
3. the note stores `clip_id`, `level`, `blend` (`source.blend`), `src_frame`, and the source still path
   (`pattern % src_frame` when it exists).

A range note stores both ends; if it crosses a cut, it lists every clip it touches.

## Edit proposals

When the user changes the edit in RAIO, the proposal is a new `clips` list plus a diff the AI can act on:

```json
{"base_version": 3,
 "diff": [
   {"op": "trim", "clip": "c1", "level": "L1", "field": "in", "from": 66, "to": 80},
   {"op": "remove", "clip": "c4", "level": "L4"},
   {"op": "move", "clip": "c2", "from_index": 2, "to_index": 1}
 ],
 "edl": [[5, 124, 245], [2, 66, 229], [1, 80, 222], [3, 66, 244], [5, 114, 123]]}
```

`edl` is ready to paste into the script's `EDL`. RAIO never edits the montage script itself.
