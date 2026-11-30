"""RAIO as the one front for BRM and Sceneboard: BRM pass-through, Sceneboard boards, analytics, background tasks."""
import json
import math
import os
import threading
import time
import urllib.error
import urllib.request
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone

from . import bridges, config, db

# ---------------------------------------------------------------- background tasks (in memory)

_tasks = {}
_tlock = threading.Lock()
_pool = ThreadPoolExecutor(max_workers=3, thread_name_prefix="raio-task")


def task_start(kind, total, label=""):
    tid = uuid.uuid4().hex[:10]
    with _tlock:
        _tasks[tid] = {"id": tid, "kind": kind, "label": label, "total": total, "done": 0, "errors": [],
                       "results": [], "state": "running", "started": time.time()}
    return tid


def task_step(tid, result=None, error=None):
    with _tlock:
        t = _tasks[tid]
        t["done"] += 1
        if error:
            t["errors"].append(error)
        if result is not None:
            t["results"].append(result)
        if t["done"] >= t["total"]:
            t["state"] = "done"


def tasks():
    now = time.time()
    with _tlock:
        for k in [k for k, t in _tasks.items() if t["state"] == "done" and now - t["started"] > 3600]:
            _tasks.pop(k)
        return sorted((dict(t) for t in _tasks.values()), key=lambda t: -t["started"])


# ---------------------------------------------------------------- BRM

BRM_READ = {"status", "list_jobs", "get_job", "get_log", "get_settings", "help", "ping"}
BRM_WRITE = {"add_files", "update_job", "remove_jobs", "move_job", "duplicate_jobs", "set_enabled", "requeue",
             "select", "clear_finished", "probe", "match_source", "start_render", "stop_render", "pause_render",
             "convert_mp4", "update_settings"}
BRM_USER_ONLY = {"remove_jobs", "clear_finished", "start_render", "stop_render", "update_settings"}


def brm_call(action, params, actor):
    if action not in BRM_READ | BRM_WRITE:
        raise KeyError(f"unknown BRM action {action!r}")
    if action == "clear_queue":
        raise PermissionError("clear the whole queue in BRM itself")
    if action in BRM_USER_ONLY and actor not in ("user",):
        raise PermissionError(f"{action} is the user's call (ask them first)")
    res = bridges.brm(action, **(params or {}))
    if action in BRM_WRITE and action != "select":
        db.log(actor, f"brm.{action}", "", {k: v for k, v in (params or {}).items() if k != "settings"} |
               ({"settings": params["settings"]} if params and "settings" in params else {}))
    return res


# ---------------------------------------------------------------- Sceneboard

_sb_lock = threading.Lock()
_cards_cache = {}          # shelf -> (time, cards)


def sb_cards(shelf, fresh=False):
    hit = _cards_cache.get(shelf)
    if hit and not fresh and time.time() - hit[0] < 8:
        return hit[1]
    res = bridges.sb(f"/api/cards?shelf={shelf}&full=1&limit=100000")
    cards = res.get("cards", [])
    threshold = _shorts_threshold()
    for c in cards:
        c.pop("description", None) if len(c.get("description") or "") > 4000 else None
        # Sceneboard flags a Short only when it was added with a /shorts/ link; its own UI also counts anything up to
        # its shortsThreshold (75 s) as a Short. Use the same rule everywhere in RAIO (P08 was added as watch?v=).
        c["isShortsFlag"] = bool(c.get("isShorts"))
        c["isShorts"] = bool(c.get("isShorts")) or (bool(c.get("duration")) and c["duration"] <= threshold)
    _cards_cache[shelf] = (time.time(), cards)
    return cards


_threshold = {"t": 0, "v": 75}


def _shorts_threshold():
    if time.time() - _threshold["t"] > 300:
        try:
            _threshold["v"] = int((sb_data().get("settings") or {}).get("shortsThreshold") or 75)
        except (bridges.BridgeError, ValueError, TypeError):
            pass
        _threshold["t"] = time.time()
    return _threshold["v"]


def sb_invalidate():
    _cards_cache.clear()


def sb_data():
    res = bridges.sb("/api/data")
    data = res.get("file") if isinstance(res, dict) else None
    if not isinstance(data, dict) or not isinstance(data.get("ideas"), list) or not isinstance(data.get("videos"), list):
        raise bridges.BridgeError("Sceneboard", "GET /api/data did not return the board (no ideas/videos lists)", 502)
    return data


def sb_edit(card_id, changes, actor="user"):
    """Change status / note / hidden / tags on one card through Sceneboard's own save (it merges and backs up)."""
    allowed = {"status", "note", "hidden", "customTags"}
    bad = set(changes) - allowed
    if bad:
        raise ValueError(f"can't change {', '.join(sorted(bad))} (only {', '.join(sorted(allowed))})")
    with _sb_lock:
        data = sb_data()
        card = next((c for shelf in ("ideas", "videos") for c in data.get(shelf, []) if c.get("id") == card_id), None)
        if not card:
            raise KeyError(f"no Sceneboard card {card_id}")
        card.update(changes)
        payload = {k: data[k] for k in ("ideas", "videos", "links", "compare", "settings") if k in data}
        payload["baseUpdatedAt"] = data.get("updatedAt") or 0
        # guard: never write back a board that lost cards on the way (a whole-file save would delete them)
        check = sb_data()
        if len(payload["ideas"]) < len(check["ideas"]) or len(payload["videos"]) < len(check["videos"]):
            raise bridges.BridgeError("Sceneboard", "the board changed while editing; nothing was saved, try again", 409)
        bridges.sb("/api/data", "POST", payload)
    sb_invalidate()
    db.log(actor, "sceneboard.edit", card_id, changes)
    return card


def sb_add(shelf, urls, actor="user", note="", status=None):
    """Add links to a shelf in the background, three at a time. Returns a task id."""
    urls = [u.strip() for u in urls if u and u.strip()]
    if not urls:
        raise ValueError("no links")
    route = "/api/ideas" if shelf == "ideas" else "/api/videos"
    tid = task_start("sceneboard.add", len(urls), f"Adding {len(urls)} to {shelf}")

    def one(u):
        try:
            body = {"url": u}
            if note:
                body["note"] = note
            if status:
                body["status"] = status
            r = bridges.sb(route, "POST", body, timeout=180)
            task_step(tid, {"url": u, "id": (r.get("card") or {}).get("id"), "created": r.get("created")})
        except bridges.BridgeError as e:
            task_step(tid, error=f"{u}: {e}")
    for u in urls:
        _pool.submit(one, u)
    db.log(actor, "sceneboard.add", shelf, {"count": len(urls)})
    _pool.submit(lambda: (time.sleep(1), sb_invalidate()))
    return {"task": tid}


def sb_resync_many(ids, actor="user"):
    tid = task_start("sceneboard.resync", len(ids), f"Resyncing {len(ids)} cards")

    def one(i):
        try:
            bridges.sb(f"/api/cards/{i}/resync", "POST", {}, timeout=180)
            task_step(tid, i)
        except bridges.BridgeError as e:
            task_step(tid, error=f"{i}: {e}")
    for i in ids:
        _pool.submit(one, i)
    db.log(actor, "sceneboard.resync", "", {"count": len(ids)})
    return {"task": tid}


def sb_thumb(card_id):
    """(bytes, content type) of a card thumbnail, fetched through Sceneboard (which caches it on disk)."""
    url = config.load()["sceneboard"]["url"].rstrip("/") + f"/api/cards/{card_id}/thumbnail"
    try:
        with urllib.request.urlopen(url, timeout=15) as r:
            return r.read(), r.headers.get("Content-Type") or "image/jpeg"
    except (urllib.error.URLError, OSError, TimeoutError):
        return None, None


def sb_video_path(card_id):
    card = bridges.sb(f"/api/cards/{card_id}")
    card = card.get("card", card)
    p = (card.get("media") or {}).get("videoPath")
    return p if p and os.path.isfile(p) else None


# ---------------------------------------------------------------- analytics (Sceneboard statLog + RAIO review data)

MISSION = {"deadline": "2026-12-25", "engaged_target": 3_000_000, "ypp_target": 10_000_000}


def _ts(s):
    try:
        return datetime.fromisoformat(str(s).replace("Z", "+00:00")).timestamp()
    except ValueError:
        return None


def _upload_ts(c):
    for k in ("uploadIso", "uploadDate", "upload"):
        if c.get(k):
            t = _ts(c[k] if "T" in str(c[k]) else str(c[k])[:10] + "T00:00:00+00:00")
            if t:
                return t
    return None


def series(card):
    """[(age_days, views)] from the stat log, plus (0, 0) at upload."""
    up = _upload_ts(card)
    pts = []
    for e in card.get("statLog") or []:
        t = _ts(e.get("at"))
        if t and up and e.get("views") is not None:
            pts.append((max(0.0, (t - up) / 86400), int(e["views"])))
    if up and (not pts or pts[0][0] > 0.05):
        pts.insert(0, (0.0, 0))
    return sorted(set(pts))


def at_age(pts, day, tol=0.5):
    """Views at `day` days old, interpolated between log points that bracket it within `tol` days; else None."""
    if not pts:
        return None
    for (a0, v0), (a1, v1) in zip(pts, pts[1:]):
        if a0 <= day <= a1:
            if day - a0 > tol and a1 - day > tol and a1 - a0 > 2 * tol + 2:
                return None
            return round(v0 + (v1 - v0) * ((day - a0) / (a1 - a0) if a1 > a0 else 0))
    a, v = pts[-1]
    return v if abs(a - day) <= tol else None


def analytics_videos():
    cards = sb_cards("videos")
    links = {}
    try:
        for l in bridges.sb("/api/links").get("links", []):
            links[l.get("videoId")] = l
    except bridges.BridgeError:
        pass
    items = {r["youtube_id"]: r for r in db.q("SELECT youtube_id, project_id, key FROM items WHERE youtube_id IS NOT NULL")}
    out = []
    now = time.time()
    for c in cards:
        pts = series(c)
        up = _upload_ts(c)
        age = (now - up) / 86400 if up else None
        views = c.get("views") or 0
        note = (links.get(c["id"]) or {}).get("note") or ""
        proj = (items.get(c["id"]) or {}).get("project_id")
        if not proj:
            import re
            m = re.match(r"\s*((?:P|EXP)\d+)\b", note)
            proj = m.group(1) if m else None
        out.append({
            "id": c["id"], "title": c.get("title"), "isShorts": c.get("isShorts"), "views": views,
            "likes": c.get("likes"), "comments": c.get("comments"), "likeRate": c.get("likeRate"),
            "viewsPerDay": c.get("viewsPerDay"), "ageDays": round(age, 2) if age is not None else None,
            "upload": (c.get("uploadIso") or c.get("uploadDate") or "")[:10], "status": c.get("status"),
            "project": proj, "idea": (links.get(c["id"]) or {}).get("ideaId"),
            "lastSync": (c.get("statLog") or [{}])[-1].get("at"), "points": len(c.get("statLog") or []),
            "series": pts, "sameAge": {d: at_age(pts, d) for d in (1, 2, 3, 7, 14, 30)},
        })
    from . import capture
    studio = capture.latest_by_video()
    for r in out:
        st = studio.get(r["id"])
        if st:
            r["studio"] = {k: v for k, v in st.items() if k != "series"}
            if st.get("series", {}).get("retention"):
                r["retention"] = st["series"]["retention"]
    out.sort(key=lambda r: r["upload"] or "", reverse=True)
    return out


def analytics_summary():
    vids = analytics_videos()
    now = datetime.now(timezone.utc).astimezone()
    dl = datetime.fromisoformat(MISSION["deadline"] + "T23:59:59").astimezone()
    days_left = max(0, (dl - now).days)
    total_views = sum(v["views"] or 0 for v in vids)
    recent = [v for v in vids if v["ageDays"] is not None and v["ageDays"] <= 28]
    views_28 = sum(v["views"] or 0 for v in recent)
    since = datetime.fromisoformat("2026-11-25T00:00:00").astimezone().timestamp()
    mission_videos = [v for v in vids if v["upload"] and _ts(v["upload"] + "T00:00:00+00:00") and
                      _ts(v["upload"] + "T00:00:00+00:00") >= since - 86400]
    last_upload = vids[0]["upload"] if vids else None
    by_day = {}
    for v in vids:
        if v["upload"]:
            by_day[v["upload"]] = by_day.get(v["upload"], 0) + 1
    from . import capture
    ch = capture.channel_latest()
    return {
        "studio_channel": ch,
        "mission": {**MISSION, "days_left": days_left,
                    "note": "Engaged views and YPP Shorts views come from YouTube Studio; the Brave extension (next milestone) captures them. Until then RAIO shows public views from Sceneboard."},
        "videos": len(vids), "shorts": sum(1 for v in vids if v["isShorts"]), "total_views": total_views,
        "views_28d_uploads": views_28, "uploads_28d": len(recent),
        "mission_uploads": len(mission_videos), "mission_views": sum(v["views"] or 0 for v in mission_videos),
        "last_upload": last_upload, "uploads_by_day": by_day,
        "top_recent": sorted(recent, key=lambda v: -(v["viewsPerDay"] or 0))[:8],
    }


def projects_with_blends(pid):
    from . import projects
    p = projects.get(pid)
    d = os.path.join(p["folder"], "blend")
    files = []
    if os.path.isdir(d):
        for f in sorted(os.listdir(d)):
            if f.lower().endswith(".blend"):
                st = os.stat(os.path.join(d, f))
                files.append({"name": f, "path": os.path.join(d, f), "size": st.st_size, "mtime": st.st_mtime})
    return files


def poster(version_id):
    """A still of the version (25% in), made once."""
    from . import media
    out = os.path.join(config.data_dir("posters"), f"v{version_id}.jpg")
    if os.path.exists(out):
        return out
    v = db.one("SELECT media_path, duration FROM versions WHERE id=?", (version_id,))
    if not v or not v["media_path"] or not os.path.exists(v["media_path"]):
        return None
    try:
        import subprocess
        subprocess.run([config.ffmpeg(), "-v", "error", "-y", "-ss", f"{(v['duration'] or 1) * 0.25:.2f}", "-i",
                        v["media_path"], "-frames:v", "1", "-vf", "scale=-2:360", "-q:v", "4", out],
                       capture_output=True, timeout=60, creationflags=media.NO_WINDOW)
    except Exception:  # noqa: BLE001
        return None
    return out if os.path.exists(out) else None
