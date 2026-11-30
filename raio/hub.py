"""BRM pass-through, the video board helpers (built in; was Sceneboard), analytics, background tasks."""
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

from . import board, bridges, config, db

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


# ---------------------------------------------------------------- the video board (built in; was Sceneboard)
# These keep their old sb_* names so the rest of RAIO is unchanged; they now call raio.board directly.

def _shorts_threshold(data=None):
    data = data or board.load()
    try:
        return int((data.get("settings") or {}).get("shortsThreshold") or 75)
    except (TypeError, ValueError):
        return 75


def sb_cards(shelf, fresh=False):
    """Cards of one shelf with the computed fields (views/day, like rate, links, media)."""
    data = board.load()
    threshold = _shorts_threshold(data)
    cards = [board.card_view(data, shelf, c) for c in data[shelf]]
    for c in cards:
        if len(c.get("description") or "") > 4000:
            c.pop("description", None)
        # Sceneboard flagged a Short only when it was added with a /shorts/ link; RAIO also counts anything up to
        # shortsThreshold (75 s) as a Short (P08 was added as watch?v=).
        c["isShortsFlag"] = bool(c.get("isShorts"))
        c["isShorts"] = bool(c.get("isShorts")) or (bool(c.get("duration")) and c["duration"] <= threshold)
    return cards


def sb_invalidate():
    pass                                   # no cache any more: the board is read from disk each time (fast)


def sb_data():
    return board.load()


def sb_edit(card_id, changes, actor="user"):
    res = board.edit_card(card_id, changes)
    db.log(actor, "board.edit", card_id, changes)
    return res


def sb_add(shelf, urls, actor="user", note="", status=None):
    """Add links to a shelf in the background, three at a time. A failed fetch keeps a partial card."""
    urls = [u.strip() for u in urls if u and u.strip()]
    if not urls:
        raise ValueError("no links")
    urls = board.expand_links(urls)
    tid = task_start("board.add", len(urls), f"Adding {len(urls)} to {shelf}")

    def one(u):
        try:
            r = board.add_card(shelf, u, note, status, keep_partial=True)
            task_step(tid, {"url": u, "id": r["card"]["id"], "created": r["created"], "partial": r["partial"]},
                      error=f"{u}: {r['card'].get('fetchError')}" if r["partial"] else None)
        except board.BoardError as e:
            task_step(tid, error=f"{u}: {e}")
    for u in urls:
        _pool.submit(one, u)
    db.log(actor, "board.add", shelf, {"count": len(urls)})
    return {"task": tid}


def sb_resync_many(ids, actor="user"):
    tid = task_start("board.resync", len(ids), f"Resyncing {len(ids)} cards")

    def one(i):
        try:
            board.resync(i)
            task_step(tid, i)
        except board.BoardError as e:
            task_step(tid, error=f"{i}: {e}")
    for i in ids:
        _pool.submit(one, i)
    db.log(actor, "board.resync", "", {"count": len(ids)})
    return {"task": tid}


def sb_thumb(card_id):
    """(path, None) of a card's thumbnail, fetched once and kept in data/thumbs."""
    try:
        _, card = board.find_card(board.load(), card_id)
        return board.download_thumb(card)
    except board.BoardError:
        return None


def sb_video_path(card_id):
    try:
        _, card = board.find_card(board.load(), card_id)
    except board.BoardError:
        return None
    return board.video_path(card)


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


def series(card, studio_curve=None):
    """[(age_days, views)]: (0, 0) at upload, every stat-log point, and the hourly views curve from the latest
    YouTube Studio capture (the extension), so Same age and Views by age use Studio's history too."""
    from . import stats
    up = _upload_ts(card)
    if not up:
        return []
    return sorted({(round(max(0.0, (t - up) / 86400), 4), v) for t, v in stats.points(card, studio_curve)})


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
    for l in board.load()["links"]:
        links[l.get("videoId")] = l
    items = {r["youtube_id"]: r for r in db.q("SELECT youtube_id, project_id, key FROM items WHERE youtube_id IS NOT NULL")}
    from . import capture
    studio_all = capture.latest_by_video()
    out = []
    now = time.time()
    for c in cards:
        pts = series(c, (studio_all.get(c["id"]) or {}).get("series", {}).get("views_over_time"))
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
    studio = studio_all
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
                    "note": "Engaged views and YPP Shorts views come from YouTube Studio; the Brave extension (next milestone) captures them. Until then RAIO shows public views from the board."},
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


# ---------------------------------------------------------------- one video, everything known about it

def analytics_video(video_id):
    """Board card + every Studio number and curve (newest capture of each page wins) + captures history + where the
    video stands against the channel's other uploads of the same kind at the same age."""
    from . import capture
    rows = analytics_videos()
    row = next((r for r in rows if r["id"] == video_id), None)
    if not row:
        raise KeyError(f"no video {video_id} on My videos")
    card = board.get_card(video_id)["card"]
    snaps = capture.snapshots(video_id=video_id, limit=500)
    studio, series, pages = {}, {}, {}
    for s in reversed(snaps):                         # oldest first, newest wins
        studio.update(s["metrics"] or {})
        series.update(s["series"] or {})
        pages[s["page"]] = s["captured_at"]
    peers = [r for r in rows if r["isShorts"] == row["isShorts"] and r["id"] != video_id]

    def median(vals):
        vals = sorted(v for v in vals if v is not None)
        return vals[len(vals) // 2] if vals else None
    same_age = {str(d): {"this": row["sameAge"].get(d), "median": median([p["sameAge"].get(d) for p in peers]),
                         "rank": (sorted([p["sameAge"].get(d) for p in peers if p["sameAge"].get(d) is not None] + [row["sameAge"].get(d)], reverse=True).index(row["sameAge"].get(d)) + 1)
                         if row["sameAge"].get(d) is not None else None,
                         "of": sum(1 for p in peers if p["sameAge"].get(d) is not None) + (1 if row["sameAge"].get(d) is not None else 0)}
                for d in (1, 2, 3, 7, 14, 30)}
    calendar = []
    up = _upload_ts(card)
    if up:
        calendar = [[round((up + a * 86400) * 1000), v] for a, v in row["series"]]
    rank_views = sorted([p["views"] or 0 for p in peers] + [row["views"] or 0], reverse=True).index(row["views"] or 0) + 1
    return {"video": row, "card": card, "studio": studio, "series": series, "pages": pages,
            "captures": [{"id": s["id"], "page": s["page"], "at": s["captured_at"], "range": s["range_label"]} for s in snaps[:40]],
            "calendar": calendar, "sameAge": same_age, "rank": {"views": rank_views, "of": len(peers) + 1}}
