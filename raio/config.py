"""RAIO config: data/config.json next to the package. Made on first start, token included."""
import json
import os
import secrets
import threading

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
CONFIG_PATH = os.path.join(DATA, "config.json")
VERSION = "0.1.0"

DEFAULTS = {
    "port": 6790,
    "project_roots": [r"F:\ContentCreation\Blender\tmp\ALL\SZN3\projects"],
    "brm": {
        "repo": r"F:\ContentCreation\Blender\blenderbot\blenderbot-opencodev2\ghub",
        "script": "BRM_opencode.pyw",
        "command": ["pyw", "-3.14"],
        "config_path": os.path.join(os.path.expanduser("~"), "blender_monitor_config.json"),
        "url": "http://127.0.0.1:8765",
    },
    "sceneboard": {
        "folder": r"E:\Sacred\ai slop\video ideas",
        "command": ["py", "-3", "server.py"],
        "url": "http://127.0.0.1:6767",
        "port": 6767,
    },
    "obsidian": {
        "vault": r"F:\ContentCreation\Blender\tmp\ALL\SZN3\OMEGA",
        "videos_dir": r"Claude\Videos",
    },
    "ffmpeg_dir": r"C:\ffmpeg\bin",
    "brave_path": r"C:\Program Files\BraveSoftware\Brave-Browser\Application\brave.exe",
    "autostart_services": False,
    "snapshot_max_gb": 2,
    "write_review_md": True,
    "stats_sync": {"enabled": True, "every_min": 60, "max_age_days": 14},
    "claude": {
        "terminal": "wt",
        "prompt_template": ("Read the RAIO feedback for {project} {item} v{n} with the raio_feedback tool "
                            "(version id {version}). Fix every open must-note in the .blend files or the montage, "
                            "resolve each note with a one-line reply, then submit the next version with raio_submit."),
    },
}

_lock = threading.Lock()
_cfg = None


def _merge(base, over):
    out = dict(base)
    for k, v in (over or {}).items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _merge(out[k], v)
        else:
            out[k] = v
    return out


def load():
    global _cfg
    with _lock:
        if _cfg is not None:
            return _cfg
        os.makedirs(DATA, exist_ok=True)
        saved = {}
        if os.path.exists(CONFIG_PATH):
            with open(CONFIG_PATH, encoding="utf-8") as fh:
                saved = json.load(fh)
        cfg = _merge(DEFAULTS, saved)
        if not cfg.get("token"):
            cfg["token"] = secrets.token_urlsafe(24)
        cfg.setdefault("paired_extensions", [])
        _cfg = cfg
        _write(cfg)
        return cfg


def _write(cfg):
    tmp = CONFIG_PATH + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(cfg, fh, indent=2, ensure_ascii=False)
    os.replace(tmp, CONFIG_PATH)


def save(changes):
    """Merge `changes` into the config and write it. Returns the new config."""
    global _cfg
    cfg = load()
    with _lock:
        new = _merge(cfg, changes)
        new["token"] = cfg["token"]
        _cfg = new
        _write(new)
        return new


def public(cfg=None):
    cfg = dict(cfg or load())
    cfg.pop("token", None)
    cfg["paired_extensions"] = [{"origin": e.get("origin"), "at": e.get("at")} for e in cfg.get("paired_extensions", [])]
    return cfg


def ffmpeg(name="ffmpeg"):
    d = load().get("ffmpeg_dir") or ""
    p = os.path.join(d, name + ".exe")
    return p if os.path.exists(p) else name


def data_dir(*parts):
    p = os.path.join(DATA, *parts)
    os.makedirs(p, exist_ok=True)
    return p
