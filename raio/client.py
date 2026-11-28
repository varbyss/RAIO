"""Tiny client for the RAIO API (used by the CLI and the MCP server). Starts RAIO headless when it isn't running."""
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CONFIG = os.path.join(ROOT, "data", "config.json")


class RaioError(Exception):
    pass


def _cfg():
    try:
        with open(CONFIG, encoding="utf-8") as fh:
            c = json.load(fh)
        return c.get("port", 6790), c.get("token")
    except (OSError, ValueError):
        return 6790, None


def up():
    port, _ = _cfg()
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/ping", timeout=1.5) as r:
            return r.status == 200
    except (urllib.error.URLError, OSError, TimeoutError):
        return False


def start_headless(wait=15):
    if up():
        return True
    pyw = os.path.join(os.path.dirname(sys.executable), "pythonw.exe")
    exe = pyw if os.path.exists(pyw) else sys.executable
    subprocess.Popen([exe, os.path.join(ROOT, "RAIO.pyw"), "--no-window"], cwd=ROOT,
                     creationflags=0x00000008 | 0x00000200, stdin=subprocess.DEVNULL,
                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, close_fds=True)
    end = time.time() + wait
    while time.time() < end:
        if up():
            return True
        time.sleep(0.3)
    return False


def call(method, path, body=None, actor="claude", timeout=120, autostart=True):
    if autostart and not up() and not start_headless():
        raise RaioError("RAIO is not running and could not be started (RAIO.pyw).")
    port, token = _cfg()
    data = None if body is None else json.dumps(body).encode("utf-8")
    req = urllib.request.Request(f"http://127.0.0.1:{port}{path}", data=data, method=method,
                                 headers={"Content-Type": "application/json", "X-RAIO-Token": token or "",
                                          "X-RAIO-Actor": actor})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            payload = json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        try:
            payload = json.loads(e.read().decode("utf-8"))
        except ValueError:
            raise RaioError(f"HTTP {e.code}")
    except (urllib.error.URLError, OSError, TimeoutError) as e:
        raise RaioError(f"RAIO not reachable: {e}")
    if not payload.get("ok"):
        raise RaioError(payload.get("error") or "unknown error")
    return payload.get("result")
