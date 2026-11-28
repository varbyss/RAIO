"""RAIO command line.

    py raio.py status
    py raio.py ensure [brm] [sceneboard]
    py raio.py projects
    py raio.py submit project=P11 path=edit/P11_final_Short_9x16.mp4 [item=...] [timeline=...] [message=...]
    py raio.py feedback version=P11/final_short_9x16/latest
    py raio.py resolve note=12 reply="camera lowered"
    py raio.py import-edl <montage script.py> [--var EDL]    (prints a timeline.json guessed from the script)
    py raio.py open                                           (open the window)
    py raio.py quit
    py raio.py call GET /api/activity                         (any route)"""
import json
import os
import sys
from urllib.parse import quote

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from raio import client  # noqa: E402


def kv(args):
    out = {}
    for a in args:
        if "=" in a:
            k, v = a.split("=", 1)
            try:
                out[k] = json.loads(v)
            except ValueError:
                out[k] = v
    return out


def main(argv):
    if not argv or argv[0] in ("-h", "--help", "help"):
        print(__doc__)
        return 0
    cmd, rest = argv[0], argv[1:]
    a = kv(rest)
    if cmd == "import-edl":
        import raio_timeline as rt
        var = rest[rest.index("--var") + 1] if "--var" in rest else "EDL"
        print(json.dumps(rt.guess_from_script(rest[0], var).to_dict(), indent=2, ensure_ascii=False))
        return 0
    if cmd == "open":
        import subprocess
        subprocess.Popen([sys.executable, os.path.join(os.path.dirname(os.path.abspath(__file__)), "RAIO.pyw")])
        return 0
    if cmd == "quit":
        if not client.up():
            print("RAIO is not running")
            return 0
        res = client.call("POST", "/api/quit", {}, actor="cli", autostart=False)
    elif cmd == "status":
        res = client.call("GET", "/api/status", actor="cli")
    elif cmd == "ensure":
        res = client.call("POST", "/api/services/ensure", {"names": [x for x in rest if "=" not in x] or None},
                          actor="cli", timeout=60)
    elif cmd == "projects":
        res = client.call("GET", "/api/projects", actor="cli")
    elif cmd == "submit":
        res = client.call("POST", "/api/submit", a, actor="cli", timeout=600)
    elif cmd == "feedback":
        res = client.call("GET", f"/api/versions/{quote(str(a['version']), safe='/')}/feedback", actor="cli")
        print(res["markdown"])
        return 0
    elif cmd == "resolve":
        res = client.call("PATCH", f"/api/notes/{a['note']}", {"status": "resolved", "reply": a.get("reply", "")}, actor="cli")
    elif cmd == "call":
        res = client.call(rest[0].upper(), rest[1], kv(rest[2:]) or None, actor="cli")
    else:
        print(f"unknown command {cmd!r}\n{__doc__}")
        return 1
    print(json.dumps(res, indent=1, ensure_ascii=False, default=str))
    return 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    try:
        sys.exit(main(sys.argv[1:]))
    except client.RaioError as e:
        print(f"RAIO: {e}", file=sys.stderr)
        sys.exit(1)
