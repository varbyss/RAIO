"""SQLite store (data/raio.db). One connection per thread, WAL, numbered migrations."""
import json
import os
import shutil
import sqlite3
import threading
import time
from datetime import datetime, timezone

from . import config

_local = threading.local()
DB_PATH = None

MIGRATIONS = [
    # 1: the base schema
    """
    CREATE TABLE projects (
        id TEXT PRIMARY KEY, folder TEXT NOT NULL, name TEXT, state TEXT NOT NULL DEFAULT 'active',
        struck_reason TEXT, struck_at TEXT, notes_md TEXT DEFAULT '', checklist_json TEXT DEFAULT '[]',
        missing INTEGER DEFAULT 0, created_at TEXT, updated_at TEXT);
    CREATE TABLE items (
        id INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL REFERENCES projects(id), key TEXT NOT NULL,
        kind TEXT, title TEXT, state TEXT NOT NULL DEFAULT 'in_review', rejected INTEGER DEFAULT 0,
        youtube_id TEXT, created_at TEXT, updated_at TEXT, UNIQUE(project_id, key));
    CREATE TABLE versions (
        id INTEGER PRIMARY KEY AUTOINCREMENT, item_id INTEGER NOT NULL REFERENCES items(id), n INTEGER NOT NULL,
        source_path TEXT, media_path TEXT, snapshot INTEGER DEFAULT 1, sha1 TEXT, size INTEGER, duration REAL,
        fps REAL, width INTEGER, height INTEGER, timeline_json TEXT, timeline_problems_json TEXT DEFAULT '[]',
        render_spec_json TEXT, submitted_by TEXT, message TEXT, verdict TEXT NOT NULL DEFAULT 'none',
        verdict_at TEXT, general_notes_md TEXT DEFAULT '', feedback_read_at TEXT, created_at TEXT,
        UNIQUE(item_id, n));
    CREATE TABLE notes (
        id INTEGER PRIMARY KEY AUTOINCREMENT, version_id INTEGER NOT NULL REFERENCES versions(id),
        t0 REAL NOT NULL, t1 REAL, frame0 INTEGER, frame1 INTEGER, mapping_json TEXT DEFAULT '[]',
        tag TEXT DEFAULT 'other', severity TEXT DEFAULT 'must', text TEXT NOT NULL, still_path TEXT,
        status TEXT NOT NULL DEFAULT 'open', reply TEXT, resolved_by TEXT, resolved_in_version INTEGER,
        carried_from INTEGER, author TEXT DEFAULT 'user', created_at TEXT, updated_at TEXT);
    CREATE TABLE proposals (
        id INTEGER PRIMARY KEY AUTOINCREMENT, version_id INTEGER NOT NULL REFERENCES versions(id),
        clips_json TEXT, diff_json TEXT, edl_json TEXT, status TEXT DEFAULT 'open', reply TEXT, created_at TEXT);
    CREATE TABLE brm_links (
        version_id INTEGER, brm_uid TEXT, blend TEXT, queued_at TEXT);
    CREATE TABLE stat_snapshots (
        id INTEGER PRIMARY KEY AUTOINCREMENT, platform TEXT, video_id TEXT, source TEXT, page TEXT,
        range_label TEXT, captured_at TEXT, metrics_json TEXT, series_json TEXT, raw_json TEXT, url TEXT, title TEXT);
    CREATE TABLE activity (
        id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT, actor TEXT, action TEXT, target TEXT, detail_json TEXT);
    CREATE INDEX idx_notes_version ON notes(version_id);
    CREATE INDEX idx_versions_item ON versions(item_id);
    CREATE INDEX idx_activity_at ON activity(at);
    """,
]


def now():
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


def init(path=None):
    """Open (and migrate) the DB. `path` is for tests."""
    global DB_PATH
    DB_PATH = path or os.path.join(config.data_dir(), "raio.db")
    _local.__dict__.clear()
    c = conn()
    c.execute("CREATE TABLE IF NOT EXISTS schema_version (v INTEGER)")
    row = c.execute("SELECT v FROM schema_version").fetchone()
    v = row[0] if row else 0
    if not row:
        c.execute("INSERT INTO schema_version VALUES (0)")
    for i, sql in enumerate(MIGRATIONS[v:], start=v + 1):
        c.executescript(sql)
        c.execute("UPDATE schema_version SET v=?", (i,))
    c.commit()
    if path is None:
        _daily_backup()


def conn():
    c = getattr(_local, "c", None)
    if c is None or getattr(_local, "path", None) != DB_PATH:
        c = sqlite3.connect(DB_PATH, timeout=5, check_same_thread=False)
        c.row_factory = sqlite3.Row
        c.execute("PRAGMA journal_mode=WAL")
        c.execute("PRAGMA busy_timeout=5000")
        c.execute("PRAGMA foreign_keys=ON")
        _local.c, _local.path = c, DB_PATH
    return c


def q(sql, args=()):
    return [dict(r) for r in conn().execute(sql, args).fetchall()]


def one(sql, args=()):
    r = conn().execute(sql, args).fetchone()
    return dict(r) if r else None


def run(sql, args=()):
    c = conn()
    cur = c.execute(sql, args)
    c.commit()
    return cur.lastrowid


def log(actor, action, target="", detail=None):
    run("INSERT INTO activity (at, actor, action, target, detail_json) VALUES (?,?,?,?,?)",
        (now(), actor or "user", action, str(target or ""), json.dumps(detail or {}, ensure_ascii=False)))


def _daily_backup():
    bdir = config.data_dir("backups")
    name = time.strftime("raio-%Y-%m-%d.db")
    dst = os.path.join(bdir, name)
    if os.path.exists(dst) or not os.path.exists(DB_PATH):
        return
    try:
        src = sqlite3.connect(DB_PATH)
        out = sqlite3.connect(dst)
        src.backup(out)
        out.close()
        src.close()
    except sqlite3.Error:
        return
    old = sorted(f for f in os.listdir(bdir) if f.startswith("raio-") and f.endswith(".db"))
    for f in old[:-14]:
        try:
            os.remove(os.path.join(bdir, f))
        except OSError:
            pass


def loads(s, default=None):
    if not s:
        return default
    try:
        return json.loads(s)
    except ValueError:
        return default
