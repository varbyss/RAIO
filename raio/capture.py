"""Stats captured by the RAIO Capture extension: pairing, storage, the Obsidian 'Studio stats' section, Sceneboard resync.
See docs/EXTENSION.md."""
import json
import os
import re
import secrets
import threading
import time

from . import bridges, config, db

STUDIO_HEADING = "## Studio stats"
NOTES_HEADING = "## My notes"
_pair = {"code": None, "expires": 0}

# Metrics shown in the vault table, in order: (key, column label, format)
TABLE = [("views", "Views", "n"), ("engaged_views", "Engaged", "n"), ("stayed_to_watch_pct", "Stayed %", "p"),
         ("avg_pct_viewed", "Avg viewed %", "p"), ("avg_view_duration_s", "Avg dur s", "s"), ("likes", "Likes", "n"),
         ("shares", "Shares", "n"), ("subs_gained", "Subs", "n"), ("watch_time_h", "Watch h", "n1"),
         ("impressions", "Impr.", "n"), ("ctr_pct", "CTR %", "p")]


# ---------------------------------------------------------------- pairing

def pair_start():
    _pair.update(code=f"{secrets.randbelow(1_000_000):06d}", expires=time.time() + 300)
    return {"code": _pair["code"], "expires_in": 300}


def pair_finish(code, origin):
    if not origin or not origin.startswith(("chrome-extension://", "moz-extension://")):
        raise PermissionError("pairing is only for the browser extension")
    if not _pair["code"] or time.time() > _pair["expires"] or str(code).strip() != _pair["code"]:
        raise PermissionError("wrong or expired code: open RAIO → Settings → Pair extension for a new one")
    key = secrets.token_urlsafe(24)
    cfg = config.load()
    paired = [e for e in cfg.get("paired_extensions", []) if e.get("origin") != origin]
    paired.append({"origin": origin, "key": key, "at": db.now()})
    config.save({"paired_extensions": paired})
    _pair.update(code=None, expires=0)
    db.log("user", "extension.paired", origin)
    return {"key": key}


def ext_key_ok(origin, key):
    """The key must match a paired extension; when the request carries an Origin it must be that extension's."""
    return bool(key) and any(e.get("key") == key and (not origin or e.get("origin") == origin)
                             for e in config.load().get("paired_extensions", []))


def unpair(origin=None):
    cfg = config.load()
    keep = [e for e in cfg.get("paired_extensions", []) if origin and e.get("origin") != origin]
    config.save({"paired_extensions": keep})
    db.log("user", "extension.unpaired", origin or "all")
    return {"paired": len(keep)}


# ---------------------------------------------------------------- capture

def capture(body, actor="extension"):
    platform = body.get("platform") or "youtube"
    page = body.get("page") or "unknown"
    metrics = body.get("metrics") or {}
    if not isinstance(metrics, dict):
        raise ValueError("metrics must be an object")
    vid = body.get("video_id")
    if vid and not re.fullmatch(r"[A-Za-z0-9_-]{11}", vid):
        raise ValueError("video_id is not a YouTube id")
    sid = db.run("""INSERT INTO stat_snapshots (platform, video_id, source, page, range_label, captured_at, metrics_json,
                    series_json, raw_json, url, title) VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
                 (platform, vid, body.get("source") or "studio", page, body.get("range_label") or "",
                  db.now(), json.dumps(metrics, ensure_ascii=False), json.dumps(body.get("series") or {}, ensure_ascii=False),
                  json.dumps(body.get("cards") or [], ensure_ascii=False)[:2_000_000], body.get("url") or "", body.get("title") or ""))
    db.log(actor, "stats.capture", vid or body.get("channel_id") or page, {"page": page, "metrics": len(metrics)})
    out = {"snapshot": sid, "video_id": vid, "obsidian": None, "sceneboard": None}
    if vid:
        try:
            out["obsidian"] = write_note(vid)
        except OSError as e:
            out["obsidian"] = f"failed: {e}"
        threading.Thread(target=_resync, args=(vid,), daemon=True).start()
        out["sceneboard"] = "resync started"
    return out


def _resync(vid):
    try:
        bridges.sb(f"/api/cards/{vid}/resync", "POST", {}, timeout=180)
        from .hub import sb_invalidate
        sb_invalidate()
    except bridges.BridgeError:
        pass


def snapshots(video_id=None, page=None, limit=200):
    sql, args = "SELECT * FROM stat_snapshots WHERE 1=1", []
    if video_id:
        sql += " AND video_id=?"
        args.append(video_id)
    if page:
        sql += " AND page=?"
        args.append(page)
    rows = db.q(sql + " ORDER BY id DESC LIMIT ?", (*args, int(limit)))
    for r in rows:
        r["metrics"] = db.loads(r.pop("metrics_json"), {})
        r["series"] = db.loads(r.pop("series_json"), {})
        r.pop("raw_json", None)
    return rows


def latest_by_video():
    """{video_id: merged latest metrics (newest capture of each page wins), + captured_at}"""
    out = {}
    for r in reversed(snapshots(limit=5000)):
        if not r["video_id"]:
            continue
        cur = out.setdefault(r["video_id"], {"captured_at": None, "series": {}})
        cur.update(r["metrics"])
        cur["series"].update(r["series"] or {})
        cur["captured_at"] = r["captured_at"]
    return out


def channel_latest():
    rows = [r for r in snapshots(limit=500) if not r["video_id"]]
    out = {}
    for r in reversed(rows):
        out.update(r["metrics"])
        out[f"_at_{r['page']}"] = r["captured_at"]
    return out


# ---------------------------------------------------------------- Obsidian

def _fmt(v, kind):
    if v is None:
        return "—"
    if kind == "p":
        return f"{v:.1f}"
    if kind == "s":
        return f"{v:.0f}"
    if kind == "n1":
        return f"{v:,.1f}"
    return f"{v:,.0f}"


def note_path(video_id):
    o = config.load()["obsidian"]
    d = os.path.join(o["vault"], o["videos_dir"])
    if not os.path.isdir(d):
        return None
    for f in os.listdir(d):
        if f.endswith(f"({video_id}).md"):
            return os.path.join(d, f)
    return None


def studio_block(video_id):
    rows = [r for r in reversed(snapshots(video_id=video_id, limit=500))]
    if not rows:
        return ""
    by_day = {}
    for r in rows:                       # one row per day: the day's captures merged, newest wins
        by_day.setdefault(r["captured_at"][:10], {}).update(r["metrics"])
    cols = [c for c in TABLE if any(c[0] in m for m in by_day.values())]
    lines = [STUDIO_HEADING, "",
             f"Captured from YouTube Studio by RAIO (last {rows[-1]['captured_at'][:16].replace('T', ' ')}). RAIO rewrites this section.", "",
             "| Date | " + " | ".join(c[1] for c in cols) + " |", "|---|" + "---|" * len(cols)]
    for day, m in sorted(by_day.items()):
        lines.append(f"| {day} | " + " | ".join(_fmt(m.get(k), f) for k, _, f in cols) + " |")
    latest = {}
    for r in rows:
        latest.update(r["metrics"])
    extra = []
    for key, label in (("traffic_sources", "Traffic"), ("search_terms", "Search terms"), ("geographies", "Countries")):
        if isinstance(latest.get(key), dict) and latest[key]:
            extra.append(f"- {label}: " + ", ".join(f"{k} {v}%" for k, v in list(latest[key].items())[:6]))
    ser = {}
    for r in rows:
        ser.update(r["series"] or {})
    if ser.get("retention"):
        pts = ser["retention"]
        marks = [pts[int(i * (len(pts) - 1) / 4)] for i in range(5)] if len(pts) >= 5 else pts
        extra.append("- Retention (audience % at second): " + ", ".join(f"{int(p[0]) // 60}:{int(p[0]) % 60:02d} → {p[1]:.0f}%" for p in marks))
    if extra:
        lines += [""] + extra
    return "\n".join(lines) + "\n"


def _create_note(video_id):
    """Make the video's note the way the vault's own Scripts/import_videos.py does (same file name and layout)."""
    import importlib.util
    o = config.load()["obsidian"]
    script = os.path.join(o["vault"], os.path.dirname(o["videos_dir"]), "Scripts", "import_videos.py")
    if not os.path.exists(script):
        return None
    spec = importlib.util.spec_from_file_location("raio_vault_import_videos", script)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)          # defines functions only; its main() runs under __main__
    card = bridges.sb(f"/api/cards/{video_id}").get("card")
    if not card:
        return None
    path = os.path.join(o["vault"], o["videos_dir"], mod.stem_for(card) + ".md")
    with open(path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(mod.video_note(card, ""))
    db.log("raio", "obsidian.note_created", video_id, {"path": path})
    return path


def write_note(video_id):
    path = note_path(video_id)
    if not path:
        try:
            path = _create_note(video_id)
        except (bridges.BridgeError, OSError, AttributeError) as e:
            return f"no note in the vault for this video and it could not be made ({e})"
    if not path:
        return "no note in the vault for this video (Sceneboard has no card for it)"
    block = studio_block(video_id)
    with open(path, encoding="utf-8") as fh:
        text = fh.read()
    start = text.find(f"\n{STUDIO_HEADING}\n")
    if start >= 0:
        end = text.find("\n## ", start + len(STUDIO_HEADING) + 2)
        text = text[:start + 1] + block + ("\n" + text[end + 1:] if end >= 0 else "")
    else:
        at = text.find(f"\n{NOTES_HEADING}\n")
        text = (text[:at + 1] + block + "\n" + text[at + 1:]) if at >= 0 else (text.rstrip() + "\n\n" + block)
    tmp = path + ".raio.tmp"
    with open(tmp, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(text)
    os.replace(tmp, path)
    return path
