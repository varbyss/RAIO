"""RAIO HTTP server: /api/* (JSON, token), /media/* (Range), / (the UI). 127.0.0.1 only."""
import json
import mimetypes
import os
import re
import shutil
import subprocess
import threading
import time
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

from . import board, bridges, capture, config, db, hub, media, projects, review, services, stats

WEB = os.path.join(config.ROOT, "web")
ROUTES = []
_server = None


class ApiError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def route(method, pattern):
    def deco(fn):
        ROUTES.append((method, re.compile("^" + pattern + "$"), fn))
        return fn
    return deco


EXT_PATHS = {"/api/ping", "/api/pair/finish", "/api/stats/capture", "/api/ext/status"}


def actor_of(h):
    a = (h.headers.get("X-RAIO-Actor") or "user").lower()
    return a if a in ("user", "claude", "extension", "cli") else "user"


# ---------------------------------------------------------------- system

@route("GET", "/api/ping")
def r_ping(h, m, q, b):
    return {"app": "RAIO", "version": config.VERSION}


@route("GET", "/api/status")
def r_status(h, m, q, b):
    return {"services": services.cached(), "old_sceneboard": services.old_sceneboard(), "inbox": review.inbox(), "waiting_review": review.waiting_review(),
            "projects": db.one("SELECT COUNT(*) n FROM projects WHERE state='active' AND missing=0")["n"],
            "version": config.VERSION}


@route("GET", "/api/services")
def r_services(h, m, q, b):
    return services.refresh() if q.get("fresh") else services.cached()


@route("POST", "/api/services/old-sceneboard/stop")
def r_stop_old_sb(h, m, q, b):
    if actor_of(h) != "user":
        raise ApiError(403, "only the user stops apps")
    return services.stop_old_sceneboard("user")


@route("POST", "/api/services/ensure")
def r_ensure(h, m, q, b):
    res = services.ensure(b.get("names"), float(b.get("timeout", 30)), actor_of(h))
    services.refresh()
    return res


@route("POST", r"/api/services/(brm)/(start|stop|restart)")
def r_service(h, m, q, b):
    name, op = m.group(1), m.group(2)
    if op in ("stop", "restart"):
        res = services.stop(name, actor_of(h))
        if op == "stop":
            return res
        time.sleep(1.5)
    return services.start(name, actor_of(h))


@route("GET", "/api/activity")
def r_activity(h, m, q, b):
    lim = min(int(q.get("limit", 100)), 1000)
    rows = db.q("SELECT * FROM activity" + (" WHERE actor=?" if q.get("actor") else "") + " ORDER BY id DESC LIMIT ?",
                ((q["actor"], lim) if q.get("actor") else (lim,)))
    for r in rows:
        r["detail"] = db.loads(r.pop("detail_json"), {})
    return rows


@route("GET", "/api/settings")
def r_settings(h, m, q, b):
    return config.public()


@route("POST", "/api/settings")
def r_settings_set(h, m, q, b):
    if actor_of(h) != "user":
        raise ApiError(403, "only the user changes settings")
    b.pop("token", None)
    b.pop("paired_extensions", None)
    for root in b.get("project_roots", []) or []:
        if not os.path.isdir(root):
            raise ApiError(400, f"folder not found: {root}")
    cfg = config.save(b)
    db.log("user", "settings.change", "", {"keys": list(b)})
    return config.public(cfg)


@route("POST", "/api/quit")
def r_quit(h, m, q, b):
    threading.Thread(target=lambda: (time.sleep(0.3), _server and _server.shutdown()), daemon=True).start()
    return {"quitting": True}


# ---------------------------------------------------------------- projects

@route("GET", "/api/projects")
def r_projects(h, m, q, b):
    return projects.listing(q.get("state", "active"))


@route("POST", "/api/projects/rescan")
def r_rescan(h, m, q, b):
    return {"projects": projects.scan()}


@route("GET", r"/api/projects/([^/]+)")
def r_project(h, m, q, b):
    return projects.get(m.group(1))


@route("POST", r"/api/projects/([^/]+)/strike")
def r_strike(h, m, q, b):
    return projects.strike(m.group(1), b.get("reason", ""), actor_of(h))


@route("POST", r"/api/projects/([^/]+)/recover")
def r_recover(h, m, q, b):
    return projects.recover(m.group(1), actor_of(h))


@route("POST", r"/api/projects/([^/]+)/notes")
def r_pnotes(h, m, q, b):
    return projects.set_notes(m.group(1), b.get("markdown", ""), actor_of(h))


@route("POST", r"/api/projects/([^/]+)/claude")
def r_claude_project(h, m, q, b):
    p = projects.get(m.group(1))
    return _open_claude(p["folder"], b.get("prompt") or f"Work on RAIO project {p['id']} ({p['name']}).")


# ---------------------------------------------------------------- review

@route("POST", "/api/submit")
def r_submit(h, m, q, b):
    for k in ("project", "path"):
        if not b.get(k):
            raise ApiError(400, f"missing {k}")
    return review.submit(b["project"], b.get("item"), b["path"], b.get("timeline"), b.get("render_spec"),
                         b.get("message", ""), actor_of(h))


@route("GET", r"/api/versions/([^/]+(?:/[^/]+/[^/]+)?)/feedback")
def r_feedback(h, m, q, b):
    fmt = q.get("format", "md")
    res = review.feedback(m.group(1), mark_read=actor_of(h) == "claude", fmt=fmt)
    return res if fmt == "json" else {"markdown": res}


@route("GET", r"/api/versions/([^/]+(?:/[^/]+/[^/]+)?)")
def r_version(h, m, q, b):
    return review.get_version(m.group(1))


@route("POST", r"/api/versions/(\d+)/verdict")
def r_verdict(h, m, q, b):
    return review.set_verdict(int(m.group(1)), b.get("verdict", "none"), b.get("general_notes"), actor_of(h))


@route("POST", r"/api/versions/(\d+)/general")
def r_general(h, m, q, b):
    return review.set_general(int(m.group(1)), b.get("markdown", ""), actor_of(h))


@route("POST", r"/api/versions/(\d+)/notes")
def r_add_note(h, m, q, b):
    if b.get("t0") is None:
        raise ApiError(400, "missing t0 (seconds)")
    return review.add_note(int(m.group(1)), b["t0"], b.get("text", ""), b.get("t1"), b.get("tag", "other"),
                           b.get("severity", "must"), b.get("still", True), actor_of(h))


@route("PATCH", r"/api/notes/(\d+)")
def r_patch_note(h, m, q, b):
    return review.update_note(int(m.group(1)), actor_of(h), **b)


@route("DELETE", r"/api/notes/(\d+)")
def r_del_note(h, m, q, b):
    return review.delete_note(int(m.group(1)), actor_of(h))


@route("POST", r"/api/items/(\d+)/(reject|restore)")
def r_reject(h, m, q, b):
    if actor_of(h) != "user":
        raise ApiError(403, "only the user rejects or restores")
    return review.set_item_rejected(int(m.group(1)), m.group(2) == "reject", "user")


@route("POST", r"/api/items/(\d+)/youtube")
def r_youtube(h, m, q, b):
    return review.set_youtube(int(m.group(1)), b.get("video_id", ""), actor_of(h))


@route("POST", r"/api/versions/(\d+)/proposals")
def r_proposal(h, m, q, b):
    return review.add_proposal(int(m.group(1)), b.get("clips") or [], actor_of(h))


@route("PATCH", r"/api/proposals/(\d+)")
def r_patch_proposal(h, m, q, b):
    return review.update_proposal(int(m.group(1)), b.get("status", "open"), b.get("reply"), actor_of(h))


@route("POST", r"/api/versions/(\d+)/claude")
def r_claude(h, m, q, b):
    v = review.get_version(int(m.group(1)))
    tpl = config.load()["claude"]["prompt_template"]
    prompt = tpl.format(project=v["project_id"], item=v["item_key"], n=v["n"], version=v["id"])
    return _open_claude(v["project_folder"], prompt)


def _open_claude(folder, prompt):
    term = config.load()["claude"].get("terminal", "wt")
    prompt = prompt.replace('"', "'").replace(";", ",")   # wt treats ; as a new-tab separator
    if term == "wt" and shutil.which("wt"):
        cmd = ["wt", "-d", folder, "claude", prompt]
    else:
        cmd = ["cmd", "/c", "start", "", "/d", folder, "cmd", "/k", "claude", prompt]
    subprocess.Popen(cmd, cwd=folder, creationflags=0x00000008)
    db.log("user", "claude.open", folder, {"prompt": prompt[:200]})
    return {"opened": True, "folder": folder, "prompt": prompt}


# ---------------------------------------------------------------- BRM bridge

@route("GET", "/api/brm/status")
def r_brm_status(h, m, q, b):
    return bridges.brm("status")


@route("GET", "/api/brm/jobs")
def r_brm_jobs(h, m, q, b):
    jobs = bridges.brm("list_jobs").get("jobs", [])
    links = {r["brm_uid"]: r for r in db.q("""SELECT l.brm_uid, l.version_id, v.n, i.project_id, i.key FROM brm_links l
        JOIN versions v ON v.id=l.version_id JOIN items i ON i.id=v.item_id""")}
    roots = [os.path.normcase(r) for r in config.load()["project_roots"]]
    for j in jobs:
        j["raio"] = links.get(j.get("uid"))
        raw = os.path.normpath(j.get("path") or "")
        j["project"] = (j["raio"] or {}).get("project_id")
        if not j["project"]:
            for r in roots:
                if os.path.normcase(raw).startswith(r):
                    folder = raw[len(r):].strip("\\/").split(os.sep)[0]   # original case: "P08_Heavy_Ball_Run"
                    j["project"] = projects.parse_folder(folder)[0]
    return {"jobs": jobs}


@route("POST", r"/api/versions/(\d+)/queue")
def r_queue(h, m, q, b):
    return review.queue_brm(int(m.group(1)), bool(b.get("force")), actor_of(h))


@route("POST", r"/api/brm/(start|stop)")
def r_brm_run(h, m, q, b):
    res = bridges.brm("start_render" if m.group(1) == "start" else "stop_render")
    db.log(actor_of(h), f"brm.{m.group(1)}", "")
    return res


@route("POST", "/api/brm/settings")
def r_brm_settings(h, m, q, b):
    res = bridges.brm("update_settings", settings=b)
    db.log(actor_of(h), "brm.settings", "", b)
    return res


# ---------------------------------------------------------------- BRM: every action through one route

@route("POST", r"/api/brm/call/([a-z_]+)")
def r_brm_call(h, m, q, b):
    return hub.brm_call(m.group(1), b, actor_of(h))


@route("GET", r"/api/projects/([^/]+)/blends")
def r_blends(h, m, q, b):
    return hub.projects_with_blends(m.group(1))


# ---------------------------------------------------------------- the video board (built in; was Sceneboard)

@route("GET", r"/api/sb/cards")
def r_sb_cards(h, m, q, b):
    shelf = q.get("shelf", "ideas")
    if shelf not in ("ideas", "videos"):
        raise ApiError(400, "shelf must be ideas or videos")
    return hub.sb_cards(shelf)


@route("GET", r"/api/sb/meta")
def r_sb_meta(h, m, q, b):
    d = board.load()
    return {"settings": d.get("settings", {}), "links": d.get("links", []), "updatedAt": d.get("updatedAt"),
            "counts": {"ideas": len(d["ideas"]), "videos": len(d["videos"])}, "compare": d.get("compare", [])}


@route("GET", r"/api/sb/card/([A-Za-z0-9_-]{6,})")
def r_sb_card(h, m, q, b):
    return board.get_card(m.group(1))


@route("POST", r"/api/sb/card/([A-Za-z0-9_-]{6,})/edit")
def r_sb_edit(h, m, q, b):
    return hub.sb_edit(m.group(1), b, actor_of(h))


@route("POST", r"/api/sb/card/([A-Za-z0-9_-]{6,})/delete")
def r_sb_delete(h, m, q, b):
    if actor_of(h) != "user":
        raise ApiError(403, "only the user deletes cards")
    res = board.delete_card(m.group(1))
    db.log("user", "board.delete", m.group(1))
    return res


@route("POST", r"/api/sb/card/([A-Za-z0-9_-]{6,})/resync")
def r_sb_resync(h, m, q, b):
    res = board.resync(m.group(1))
    db.log(actor_of(h), "board.resync", m.group(1))
    return res


@route("POST", r"/api/sb/card/([A-Za-z0-9_-]{6,})/media")
def r_sb_media(h, m, q, b):
    res = board.media(m.group(1), b.get("thumbnail", True), b.get("video", True), b.get("quality"))
    db.log(actor_of(h), "board.media", m.group(1), b)
    return res


@route("POST", r"/api/sb/add")
def r_sb_add(h, m, q, b):
    import re as _re
    text = b.get("text") or ""
    urls = b.get("urls") or [u for u in _re.split(r"[\s,]+", text) if u]
    return hub.sb_add(b.get("shelf", "ideas"), urls, actor_of(h), b.get("note", ""), b.get("status"))


@route("POST", r"/api/sb/retry-partial")
def r_sb_retry(h, m, q, b):
    shelf = b.get("shelf", "ideas")
    cards = [c for c in board.load()[shelf] if c.get("partial")]
    if not cards:
        return {"task": None, "count": 0}
    return {**hub.sb_add(shelf, [c.get("url") or c["id"] for c in cards], actor_of(h)), "count": len(cards)}


@route("POST", r"/api/sb/resync")
def r_sb_resync_many(h, m, q, b):
    return hub.sb_resync_many(b.get("ids") or [], actor_of(h))


@route("POST", r"/api/sb/channel")
def r_sb_channel(h, m, q, b):
    return board.list_channel(b.get("url", ""))


@route("POST", r"/api/sb/links")
def r_sb_link(h, m, q, b):
    res = board.link(b.get("ideaId"), b.get("videoId"), str(b.get("note") or ""), bool(b.get("replace")))
    db.log(actor_of(h), "board.link", f"{b.get('ideaId')}→{b.get('videoId')}")
    return res


@route("DELETE", r"/api/sb/links")
def r_sb_unlink(h, m, q, b):
    res = board.unlink(q.get("ideaId", ""), q.get("videoId", ""))
    db.log(actor_of(h), "board.unlink", f"{q.get('ideaId')}→{q.get('videoId')}")
    return res


@route("POST", r"/api/sb/channel-import")
def r_sb_channel_import(h, m, q, b):
    res = board.import_my_channel(b.get("limit"), b.get("url"))
    db.log(actor_of(h), "board.channel_import", res.get("channel") or "", {"added": len(res["added"]), "already": res["already"],
                                                                         "on_ideas": len(res["on_ideas"]), "failed": len(res["failed"])})
    return res


@route("POST", r"/api/sb/settings")
def r_sb_settings(h, m, q, b):
    if actor_of(h) != "user":
        raise ApiError(403, "only the user changes board settings")
    res = board.set_settings(b)
    db.log("user", "board.settings", "", {"keys": list(b)})
    return res


@route("GET", r"/api/sb/health")
def r_sb_health(h, m, q, b):
    from . import compat
    return {**board.health(), "compat_api": compat.running()}


@route("GET", r"/api/sb/export.txt")
def r_sb_export_txt(h, m, q, b):
    return {"text": board.export_stats_txt(q.get("shelf"))}


@route("GET", r"/api/sb/export.json")
def r_sb_export_json(h, m, q, b):
    return board.load()


@route("POST", r"/api/sb/import")
def r_sb_import(h, m, q, b):
    if actor_of(h) != "user":
        raise ApiError(403, "only the user imports a board")
    if b.get("from_sceneboard"):
        res = board.import_from_sceneboard()
    else:
        res = board.import_json(b.get("data"))
    db.log("user", "board.import", "", res)
    return res


# ---------------------------------------------------------------- analytics, tasks, home

@route("GET", "/api/analytics/videos")
def r_an_videos(h, m, q, b):
    return hub.analytics_videos()


@route("GET", r"/api/analytics/video/([A-Za-z0-9_-]{6,})")
def r_an_video(h, m, q, b):
    return hub.analytics_video(m.group(1))


@route("GET", "/api/analytics/summary")
def r_an_summary(h, m, q, b):
    return hub.analytics_summary()


@route("GET", "/api/analytics/timeline")
def r_an_timeline(h, m, q, b):
    return stats.timeline(q.get("range", "7d"), int(q.get("top", 8)))


@route("POST", "/api/analytics/sync")
def r_an_sync(h, m, q, b):
    threading.Thread(target=stats.sync_now, args=(actor_of(h),), daemon=True).start()
    time.sleep(0.2)
    return stats.sync_state()


@route("POST", "/api/pair/start")
def r_pair_start(h, m, q, b):
    if actor_of(h) != "user":
        raise ApiError(403, "only the user pairs an extension")
    return capture.pair_start()


@route("POST", "/api/pair/finish")
def r_pair_finish(h, m, q, b):
    return capture.pair_finish(b.get("code", ""), h.headers.get("Origin") or "")


@route("POST", "/api/pair/unpair")
def r_unpair(h, m, q, b):
    if actor_of(h) != "user":
        raise ApiError(403, "only the user unpairs")
    return capture.unpair(b.get("origin"))


@route("POST", "/api/ext/status")
def r_ext_status(h, m, q, b):
    return {"paired": True, "app": "RAIO", "version": config.VERSION}


@route("POST", "/api/stats/capture")
def r_capture(h, m, q, b):
    return capture.capture(b, actor_of(h))


@route("GET", "/api/stats/snapshots")
def r_snapshots(h, m, q, b):
    return capture.snapshots(q.get("video_id"), q.get("page"), int(q.get("limit", 200)))


@route("GET", "/api/tasks")
def r_tasks(h, m, q, b):
    return hub.tasks()


# ---------------------------------------------------------------- HTTP plumbing

class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "RAIO/" + config.VERSION

    def log_message(self, fmt, *args):  # quiet
        pass

    # --- guards
    def _host_ok(self):
        port = config.load()["port"]
        return (self.headers.get("Host") or "") in (f"127.0.0.1:{port}", f"localhost:{port}")

    def _origin_ok(self):
        o = self.headers.get("Origin")
        if not o:
            return True
        port = config.load()["port"]
        if o in (f"http://127.0.0.1:{port}", f"http://localhost:{port}"):
            return True
        if o.startswith(("chrome-extension://", "moz-extension://")):
            return urlparse(self.path).path in EXT_PATHS      # extensions reach only their own routes
        return False

    def _token_ok(self):
        tok = config.load()["token"]
        if self.headers.get("X-RAIO-Token") == tok:
            return True
        auth = self.headers.get("Authorization") or ""
        return auth == f"Bearer {tok}"

    def _cookie_ok(self):
        tok = config.load()["token"]
        return f"raio={tok}" in (self.headers.get("Cookie") or "").replace(" ", "").split(";")

    # --- responses
    def _send(self, status, body, ctype="application/json; charset=utf-8", extra=None):
        data = body if isinstance(body, bytes) else json.dumps(body, ensure_ascii=False, default=str).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def _json_err(self, status, msg):
        self._send(status, {"ok": False, "error": msg})

    def do_OPTIONS(self):
        if not self._host_ok() or not self._origin_ok():
            return self._json_err(403, "forbidden origin")
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", self.headers.get("Origin") or "")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-RAIO-Token, X-RAIO-Actor, X-RAIO-Ext-Key")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        self._dispatch("GET")

    def do_HEAD(self):
        self._dispatch("GET")

    def do_POST(self):
        self._dispatch("POST")

    def do_PATCH(self):
        self._dispatch("PATCH")

    def do_DELETE(self):
        self._dispatch("DELETE")

    def _dispatch(self, method):
        if not self._host_ok():
            return self._json_err(403, "forbidden host")
        if not self._origin_ok():
            return self._json_err(403, "forbidden origin")
        u = urlparse(self.path)
        path = u.path
        q = {k: v[-1] for k, v in parse_qs(u.query).items()}
        try:
            if path.startswith("/api/"):
                return self._api(method, path, q)
            if path.startswith("/media/"):
                return self._media(path)
            return self._static(path)
        except BrokenPipeError:
            return
        except ConnectionError:
            return

    def _api(self, method, path, q):
        origin = self.headers.get("Origin") or ""
        ext_key = self.headers.get("X-RAIO-Ext-Key") or ""
        # the extension is known by its Origin (POSTs) or by its secret key alone (its GETs carry no Origin)
        is_ext = origin.startswith(("chrome-extension://", "moz-extension://")) or (bool(ext_key) and not self._token_ok())
        if is_ext:
            if path not in EXT_PATHS:
                return self._json_err(403, "the extension can only reach its own routes")
            if path not in ("/api/ping", "/api/pair/finish") and not capture.ext_key_ok(origin, ext_key):
                return self._json_err(401, "this browser extension is not paired with RAIO (open the extension and pair it)")
            self.headers.replace_header("X-RAIO-Actor", "extension") if self.headers.get("X-RAIO-Actor") else self.headers.add_header("X-RAIO-Actor", "extension")
        elif path != "/api/ping" and not self._token_ok():
            return self._json_err(401, "missing or wrong token (X-RAIO-Token, in RAIO data/config.json)")
        body = {}
        if method in ("POST", "PATCH", "DELETE"):
            n = int(self.headers.get("Content-Length") or 0)
            if n > 20_000_000:
                return self._json_err(413, "body too large")
            raw = self.rfile.read(n) if n else b""
            if raw:
                try:
                    body = json.loads(raw.decode("utf-8"))
                except ValueError:
                    return self._json_err(400, "body is not JSON")
            if not isinstance(body, dict):
                return self._json_err(400, "body must be a JSON object")
        for meth, rx, fn in ROUTES:
            m = rx.match(path)
            if m and meth == method:
                try:
                    res = fn(self, m, q, body)
                    extra = {}
                    if self.headers.get("Origin"):
                        extra["Access-Control-Allow-Origin"] = self.headers["Origin"]
                    try:
                        return self._send(200, {"ok": True, "result": res}, extra=extra)
                    except ConnectionError:
                        return   # the page navigated away before the answer arrived
                except ApiError as e:
                    return self._json_err(e.status, str(e))
                except bridges.BridgeError as e:
                    return self._json_err(e.status, str(e))
                except board.BoardError as e:
                    return self._json_err(e.status, str(e))
                except review.Conflict as e:
                    return self._json_err(409, str(e))
                except PermissionError as e:
                    return self._json_err(403, str(e))
                except KeyError as e:
                    return self._json_err(404, str(e).strip("'\""))
                except (ValueError, TypeError) as e:
                    return self._json_err(400, str(e))
                except Exception as e:  # noqa: BLE001
                    db.log("raio", "error", path, {"error": repr(e), "trace": traceback.format_exc()[-1500:]})
                    return self._json_err(500, f"internal error: {e!r}")
        if any(rx.match(path) for _, rx, _ in ROUTES):
            return self._json_err(405, f"{method} not allowed on {path}")
        return self._json_err(404, f"no route {method} {path}")

    def _media(self, path):
        if not (self._cookie_ok() or self._token_ok()):
            return self._json_err(401, "no session")
        sm = re.match(r"^/media/sb/(thumb|video)/([A-Za-z0-9_-]{6,})$", path)
        if sm:
            if sm.group(1) == "thumb":
                tp = hub.sb_thumb(sm.group(2))
                if not tp:
                    return self._json_err(404, "no thumbnail")
                return self._file(tp)
            vp = hub.sb_video_path(sm.group(2))
            return self._file(vp) if vp else self._json_err(404, "not downloaded")
        pm = re.match(r"^/media/poster/(\d+)$", path)
        if pm:
            fp = hub.poster(int(pm.group(1)))
            return self._file(fp) if fp else self._json_err(404, "no poster")
        m = re.match(r"^/media/(version|still|source)/(\d+)$", path)
        if not m:
            return self._json_err(404, "no such media")
        kind, i = m.group(1), int(m.group(2))
        if kind == "version":
            r = db.one("SELECT media_path p FROM versions WHERE id=?", (i,))
            if r and r["p"]:
                proxy = media.ensure_proxy(i, r["p"])          # smooth-scrub copy, made once in the background
                if proxy:
                    return self._file(proxy)
        elif kind == "still":
            r = db.one("SELECT still_path p FROM notes WHERE id=?", (i,))
        else:
            r = db.one("SELECT source_path p FROM versions WHERE id=?", (i,))
        if not r or not r["p"] or not os.path.isfile(r["p"]):
            return self._json_err(404, "file missing")
        return self._file(r["p"])

    def _file(self, fp):
        size = os.path.getsize(fp)
        ctype = mimetypes.guess_type(fp)[0] or "application/octet-stream"
        rng = self.headers.get("Range")
        start, end = 0, size - 1
        status = 200
        if rng:
            mm = re.match(r"bytes=(\d*)-(\d*)", rng)
            if mm:
                if mm.group(1):
                    start = int(mm.group(1))
                    end = int(mm.group(2)) if mm.group(2) else size - 1
                else:
                    start = max(0, size - int(mm.group(2) or 0))
                end = min(end, size - 1)
                if start > end:
                    self.send_response(416)
                    self.send_header("Content-Range", f"bytes */{size}")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                status = 206
        length = end - start + 1
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(length))
        self.send_header("Cache-Control", "private, max-age=3600")
        if status == 206:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.end_headers()
        if self.command == "HEAD":
            return
        with open(fp, "rb") as fh:
            fh.seek(start)
            left = length
            while left > 0:
                chunk = fh.read(min(1 << 20, left))
                if not chunk:
                    break
                self.wfile.write(chunk)
                left -= len(chunk)

    def _static(self, path):
        if path in ("/", "/index.html") or not os.path.splitext(path)[1]:
            with open(os.path.join(WEB, "index.html"), encoding="utf-8") as fh:
                html = fh.read().replace("__RAIO_TOKEN__", config.load()["token"])
            return self._send(200, html.encode("utf-8"), "text/html; charset=utf-8",
                              {"Set-Cookie": f"raio={config.load()['token']}; Path=/media; HttpOnly; SameSite=Strict"})
        fp = os.path.normpath(os.path.join(WEB, path.lstrip("/")))
        if not fp.startswith(os.path.normpath(WEB) + os.sep) or not os.path.isfile(fp):
            return self._json_err(404, "not found")
        ctype = mimetypes.guess_type(fp)[0] or "application/octet-stream"
        if fp.endswith(".js"):
            ctype = "text/javascript; charset=utf-8"
        with open(fp, "rb") as fh:
            return self._send(200, fh.read(), ctype)


class _Server(ThreadingHTTPServer):
    # Windows lets SO_REUSEADDR sockets share a port, so a second RAIO would silently bind next to the first one
    allow_reuse_address = False
    daemon_threads = True

    def handle_error(self, request, client_address):
        import sys as _sys
        if isinstance(_sys.exc_info()[1], ConnectionError):
            return   # the browser closed a video request mid-transfer: normal
        super().handle_error(request, client_address)


def make_server(port=None):
    global _server
    cfg = config.load()
    _server = _Server(("127.0.0.1", cfg["port"] if port is None else port), Handler)
    _server.daemon_threads = True
    return _server


def serve():
    db.init()
    projects.scan()
    srv = make_server()
    board.init()                                   # first run: import Sceneboard's board into RAIO
    from . import compat
    if not compat.start():
        db.log("raio", "board.compat_port_busy", "127.0.0.1:6767", {"hint": "the old Sceneboard app still runs; stop it"})
    services.start_watcher()
    stats.start_scheduler()
    db.log("raio", "server.start", f"127.0.0.1:{config.load()['port']}")
    if config.load().get("autostart_services"):
        threading.Thread(target=lambda: services.ensure(actor="raio"), daemon=True).start()
    try:
        srv.serve_forever(poll_interval=0.5)
    finally:
        srv.server_close()
