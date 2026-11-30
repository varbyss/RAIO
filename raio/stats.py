"""Analytics over calendar time (views gained per hour/day, channel total, per-video lines) and the hourly stat sync
that gives those graphs their resolution. Source: the board's statLog (public counts, one point per resync)."""
import threading
import time

from . import board, config, db
from .hub import _ts, _upload_ts, sb_cards, sb_invalidate

RANGES = {  # name: (seconds back, bucket seconds)
    "1d": (86400, 3600), "7d": (7 * 86400, 6 * 3600), "30d": (30 * 86400, 86400),
    "90d": (90 * 86400, 86400), "all": (None, 7 * 86400),
}


def points(card, studio_curve=None):
    """[(ts, views)] sorted: (upload, 0), every board stat log entry, and the cumulative views curve from the
    latest Studio capture (hour-level, read by the extension from Studio's own chart)."""
    up = _upload_ts(card)
    pts = []
    for e in card.get("statLog") or []:
        t = _ts(e.get("at"))
        if t and e.get("views") is not None:
            pts.append((t, int(e["views"])))
    if studio_curve:
        # thin to about one point an hour; keep the curve monotonic (pixel rounding can dip by a few views)
        last_t, best = None, 0
        for ms, v in studio_curve:
            t = ms / 1000
            if last_t is not None and t - last_t < 3000:
                continue
            best = max(best, int(round(v)))
            pts.append((t, best))
            last_t = t
    pts.sort()
    dedup = []
    for p in pts:
        if dedup and abs(p[0] - dedup[-1][0]) < 60:
            dedup[-1] = (dedup[-1][0], max(dedup[-1][1], p[1]))
        else:
            dedup.append(p)
    pts = dedup
    if up and (not pts or pts[0][0] > up):
        pts.insert(0, (up, 0))
    return pts


def value_at(pts, t):
    """Views at time t by linear interpolation; 0 before upload; None after the last point (unknown)."""
    if not pts:
        return None
    if t <= pts[0][0]:
        return 0 if pts[0][1] == 0 else None
    for (t0, v0), (t1, v1) in zip(pts, pts[1:]):
        if t0 <= t <= t1:
            return v0 + (v1 - v0) * ((t - t0) / (t1 - t0) if t1 > t0 else 1)
    return None


def _last_known(pts, t):
    """Views at t, or the last synced count when t is after the last sync (for running totals)."""
    v = value_at(pts, t)
    if v is not None:
        return v
    known = [val for ts, val in pts if ts <= t]
    return known[-1] if known else 0


def _segment(pts, t):
    """Length (s) of the stat-log segment that contains t (how far apart the real points around t are)."""
    for (t0, _), (t1, _) in zip(pts, pts[1:]):
        if t0 <= t <= t1:
            return t1 - t0
    return None


def timeline(rng="7d", top=8):
    if rng not in RANGES:
        raise ValueError(f"range must be one of {', '.join(RANGES)}")
    back, step = RANGES[rng]
    cards = sb_cards("videos")
    now = time.time()
    from . import capture
    studio = capture.latest_by_video()
    series = {c["id"]: points(c, (studio.get(c["id"]) or {}).get("series", {}).get("views_over_time")) for c in cards}
    first = min((p[0][0] for p in series.values() if p), default=now - 86400)
    start = (now - back) if back else first
    tz = time.localtime(start).tm_gmtoff
    start = start - ((start + tz) % step)              # buckets start on local hour / midnight
    edges, t = [], start
    while t < now:
        edges.append(t)
        t += step
    edges.append(now)
    buckets, gained_by = [], {}
    for a, b in zip(edges, edges[1:]):
        g, g_est, covered, active = 0.0, 0.0, 0, 0
        for vid, pts in series.items():
            if not pts or pts[0][0] > b:
                continue                                 # not uploaded yet
            active += 1
            va = value_at(pts, a)
            if va is None and pts[0][0] > a:
                va = 0
            vb = value_at(pts, b)
            if va is None:
                continue                                 # no data at the bucket start
            if vb is None:                               # synced only part of the bucket: count up to the last sync
                last_t, last_v = pts[-1]
                if a <= last_t <= b:
                    g += last_v - va
                    gained_by[vid] = gained_by.get(vid, 0) + (last_v - va)
                continue
            covered += 1
            g += vb - va
            gained_by[vid] = gained_by.get(vid, 0) + (vb - va)
            seg = _segment(pts, (a + b) / 2)
            if seg is not None and seg > 3 * step:
                g_est += vb - va                         # spread over a long gap between syncs: an estimate
        total = sum(_last_known(p, b) for p in series.values() if p and p[0][0] <= b)
        buckets.append({"t0": round(a * 1000), "t1": round(b * 1000), "gained": round(g), "estimated": round(g_est),
                        "coverage": round(covered / active, 3) if active else 1.0, "videos": active,
                        "total_known": round(total)})
    by_id = {c["id"]: c for c in cards}
    ranked = sorted(gained_by.items(), key=lambda kv: -kv[1])
    leaders = [{"id": v, "title": by_id[v].get("title"), "gained": round(g), "views": by_id[v].get("views"),
                "upload": (by_id[v].get("uploadIso") or "")[:10], "isShorts": by_id[v].get("isShorts"),
                "lastSync": (by_id[v].get("statLog") or [{}])[-1].get("at")} for v, g in ranked if g > 0]
    lines = []
    for v, _ in ranked[:top]:
        pts = [p for p in series[v] if p[0] >= start]
        v0 = value_at(series[v], start)
        if v0 is not None and (not pts or pts[0][0] > start):
            pts.insert(0, (start, v0))
        lines.append({"id": v, "title": by_id[v].get("title"), "points": [[round(t * 1000), round(val)] for t, val in pts]})
    last_sync = max((p[-1][0] for p in series.values() if len(p) > 1), default=None)
    return {"range": rng, "step": step * 1000, "start": round(start * 1000), "end": round(now * 1000),
            "buckets": buckets, "gained": round(sum(bk["gained"] for bk in buckets)), "leaders": leaders,
            "lines": lines, "uploads": sum(1 for p in series.values() if p and p[0][0] >= start),
            "last_sync": round(last_sync * 1000) if last_sync else None, "sync": sync_state()}


# ---------------------------------------------------------------- hourly stat sync

_sync = {"running": False, "last": None, "next": None, "count": 0, "errors": []}


def sync_state():
    cfg = config.load().get("stats_sync", {})
    return {**_sync, "enabled": cfg.get("enabled", True), "every_min": cfg.get("every_min", 60),
            "max_age_days": cfg.get("max_age_days", 14)}


def sync_now(actor="raio"):
    """Resync every My Videos card uploaded in the last `max_age_days`, one at a time (yt-dlp, through the built-in board)."""
    if _sync["running"]:
        return sync_state()
    max_age = float(config.load().get("stats_sync", {}).get("max_age_days", 14))
    _sync.update(running=True, errors=[])
    try:
        st = board.load().get("settings") or {}
        if st.get("autoImport") and st.get("myChannel"):
            try:
                res = board.import_my_channel()
                _sync["imported"] = len(res["added"])
                if res["added"]:
                    db.log(actor, "board.channel_import", res.get("channel") or "", {"added": len(res["added"]), "titles": [a["title"] for a in res["added"]]})
            except board.BoardError as e:
                _sync["errors"].append(f"channel import: {e}")
        now = time.time()
        ids = [c["id"] for c in sb_cards("videos", fresh=True) if (_upload_ts(c) or 0) >= now - max_age * 86400]
        done = 0
        for i in ids:
            try:
                board.resync(i)
                done += 1
            except board.BoardError as e:
                _sync["errors"].append(f"{i}: {e}")
        sb_invalidate()
        _sync.update(last=round(time.time() * 1000), count=done)
        db.log(actor, "stats.sync", "", {"videos": done, "errors": len(_sync["errors"])})
    finally:
        _sync["running"] = False
    return sync_state()


def start_scheduler():
    def loop():
        time.sleep(90)
        while True:
            cfg = config.load().get("stats_sync", {})
            every = max(15, int(cfg.get("every_min", 60))) * 60
            if cfg.get("enabled", True):
                last = (_sync["last"] or 0) / 1000
                if time.time() - last >= every:
                    try:
                        sync_now()
                    except Exception as e:  # noqa: BLE001 - keep the scheduler alive
                        _sync["errors"].append(repr(e))
                _sync["next"] = round(((_sync["last"] or 0) / 1000 + every) * 1000)
            time.sleep(60)
    threading.Thread(target=loop, name="stats-sync", daemon=True).start()
