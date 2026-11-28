"""Server-side clients for BRM (127.0.0.1:8765, token) and Sceneboard (localhost:6767).

No Origin header is ever sent (both apps refuse browser origins). BRM's token is read from its own config on every
call, and a 401 is retried once after 1.5 s (BRM rewrites its config right after add_files: the token race)."""
import json
import os
import time
import urllib.error
import urllib.request

from . import config


class BridgeError(Exception):
    def __init__(self, app, message, status=502):
        super().__init__(f"{app}: {message}")
        self.app, self.status = app, status


def _http(url, method="GET", body=None, headers=None, timeout=30):
    data = None if body is None else json.dumps(body).encode("utf-8")
    req = urllib.request.Request(url, data=data, method=method, headers={"Content-Type": "application/json",
                                                                         **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, json.loads(r.read().decode("utf-8") or "null")
    except urllib.error.HTTPError as e:
        try:
            payload = json.loads(e.read().decode("utf-8") or "null")
        except ValueError:
            payload = None
        return e.code, payload


# ---------------------------------------------------------------- BRM

def _brm_cfg():
    b = config.load()["brm"]
    url, token = b.get("url", "http://127.0.0.1:8765"), os.environ.get("BRM_API_TOKEN")
    try:
        with open(b["config_path"], encoding="utf-8") as fh:
            bc = json.load(fh)
        token = token or bc.get("api_token")
        if bc.get("api_port"):
            url = f"http://127.0.0.1:{bc['api_port']}"
    except (OSError, ValueError):
        pass
    return url, token


_last_brm_write = [0.0]


def brm(action, timeout=35, **params):
    """Call a BRM action. Returns its `result`. Raises BridgeError."""
    read_only = action in ("ping", "status", "list_jobs", "get_job", "get_log", "get_settings", "help")
    # BRM rewrites its config (and briefly its token) right after add_files: only calls that follow one wait
    wait = 1.6 - (time.time() - _last_brm_write[0])
    if wait > 0:
        time.sleep(wait)
    for attempt in (1, 2):
        url, token = _brm_cfg()
        try:
            status, payload = _http(f"{url}/api/{action}", "POST", params, {"X-BRM-Token": token or ""}, timeout)
        except (urllib.error.URLError, OSError, TimeoutError):
            raise BridgeError("BRM", "not reachable. Start it from RAIO (Services) or with raio_ensure_services.", 409)
        if status == 401 and attempt == 1:
            time.sleep(1.5)
            continue
        break
    if action == "add_files":
        _last_brm_write[0] = time.time()
    if isinstance(payload, dict) and payload.get("ok"):
        return payload.get("result")
    msg = (payload or {}).get("error") if isinstance(payload, dict) else None
    raise BridgeError("BRM", msg or f"HTTP {status}", 409 if status in (409, 503) else 502)


def brm_up():
    url, _ = _brm_cfg()
    try:
        status, payload = _http(f"{url}/api/ping", timeout=2)
        return status == 200 and bool(payload and payload.get("ok"))
    except (urllib.error.URLError, OSError, TimeoutError):
        return False


# ---------------------------------------------------------------- Sceneboard

def sb(path, method="GET", body=None, timeout=60):
    url = config.load()["sceneboard"]["url"].rstrip("/") + path
    try:
        status, payload = _http(url, method, body, timeout=timeout)
    except (urllib.error.URLError, OSError, TimeoutError):
        raise BridgeError("Sceneboard", "not reachable. Start it from RAIO (Services) or with raio_ensure_services.", 409)
    if status >= 400:
        msg = payload.get("error") if isinstance(payload, dict) else None
        raise BridgeError("Sceneboard", msg or f"HTTP {status}", status if status in (404, 409) else 502)
    return payload


def sb_up():
    try:
        status, _ = _http(config.load()["sceneboard"]["url"].rstrip("/") + "/api", timeout=2)
        return status == 200
    except (urllib.error.URLError, OSError, TimeoutError):
        return False
