"""raio_timeline: describe a montage for RAIO (docs/TIMELINE.md). Stdlib only, safe to import from any script.

    import sys; sys.path.insert(0, r"E:\\Sacred\\ai slop\\RAIO")
    import raio_timeline as rt
    tl = rt.from_edl("P11", EDL, item="final_short_9x16", fps=60, size=(1080, 1920),
                     output="edit/P11_final_Short_9x16.mp4", frames="renders4k/L{lv}/f_%04d.png",
                     blend="blend/P11_L{lv}_final4k.blend", audio="audio/L{lv}.wav", label="labels/label_L{lv}.png")
    tl.audio_master("audio/P11_montage_master.wav")
    tl.write(r"...\\edit\\P11_final_Short_9x16.timeline.json")

Also: `python raio_timeline.py import-edl <montage script.py> [--var EDL]` prints a timeline guessed from the script's
EDL (read with ast, the script is never run)."""
import ast
import glob
import json
import math
import os
import re
import sys

FORMAT = 1


class Timeline:
    def __init__(self, project, item, fps=60, size=(1080, 1920), output=None, build=None, notes=""):
        self.d = {"raio_timeline": FORMAT, "project": project, "item": item, "fps": fps,
                  "width": size[0], "height": size[1], "duration_frames": 0, "output": output,
                  "build": build or {}, "clips": [], "audio": [], "markers": [], "notes": notes}

    def clip(self, level, src_in, src_out, pattern=None, video=None, blend=None, audio=None, label=None,
             title="", speed=1.0, **extra):
        start = self.d["duration_frames"]
        length = int(round((src_out - src_in + 1) / float(speed)))
        src = {"kind": "frames" if pattern else ("video" if video else "still"), "in": int(src_in), "out": int(src_out)}
        if pattern:
            src["pattern"] = pattern
        if video:
            src["path"] = video
        if blend:
            src["blend"] = blend
        if audio:
            src["audio"] = audio
        c = {"id": f"c{len(self.d['clips'])}", "start": start, "length": length, "level": level, "title": title,
             "source": src, "speed": float(speed), "overlays": []}
        if label:
            c["overlays"].append({"kind": "image", "path": label, "start": 0, "length": length})
        c.update(extra)
        self.d["clips"].append(c)
        self.d["duration_frames"] = start + length
        return c

    def audio_master(self, path, start=0):
        self.d["audio"].append({"kind": "master", "path": path, "start": start})

    def sfx(self, name, start, **extra):
        self.d["audio"].append({"kind": "sfx", "name": name, "start": int(start), **extra})

    def marker(self, frame, label):
        self.d["markers"].append({"frame": int(frame), "label": label})

    def to_dict(self):
        return json.loads(json.dumps(self.d))

    def write(self, path):
        os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
        with open(path, "w", encoding="utf-8") as fh:
            json.dump(self.d, fh, indent=2, ensure_ascii=False)
        return path


def from_edl(project, edl, item="short", fps=60, size=(1080, 1920), output=None, frames=None, blend=None,
             audio=None, label=None, build=None, titles=None):
    """`edl` = [(level, first, last), ...]. Path templates may use {lv} (the level number)."""
    tl = Timeline(project, item, fps, size, output, build)
    for k, row in enumerate(edl):
        lv, a, b = row[0], row[1], row[2]
        f = lambda t: t.format(lv=lv) if t else None  # noqa: E731
        tl.clip(level=f"L{lv}", src_in=a, src_out=b, pattern=f(frames), blend=f(blend), audio=f(audio),
                label=f(label), title=(titles or {}).get(k, ""))
    return tl


# ---------------------------------------------------------------- checks and mapping (used by RAIO too)

def validate(tl, video_frames=None, project_dir=None):
    """Problems as a list of strings (empty = fine). Never raises for content problems."""
    p = []
    if not isinstance(tl, dict) or tl.get("raio_timeline") != FORMAT:
        return [f"not a raio_timeline v{FORMAT} document"]
    clips = tl.get("clips") or []
    if not clips:
        p.append("no clips")
    t = 0
    for c in clips:
        if c.get("start") != t:
            p.append(f"{c.get('id')}: starts at {c.get('start')}, expected {t} (gap or overlap)")
        s = c.get("source") or {}
        exp = int(round((s.get("out", 0) - s.get("in", 0) + 1) / float(c.get("speed") or 1)))
        if c.get("length") != exp:
            p.append(f"{c.get('id')}: length {c.get('length')} but in/out/speed give {exp}")
        t = (c.get("start") or 0) + (c.get("length") or 0)
        if project_dir:
            for key in ("blend", "audio"):
                if s.get(key) and not os.path.exists(resolve(project_dir, s[key])):
                    p.append(f"{c.get('id')}: {key} not found: {s[key]}")
            if s.get("pattern"):
                first = resolve(project_dir, s["pattern"] % s.get("in", 0))
                if not os.path.exists(first):
                    p.append(f"{c.get('id')}: first source frame not found: {s['pattern'] % s.get('in', 0)}")
    if tl.get("duration_frames") != t:
        p.append(f"duration_frames {tl.get('duration_frames')} but the clips add up to {t}")
    if video_frames is not None and abs(video_frames - t) > 1:
        p.append(f"the video has {video_frames} frames, the timeline {t}")
    return p


def resolve(project_dir, path):
    return path if os.path.isabs(path) else os.path.normpath(os.path.join(project_dir, path))


def map_frame(tl, frame):
    """Output frame -> {clip, level, blend, src_frame, src_still} or None."""
    for c in (tl or {}).get("clips") or []:
        if c["start"] <= frame < c["start"] + c["length"]:
            s = c.get("source") or {}
            src = s.get("in", 0) + int(math.floor((frame - c["start"]) * float(c.get("speed") or 1)))
            out = {"clip": c["id"], "level": c.get("level"), "title": c.get("title", ""), "blend": s.get("blend"),
                   "src_frame": src, "clip_start": c["start"], "clip_length": c["length"]}
            if s.get("pattern"):
                out["src_still"] = s["pattern"] % src
            return out
    return None


def find_src(tl, level, src_frame):
    """Inverse: the output frame that shows `src_frame` of `level`, or None."""
    for c in (tl or {}).get("clips") or []:
        s = c.get("source") or {}
        if c.get("level") == level and s.get("in", 0) <= src_frame <= s.get("out", -1):
            return c["start"] + int((src_frame - s["in"]) / float(c.get("speed") or 1))
    return None


def edl_of(clips):
    out = []
    for c in clips:
        m = re.match(r"L(\d+)$", str(c.get("level") or ""))
        lv = int(m.group(1)) if m else c.get("level")
        out.append([lv, c["source"]["in"], c["source"]["out"]])
    return out


def diff(old, new):
    """Edit operations from clip list `old` to `new` (matched by id)."""
    ops, old_ids = [], [c["id"] for c in old]
    by_id = {c["id"]: c for c in old}
    new_ids = [c["id"] for c in new if c["id"] in by_id]
    for c in old:
        if c["id"] not in [n["id"] for n in new]:
            ops.append({"op": "remove", "clip": c["id"], "level": c.get("level")})
    for c in new:
        o = by_id.get(c["id"])
        if not o:
            ops.append({"op": "add", "clip": c["id"], "level": c.get("level"), "in": c["source"]["in"],
                        "out": c["source"]["out"]})
            continue
        for f in ("in", "out"):
            if o["source"][f] != c["source"][f]:
                ops.append({"op": "trim", "clip": c["id"], "level": c.get("level"), "field": f,
                            "from": o["source"][f], "to": c["source"][f]})
    kept_old = [i for i in old_ids if i in new_ids]
    for idx, cid in enumerate(new_ids):
        if kept_old.index(cid) != idx:
            ops.append({"op": "move", "clip": cid, "from_index": old_ids.index(cid), "to_index": idx})
    return ops


def restack(clips):
    """Recompute start/length after an edit."""
    t, out = 0, []
    for c in clips:
        c = json.loads(json.dumps(c))
        s = c["source"]
        c["start"] = t
        c["length"] = int(round((s["out"] - s["in"] + 1) / float(c.get("speed") or 1)))
        t += c["length"]
        out.append(c)
    return out, t


# ---------------------------------------------------------------- import from an existing montage script

def read_edl(script, var="EDL"):
    """`EDL = [...]` from the script's source, without running it (first plain assignment wins)."""
    with open(script, encoding="utf-8") as fh:
        tree = ast.parse(fh.read(), script)
    for node in tree.body:
        if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == var for t in node.targets):
            return [tuple(r) for r in ast.literal_eval(node.value)]
    raise ValueError(f"no `{var} = [...]` in {script}")


def guess_from_script(script, var="EDL", item=None, fps=60, size=None):
    pj = os.path.dirname(os.path.dirname(os.path.abspath(script)))
    m = re.match(r"((?:P|EXP)\d+)", os.path.basename(pj))
    project = m.group(1) if m else os.path.basename(pj)
    edl = read_edl(script, var)
    frames_dir = next((d for d in ("renders4k", "renders") if os.path.isdir(os.path.join(pj, d))), "renders")

    def first(pattern):
        hits = sorted(glob.glob(os.path.join(pj, pattern)))
        return os.path.relpath(hits[0], pj).replace("\\", "/") if hits else None

    tl = Timeline(project, item or ("long" if "LONG" in var else "short"), fps, size or (1080, 1920))
    for lv, a, b in edl:
        blend = (first(f"blend/{project}_L{lv}_final4k.blend") or first(f"blend/{project}_L{lv}_final.blend")
                 or first(f"blend/{project}_L{lv}.blend"))
        tl.clip(level=f"L{lv}", src_in=a, src_out=b, pattern=f"{frames_dir}/L{lv}/f_%04d.png", blend=blend,
                audio=first(f"audio/L{lv}.wav"), label=first(f"labels/label_L{lv}.png"))
    tl.d["build"] = {"script": os.path.relpath(script, pj).replace("\\", "/")}
    return tl


if __name__ == "__main__":
    if len(sys.argv) >= 3 and sys.argv[1] == "import-edl":
        var = sys.argv[sys.argv.index("--var") + 1] if "--var" in sys.argv else "EDL"
        print(json.dumps(guess_from_script(sys.argv[2], var).to_dict(), indent=2, ensure_ascii=False))
    else:
        print(__doc__)
