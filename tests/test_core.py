"""RAIO tests. Run: py -m unittest discover -s tests   (from the RAIO folder)

Everything runs in a temp folder: its own config, DB, media store and a tiny generated project with a 2 s test video,
so the real data/ and the real projects are never touched."""
import http.client
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from raio import config  # noqa: E402

TMP = tempfile.mkdtemp(prefix="raio_test_")
config.DATA = os.path.join(TMP, "data")
config.CONFIG_PATH = os.path.join(config.DATA, "config.json")
PROJECTS = os.path.join(TMP, "projects")
PJ = os.path.join(PROJECTS, "P99_Test_Project")

from raio import db, projects, review, server  # noqa: E402
import raio_timeline as rt  # noqa: E402
import raio_mcp  # noqa: E402

FPS = 60


def make_video(path, seconds=2, color="red"):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    subprocess.run([config.ffmpeg(), "-v", "error", "-y", "-f", "lavfi", "-i",
                    f"testsrc2=size=180x320:rate={FPS}:duration={seconds}", "-f", "lavfi", "-i",
                    f"color=c={color}:size=16x16:rate={FPS}:duration={seconds}", "-filter_complex",
                    "[0][1]overlay=5:5", "-c:v", "libx264", "-pix_fmt", "yuv420p", path], check=True)


def setUpModule():
    os.makedirs(os.path.join(PJ, "edit"), exist_ok=True)
    os.makedirs(os.path.join(PJ, "blend"), exist_ok=True)
    os.makedirs(os.path.join(PJ, "scripts"), exist_ok=True)
    for lv in (1, 2):
        open(os.path.join(PJ, "blend", f"P99_L{lv}.blend"), "wb").close()
    os.makedirs(os.path.join(PROJECTS, "_funnel"), exist_ok=True)
    make_video(os.path.join(PJ, "edit", "P99_final_Short_9x16.mp4"))
    config._cfg = None
    config.load()
    config.save({"project_roots": [PROJECTS], "write_review_md": True})
    db.init(os.path.join(TMP, "test.db"))
    projects.scan()


def tearDownModule():
    shutil.rmtree(TMP, ignore_errors=True)


def timeline():
    # 2 s at 60 fps = 120 frames: L1 f10-69 (60) + L2 f100-159 (60)
    tl = rt.from_edl("P99", [(1, 10, 69), (2, 100, 159)], item="final_short_9x16", fps=FPS, size=(180, 320),
                     frames="renders/L{lv}/f_%04d.png", blend="blend/P99_L{lv}.blend")
    return tl.to_dict()


class TimelineTests(unittest.TestCase):
    def test_validate_and_map(self):
        tl = timeline()
        probs = rt.validate(tl, 120, PJ)
        self.assertTrue(all("first source frame" in p for p in probs), probs)   # renders don't exist, blends do
        self.assertEqual(rt.validate(tl, 150), ["the video has 150 frames, the timeline 120"])
        m = rt.map_frame(tl, 75)
        self.assertEqual((m["level"], m["src_frame"], m["blend"]), ("L2", 115, "blend/P99_L2.blend"))
        self.assertEqual(rt.map_frame(tl, 0)["src_frame"], 10)
        self.assertIsNone(rt.map_frame(tl, 120))
        self.assertEqual(rt.find_src(tl, "L2", 115), 75)

    def test_validate_gap(self):
        tl = timeline()
        tl["clips"][1]["start"] = 61
        self.assertTrue(any("gap or overlap" in p for p in rt.validate(tl)))

    def test_diff_and_edl(self):
        old = timeline()["clips"]
        new = json.loads(json.dumps(old))[::-1]
        new[1]["source"]["in"] = 20
        new, total = rt.restack(new)
        self.assertEqual(total, 110)
        ops = rt.diff(old, new)
        self.assertIn({"op": "trim", "clip": "c0", "level": "L1", "field": "in", "from": 10, "to": 20}, ops)
        self.assertTrue(any(o["op"] == "move" for o in ops))
        self.assertEqual(rt.edl_of(new), [[2, 100, 159], [1, 20, 69]])

    def test_read_edl_without_running(self):
        script = os.path.join(PJ, "scripts", "p99_montage.py")
        with open(script, "w") as fh:
            fh.write("import does_not_exist\nraise SystemExit('never run me')\nEDL = [(2, 5, 9), (1, 1, 4)]\n")
        self.assertEqual(rt.read_edl(script), [(2, 5, 9), (1, 1, 4)])
        tl = rt.guess_from_script(script)
        self.assertEqual(tl.d["project"], "P99")
        self.assertEqual(tl.d["clips"][0]["source"]["blend"], "blend/P99_L2.blend")


class ReviewTests(unittest.TestCase):
    def test_full_loop(self):
        src = os.path.join(PJ, "edit", "P99_final_Short_9x16.mp4")
        r = review.submit("P99", None, src, timeline(), {"jobs": [{"blend": "blend/P99_L1.blend", "frames": "10-69",
                          "settings": {"output": "renders/L1/f_"}}]}, "first cut", actor="claude")
        self.assertEqual((r["n"], r["item"], r["timeline"]), (1, "final_short_9x16", True))
        self.assertTrue(os.path.exists(os.path.join(config.DATA, "media", "P99", "final_short_9x16", "v1.mp4")))
        with self.assertRaises(review.Conflict):
            review.submit("P99", None, src, timeline(), actor="claude")
        v1 = r["version"]

        # notes map to level / blend / source frame (frame 75 = L2 src 115)
        n = review.add_note(v1, 75 / FPS, "camera dips", tag="camera", still=False)
        self.assertEqual(n["frame0"], 75)
        m = json.loads(n["mapping_json"])[0]
        self.assertEqual((m["level"], m["src_frame"]), ("L2", 115))
        rng = review.add_note(v1, 50 / FPS, "too loud", t1=70 / FPS, tag="sound", severity="nice", still=False)
        maps = json.loads(rng["mapping_json"])
        self.assertEqual([(x["level"], x["src_frame"], x.get("src_frame_end")) for x in maps],
                         [("L1", 60, 69), ("L2", 100, 110)])
        with self.assertRaises(ValueError):
            review.add_note(v1, 1, "x", tag="nope", still=False)

        # the AI can't give verdicts, can't delete; the user can
        with self.assertRaises(PermissionError):
            review.set_verdict(v1, "approved", actor="claude")
        with self.assertRaises(PermissionError):
            review.delete_note(n["id"], actor="claude")

        # queue refused before approval
        with self.assertRaises(review.Conflict):
            review.queue_brm(v1, actor="claude")

        review.set_verdict(v1, "changes", "L2 needs work")
        self.assertEqual([i["version"] for i in review.inbox()], [v1])
        md = review.feedback(v1, mark_read=True)
        self.assertIn("changes requested", md)
        self.assertIn("L2 · blend/P99_L2.blend · src f115", md)
        self.assertIn("L2 needs work", md)
        self.assertEqual(review.inbox(), [])
        self.assertTrue(os.path.exists(os.path.join(PJ, "review", "final_short_9x16_v1.md")))

        # the AI resolves one note; the other carries over to v2 at the same source frame
        review.update_note(rng["id"], actor="claude", status="resolved", reply="stems -3 dB")
        make_video(os.path.join(PJ, "edit", "P99_v2.mp4"), color="blue")
        tl2 = rt.from_edl("P99", [(2, 100, 159), (1, 10, 69)], fps=FPS, size=(180, 320),
                          blend="blend/P99_L{lv}.blend").to_dict()   # L2 now first: src 115 is at frame 15
        r2 = review.submit("P99", "final_short_9x16", os.path.join(PJ, "edit", "P99_v2.mp4"), tl2, message="v2")
        self.assertEqual((r2["n"], r2["carried_notes"]), (2, 1))
        carried = review.notes_of(r2["version"])
        self.assertEqual(len(carried), 1)
        self.assertEqual((carried[0]["frame0"], carried[0]["mapping"][0]["src_frame"]), (15, 115))
        self.assertIn("Resolved on v1", review.feedback(r2["version"]))
        self.assertEqual(review.resolve_version("P99/final_short_9x16/latest"), r2["version"])
        self.assertEqual(review.resolve_version("P99/final_short_9x16/1"), v1)

        # notes can be moved and resized on the strip: frames and source mapping follow
        mv = review.add_note(r2["version"], 10 / FPS, "move me", still=False)
        moved = review.update_note(mv["id"], t0=70 / FPS)
        self.assertEqual((moved["frame0"], moved["mapping"][0]["level"], moved["mapping"][0]["src_frame"]), (70, "L1", 20))
        span = review.update_note(mv["id"], t1=80 / FPS)
        self.assertEqual((span["frame0"], span["frame1"]), (70, 80))
        back = review.update_note(mv["id"], t1=None)
        self.assertIsNone(back["t1"])
        review.delete_note(mv["id"])

        # proposals
        p = review.add_proposal(r2["version"], [tl2["clips"][1], tl2["clips"][0]])
        self.assertEqual(p["edl"], [[1, 10, 69], [2, 100, 159]])
        self.assertIn("Edit proposal", review.feedback(r2["version"]))

    def test_strike_recover(self):
        p = projects.strike("P99", "test")
        self.assertEqual(p["state"], "struck")
        self.assertTrue(os.path.isdir(PJ))
        self.assertEqual([x["id"] for x in projects.listing("struck")], ["P99"])
        self.assertEqual(projects.recover("P99")["state"], "active")

    def test_scan_skips_underscore(self):
        self.assertNotIn("_funnel", [p["id"] for p in projects.listing("all")])


class ZHttpTests(unittest.TestCase):  # runs after ReviewTests (needs a version)
    @classmethod
    def setUpClass(cls):
        cls.srv = server.make_server(port=0)
        cls.port = cls.srv.server_address[1]
        config._cfg["port"] = cls.port
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()
        cls.srv.server_close()

    def req(self, method, path, body=None, headers=None, host=None):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        h = {"Host": host or f"127.0.0.1:{self.port}", "Content-Type": "application/json"}
        h.update(headers or {})
        c.request(method, path, None if body is None else json.dumps(body), h)
        r = c.getresponse()
        data = r.read()
        c.close()
        return r.status, dict(r.getheaders()), data

    def tok(self):
        return {"X-RAIO-Token": config.load()["token"]}

    def test_guards(self):
        self.assertEqual(self.req("GET", "/api/ping")[0], 200)
        self.assertEqual(self.req("GET", "/api/projects")[0], 401)
        self.assertEqual(self.req("GET", "/api/projects", headers=self.tok())[0], 200)
        self.assertEqual(self.req("GET", "/api/ping", host="evil.example:80")[0], 403)
        self.assertEqual(self.req("POST", "/api/quit", {}, {**self.tok(), "Origin": "https://evil.example"})[0], 403)
        self.assertEqual(self.req("GET", "/api/nope", headers=self.tok())[0], 404)
        st, _, body = self.req("POST", "/api/submit", {"project": "P99"}, self.tok())
        self.assertEqual((st, json.loads(body)["error"]), (400, "missing path"))

    def test_index_has_token_and_media_needs_cookie(self):
        st, hd, body = self.req("GET", "/")
        self.assertEqual(st, 200)
        self.assertIn(config.load()["token"].encode(), body)
        cookie = hd["Set-Cookie"].split(";")[0]
        vid = db.one("SELECT id FROM versions ORDER BY id LIMIT 1")
        if not vid:
            self.skipTest("no version yet")
        self.assertEqual(self.req("GET", f"/media/version/{vid['id']}")[0], 401)
        st, hd, body = self.req("GET", f"/media/version/{vid['id']}", headers={"Cookie": cookie, "Range": "bytes=0-99"})
        self.assertEqual((st, len(body)), (206, 100))
        self.assertTrue(hd["Content-Range"].startswith("bytes 0-99/"))

    def test_ai_cannot_change_settings(self):
        st, _, _ = self.req("POST", "/api/settings", {"port": 1}, {**self.tok(), "X-RAIO-Actor": "claude"})
        self.assertEqual(st, 403)


class McpTests(unittest.TestCase):
    def test_initialize_and_list(self):
        init = raio_mcp.handle({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18"}})
        self.assertEqual(init["serverInfo"]["name"], "raio")
        tools = raio_mcp.handle({"jsonrpc": "2.0", "id": 2, "method": "tools/list"})["tools"]
        names = {t["name"] for t in tools}
        self.assertTrue({"raio_status", "raio_submit", "raio_feedback", "raio_resolve_note", "raio_queue_brm"} <= names)
        for t in tools:
            self.assertEqual(t["inputSchema"]["type"], "object")
        self.assertIsNone(raio_mcp.handle({"jsonrpc": "2.0", "method": "notifications/initialized"}))


if __name__ == "__main__":
    unittest.main()
