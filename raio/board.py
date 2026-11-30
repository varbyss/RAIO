"""The video board (Ideas + My videos), built into RAIO. Ported from Sceneboard's server.py
(E:\\Sacred\\ai slop\\video ideas), keeping its data format, yt-dlp bridge, stat log, links, media and backups, so the
separate Sceneboard app is no longer needed.

Store: data/board.json  {ideas, videos, links, compare, settings, updatedAt}, imported once from Sceneboard's
data.json. Every save is atomic, keeps data/board.backup.json (previous save) and one copy a day in
data/board_backups/ (last 14). Thumbnails: data/thumbs/. Downloads: config board.downloads_dir (default: Sceneboard's
own downloads folder, so nothing big moves)."""
import copy
import glob
import json
import os
import random
import re
import shutil
import subprocess
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from urllib.parse import quote

from . import config

NO_WINDOW = 0x08000000                  # yt-dlp and its children never open a console window
FETCH_WORKERS, FETCH_ATTEMPTS, DEFAULT_TIMEOUT, CHANNEL_TIMEOUT = 3, 2, 45, 180
STAT_LOG_MAX = 200
SNAPSHOT_KEEP = 14
SHELVES = ("ideas", "videos")
OLD_DIR = r"E:\Sacred\ai slop\video ideas"

YT_URL_RE = re.compile(r"^https?://([a-z0-9-]+\.)?(youtube\.com|youtube-nocookie\.com|youtu\.be)/", re.I)
CHANNEL_URL_RE = re.compile(r"^(?:https?://)?(?:www\.|m\.)?youtube\.com/(@[^/?#]+|(?:channel|c|user)/[^/?#]+)", re.I)
VIDEO_ID_RE = re.compile(r"(?:youtube\.com/(?:watch\?.*v=|shorts/|embed/|live/)|youtu\.be/)([A-Za-z0-9_-]{6,})")
CHANNEL_TABS = ("videos", "shorts")

DEFAULT_SETTINGS = {
    "statuses": {
        "ideas": [{"id": "todo", "label": "To do", "color": "#64748b"}, {"id": "building", "label": "Building scene", "color": "#d97706"},
                  {"id": "done", "label": "Done", "color": "#16a34a"}],
        "videos": [{"id": "draft", "label": "Draft", "color": "#64748b"}, {"id": "published", "label": "Published", "color": "#16a34a"},
                   {"id": "boost", "label": "Boost / outlier", "color": "#2f6fed"}],
    },
    "customTags": [], "shortsThreshold": 75, "quality": "best", "timeoutSec": 45,
    # display settings carried over from Sceneboard's settings page
    "density": "comfortable", "shortsFit": "fill", "watchSize": 100, "zoomSize": 100, "hideLinked": True,
    "visibleFields": {"description": True, "categories": True, "tags": True, "thumbnail": True, "upload": True, "views": True, "channel": True},
    "singleVideoOnly": True, "autoExpandDesc": False,
    # my channel: its newest uploads go onto My videos by themselves (when autoImport is on)
    "myChannel": "", "autoImport": False, "importLatest": 5,
}
SETTING_KEYS = {"statuses", "customTags", "shortsThreshold", "quality", "timeoutSec", "density", "shortsFit", "watchSize",
                "zoomSize", "hideLinked", "visibleFields", "singleVideoOnly", "autoExpandDesc", "myChannel", "autoImport",
                "importLatest"}

fetch_pool = ThreadPoolExecutor(max_workers=FETCH_WORKERS, thread_name_prefix="ytdlp")
data_lock = threading.RLock()
media_locks = {}


class BoardError(Exception):
    def __init__(self, status, message, **extra):
        super().__init__(message)
        self.status, self.extra = status, extra


class FetchError(RuntimeError):
    def __init__(self, message, kind="other"):
        super().__init__(message)
        self.kind = kind


# ---------------------------------------------------------------- paths

def _cfg():
    b = config.load().get("board") or {}
    return {"downloads": b.get("downloads_dir") or os.path.join(OLD_DIR, "downloads")}


def store_path():
    return os.path.join(config.data_dir(), "board.json")


def backup_path():
    return os.path.join(config.data_dir(), "board.backup.json")


def thumb_dir():
    return config.data_dir("thumbs")


def downloads_dir():
    d = _cfg()["downloads"]
    os.makedirs(d, exist_ok=True)
    return d


# ---------------------------------------------------------------- tools

def _which(name):
    hit = shutil.which(name)
    if hit:
        return hit
    for d in (os.path.join(os.path.dirname(os.sys.executable), "Scripts"), config.load().get("ffmpeg_dir") or ""):
        p = os.path.join(d, name + ".exe")
        if os.path.exists(p):
            return p
    return None


def ytdlp():
    return _which("yt-dlp")


def js_runtime_args():
    """yt-dlp only auto-detects deno; point it at node when that is what's installed."""
    if _which("deno") or not _which("node"):
        return []
    return ["--js-runtimes", "node:" + _which("node")]


def run_cmd(cmd, timeout):
    env = dict(os.environ)
    ff = config.load().get("ffmpeg_dir")
    if ff and os.path.isdir(ff):
        env["PATH"] = ff + os.pathsep + env.get("PATH", "")
    return subprocess.run(cmd, capture_output=True, encoding="utf-8", errors="replace", timeout=timeout,
                          creationflags=NO_WINDOW, env=env)


_version = {"at": 0, "value": None}


def health():
    if not _version["value"] or time.time() - _version["at"] > 300:
        v = None
        if ytdlp():
            try:
                p = run_cmd([ytdlp(), "--version"], 15)
                v = p.stdout.strip() if p.returncode == 0 else None
            except (OSError, subprocess.TimeoutExpired):
                v = None
        _version.update(at=time.time(), value=v)
    return {"ytdlp": _version["value"], "ytdlpPath": ytdlp(), "jsRuntime": "deno" if _which("deno") else ("node" if _which("node") else None),
            "ffmpeg": bool(_which("ffmpeg")), "store": store_path(), "downloads": _cfg()["downloads"]}


# ---------------------------------------------------------------- yt-dlp

ERROR_KINDS = (
    ("rate", ("429", "too many requests", "rate-limit", "rate limit", "not a bot")),
    ("blocked", ("sign in to confirm", "confirm your age", "age-restricted", "members-only", "join this channel")),
    ("gone", ("private video", "unavailable", "not available", "has been removed", "been terminated", "no longer available",
              "does not exist", "account associated")),
    ("network", ("timed out", "timeout", "temporary failure", "getaddrinfo", "connection", "unable to download", "ssl",
                 "http error 5", "network")),
)
RETRYABLE = ("rate", "blocked", "network", "other")
ERROR_HINTS = {"blocked": " (This video needs a sign-in, so yt-dlp can't read it.)",
               "rate": " (YouTube is limiting this connection. Wait a few minutes, then retry the partial cards.)",
               "other": " (If this keeps happening, update yt-dlp: py -m pip install -U yt-dlp)"}


def classify_error(text):
    low = text.lower()
    for kind, needles in ERROR_KINDS:
        if any(n in low for n in needles):
            return kind
    return "other"


def _clean_err(msg):
    return re.sub(r"^ERROR:\s*(\[[^\]]+\]\s*[^:]*:\s*)?", "", msg)


def run_ytdlp_json(url, timeout=DEFAULT_TIMEOUT):
    cmd = [ytdlp() or "yt-dlp", "--dump-single-json", "--no-playlist", "--skip-download", "--no-warnings",
           "--encoding", "utf-8", "--socket-timeout", "15"] + js_runtime_args() + ["--", url]
    try:
        proc = run_cmd(cmd, timeout)
    except FileNotFoundError:
        raise FetchError("yt-dlp executable not found. Install: py -m pip install -U yt-dlp")
    except subprocess.TimeoutExpired:
        raise FetchError("yt-dlp timed out after %ds" % timeout, "network")
    if proc.returncode != 0:
        lines = [l.strip() for l in (proc.stderr or proc.stdout or "").splitlines() if l.strip()]
        errors = [l for l in lines if l.startswith("ERROR")] or lines
        msg = _clean_err(errors[-1] if errors else "yt-dlp failed")
        raise FetchError(msg, classify_error(msg))
    try:
        info = json.loads(proc.stdout)
    except ValueError:
        raise FetchError("yt-dlp returned non-JSON output")
    if not isinstance(info, dict):
        raise FetchError("yt-dlp returned unexpected output")
    return info


def channel_base(url):
    m = CHANNEL_URL_RE.match(str(url or "").strip())
    return "https://www.youtube.com/" + m.group(1) if m else None


def _list_tab(base, tab, limit=None):
    cmd = [ytdlp() or "yt-dlp", "--flat-playlist", "--dump-single-json", "--no-warnings", "--encoding", "utf-8",
           "--socket-timeout", "15"] + (["--playlist-end", str(int(limit))] if limit else []) + js_runtime_args() + ["--", base + "/" + tab]
    try:
        proc = run_cmd(cmd, CHANNEL_TIMEOUT)
    except FileNotFoundError:
        return None, "yt-dlp executable not found"
    except subprocess.TimeoutExpired:
        return None, "timed out listing the %s tab" % tab
    if proc.returncode != 0:
        lines = [l.strip() for l in (proc.stderr or "").splitlines() if l.strip()]
        return None, _clean_err(lines[-1] if lines else "yt-dlp failed")
    try:
        info = json.loads(proc.stdout)
    except ValueError:
        return None, "yt-dlp returned non-JSON output"
    return (info, None) if isinstance(info, dict) else (None, "yt-dlp returned unexpected output")


def list_channel(url, limit=None):
    """Every video on a channel (or the newest `limit` per tab), Shorts from their own tab (so they keep /shorts/
    links). Adds nothing."""
    base = channel_base(url)
    if not base:
        raise BoardError(400, "not a YouTube channel link")
    results = list(fetch_pool.map(lambda tab: _list_tab(base, tab, limit), CHANNEL_TABS))
    videos, seen, channel, channel_id, errors = [], set(), None, None, []
    for tab, (info, error) in zip(CHANNEL_TABS, results):
        if error:
            if "does not have" not in error.lower():
                errors.append(error)
            continue
        channel = channel or info.get("channel") or info.get("uploader")
        channel_id = channel_id or info.get("channel_id") or info.get("id")
        for entry in info.get("entries") or []:
            vid = entry.get("id") if isinstance(entry, dict) else None
            if not vid or vid in seen or entry.get("live_status") == "is_upcoming":
                continue
            seen.add(vid)
            shorts = tab == "shorts"
            videos.append({"id": vid, "url": ("https://www.youtube.com/shorts/%s" if shorts else "https://www.youtube.com/watch?v=%s") % vid,
                           "title": entry.get("title"), "isShorts": shorts})
    if errors and not videos:
        raise BoardError(502, errors[0], kind=classify_error(errors[0]))
    return {"ok": True, "channel": channel, "channelId": channel_id, "count": len(videos), "videos": videos, "warnings": errors}


def is_youtube_ref(url):
    return bool(YT_URL_RE.match(url) or re.match(r"^[A-Za-z0-9_-]{11}$", url))


def fetch_one(url, timeout=DEFAULT_TIMEOUT):
    """Never raises: a bad link stays that link's problem."""
    if not is_youtube_ref(url):
        return {"ok": False, "url": url, "error": "not a YouTube link", "kind": "gone"}
    last = None
    for attempt in range(FETCH_ATTEMPTS):
        if attempt:
            time.sleep((8 if last.kind == "rate" else 2) * attempt + random.random() * 2)
        try:
            return {"ok": True, "url": url, "data": normalise(run_ytdlp_json(url, timeout), url)}
        except FetchError as exc:
            last = exc
            if exc.kind not in RETRYABLE:
                break
        except Exception as exc:  # noqa: BLE001 - one video must never sink the batch
            last = FetchError("unexpected error: %s" % exc)
    return {"ok": False, "url": url, "error": str(last) + ERROR_HINTS.get(last.kind, ""), "kind": last.kind}


def to_iso_date(upload_date, timestamp=None):
    if upload_date and re.match(r"^\d{8}$", str(upload_date)):
        s = str(upload_date)
        return "%s-%s-%sT12:00:00+00:00" % (s[:4], s[4:6], s[6:8])
    if timestamp:
        try:
            return datetime.fromtimestamp(float(timestamp), tz=timezone.utc).isoformat()
        except (ValueError, OSError, OverflowError):
            pass
    return None


def normalise(info, url):
    vid = info.get("id")
    webpage = info.get("webpage_url") or url
    thumbs = info.get("thumbnails") or []
    thumb = info.get("thumbnail")
    if not thumb and thumbs:
        best = sorted([t for t in thumbs if t.get("url")], key=lambda t: t.get("width") or 0)
        thumb = best[-1]["url"] if best else None
    if not thumb and vid:
        thumb = "https://i.ytimg.com/vi/%s/hqdefault.jpg" % vid
    requested = url or ""
    return {"id": vid, "videoId": vid, "url": webpage, "requestedUrl": requested, "title": info.get("title") or "(untitled)",
            "description": info.get("description") or "", "categories": info.get("categories") or [], "tags": info.get("tags") or [],
            "thumbnail": thumb or "", "uploadIso": to_iso_date(info.get("upload_date"), info.get("timestamp")),
            "views": info.get("view_count"), "likes": info.get("like_count"), "comments": info.get("comment_count"),
            "channel": info.get("channel") or info.get("uploader") or "—", "channelId": info.get("channel_id") or info.get("uploader_id"),
            "duration": info.get("duration"), "isShorts": ("/shorts/" in (webpage or "") or "/shorts/" in requested)}


def fetch_timeout():
    try:
        return max(10, min(180, int((load().get("settings") or {}).get("timeoutSec") or DEFAULT_TIMEOUT)))
    except (TypeError, ValueError):
        return DEFAULT_TIMEOUT


def fetch_or_raise(url):
    item = fetch_pool.submit(fetch_one, url, fetch_timeout()).result()
    if not item["ok"]:
        raise BoardError(502, item["error"], kind=item.get("kind"))
    return item["data"]


# ---------------------------------------------------------------- store

def _read(path):
    with open(path, encoding="utf-8") as fh:
        data = json.load(fh)
    if not isinstance(data, dict):
        raise ValueError("top-level JSON is not an object")
    return data


def init():
    """Create the store: import Sceneboard's data.json + thumbnails the first time."""
    with data_lock:
        if os.path.exists(store_path()):
            return {"imported": False}
        return import_from_sceneboard()


def import_from_sceneboard(src_dir=OLD_DIR):
    """Copy Sceneboard's board into RAIO (the current board, if any, is kept as a backup first)."""
    with data_lock:
        src = os.path.join(src_dir, "data.json")
        if os.path.exists(store_path()):
            shutil.copyfile(store_path(), os.path.join(config.data_dir("board_backups"), "before-import-%d.json" % int(time.time())))
        if os.path.exists(src):
            data = _read(src)
        else:
            data = {}
        for k in ("ideas", "videos", "links", "compare"):
            data.setdefault(k, [])
        data["settings"] = {**copy.deepcopy(DEFAULT_SETTINGS), **(data.get("settings") or {})}
        _write(data)
        copied = 0
        old_thumbs = os.path.join(src_dir, "media", "thumbs")
        if os.path.isdir(old_thumbs):
            for f in os.listdir(old_thumbs):
                d = os.path.join(thumb_dir(), f)
                if not os.path.exists(d):
                    shutil.copy2(os.path.join(old_thumbs, f), d)
                    copied += 1
        return {"imported": True, "from": src, "ideas": len(data["ideas"]), "videos": len(data["videos"]),
                "links": len(data["links"]), "thumbs": copied}


def load():
    with data_lock:
        try:
            data = _read(store_path())
        except FileNotFoundError:
            init()
            data = _read(store_path())
        except (ValueError, OSError, UnicodeDecodeError):
            bad = store_path().replace(".json", ".corrupt-%d.json" % int(time.time()))
            try:
                os.replace(store_path(), bad)
            except OSError:
                pass
            data = _read(backup_path())
            shutil.copyfile(backup_path(), store_path())
        for k in ("ideas", "videos", "links", "compare"):
            data.setdefault(k, [])
        data.setdefault("settings", copy.deepcopy(DEFAULT_SETTINGS))
        return data


def _write(data):
    with data_lock:
        data["updatedAt"] = int(time.time() * 1000)
        if os.path.exists(store_path()):
            try:
                shutil.copyfile(store_path(), backup_path())
                snap_dir = config.data_dir("board_backups")
                today = os.path.join(snap_dir, "board-%s.json" % datetime.now().strftime("%Y-%m-%d"))
                if not os.path.exists(today):
                    shutil.copyfile(store_path(), today)
                    for old in sorted(glob.glob(os.path.join(snap_dir, "board-????-??-??.json")))[:-SNAPSHOT_KEEP]:
                        os.remove(old)
            except OSError:
                pass
        tmp = store_path() + ".tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(data, fh, ensure_ascii=False)
            fh.flush()
            os.fsync(fh.fileno())
        for attempt in range(6):
            try:
                os.replace(tmp, store_path())
                break
            except PermissionError:
                if attempt == 5:
                    raise
                time.sleep(0.1 * (attempt + 1))
    _changed()


_listeners = []


def on_change(fn):
    _listeners.append(fn)


def _changed():
    for fn in _listeners:
        try:
            fn()
        except Exception:  # noqa: BLE001
            pass


def transact(fn):
    """fn(data) -> (changed: bool, result). Saves when changed."""
    with data_lock:
        data = load()
        changed, result = fn(data)
        if changed:
            _write(data)
        return result


def now_iso():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def extract_id(value):
    value = str(value or "").strip()
    m = VIDEO_ID_RE.search(value)
    if m:
        return m.group(1)
    return value if re.match(r"^[A-Za-z0-9_-]{11}$", value) else None


def find_card(data, card_id):
    wanted = str(card_id or "").strip()
    alt = extract_id(wanted)
    for shelf in SHELVES:
        for card in data[shelf]:
            if card.get("id") in (wanted, alt) or (alt and card.get("videoId") == alt):
                return shelf, card
    raise BoardError(404, "no card with id %r" % wanted)


def status_defs(data, shelf):
    defs = ((data.get("settings") or {}).get("statuses") or {}).get(shelf)
    return defs if isinstance(defs, list) else []


def stat_entry(card, src=None):
    e = {"at": now_iso(), "views": card.get("views") or 0, "likes": card.get("likes") or 0}
    if src:
        e["src"] = src
    return e


def new_card(d, status):
    card = {"id": d.get("id") or d.get("videoId"), "url": d.get("url") or "", "videoId": d.get("videoId") or d.get("id"),
            "title": d.get("title") or "(untitled)", "description": d.get("description") or "",
            "categories": d.get("categories") or [], "tags": d.get("tags") or [], "thumbnail": d.get("thumbnail") or "",
            "uploadIso": d.get("uploadIso"), "views": d.get("views") or 0, "likes": d.get("likes") or 0,
            "comments": d.get("comments"), "channel": d.get("channel") or "—", "channelId": d.get("channelId"),
            "duration": d.get("duration"), "isShorts": bool(d.get("isShorts")), "status": status, "note": "",
            "localFile": None, "partial": False, "addedAt": now_iso()}
    card["statLog"] = [stat_entry(card, "added")]
    return card


def partial_card(url, error, kind, status):
    vid = extract_id(url)
    return {"id": vid, "url": url, "videoId": vid, "title": vid, "description": "", "categories": [], "tags": [],
            "thumbnail": "https://i.ytimg.com/vi/%s/hqdefault.jpg" % vid, "uploadIso": None, "views": 0, "likes": 0,
            "comments": None, "channel": "—", "channelId": None, "duration": None, "isShorts": "/shorts/" in url,
            "status": status, "note": "", "localFile": None, "partial": True, "fetchError": error, "fetchErrorKind": kind,
            "addedAt": now_iso(), "statLog": []}


def fetched_patch(card, d):
    """Fresh metadata that leaves the user's own fields alone."""
    was_partial = bool(card.get("partial"))
    log = list(card.get("statLog") or [])
    if not was_partial and not log:
        log = [{"at": card.get("addedAt") or now_iso(), "views": card.get("views") or 0, "likes": card.get("likes") or 0, "src": "added"}]
    patch = {"title": d.get("title") or card.get("title"),
             "description": card.get("description") if d.get("description") is None else d["description"],
             "categories": d.get("categories") or card.get("categories") or [], "tags": d.get("tags") or card.get("tags") or [],
             "thumbnail": d.get("thumbnail") or card.get("thumbnail"), "url": d.get("url") or card.get("url"),
             "uploadIso": d.get("uploadIso") or card.get("uploadIso"), "isShorts": bool(card.get("isShorts") or d.get("isShorts")),
             "partial": False, "fetchError": None, "syncError": None, "lastSync": now_iso()}
    for key in ("views", "likes", "comments", "duration"):
        if d.get(key) is not None:
            patch[key] = d[key]
    if d.get("channel") and d["channel"] != "—":
        patch["channel"] = d["channel"]
        patch["channelId"] = d.get("channelId") or card.get("channelId")
    log.append(stat_entry({**card, **patch}, "added" if was_partial else None))
    patch["statLog"] = log[-STAT_LOG_MAX:]
    return patch


# ---------------------------------------------------------------- media

def thumb_path(card_id):
    hits = glob.glob(os.path.join(glob.escape(thumb_dir()), glob.escape(card_id) + ".*"))
    return hits[0] if hits else None


def video_path(card):
    name = card.get("localFile")
    d = downloads_dir()
    if name and os.path.isfile(os.path.join(d, name)):
        return os.path.join(d, name)
    hits = [h for h in glob.glob(os.path.join(glob.escape(d), "*-" + glob.escape(card.get("id") or "?") + ".*"))
            if not h.endswith((".part", ".ytdl", ".temp"))]
    return hits[0] if hits else None


def download_thumb(card):
    card_id = card["id"]
    if not re.match(r"^[A-Za-z0-9_-]+$", card_id or ""):
        raise BoardError(400, "card id can't be used as a file name")
    existing = thumb_path(card_id)
    if existing:
        return existing
    urls = [u for u in (card.get("thumbnail"),) if u]
    if card.get("videoId"):
        urls.append("https://i.ytimg.com/vi/%s/hqdefault.jpg" % card["videoId"])
    last = "no thumbnail URL"
    for url in urls:
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=20) as resp:
                kind = (resp.headers.get_content_type() or "").lower()
                body = resp.read()
        except (urllib.error.URLError, OSError, ValueError) as exc:
            last = str(exc)
            continue
        path = os.path.join(thumb_dir(), card_id + {"image/webp": ".webp", "image/png": ".png"}.get(kind, ".jpg"))
        with open(path, "wb") as fh:
            fh.write(body)
        return path
    raise BoardError(502, "thumbnail fetch failed: %s" % last)


def download_file(url, quality):
    if not url or not is_youtube_ref(url):
        raise BoardError(400, "not a YouTube link")
    if not ytdlp():
        raise BoardError(500, "yt-dlp not installed (py -m pip install -U yt-dlp)")
    d = downloads_dir()
    if quality == "audio":
        fmt, extra = "bestaudio/best", ["--extract-audio", "--audio-format", "mp3"]
    elif quality == "720p":
        fmt, extra = "bv*[height<=720]+ba/b[height<=720]/b", ["--merge-output-format", "mp4"]
    else:
        fmt, extra = "bv*+ba/b", ["--merge-output-format", "mp4"]
    base = [ytdlp(), "--no-playlist", "--encoding", "utf-8", "--print", "after_move:filepath",
            "-o", os.path.join(d, "%(title).80s-%(id)s.%(ext)s")] + js_runtime_args()
    try:
        proc = run_cmd(base + ["-f", fmt] + extra + ["--", url], 900)
        if proc.returncode != 0 and quality != "audio" and "ffmpeg" in (proc.stderr or proc.stdout or "").lower():
            proc = run_cmd(base + ["-f", "b[ext=mp4]/b", "--", url], 900)
    except subprocess.TimeoutExpired:
        raise BoardError(504, "download timed out")
    if proc.returncode != 0:
        err = (proc.stderr or proc.stdout or "").strip().splitlines()
        raise BoardError(500, "; ".join(err[-3:]) if err else "download failed")
    lines = [l.strip() for l in (proc.stdout or "").splitlines() if l.strip()]
    if lines and os.path.isfile(lines[-1]):
        return os.path.basename(lines[-1])
    files = sorted((f for f in os.listdir(d) if os.path.isfile(os.path.join(d, f))),
                   key=lambda f: os.path.getmtime(os.path.join(d, f)), reverse=True)
    return files[0] if files else "saved"


# ---------------------------------------------------------------- views

def days_since(iso):
    try:
        then = datetime.fromisoformat(str(iso).replace("Z", "+00:00"))
        return max(0, (datetime.now(timezone.utc) - then).days)
    except (TypeError, ValueError):
        return None


def card_links(data, shelf, card):
    key, other_key, other_shelf = (("ideaId", "videoId", "videos") if shelf == "ideas" else ("videoId", "ideaId", "ideas"))
    out = []
    for link in data["links"]:
        if link.get(key) != card.get("id"):
            continue
        other = next((c for c in data[other_shelf] if c.get("id") == link.get(other_key)), None)
        out.append({"shelf": other_shelf, "id": link.get(other_key), "title": other.get("title") if other else None,
                    "note": link.get("note") or "", "at": link.get("at")})
    return out


def media_view(card, prefix="/api/cards"):
    cid = quote(str(card.get("id")), safe="")
    thumb, video = thumb_path(str(card.get("id"))), video_path(card)
    return {"thumbnailPath": thumb, "thumbnailUrl": "%s/%s/thumbnail" % (prefix, cid), "videoPath": video,
            "videoUrl": "%s/%s/video" % (prefix, cid) if video else None}


def card_view(data, shelf, card, full=True):
    out = dict(card)
    if not full:
        out.pop("description", None)
        out.pop("statLog", None)
    views = card.get("views") or 0
    age = days_since(card.get("uploadIso"))
    log = card.get("statLog") or []
    out.update({"shelf": shelf, "ageDays": age,
                "viewsPerDay": round(views / max(1, age)) if age is not None and views else None,
                "likeRate": round((card.get("likes") or 0) / views, 4) if views else None,
                "viewsSinceLastResync": log[-1]["views"] - log[-2]["views"] if len(log) > 1 else None,
                "links": card_links(data, shelf, card), "media": media_view(card)})
    return out


def list_cards(shelf=None, q="", status="", unlinked=False, sort="", limit=None, full=False):
    data = load()
    if shelf and shelf not in SHELVES:
        raise BoardError(400, "shelf must be ideas or videos")
    rows = [(name, c) for name in ([shelf] if shelf else SHELVES) for c in data[name]]
    if q:
        q = q.lower()
        rows = [r for r in rows if q in " ".join([r[1].get("title") or "", r[1].get("channel") or ""] + (r[1].get("tags") or [])).lower()]
    if status:
        rows = [r for r in rows if r[1].get("status") == status]
    if unlinked:
        rows = [r for r in rows if not card_links(data, r[0], r[1])]
    if sort in ("views", "added", "upload"):
        field = {"views": "views", "added": "addedAt", "upload": "uploadIso"}[sort]
        rows.sort(key=lambda r: r[1].get(field) or (0 if sort == "views" else ""), reverse=True)
    total = len(rows)
    if limit:
        rows = rows[:int(limit)]
    return {"ok": True, "total": total, "cards": [card_view(data, s, c, full) for s, c in rows]}


def get_card(card_id):
    data = load()
    shelf, card = find_card(data, card_id)
    return {"ok": True, "card": card_view(data, shelf, card)}


# ---------------------------------------------------------------- changes

def _apply_link(data, idea_id, video_id, note, replace):
    idea_shelf, idea = find_card(data, idea_id)
    video_shelf, video = find_card(data, video_id)
    if idea_shelf != "ideas":
        raise BoardError(400, "ideaId %r is on the %s shelf" % (idea_id, idea_shelf))
    if video_shelf != "videos":
        raise BoardError(400, "videoId %r is on the %s shelf" % (video_id, video_shelf))
    pair = (idea["id"], video["id"])
    if any((l.get("ideaId"), l.get("videoId")) == pair for l in data["links"]):
        return False
    taken = [l for l in data["links"] if l.get("ideaId") == idea["id"] or l.get("videoId") == video["id"]]
    if taken and not replace:
        raise BoardError(409, "already linked; send replace=true to swap the link",
                         conflicts=[{"ideaId": l.get("ideaId"), "videoId": l.get("videoId")} for l in taken])
    data["links"] = [l for l in data["links"] if l not in taken]
    data["links"].insert(0, {"ideaId": idea["id"], "videoId": video["id"], "note": note or "", "at": now_iso()})
    defs = status_defs(data, "ideas")
    if defs and idea.get("status") == defs[0].get("id"):      # same step the LINK button did in Sceneboard
        idea["status"] = defs[-1].get("id")
    return True


def add_card(shelf, url, note="", status=None, idea_id=None, replace=False, keep_partial=False):
    """Add a link to a shelf. On videos, note goes on the link; on ideas it is the scene plan.
    keep_partial: a failed fetch still adds a partial card (the paste box), instead of raising (the agent API)."""
    url = str(url or "").strip()
    video_id = extract_id(url)
    if not video_id:
        raise BoardError(400, "url must be a YouTube link")
    other = "videos" if shelf == "ideas" else "ideas"
    data = load()
    existing = next((c for c in data[shelf] if c.get("videoId") == video_id), None)
    if any(c.get("videoId") == video_id for c in data[other]):
        raise BoardError(409, "this video is on the %s shelf" % other)
    if status and status not in [s.get("id") for s in status_defs(data, shelf)]:
        raise BoardError(400, "unknown status %r" % status)
    if idea_id:
        s, idea = find_card(data, idea_id)
        if s != "ideas":
            raise BoardError(400, "ideaId %r is on the %s shelf" % (idea_id, s))
        if not replace and any(l.get("ideaId") == idea["id"] and l.get("videoId") != video_id for l in data["links"]):
            raise BoardError(409, "that idea is already linked; send replace=true to swap the link")
    fetched, failure = None, None
    if not existing or existing.get("partial"):
        item = fetch_pool.submit(fetch_one, url, fetch_timeout()).result()
        if item["ok"]:
            fetched = item["data"]
        elif keep_partial:
            failure = item
        else:
            raise BoardError(502, item["error"], kind=item.get("kind"))

    def change(store):
        card = next((c for c in store[shelf] if c.get("videoId") == video_id), None)
        created = card is None
        defs = status_defs(store, shelf)
        if created:
            card = new_card(fetched, status or (defs[0].get("id") if defs else "draft")) if fetched else \
                partial_card(url, failure["error"], failure.get("kind"), status or (defs[0].get("id") if defs else "draft"))
            if shelf == "ideas":
                card["note"] = note
            store[shelf].insert(0, card)
        elif fetched:
            card.update(fetched_patch(card, fetched))
        elif failure:
            card.update({"fetchError": failure["error"], "fetchErrorKind": failure.get("kind")})
        if status and not created:
            card["status"] = status
        linked = _apply_link(store, idea_id, card["id"], note, replace) if idea_id else False
        return True, (card["id"], created, linked)

    card_id, created, linked = transact(change)
    data = load()
    s, card = find_card(data, card_id)
    return {"ok": True, "created": created, "linked": linked, "partial": bool(card.get("partial")), "card": card_view(data, s, card)}


def resync(card_id):
    data = load()
    shelf, card = find_card(data, card_id)
    try:
        fetched = fetch_or_raise(card.get("url") or card.get("videoId"))
    except BoardError as e:
        transact(lambda store: (True, find_card(store, card_id)[1].update({"syncError": str(e), "lastSyncTry": now_iso()})))
        raise

    def change(store):
        current = find_card(store, card_id)[1]
        current.update(fetched_patch(current, fetched))
        return True, None
    transact(change)
    old = thumb_path(card["id"])
    if old:                                    # creators swap thumbnails; the next request fetches the new one
        try:
            os.remove(old)
        except OSError:
            pass
    return get_card(card_id)


def media(card_id, thumbnail=True, video=True, quality=None):
    data = load()
    shelf, card = find_card(data, card_id)
    if thumbnail:
        download_thumb(card)
    if video:
        lock = media_locks.setdefault(card["id"], threading.Lock())
        with lock:
            path = video_path(card)
            name = os.path.basename(path) if path else download_file(card.get("url"), quality or (data.get("settings") or {}).get("quality") or "best")
        transact(lambda store: (True, find_card(store, card_id)[1].update({"localFile": name})))
        card = dict(card, localFile=name)
    return {"ok": True, "id": card["id"], "media": media_view(card)}


EDITABLE = {"status", "note", "hidden", "customTags", "title"}


def edit_card(card_id, changes):
    bad = set(changes) - EDITABLE
    if bad:
        raise BoardError(400, "can't change %s" % ", ".join(sorted(bad)))

    def change(store):
        shelf, card = find_card(store, card_id)
        if "status" in changes and changes["status"] not in [s.get("id") for s in status_defs(store, shelf)]:
            raise BoardError(400, "unknown status %r" % changes["status"])
        card.update(changes)
        return True, card_view(store, shelf, card)
    return transact(change)


def delete_card(card_id):
    def change(store):
        shelf, card = find_card(store, card_id)
        store[shelf] = [c for c in store[shelf] if c is not card]
        store["links"] = [l for l in store["links"] if card["id"] not in (l.get("ideaId"), l.get("videoId"))]
        store["compare"] = [c for c in store.get("compare", []) if c != card["id"]]
        return True, {"deleted": card["id"], "shelf": shelf}
    return transact(change)


def link(idea_id, video_id, note="", replace=False):
    if not idea_id or not video_id:
        raise BoardError(400, "ideaId and videoId are required")
    return {"ok": True, "linked": transact(lambda store: (True, _apply_link(store, idea_id, video_id, note, replace)))}


def unlink(idea_id, video_id):
    def change(store):
        hit = [l for l in store["links"] if l.get("ideaId") == idea_id and l.get("videoId") == video_id]
        if not hit:
            raise BoardError(404, "no such link")
        store["links"] = [l for l in store["links"] if l not in hit]
        return True, None
    transact(change)
    return {"ok": True}


def set_settings(changes):
    """statuses ({shelf: [{id,label,color}]}), customTags, shortsThreshold, quality, timeoutSec."""
    bad = set(changes) - SETTING_KEYS
    if bad:
        raise BoardError(400, "unknown board setting(s): %s" % ", ".join(sorted(bad)))
    if changes.get("myChannel"):
        base = channel_base(changes["myChannel"])
        if not base:
            raise BoardError(400, "that is not a YouTube channel link (like https://www.youtube.com/@name or .../channel/UC...)")
        changes["myChannel"] = base
    if "importLatest" in changes:
        changes["importLatest"] = max(1, min(50, int(changes["importLatest"] or 5)))
    if "statuses" in changes:
        for shelf, defs in changes["statuses"].items():
            if shelf not in SHELVES or not isinstance(defs, list) or not defs:
                raise BoardError(400, "statuses need at least one status per shelf")
            ids = [d.get("id") for d in defs]
            if len(set(ids)) != len(ids) or not all(ids):
                raise BoardError(400, "status ids must be unique and not empty")

    def change(store):
        st = store.setdefault("settings", {})
        if "statuses" in changes:
            for shelf, defs in changes["statuses"].items():
                old_ids = {d.get("id") for d in status_defs(store, shelf)}
                st.setdefault("statuses", {})[shelf] = defs
                fallback = defs[0]["id"]
                for c in store[shelf]:                    # cards on a removed status move to the first one
                    if c.get("status") not in {d["id"] for d in defs}:
                        c["status"] = fallback
                _ = old_ids
        for k in SETTING_KEYS - {"statuses"}:
            if k in changes:
                st[k] = changes[k]
        for k, v in DEFAULT_SETTINGS.items():         # older boards gain the new keys with their defaults
            st.setdefault(k, copy.deepcopy(v))
        return True, st
    return transact(change)


def export_stats_txt(shelf=None):
    """Plain-text stats export (Sceneboard's 'Export stats'): totals, then one block per video with its stat log."""
    data = load()
    lines = ["RAIO board stats export", "Generated: " + datetime.now().strftime("%Y-%m-%d %H:%M"), ""]
    for s in ([shelf] if shelf else SHELVES):
        cards = [card_view(data, s, c) for c in data[s] if not c.get("hidden")]
        total = sum(c.get("views") or 0 for c in cards)
        lines += ["=" * 60, f"{'IDEAS' if s == 'ideas' else 'MY VIDEOS'}: {len(cards)} videos, {total:,} views", "=" * 60, ""]
        for c in sorted(cards, key=lambda c: c.get("views") or 0, reverse=True):
            lr = c.get("likeRate")
            lines += [c.get("title") or c["id"], f"  {c.get('url')}",
                      f"  views {c.get('views') or 0:,} · likes {c.get('likes') or 0:,} · comments {c.get('comments') if c.get('comments') is not None else '—'}"
                      f" · {c.get('viewsPerDay') or 0:,}/day · like rate {lr * 100:.2f}%" if lr is not None else
                      f"  views {c.get('views') or 0:,} · likes {c.get('likes') or 0:,}",
                      f"  uploaded {(c.get('uploadIso') or '')[:10] or '—'} · status {c.get('status')}"]
            for e in (c.get("statLog") or [])[-12:]:
                lines.append(f"    {str(e.get('at'))[:16].replace('T', ' ')}  {e.get('views') or 0:>12,} views  {e.get('likes') or 0:>9,} likes")
            lines.append("")
    return "\r\n".join(lines) + "\r\n"


def import_json(payload):
    """Replace the board with a full backup (the current board is saved first)."""
    if not isinstance(payload, dict) or not all(isinstance(payload.get(k), list) for k in ("ideas", "videos", "links")):
        raise BoardError(400, "not a board backup (needs ideas, videos and links lists)")
    with data_lock:
        if os.path.exists(store_path()):
            shutil.copyfile(store_path(), os.path.join(config.data_dir("board_backups"), "before-import-%d.json" % int(time.time())))
        data = {k: payload.get(k, []) for k in ("ideas", "videos", "links", "compare")}
        data["settings"] = {**copy.deepcopy(DEFAULT_SETTINGS), **(payload.get("settings") or {})}
        _write(data)
    return {"ideas": len(data["ideas"]), "videos": len(data["videos"]), "links": len(data["links"])}


def expand_links(urls):
    """With the 'fetch only the video' setting off, a link that carries a playlist (list=) adds every video in it."""
    single = (load().get("settings") or {}).get("singleVideoOnly", True)
    out = []
    for u in urls:
        if single or "list=" not in u:
            out.append(u)
            continue
        m = re.search(r"[?&]list=([A-Za-z0-9_-]+)", u)
        try:
            proc = run_cmd([ytdlp() or "yt-dlp", "--flat-playlist", "--dump-single-json", "--no-warnings", "--encoding", "utf-8",
                            "--", "https://www.youtube.com/playlist?list=" + m.group(1)], CHANNEL_TIMEOUT)
            entries = (json.loads(proc.stdout).get("entries") or []) if proc.returncode == 0 else []
            ids = [e.get("id") for e in entries if isinstance(e, dict) and e.get("id")]
            out += ["https://www.youtube.com/watch?v=" + i for i in ids] or [u]
        except (OSError, subprocess.TimeoutExpired, ValueError, AttributeError):
            out.append(u)
    seen, uniq = set(), []
    for u in out:
        k = extract_id(u) or u
        if k not in seen:
            seen.add(k)
            uniq.append(u)
    return uniq


_import = {"running": False, "last": None, "result": None}


def import_my_channel(limit=None, url=None):
    """Look at the newest uploads of my channel (each tab: Shorts and videos) and add the ones not on My videos yet.
    Repeats are skipped: a video already on My videos is left as it is; one sitting on Ideas is reported, not moved."""
    st = load().get("settings") or {}
    url = url or st.get("myChannel")
    if not url:
        raise BoardError(400, "save your channel link first (Settings → Video board → Your channel)")
    if _import["running"]:
        raise BoardError(409, "a channel check is already running")
    limit = max(1, min(50, int(limit or st.get("importLatest") or 5)))
    _import["running"] = True
    try:
        listing = list_channel(url, limit)
        data = load()
        mine = {c.get("videoId") for c in data["videos"]}
        ideas = {c.get("videoId") for c in data["ideas"]}
        out = {"channel": listing.get("channel"), "checked": len(listing["videos"]), "added": [], "already": 0, "on_ideas": [],
               "failed": [], "warnings": listing.get("warnings", [])}
        for v in listing["videos"]:
            if v["id"] in mine:
                out["already"] += 1
                continue
            if v["id"] in ideas:
                out["on_ideas"].append({"id": v["id"], "title": v.get("title")})
                continue
            try:
                r = add_card("videos", v["url"], status="published")
                out["added"].append({"id": v["id"], "title": r["card"].get("title")})
                mine.add(v["id"])
            except BoardError as e:
                if e.status == 400 and "unknown status" in str(e):          # no 'published' status on this board
                    r = add_card("videos", v["url"])
                    out["added"].append({"id": v["id"], "title": r["card"].get("title")})
                    mine.add(v["id"])
                else:
                    out["failed"].append({"id": v["id"], "error": str(e)})
        _import.update(last=now_iso(), result=out)
        return out
    finally:
        _import["running"] = False
