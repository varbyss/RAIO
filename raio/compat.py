"""Sceneboard's old API, answered by RAIO on 127.0.0.1:6767 so everything that used Sceneboard keeps working
(the vault's Scripts/import_videos.py, Blender scripts, Claude sessions following the old notes):

  GET    /api  /api/health  /api/data  /api/links  /api/cards  /api/cards/<id>  /api/cards/<id>/thumbnail|video
  POST   /api/cards/<id>/media|resync  /api/channel  /api/ideas  /api/videos  /api/links
  DELETE /api/links?ideaId=&videoId=

Same rules as Sceneboard: local hosts only, no browser origins, no token. Whole-file writes (POST /api/data, the old
page's save) are refused: the board lives in RAIO now."""
import json
import mimetypes
import os
import re
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

from . import board, db

ROUTES = {
    "GET /api/cards": "List cards. Query: shelf=ideas|videos, q=text, status=id, unlinked=1, sort=views|added|upload, limit=n, full=1",
    "GET /api/cards/<id>": "Everything about one card: stats, stat log, links, local media paths",
    "GET /api/cards/<id>/thumbnail": "Thumbnail image bytes",
    "GET /api/cards/<id>/video": "Video bytes. POST .../media first",
    "POST /api/cards/<id>/media": "Save reference media to disk. JSON: thumbnail=true, video=true, quality=best|720p|audio",
    "POST /api/cards/<id>/resync": "Refresh stats from YouTube and add to the stat log",
    "POST /api/channel": "List every video on a channel without adding anything. JSON: url",
    "POST /api/ideas": "Add to Ideas. JSON: url, note?, status?",
    "POST /api/videos": "Add to My Videos. JSON: url, ideaId?, note?, status?, replace?",
    "GET /api/links": "List links",
    "POST /api/links": "Link 1:1. JSON: ideaId, videoId, note?, replace?",
    "DELETE /api/links": "Remove a link. Query: ideaId, videoId",
}
LOCAL = ("localhost", "127.0.0.1", "::1")
_server = None


class Handler(BaseHTTPRequestHandler):
    server_version = "RAIO-board/1.0 (Sceneboard API)"

    def log_message(self, fmt, *args):
        pass

    def _json(self, obj, status=200):
        body = json.dumps(obj, ensure_ascii=False, default=str).encode("utf-8")
        try:
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        except ConnectionError:
            pass

    def _ok(self):
        host = re.sub(r":\d+$", "", (self.headers.get("Host") or "").strip().lower()).strip("[]")
        origin = self.headers.get("Origin")
        return host in LOCAL and (origin is None or (urlparse(origin).hostname or "") in LOCAL)

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n <= 0 or n > 10_000_000:
            return {}
        try:
            return json.loads(self.rfile.read(n).decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            return {}

    def _run(self, fn):
        try:
            res = fn()
        except board.BoardError as e:
            return self._json(dict({"ok": False, "error": str(e)}, **e.extra), e.status)
        except OSError as e:
            return self._json({"ok": False, "error": str(e)}, 500)
        if res is not None:
            self._json(res)

    def _file(self, path):
        size = os.path.getsize(path)
        rng = re.match(r"bytes=(\d*)-(\d*)", self.headers.get("Range") or "")
        start, end, status = 0, size - 1, 200
        if rng and (rng.group(1) or rng.group(2)):
            if rng.group(1):
                start = int(rng.group(1))
                end = min(int(rng.group(2)), size - 1) if rng.group(2) else size - 1
            else:
                start = max(0, size - int(rng.group(2)))
            status = 206
        try:
            self.send_response(status)
            self.send_header("Content-Type", mimetypes.guess_type(path)[0] or "application/octet-stream")
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Content-Length", str(end - start + 1))
            if status == 206:
                self.send_header("Content-Range", "bytes %d-%d/%d" % (start, end, size))
            self.end_headers()
            with open(path, "rb") as fh:
                fh.seek(start)
                left = end - start + 1
                while left > 0:
                    chunk = fh.read(min(1 << 20, left))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    left -= len(chunk)
        except ConnectionError:
            pass

    def do_GET(self):
        if not self._ok():
            return self._json({"ok": False, "error": "forbidden"}, 403)
        u = urlparse(self.path)
        path, q = u.path, {k: v[-1] for k, v in parse_qs(u.query).items()}
        if path in ("/api", "/api/"):
            return self._json({"ok": True, "routes": ROUTES, "docs": "RAIO docs/BOARD.md (the old Sceneboard API, served by RAIO)"})
        if path == "/api/health":
            return self._json({"ok": True, "port": self.server.server_address[1], **board.health()})
        if path == "/api/data":
            return self._json({"ok": True, "file": board.load()})
        if path == "/api/links":
            return self._json({"ok": True, "links": board.load()["links"]})
        if path == "/api/cards":
            return self._run(lambda: board.list_cards(q.get("shelf"), q.get("q", ""), q.get("status", ""), q.get("unlinked") == "1",
                                                      q.get("sort", ""), q.get("limit") if (q.get("limit") or "").isdigit() else None,
                                                      q.get("full") == "1"))
        m = re.match(r"^/api/cards/([^/]+)(?:/(thumbnail|video))?$", path)
        if m:
            if not m.group(2):
                return self._run(lambda: board.get_card(m.group(1)))
            data = board.load()
            try:
                _, card = board.find_card(data, m.group(1))
            except board.BoardError as e:
                return self._json({"ok": False, "error": str(e)}, e.status)
            if m.group(2) == "thumbnail":
                try:
                    return self._file(board.download_thumb(card))
                except board.BoardError as e:
                    return self._json({"ok": False, "error": str(e)}, e.status)
            vp = board.video_path(card)
            return self._file(vp) if vp else self._json({"ok": False, "error": "not downloaded; POST /api/cards/<id>/media first"}, 404)
        if path in ("/", "/index.html"):
            body = ("<!doctype html><meta charset=utf-8><title>Sceneboard moved</title><body style='font:15px system-ui;background:#161618;color:#eee;padding:40px'>"
                    "<h1>Sceneboard now lives inside RAIO</h1><p>Open RAIO (Ideas and My videos). This port keeps the old API "
                    "for scripts.</p></body>").encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            return self.wfile.write(body)
        return self._json({"ok": False, "error": "unknown route"}, 404)

    def do_POST(self):
        if not self._ok():
            return self._json({"ok": False, "error": "forbidden"}, 403)
        path = urlparse(self.path).path
        b = self._body()
        m = re.match(r"^/api/cards/([^/]+)/(media|resync)$", path)
        if m:
            if m.group(2) == "resync":
                return self._run(lambda: _logged("board.resync", m.group(1), lambda: board.resync(m.group(1))))
            return self._run(lambda: board.media(m.group(1), b.get("thumbnail", True), b.get("video", True), b.get("quality")))
        if path == "/api/channel":
            return self._run(lambda: board.list_channel(b.get("url", "")))
        if path in ("/api/ideas", "/api/videos"):
            shelf = path.rsplit("/", 1)[1]
            return self._run(lambda: _logged("board.add", shelf, lambda: board.add_card(
                shelf, b.get("url"), str(b.get("note") or ""), b.get("status"), b.get("ideaId") if shelf == "videos" else None,
                bool(b.get("replace")))))
        if path == "/api/links":
            return self._run(lambda: board.link(b.get("ideaId"), b.get("videoId"), str(b.get("note") or ""), bool(b.get("replace"))))
        if path == "/api/data":
            return self._json({"ok": False, "error": "the board lives in RAIO now; whole-file saves are not accepted"}, 410)
        return self._json({"ok": False, "error": "unknown route"}, 404)

    def do_DELETE(self):
        if not self._ok():
            return self._json({"ok": False, "error": "forbidden"}, 403)
        u = urlparse(self.path)
        if u.path == "/api/links":
            q = {k: v[-1] for k, v in parse_qs(u.query).items()}
            return self._run(lambda: board.unlink(q.get("ideaId", ""), q.get("videoId", "")))
        return self._json({"ok": False, "error": "unknown route"}, 404)


def _logged(action, target, fn):
    res = fn()
    try:
        db.log("api", action, target)
    except Exception:  # noqa: BLE001
        pass
    return res


class _Server(ThreadingHTTPServer):
    allow_reuse_address = False
    daemon_threads = True

    def handle_error(self, request, client_address):
        import sys
        if isinstance(sys.exc_info()[1], ConnectionError):
            return
        super().handle_error(request, client_address)


def start(port=6767):
    """Serve the old Sceneboard API in a thread. Returns None if the port is taken (the old app still running)."""
    global _server
    try:
        _server = _Server(("127.0.0.1", port), Handler)
    except OSError:
        return None
    threading.Thread(target=_server.serve_forever, name="sceneboard-compat", daemon=True).start()
    return _server


def running():
    return _server is not None
