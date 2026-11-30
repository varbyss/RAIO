"""Start, watch and stop BRM and Sceneboard. A service is never started twice: its port is checked first."""
import os
import re
import subprocess
import threading
import time

from . import bridges, config, db

DETACHED = 0x00000008
NEW_GROUP = 0x00000200
NO_WINDOW = 0x08000000
NEW_CONSOLE = 0x00000010

_pids = {}          # name -> pid started by this RAIO run
_lock = threading.Lock()


def _defs():
    cfg = config.load()
    b, s = cfg["brm"], cfg["sceneboard"]
    return {
        "brm": {
            "title": "BRM", "up": bridges.brm_up, "url": b.get("url"),
            "cwd": b["repo"], "cmd": list(b["command"]) + [b["script"]],
            "flags": DETACHED | NEW_GROUP, "env": {}, "port": int(b.get("url", ":8765").rsplit(":", 1)[-1]),
            "exists": os.path.exists(os.path.join(b["repo"], b["script"])),
        },
    }


def log_path(name):
    return os.path.join(config.data_dir("logs"), f"{name}.log")


def _tail(path, n=12):
    try:
        with open(path, encoding="utf-8", errors="replace") as fh:
            return fh.read()[-6000:].splitlines()[-n:]
    except OSError:
        return []


def status(name=None):
    out = {}
    for k, d in _defs().items():
        if name and k != name:
            continue
        out[k] = {"name": k, "title": d["title"], "up": d["up"](), "url": d["url"], "installed": d["exists"],
                  "pid": _pids.get(k) or port_pid(d["port"]), "started_by_raio": k in _pids,
                  "log": _tail(log_path(k))}
    return out[name] if name else out


# ---------------------------------------------------------------- cached status (pages never wait on a probe)
_cache = {"at": 0.0, "data": None}
_cache_lock = threading.Lock()


def refresh():
    data = status()
    with _cache_lock:
        _cache.update(at=time.time(), data=data)
    return data


def cached():
    with _cache_lock:
        data = _cache["data"]
    return data if data is not None else refresh()


def start_watcher(every=3.0):
    def loop():
        while True:
            try:
                refresh()
            except Exception:  # noqa: BLE001 - a failed probe must never stop the watcher
                pass
            time.sleep(every)
    threading.Thread(target=loop, name="services-watcher", daemon=True).start()


def port_pid(port):
    try:
        out = subprocess.run(["netstat", "-ano", "-p", "TCP"], capture_output=True, text=True, timeout=5,
                             creationflags=NO_WINDOW).stdout
    except (OSError, subprocess.SubprocessError):
        return None
    for line in out.splitlines():
        m = re.match(r"\s*TCP\s+\S+:(\d+)\s+\S+\s+LISTENING\s+(\d+)", line)
        if m and int(m.group(1)) == port:
            return int(m.group(2))
    return None


def start(name, actor="user"):
    d = _defs()[name]
    with _lock:
        if d["up"]():
            return {"name": name, "up": True, "already": True}
        if not d["exists"]:
            raise bridges.BridgeError(d["title"], f"not found in {d['cwd']} (fix the path in Settings)", 409)
        fh = open(log_path(name), "a", encoding="utf-8")
        fh.write(f"\n--- started by RAIO {db.now()} ---\n")
        fh.flush()
        si = None
        if d.get("hidden"):
            si = subprocess.STARTUPINFO()
            si.dwFlags |= subprocess.STARTF_USESHOWWINDOW
            si.wShowWindow = 0                        # SW_HIDE
        p = subprocess.Popen(d["cmd"], cwd=d["cwd"], env={**os.environ, **d["env"]}, stdout=fh, stderr=subprocess.STDOUT,
                             stdin=subprocess.DEVNULL, creationflags=d["flags"], startupinfo=si, close_fds=True)
        _pids[name] = p.pid
    db.log(actor, "service.start", name, {"pid": p.pid})
    return {"name": name, "up": False, "pid": p.pid}


def stop(name, actor="user"):
    d = _defs()[name]
    pid = _pids.pop(name, None) or port_pid(d["port"])
    if not pid:
        return {"name": name, "stopped": False, "reason": "not running"}
    subprocess.run(["taskkill", "/PID", str(pid), "/T", "/F"], capture_output=True, creationflags=NO_WINDOW)
    db.log(actor, "service.stop", name, {"pid": pid})
    return {"name": name, "stopped": True, "pid": pid}


def ensure(names=None, timeout=30, actor="user"):
    names = [n for n in (names or ["brm"]) if n != "sceneboard"]     # the board is built into RAIO now
    defs = _defs()
    for n in names:
        if n not in defs:
            raise ValueError(f"unknown service {n!r} (brm, sceneboard)")
        if not defs[n]["up"]():
            start(n, actor)
    end = time.time() + timeout
    result = {}
    for n in names:
        while not defs[n]["up"]() and time.time() < end:
            time.sleep(0.5)
        result[n] = {"up": defs[n]["up"]()}
        if not result[n]["up"]:
            result[n]["log"] = _tail(log_path(n))
    return result


def old_sceneboard():
    """The separate Sceneboard app, if it still runs on 6767 (RAIO's built-in board answers that port otherwise)."""
    from . import compat
    if compat.running():
        return None
    pid = port_pid(6767)
    return {"pid": pid} if pid else None


def stop_old_sceneboard(actor="user"):
    """Stop the old app and take over its port with RAIO's compatible API."""
    from . import compat
    info = old_sceneboard()
    if info:
        subprocess.run(["taskkill", "/PID", str(info["pid"]), "/T", "/F"], capture_output=True, creationflags=NO_WINDOW)
        db.log(actor, "board.old_sceneboard_stopped", str(info["pid"]))
        time.sleep(1.0)
    return {"stopped": bool(info), "compat_api": bool(compat.start()) or compat.running()}
