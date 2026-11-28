"""RAIO MCP server for Claude Code (stdio, JSON-RPC 2.0, stdlib only).

    claude mcp add raio -s user -- py "E:\\Sacred\\ai slop\\RAIO\\raio_mcp.py"

Starts RAIO headless if it isn't running. See docs/CLAUDE.md for the review loop."""
import json
import os
import sys
import traceback
from urllib.parse import quote

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from raio import client  # noqa: E402

PROTOCOL = "2025-06-18"


def S(props=None, required=None):
    return {"type": "object", "properties": props or {}, "required": required or []}


STR, NUM, BOOL, OBJ = {"type": "string"}, {"type": "number"}, {"type": "boolean"}, {"type": "object"}
VER = {"type": ["string", "integer"], "description": "version id, or 'PROJECT/item/latest', or 'PROJECT/item/3'"}


def _v(a):
    return quote(str(a["version"]), safe="/")


TOOLS = {
    "raio_status": ("Services (BRM, Sceneboard), the inbox (reviewed versions the AI has not read yet), versions "
                    "waiting for the user's review. Call this first in a session.",
                    S(), lambda a: client.call("GET", "/api/status")),
    "raio_ensure_services": ("Start BRM and/or Sceneboard if they are down and wait until they answer.",
                             S({"names": {"type": "array", "items": STR, "description": "brm, sceneboard (default both)"}}),
                             lambda a: client.call("POST", "/api/services/ensure", {"names": a.get("names")}, timeout=60)),
    "raio_projects": ("List projects with counts (versions, open notes, last verdict).",
                      S({"state": {"type": "string", "enum": ["active", "struck", "all"]}}),
                      lambda a: client.call("GET", f"/api/projects?state={a.get('state', 'active')}")),
    "raio_project": ("One project: items, every version, files in edit/ not submitted yet.",
                     S({"project": STR}, ["project"]), lambda a: client.call("GET", f"/api/projects/{quote(a['project'])}")),
    "raio_submit": ("Submit a cut for the user's review. Always pass `timeline` (object or path to timeline.json, see "
                    "raio_timeline.py) for montages so notes map to level/.blend/source frame. `render_spec` = what BRM "
                    "renders if approved. `message` = what changed since the last version.",
                    S({"project": STR, "item": {"type": "string", "description": "item key, e.g. final_short_9x16 (default: from the file name)"},
                       "path": STR, "timeline": {"type": ["object", "string"]}, "render_spec": OBJ, "message": STR},
                      ["project", "path"]),
                    lambda a: client.call("POST", "/api/submit", a, timeout=600)),
    "raio_feedback": ("The user's review of a version as one document: verdict, general notes, every open note with "
                      "time, output frame, clip, level, .blend and source frame, still image path, edit proposals "
                      "(EDL). Marks the version as read.",
                      S({"version": VER, "format": {"type": "string", "enum": ["md", "json"]}}, ["version"]),
                      lambda a: client.call("GET", f"/api/versions/{_v(a)}/feedback?format={a.get('format', 'md')}")),
    "raio_version": ("A version in full (timeline, notes, proposals, render spec, BRM jobs).",
                     S({"version": VER}, ["version"]), lambda a: client.call("GET", f"/api/versions/{_v(a)}")),
    "raio_resolve_note": ("Mark a note fixed, with a one-line reply naming the change.",
                          S({"note": {"type": "integer"}, "reply": STR, "in_version": {"type": "integer"}}, ["note", "reply"]),
                          lambda a: client.call("PATCH", f"/api/notes/{a['note']}",
                                                {"status": "resolved", "reply": a["reply"], "in_version": a.get("in_version")})),
    "raio_reply": ("Reply to a note without resolving it (e.g. why it was not changed). The user decides.",
                   S({"note": {"type": "integer"}, "reply": STR}, ["note", "reply"]),
                   lambda a: client.call("PATCH", f"/api/notes/{a['note']}", {"reply": a["reply"]})),
    "raio_add_note": ("Add a note to a version yourself (e.g. a problem you found in your own check).",
                      S({"version": VER, "t0": NUM, "t1": NUM, "text": STR, "tag": STR, "severity": STR}, ["version", "t0", "text"]),
                      lambda a: client.call("POST", f"/api/versions/{_v(a)}/notes",
                                            {k: a[k] for k in ("t0", "t1", "text", "tag", "severity") if k in a})),
    "raio_proposal": ("Mark a user's edit proposal applied or dropped, with a reply.",
                      S({"proposal": {"type": "integer"}, "status": {"type": "string", "enum": ["applied", "dropped"]},
                         "reply": STR}, ["proposal", "status"]),
                      lambda a: client.call("PATCH", f"/api/proposals/{a['proposal']}", {"status": a["status"], "reply": a.get("reply")})),
    "raio_queue_brm": ("Send an APPROVED version's render_spec to BRM. Refused unless the user approved it.",
                       S({"version": VER}, ["version"]),
                       lambda a: client.call("POST", f"/api/versions/{_v(a)}/queue", {}, timeout=300)),
    "raio_brm_status": ("BRM status and its jobs, each tagged with its RAIO project/version.",
                        S(), lambda a: {"status": client.call("GET", "/api/brm/status"),
                                        "jobs": client.call("GET", "/api/brm/jobs")["jobs"]}),
    "raio_log": ("The activity log (what the user, Claude and RAIO did).",
                 S({"limit": {"type": "integer"}}), lambda a: client.call("GET", f"/api/activity?limit={a.get('limit', 50)}")),
}


def handle(msg):
    mid, method, params = msg.get("id"), msg.get("method"), msg.get("params") or {}
    if method == "initialize":
        return {"protocolVersion": params.get("protocolVersion") or PROTOCOL,
                "capabilities": {"tools": {}}, "serverInfo": {"name": "raio", "version": "0.1.0"},
                "instructions": "RAIO is the user's review tool. Loop: raio_status -> raio_submit (with timeline) -> "
                                "wait for the user's verdict -> raio_feedback -> fix -> raio_resolve_note per note -> "
                                "submit the next version. Queue in BRM only an approved version."}
    if method == "tools/list":
        return {"tools": [{"name": n, "description": d, "inputSchema": s} for n, (d, s, _) in TOOLS.items()]}
    if method == "tools/call":
        name, args = params.get("name"), params.get("arguments") or {}
        if name not in TOOLS:
            return {"content": [{"type": "text", "text": f"unknown tool {name}"}], "isError": True}
        try:
            res = TOOLS[name][2](args)
            text = res["markdown"] if isinstance(res, dict) and set(res) == {"markdown"} else \
                json.dumps(res, indent=1, ensure_ascii=False, default=str)
            return {"content": [{"type": "text", "text": text}]}
        except client.RaioError as e:
            return {"content": [{"type": "text", "text": f"RAIO: {e}"}], "isError": True}
        except Exception as e:  # noqa: BLE001
            return {"content": [{"type": "text", "text": f"{e!r}\n{traceback.format_exc()[-800:]}"}], "isError": True}
    if method == "ping":
        return {}
    if mid is None:
        return None
    raise LookupError(method)


def main():
    stdin = sys.stdin.buffer
    out = sys.stdout.buffer
    for line in stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line.decode("utf-8"))
        except ValueError:
            continue
        mid = msg.get("id")
        try:
            res = handle(msg)
            if mid is None:
                continue
            reply = {"jsonrpc": "2.0", "id": mid, "result": res}
        except LookupError as e:
            reply = {"jsonrpc": "2.0", "id": mid, "error": {"code": -32601, "message": f"method not found: {e}"}}
        except Exception as e:  # noqa: BLE001
            reply = {"jsonrpc": "2.0", "id": mid, "error": {"code": -32603, "message": repr(e)}}
        out.write((json.dumps(reply, ensure_ascii=False) + "\n").encode("utf-8"))
        out.flush()


if __name__ == "__main__":
    main()
