"""Review: submit versions, notes, verdicts, the AI feedback document, proposals, BRM queueing."""
import json
import math
import os
import re
import sys
import threading

from . import bridges, config, db, media, projects

sys.path.insert(0, config.ROOT)
import raio_timeline as rt  # noqa: E402

TAGS = ("picture", "camera", "motion", "sound", "timing", "label", "brand", "other")
SEVERITIES = ("must", "nice")


class Conflict(Exception):
    pass


# ---------------------------------------------------------------- versions

def resolve_version(ref):
    """An int id, "123", or "P11/final_short_9x16/latest" / ".../3"."""
    if isinstance(ref, int) or (isinstance(ref, str) and ref.isdigit()):
        v = db.one("SELECT id FROM versions WHERE id=?", (int(ref),))
        if not v:
            raise KeyError(f"no version {ref}")
        return v["id"]
    m = re.match(r"^([^/]+)/([^/]+)/(latest|v?\d+)$", str(ref or ""))
    if not m:
        raise ValueError("version must be an id or 'PROJECT/item/latest' or 'PROJECT/item/3'")
    it = db.one("SELECT id FROM items WHERE project_id=? AND key=?", (m.group(1), m.group(2)))
    if not it:
        raise KeyError(f"no item {m.group(1)}/{m.group(2)}")
    if m.group(3) == "latest":
        v = db.one("SELECT id FROM versions WHERE item_id=? ORDER BY n DESC LIMIT 1", (it["id"],))
    else:
        v = db.one("SELECT id FROM versions WHERE item_id=? AND n=?", (it["id"], int(m.group(3).lstrip("v"))))
    if not v:
        raise KeyError(f"no such version: {ref}")
    return v["id"]


def get_version(vid):
    vid = resolve_version(vid)
    v = db.one("""SELECT v.*, i.key item_key, i.kind item_kind, i.project_id, i.state item_state, i.rejected,
                  i.youtube_id, p.folder project_folder, p.name project_name
                  FROM versions v JOIN items i ON i.id=v.item_id JOIN projects p ON p.id=i.project_id
                  WHERE v.id=?""", (vid,))
    v["timeline"] = db.loads(v.pop("timeline_json"))
    v["timeline_problems"] = db.loads(v.pop("timeline_problems_json"), [])
    v["render_spec"] = db.loads(v.pop("render_spec_json"))
    v["notes"] = notes_of(vid)
    v["proposals"] = [_proposal(p) for p in db.q("SELECT * FROM proposals WHERE version_id=? ORDER BY id", (vid,))]
    v["brm_jobs"] = db.q("SELECT * FROM brm_links WHERE version_id=?", (vid,))
    v["siblings"] = db.q("SELECT id, n, verdict FROM versions WHERE item_id=? ORDER BY n", (v["item_id"],))
    v["proxy_ready"] = os.path.exists(media.proxy_path(vid))
    v["media_url"] = f"/media/version/{vid}" + ("?p=1" if v["proxy_ready"] else "")   # new URL once the proxy exists
    if not v["proxy_ready"]:
        media.ensure_proxy(vid, v["media_path"])
    return v


def _proposal(p):
    for k in ("clips", "diff", "edl"):
        p[k] = db.loads(p.pop(f"{k}_json"), [])
    return p


def submit(project, item, path, timeline=None, render_spec=None, message="", actor="user"):
    projects.scan()
    p = db.one("SELECT * FROM projects WHERE id=?", (project,))
    if not p:
        raise KeyError(f"no project {project!r} (known projects come from the project roots)")
    if not path or not os.path.isfile(path):
        if path and not os.path.isabs(path) and os.path.isfile(os.path.join(p["folder"], path)):
            path = os.path.join(p["folder"], path)
        else:
            raise ValueError(f"file not found: {path}")
    path = os.path.abspath(path)
    key = item or projects.item_key(project, path)
    key = re.sub(r"[^a-z0-9_]+", "_", key.lower()).strip("_")
    info = media.probe(path)
    digest = media.sha1(path)

    it = db.one("SELECT * FROM items WHERE project_id=? AND key=?", (project, key))
    if not it:
        iid = db.run("INSERT INTO items (project_id, key, kind, title, created_at, updated_at) VALUES (?,?,?,?,?,?)",
                     (project, key, projects.item_kind(key), os.path.basename(path), db.now(), db.now()))
        it = db.one("SELECT * FROM items WHERE id=?", (iid,))
    prev = db.one("SELECT * FROM versions WHERE item_id=? ORDER BY n DESC LIMIT 1", (it["id"],))
    if prev and prev["sha1"] == digest:
        raise Conflict(f"{project}/{key} v{prev['n']} is already this exact file (same sha1); nothing to submit")
    n = (prev["n"] + 1) if prev else 1

    # timeline: object, path, or the sidecar next to the video
    tl = timeline
    if isinstance(tl, str) and tl:
        tlp = tl if os.path.isabs(tl) else os.path.join(p["folder"], tl)
        with open(tlp, encoding="utf-8") as fh:
            tl = json.load(fh)
    if tl is None:
        side = os.path.splitext(path)[0] + ".timeline.json"
        if os.path.exists(side):
            with open(side, encoding="utf-8") as fh:
                tl = json.load(fh)
    fps = info["fps"] or (tl or {}).get("fps") or 60
    problems = rt.validate(tl, round(info["duration"] * fps), p["folder"]) if tl else []

    media_path, copied = media.snapshot(path, project, key, n)
    vid = db.run("""INSERT INTO versions (item_id, n, source_path, media_path, snapshot, sha1, size, duration, fps,
                    width, height, timeline_json, timeline_problems_json, render_spec_json, submitted_by, message,
                    created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                 (it["id"], n, path, media_path, int(copied), digest, os.path.getsize(path), info["duration"], fps,
                  info["width"], info["height"], json.dumps(tl, ensure_ascii=False) if tl else None,
                  json.dumps(problems), json.dumps(render_spec, ensure_ascii=False) if render_spec else None,
                  actor, message or "", db.now()))
    db.run("UPDATE items SET state='in_review', updated_at=? WHERE id=?", (db.now(), it["id"]))
    media.ensure_proxy(vid, media_path)                       # start the smooth-scrub copy right away
    carried = _carry_over(prev, vid, tl, fps) if prev else 0
    db.log(actor, "version.submit", f"{project}/{key} v{n}", {"version": vid, "message": message, "carried": carried,
                                                               "problems": problems})
    return {"version": vid, "n": n, "item": key, "project": project, "snapshot": copied,
            "timeline": bool(tl), "timeline_problems": problems, "carried_notes": carried}


def _carry_over(prev, vid, tl, fps):
    n = 0
    for note in db.q("SELECT * FROM notes WHERE version_id=? AND status='open'", (prev["id"],)):
        t0, t1 = note["t0"], note["t1"]
        maps = db.loads(note["mapping_json"], [])
        if tl and maps and maps[0].get("level") is not None:
            f = rt.find_src(tl, maps[0]["level"], maps[0]["src_frame"])
            if f is not None:
                shift = f / fps - t0
                t0 = f / fps
                t1 = (t1 + shift) if t1 is not None else None
        _insert_note(vid, t0, t1, note["tag"], note["severity"], note["text"], tl, fps, carried_from=note["id"],
                     author=note["author"], still_path=note["still_path"])
        n += 1
    return n


# ---------------------------------------------------------------- notes

def notes_of(vid):
    rows = db.q("SELECT * FROM notes WHERE version_id=? ORDER BY t0, id", (vid,))
    for r in rows:
        r["mapping"] = db.loads(r.pop("mapping_json"), [])
        r["still_url"] = f"/media/still/{r['id']}" if r.get("still_path") else None
    return rows


def _mapping(tl, f0, f1):
    if not tl:
        return []
    out, seen = [], set()
    for f in ([f0] if f1 is None else range(f0, f1 + 1)):
        m = rt.map_frame(tl, f)
        if m and m["clip"] not in seen:
            seen.add(m["clip"])
            m["out_frame"] = f
            out.append(m)
    if f1 is not None and out:
        for k, m in enumerate(out):
            end_f = min(f1, m["clip_start"] + m["clip_length"] - 1) if k < len(out) - 1 else f1
            last = rt.map_frame(tl, end_f)
            if last and last["clip"] == m["clip"]:
                m["src_frame_end"] = last["src_frame"]
    return out


def _insert_note(vid, t0, t1, tag, severity, text, tl, fps, carried_from=None, author="user", still_path=None):
    f0 = int(math.floor(t0 * fps + 0.01))
    f1 = int(math.floor(t1 * fps + 0.01)) if t1 is not None else None
    return db.run("""INSERT INTO notes (version_id, t0, t1, frame0, frame1, mapping_json, tag, severity, text,
                     still_path, carried_from, author, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                  (vid, t0, t1, f0, f1, json.dumps(_mapping(tl, f0, f1)), tag, severity, text, still_path,
                   carried_from, author, db.now(), db.now()))


def add_note(vid, t0, text, t1=None, tag="other", severity="must", still=True, actor="user"):
    vid = resolve_version(vid)
    v = db.one("SELECT * FROM versions WHERE id=?", (vid,))
    if not text or not str(text).strip():
        raise ValueError("a note needs text")
    if tag not in TAGS:
        raise ValueError(f"tag must be one of {', '.join(TAGS)}")
    if severity not in SEVERITIES:
        raise ValueError("severity must be must or nice")
    t0 = max(0.0, min(float(t0), v["duration"] or float(t0)))
    t1 = None if t1 in (None, "") else max(t0, min(float(t1), v["duration"] or float(t1)))
    nid = _insert_note(vid, t0, t1, tag, severity, str(text).strip(), db.loads(v["timeline_json"]), v["fps"] or 60,
                       author=actor)
    db.log(actor, "note.add", f"v{vid}#{nid}", {"t0": t0, "text": text[:80]})
    if still:
        threading.Thread(target=_make_still, args=(nid, v["media_path"], t0, v["fps"] or 60), daemon=True).start()
    return db.one("SELECT * FROM notes WHERE id=?", (nid,))


def _make_still(nid, video, t0, fps):
    from . import db as _db  # fresh thread-local connection
    try:
        # seek to the middle of the frame so rounding never lands on the previous one
        f = math.floor(t0 * fps + 0.01)
        out = media.still(video, (f + 0.5) / fps, os.path.join(config.data_dir("stills"), f"n_{nid}.png"))
        _db.run("UPDATE notes SET still_path=? WHERE id=?", (out, nid))
    except Exception as e:  # noqa: BLE001 - a missing still must never break a note
        _db.log("raio", "note.still_failed", f"#{nid}", {"error": str(e)[:200]})


def update_note(nid, actor="user", **fields):
    n = db.one("SELECT * FROM notes WHERE id=?", (int(nid),))
    if not n:
        raise KeyError(f"no note {nid}")
    sets, args = [], []
    for k in ("text", "tag", "severity", "reply"):
        if fields.get(k) is not None:
            if k == "tag" and fields[k] not in TAGS:
                raise ValueError(f"tag must be one of {', '.join(TAGS)}")
            if k == "severity" and fields[k] not in SEVERITIES:
                raise ValueError("severity must be must or nice")
            sets.append(f"{k}=?")
            args.append(fields[k])
    st = fields.get("status")
    if st:
        if st not in ("open", "resolved", "wontfix"):
            raise ValueError("status must be open, resolved or wontfix")
        sets += ["status=?", "resolved_by=?"]
        args += [st, actor if st != "open" else None]
        if st == "resolved" and fields.get("in_version"):
            sets.append("resolved_in_version=?")
            args.append(int(fields["in_version"]))
    if "t0" in fields or "t1" in fields:          # moved or resized on the strip: new times, frames and mapping
        v = db.one("SELECT duration, fps, timeline_json FROM versions WHERE id=?", (n["version_id"],))
        fps, dur = v["fps"] or 60, v["duration"] or 0
        t0 = float(fields["t0"]) if fields.get("t0") is not None else n["t0"]
        t1 = fields["t1"] if "t1" in fields else n["t1"]
        t0 = max(0.0, min(t0, dur or t0))
        t1 = None if t1 in (None, "") else max(t0, min(float(t1), dur or float(t1)))
        if t1 is not None and t1 - t0 < 1 / fps:
            t1 = None
        f0 = int(math.floor(t0 * fps + 0.01))
        f1 = int(math.floor(t1 * fps + 0.01)) if t1 is not None else None
        sets += ["t0=?", "t1=?", "frame0=?", "frame1=?", "mapping_json=?"]
        args += [t0, t1, f0, f1, json.dumps(_mapping(db.loads(v["timeline_json"]), f0, f1))]
    if not sets:
        raise ValueError("nothing to change")
    sets.append("updated_at=?")
    args.append(db.now())
    db.run(f"UPDATE notes SET {', '.join(sets)} WHERE id=?", (*args, int(nid)))
    db.log(actor, f"note.{st or 'edit'}", f"#{nid}", {k: v for k, v in fields.items() if v is not None})
    return next(x for x in notes_of(n["version_id"]) if x["id"] == int(nid))


def delete_note(nid, actor="user"):
    if actor != "user":
        raise PermissionError("only the user deletes notes; resolve it with a reply instead")
    n = db.one("SELECT * FROM notes WHERE id=?", (int(nid),))
    if not n:
        raise KeyError(f"no note {nid}")
    db.run("DELETE FROM notes WHERE id=?", (int(nid),))
    db.log(actor, "note.delete", f"#{nid}", {"text": n["text"][:80]})
    return {"deleted": int(nid)}


# ---------------------------------------------------------------- verdicts, items

def set_verdict(vid, verdict, general_notes=None, actor="user"):
    vid = resolve_version(vid)
    if verdict not in ("none", "changes", "approved"):
        raise ValueError("verdict must be none, changes or approved")
    if actor != "user" and verdict != "none":
        raise PermissionError("only the user gives a verdict")
    v = db.one("SELECT * FROM versions WHERE id=?", (vid,))
    sets = "verdict=?, verdict_at=?, feedback_read_at=NULL"
    args = [verdict, db.now() if verdict != "none" else None]
    if general_notes is not None:
        sets += ", general_notes_md=?"
        args.append(general_notes)
    db.run(f"UPDATE versions SET {sets} WHERE id=?", (*args, vid))
    state = {"changes": "changes_requested", "approved": "approved", "none": "in_review"}[verdict]
    db.run("UPDATE items SET state=?, updated_at=? WHERE id=?", (state, db.now(), v["item_id"]))
    db.log(actor, "version.verdict", f"v{vid}", {"verdict": verdict})
    if verdict != "none" and config.load().get("write_review_md"):
        try:
            write_feedback_md(vid)
        except OSError as e:
            db.log("raio", "feedback.md_failed", f"v{vid}", {"error": str(e)})
    return get_version(vid)


def set_general(vid, text, actor="user"):
    vid = resolve_version(vid)
    db.run("UPDATE versions SET general_notes_md=? WHERE id=?", (text or "", vid))
    db.log(actor, "version.general_notes", f"v{vid}")
    return get_version(vid)


def set_item_rejected(item_id, rejected, actor="user"):
    it = db.one("SELECT * FROM items WHERE id=?", (int(item_id),))
    if not it:
        raise KeyError(f"no item {item_id}")
    db.run("UPDATE items SET rejected=?, updated_at=? WHERE id=?", (1 if rejected else 0, db.now(), it["id"]))
    db.log(actor, "item.reject" if rejected else "item.restore", f"{it['project_id']}/{it['key']}")
    return db.one("SELECT * FROM items WHERE id=?", (it["id"],))


def set_youtube(item_id, video_id, actor="user"):
    m = re.search(r"(?:v=|shorts/|youtu\.be/)?([A-Za-z0-9_-]{11})", video_id or "")
    if not m:
        raise ValueError("not a YouTube id or link")
    db.run("UPDATE items SET youtube_id=?, state='published', updated_at=? WHERE id=?", (m.group(1), db.now(), int(item_id)))
    db.log(actor, "item.youtube", str(item_id), {"video_id": m.group(1)})
    return db.one("SELECT * FROM items WHERE id=?", (int(item_id),))


# ---------------------------------------------------------------- feedback for the AI

def _tc(t):
    m, s = divmod(max(0.0, t), 60)
    return f"{int(m)}:{s:05.2f}"


def _where(n):
    parts = [_tc(n["t0"]) + (f"–{_tc(n['t1'])}" if n["t1"] is not None else "")]
    parts.append(f"out f{n['frame0']}" + (f"–{n['frame1']}" if n["frame1"] is not None else ""))
    for m in n["mapping"]:
        s = f"{m['clip']} {m.get('level') or ''}".strip()
        if m.get("blend"):
            s += f" · {m['blend']}"
        s += f" · src f{m['src_frame']}"
        if m.get("src_frame_end") is not None:
            s += f"–{m['src_frame_end']}"
        parts.append(s)
    return " · ".join(parts)


def feedback(vid, mark_read=False, fmt="md"):
    v = get_version(vid)
    open_ = [n for n in v["notes"] if n["status"] == "open"]
    done = [n for n in v["notes"] if n["status"] != "open"]
    prev_resolved = []
    if v["n"] > 1:
        pv = db.one("SELECT id FROM versions WHERE item_id=? AND n=?", (v["item_id"], v["n"] - 1))
        if pv:
            prev_resolved = [n for n in notes_of(pv["id"]) if n["status"] != "open"]
    if mark_read:
        db.run("UPDATE versions SET feedback_read_at=? WHERE id=?", (db.now(), v["id"]))
    if fmt == "json":
        return {"version": v["id"], "project": v["project_id"], "item": v["item_key"], "n": v["n"],
                "verdict": v["verdict"], "general_notes": v["general_notes_md"], "media": v["media_path"],
                "source": v["source_path"], "project_folder": v["project_folder"], "fps": v["fps"],
                "open_notes": open_, "closed_notes": done, "resolved_in_previous": prev_resolved,
                "proposals": [p for p in v["proposals"] if p["status"] == "open"],
                "timeline_problems": v["timeline_problems"], "render_spec": v["render_spec"]}
    verdict = {"none": "not reviewed yet", "changes": "changes requested", "approved": "APPROVED"}[v["verdict"]]
    L = [f"# {v['project_id']} {v['item_key']} v{v['n']} — {verdict}" + (f" ({v['verdict_at'][:16]})" if v["verdict_at"] else ""),
         f"Project folder: {v['project_folder']}",
         f"File: {v['media_path']} · {round((v['duration'] or 0) * (v['fps'] or 60))} frames @ {v['fps']:g} · "
         f"timeline {'yes' if v['timeline'] else 'NO (notes have no source frames)'}",
         f"Version id: {v['id']} (use it with raio_resolve_note / raio_reply / raio_queue_brm)"]
    if v["message"]:
        L.append(f"AI message: {v['message']}")
    if v["timeline_problems"]:
        L += ["", "## Timeline problems"] + [f"- {p}" for p in v["timeline_problems"]]
    L += ["", "## General", v["general_notes_md"].strip() or "(none)", "",
          f"## Notes ({len(open_)} open, {len(done)} closed)"]
    for k, n in enumerate(open_, 1):
        L.append(f"{k}. note {n['id']} [{n['severity']}][{n['tag']}] {_where(n)}" +
                 (" · carried over" if n["carried_from"] else ""))
        L.append(f"   \"{n['text']}\"")
        if n.get("reply"):
            L.append(f"   AI reply so far: {n['reply']}")
        if n.get("still_path"):
            L.append(f"   still: {n['still_path']}")
    if not open_:
        L.append("(no open notes)")
    if done:
        L += ["", "## Closed on this version"]
        L += [f"- note {n['id']} [{n['tag']}] \"{n['text']}\" → {n['status']} by {n['resolved_by']}: {n.get('reply') or ''}" for n in done]
    if prev_resolved:
        L += ["", f"## Resolved on v{v['n'] - 1}"]
        L += [f"- [{n['tag']}] \"{n['text']}\" → {n.get('reply') or ''}" for n in prev_resolved]
    for p in v["proposals"]:
        if p["status"] != "open":
            continue
        L += ["", f"## Edit proposal {p['id']} (open)"]
        L += ["- " + _op(o) for o in p["diff"]]
        L.append(f"EDL: {json.dumps(p['edl'])}")
    if v["render_spec"]:
        L += ["", f"## Render spec: {len(v['render_spec'].get('jobs', []))} BRM job(s) "
                  f"({'can be queued' if v['verdict'] == 'approved' else 'queue only after approval'})"]
    return "\n".join(L) + "\n"


def _op(o):
    if o["op"] == "trim":
        return f"trim {o['clip']} {o.get('level')} {o['field']} {o['from']} → {o['to']}"
    if o["op"] == "remove":
        return f"remove {o['clip']} {o.get('level')}"
    if o["op"] == "move":
        return f"move {o['clip']} from position {o['from_index']} to {o['to_index']}"
    return json.dumps(o)


def write_feedback_md(vid):
    v = get_version(vid)
    d = os.path.join(v["project_folder"], "review")
    os.makedirs(d, exist_ok=True)
    path = os.path.join(d, f"{v['item_key']}_v{v['n']}.md")
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(feedback(vid))
    return path


def inbox():
    return db.q("""SELECT v.id version, v.n, v.verdict, v.verdict_at, i.project_id project, i.key item,
        (SELECT COUNT(*) FROM notes WHERE version_id=v.id AND status='open') open_notes
        FROM versions v JOIN items i ON i.id=v.item_id JOIN projects p ON p.id=i.project_id
        WHERE v.verdict!='none' AND v.feedback_read_at IS NULL AND p.state='active' AND i.rejected=0
        AND v.id=(SELECT MAX(id) FROM versions WHERE item_id=i.id) ORDER BY v.verdict_at""")


def waiting_review():
    return db.q("""SELECT v.id version, v.n, i.project_id project, i.key item, v.created_at, v.submitted_by
        FROM versions v JOIN items i ON i.id=v.item_id JOIN projects p ON p.id=i.project_id
        WHERE v.verdict='none' AND p.state='active' AND i.rejected=0
        AND v.id=(SELECT MAX(id) FROM versions WHERE item_id=i.id) ORDER BY v.created_at""")


# ---------------------------------------------------------------- proposals

def add_proposal(vid, clips, actor="user"):
    v = get_version(vid)
    if not v["timeline"]:
        raise ValueError("this version has no timeline")
    new, total = rt.restack(clips)
    ops = rt.diff(v["timeline"]["clips"], new)
    if not ops:
        raise ValueError("the proposal is the same as the version's edit")
    pid = db.run("INSERT INTO proposals (version_id, clips_json, diff_json, edl_json, created_at) VALUES (?,?,?,?,?)",
                 (v["id"], json.dumps(new), json.dumps(ops), json.dumps(rt.edl_of(new)), db.now()))
    db.run("UPDATE versions SET feedback_read_at=NULL WHERE id=?", (v["id"],))
    db.log(actor, "proposal.add", f"v{v['id']}#{pid}", {"ops": len(ops)})
    return _proposal(db.one("SELECT * FROM proposals WHERE id=?", (pid,)))


def update_proposal(pid, status, reply=None, actor="user"):
    if status not in ("open", "applied", "dropped"):
        raise ValueError("status must be open, applied or dropped")
    db.run("UPDATE proposals SET status=?, reply=COALESCE(?, reply) WHERE id=?", (status, reply, int(pid)))
    db.log(actor, f"proposal.{status}", f"#{pid}", {"reply": reply})
    return _proposal(db.one("SELECT * FROM proposals WHERE id=?", (int(pid),)))


# ---------------------------------------------------------------- BRM

def queue_brm(vid, force=False, actor="user"):
    v = get_version(vid)
    if v["verdict"] != "approved" and not (force and actor == "user"):
        raise Conflict(f"v{v['n']} is not approved; only an approved version is queued")
    spec = v["render_spec"]
    if not spec or not spec.get("jobs"):
        raise ValueError("this version has no render_spec (submit it with one)")
    folder = v["project_folder"]
    added = []
    for job in spec["jobs"]:
        blend = rt.resolve(folder, job["blend"])
        if not os.path.exists(blend):
            raise ValueError(f"not found: {blend}")
        settings = dict(job.get("settings") or {})
        if job.get("frames"):
            settings["frames"] = job["frames"]
        if settings.get("output") and not os.path.isabs(settings["output"]):
            settings["output"] = rt.resolve(folder, settings["output"]).replace("\\", "/") + \
                ("/" if settings["output"].endswith("/") else "")
        res = bridges.brm("add_files", paths=[blend], settings=settings, select=False)
        for j in (res or {}).get("added", []):
            db.run("INSERT INTO brm_links (version_id, brm_uid, blend, queued_at) VALUES (?,?,?,?)",
                   (v["id"], j.get("uid"), blend, db.now()))
            added.append({"uid": j.get("uid"), "blend": blend})
    if spec.get("on_complete"):
        bridges.brm("update_settings", settings={"on_complete": spec["on_complete"]})
    db.run("UPDATE items SET state='queued', updated_at=? WHERE id=?", (db.now(), v["item_id"]))
    db.log(actor, "brm.queue", f"{v['project_id']}/{v['item_key']} v{v['n']}", {"jobs": added})
    return {"added": added, "on_complete": spec.get("on_complete")}
