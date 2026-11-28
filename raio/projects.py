"""Projects: scan the roots, strike / recover, list unsubmitted edit/ files."""
import os
import re

from . import config, db, media

ID_RE = re.compile(r"^((?:P|EXP)\d+)_(.+)$")


def parse_folder(name):
    m = ID_RE.match(name)
    if m:
        return m.group(1), m.group(2).replace("_", " ")
    return name, name.replace("_", " ")


def item_key(project_id, filename):
    stem = os.path.splitext(os.path.basename(filename))[0]
    if stem.lower().startswith(project_id.lower() + "_"):
        stem = stem[len(project_id) + 1:]
    return re.sub(r"[^a-z0-9_]+", "_", stem.lower()).strip("_") or "video"


def item_kind(key):
    if "review" in key:
        return "review"
    if "long" in key:
        return "long"
    if "4k" in key or "16x9" in key:
        return "final4k"
    if "short" in key or "9x16" in key:
        return "short"
    return "other"


def scan():
    seen = set()
    for root in config.load()["project_roots"]:
        if not os.path.isdir(root):
            continue
        for name in sorted(os.listdir(root)):
            path = os.path.join(root, name)
            if name.startswith((".", "_")) or not os.path.isdir(path):
                continue
            pid, pname = parse_folder(name)
            seen.add(pid)
            row = db.one("SELECT id FROM projects WHERE id=?", (pid,))
            if row:
                db.run("UPDATE projects SET folder=?, name=?, missing=0 WHERE id=?", (path, pname, pid))
            else:
                db.run("INSERT INTO projects (id, folder, name, created_at, updated_at) VALUES (?,?,?,?,?)",
                       (pid, path, pname, db.now(), db.now()))
    for r in db.q("SELECT id FROM projects"):
        if r["id"] not in seen:
            db.run("UPDATE projects SET missing=1 WHERE id=?", (r["id"],))
    return len(seen)


def _sort_key(p):
    m = re.match(r"(P|EXP)(\d+)", p["id"])
    group = 3 if not m else (1 if m.group(1) == "P" else 2)       # P13…P01, then EXP, then anything else
    return (p["state"] == "struck", group, -(int(m.group(2)) if m else 0), p["id"])


def listing(state="active"):
    rows = db.q("SELECT * FROM projects WHERE missing=0" + ("" if state == "all" else " AND state=?"),
                () if state == "all" else (state,))
    for p in rows:
        p.update(db.one("""SELECT COUNT(DISTINCT i.id) items, COUNT(v.id) versions FROM items i
                           LEFT JOIN versions v ON v.item_id=i.id WHERE i.project_id=?""", (p["id"],)))
        p["open_notes"] = db.one("""SELECT COUNT(*) n FROM notes n JOIN versions v ON v.id=n.version_id
            JOIN items i ON i.id=v.item_id WHERE i.project_id=? AND n.status='open'
            AND v.id=(SELECT MAX(v2.id) FROM versions v2 WHERE v2.item_id=i.id)""", (p["id"],))["n"]
        last = db.one("""SELECT v.verdict, v.created_at, i.key FROM versions v JOIN items i ON i.id=v.item_id
                         WHERE i.project_id=? ORDER BY v.id DESC LIMIT 1""", (p["id"],))
        p["last"] = last
        p.pop("checklist_json", None)
    return sorted(rows, key=_sort_key)


def get(pid):
    p = db.one("SELECT * FROM projects WHERE id=?", (pid,))
    if not p:
        raise KeyError(f"no project {pid!r}")
    p["checklist"] = db.loads(p.pop("checklist_json"), [])
    p["items"] = db.q("SELECT * FROM items WHERE project_id=? ORDER BY rejected, id", (pid,))
    for it in p["items"]:
        it["versions"] = db.q("""SELECT id, n, verdict, verdict_at, submitted_by, message, duration, fps, width, height,
            created_at, (SELECT COUNT(*) FROM notes WHERE version_id=versions.id AND status='open') open_notes,
            (SELECT COUNT(*) FROM notes WHERE version_id=versions.id) notes
            FROM versions WHERE item_id=? ORDER BY n DESC""", (it["id"],))
    p["unsubmitted"] = unsubmitted(p)
    return p


def unsubmitted(p):
    edit = os.path.join(p["folder"], "edit")
    if not os.path.isdir(edit):
        return []
    known = {r["source_path"].lower(): r["sha1"] for r in db.q(
        """SELECT v.source_path, v.sha1, v.size FROM versions v JOIN items i ON i.id=v.item_id WHERE i.project_id=?""",
        (p["id"],)) if r["source_path"]}
    sizes = {r["source_path"].lower(): r["size"] for r in db.q(
        """SELECT v.source_path, v.size FROM versions v JOIN items i ON i.id=v.item_id WHERE i.project_id=?
           ORDER BY v.id""", (p["id"],)) if r["source_path"]}
    out = []
    for f in sorted(os.listdir(edit)):
        path = os.path.join(edit, f)
        if not f.lower().endswith(media.VIDEO_EXT):
            continue
        st = os.stat(path)
        state = "new"
        if path.lower() in known:
            state = "changed" if sizes.get(path.lower()) != st.st_size else "submitted"
        tl = os.path.splitext(path)[0] + ".timeline.json"
        out.append({"path": path, "name": f, "key": item_key(p["id"], f), "size": st.st_size, "mtime": st.st_mtime,
                    "state": state, "timeline": tl if os.path.exists(tl) else None})
    return out


def strike(pid, reason="", actor="user"):
    get(pid)
    db.run("UPDATE projects SET state='struck', struck_reason=?, struck_at=?, updated_at=? WHERE id=?",
           (reason, db.now(), db.now(), pid))
    db.log(actor, "project.strike", pid, {"reason": reason})
    return get(pid)


def recover(pid, actor="user"):
    get(pid)
    db.run("UPDATE projects SET state='active', updated_at=? WHERE id=?", (db.now(), pid))
    db.log(actor, "project.recover", pid)
    return get(pid)


def set_notes(pid, markdown, actor="user"):
    get(pid)
    db.run("UPDATE projects SET notes_md=?, updated_at=? WHERE id=?", (markdown, db.now(), pid))
    db.log(actor, "project.notes", pid)
    return get(pid)


def set_checklist(pid, checklist, actor="user"):
    get(pid)
    db.run("UPDATE projects SET checklist_json=?, updated_at=? WHERE id=?",
           (db.json.dumps(checklist, ensure_ascii=False), db.now(), pid))
    return get(pid)
