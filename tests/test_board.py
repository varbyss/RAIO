"""The built-in video board (was Sceneboard): import, add (yt-dlp stubbed), links, edits, statuses, delete, and the
old Sceneboard API on a test port. Temp folders only."""
import json
import os
import shutil
import sys
import tempfile
import unittest
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from raio import config  # noqa: E402

TMP = tempfile.mkdtemp(prefix="raio_board_")
OLD = os.path.join(TMP, "sceneboard")


def fake_fetch(url, timeout=45):
    vid = url.rsplit("/", 1)[-1].replace("watch?v=", "")[-11:]
    if vid.startswith("BAD"):
        return {"ok": False, "url": url, "error": "Private video", "kind": "gone"}
    return {"ok": True, "url": url, "data": {"id": vid, "videoId": vid, "url": "https://www.youtube.com/shorts/" + vid,
            "title": "T " + vid, "description": "", "categories": [], "tags": ["a"], "thumbnail": "", "uploadIso": "2026-11-20T12:00:00+00:00",
            "views": 1000, "likes": 50, "comments": 3, "channel": "C", "channelId": "UC1", "duration": 15, "isShorts": True}}


class BoardTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.old = (config.DATA, config.CONFIG_PATH, config._cfg)
        config.DATA = os.path.join(TMP, "data")
        config.CONFIG_PATH = os.path.join(config.DATA, "config.json")
        config._cfg = None
        config.load()
        os.makedirs(os.path.join(OLD, "media", "thumbs"))
        os.makedirs(os.path.join(OLD, "downloads"))
        with open(os.path.join(OLD, "media", "thumbs", "AAAAAAAAAAA.jpg"), "wb") as fh:
            fh.write(b"\xff\xd8jpg")
        old = {"ideas": [dict(fake_fetch("AAAAAAAAAAA")["data"], status="todo", note="plan", statLog=[], addedAt="2026-11-20T00:00:00Z")],
               "videos": [], "links": [], "compare": [],
               "settings": {"statuses": {"ideas": [{"id": "todo", "label": "To do", "color": "#111"}, {"id": "done", "label": "Done", "color": "#222"}],
                                         "videos": [{"id": "draft", "label": "Draft", "color": "#333"}]}, "shortsThreshold": 75}}
        with open(os.path.join(OLD, "data.json"), "w", encoding="utf-8") as fh:
            json.dump(old, fh)
        config.save({"board": {"downloads_dir": os.path.join(OLD, "downloads")}})
        from raio import board, db
        db.init(os.path.join(TMP, "b.db"))
        board.fetch_one = fake_fetch
        cls.board = board

    @classmethod
    def tearDownClass(cls):
        config.DATA, config.CONFIG_PATH, config._cfg = cls.old
        shutil.rmtree(TMP, ignore_errors=True)

    def test_1_import_and_ops(self):
        b = self.board
        r = b.import_from_sceneboard(OLD)
        self.assertEqual((r["ideas"], r["videos"], r["thumbs"]), (1, 0, 1))
        self.assertTrue(b.thumb_path("AAAAAAAAAAA"))
        # add a video and link it to the idea in one call: the idea moves from the first status to the last
        res = b.add_card("videos", "https://www.youtube.com/shorts/BBBBBBBBBBB", note="what changed", idea_id="AAAAAAAAAAA")
        self.assertTrue(res["created"] and res["linked"])
        data = b.load()
        self.assertEqual(data["ideas"][0]["status"], "done")
        self.assertEqual(data["links"][0]["note"], "what changed")
        with self.assertRaises(b.BoardError):                      # the same video can't sit on both shelves
            b.add_card("ideas", "BBBBBBBBBBB")
        # a failed fetch: the agent API raises, the paste box keeps a partial card
        with self.assertRaises(b.BoardError):
            b.add_card("ideas", "BADBADBAD01")
        p = b.add_card("ideas", "BADBADBAD01", keep_partial=True)
        self.assertTrue(p["partial"])
        self.assertIn("Private", p["card"]["fetchError"])
        # edits, statuses, delete
        b.edit_card("AAAAAAAAAAA", {"note": "new plan", "hidden": True, "customTags": ["t1"]})
        with self.assertRaises(b.BoardError):
            b.edit_card("AAAAAAAAAAA", {"views": 5})
        b.set_settings({"statuses": {"ideas": [{"id": "todo", "label": "To do", "color": "#111"}]}})
        self.assertEqual(b.load()["ideas"][-1]["status"], "todo")     # cards on a removed status move to the first one
        b.unlink("AAAAAAAAAAA", "BBBBBBBBBBB")
        self.assertEqual(b.load()["links"], [])
        b.link("AAAAAAAAAAA", "BBBBBBBBBBB", "again")
        b.delete_card("BBBBBBBBBBB")
        self.assertEqual((len(b.load()["videos"]), b.load()["links"]), (0, []))
        self.assertTrue(os.listdir(config.data_dir("board_backups")))
        self.assertIn("IDEAS", b.export_stats_txt())

    def test_2_old_api(self):
        from raio import compat
        srv = compat._Server(("127.0.0.1", 0), compat.Handler)
        import threading
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        port = srv.server_address[1]
        base = f"http://127.0.0.1:{port}"
        try:
            r = json.load(urllib.request.urlopen(base + "/api/cards?shelf=ideas&full=1"))
            self.assertTrue(r["ok"])
            self.assertEqual(r["cards"][0]["shelf"], "ideas")
            card = json.load(urllib.request.urlopen(base + "/api/cards/AAAAAAAAAAA"))["card"]
            self.assertIn("media", card)
            req = urllib.request.Request(base + "/api/ideas", data=json.dumps({"url": "https://youtu.be/CCCCCCCCCCC", "note": "n"}).encode(),
                                         headers={"Content-Type": "application/json"}, method="POST")
            r = json.load(urllib.request.urlopen(req))
            self.assertTrue(r["created"])
            req = urllib.request.Request(base + "/api/data", data=b"{}", method="POST")
            with self.assertRaises(urllib.error.HTTPError) as cm:
                urllib.request.urlopen(req)
            self.assertEqual(cm.exception.code, 410)
            req = urllib.request.Request(base + "/api/cards", headers={"Origin": "https://evil.example"})
            with self.assertRaises(urllib.error.HTTPError) as cm:
                urllib.request.urlopen(req)
            self.assertEqual(cm.exception.code, 403)
        finally:
            srv.shutdown()
            srv.server_close()


if __name__ == "__main__":
    unittest.main()
