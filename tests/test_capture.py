"""Extension pairing/auth, capture storage, the Obsidian Studio block, and the time-range maths.
Runs on its own temp data folder and a temp vault (never the real ones)."""
import json
import os
import sys
import tempfile
import time
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from raio import config  # noqa: E402

TMP = tempfile.mkdtemp(prefix="raio_cap_")


class CaptureTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.old = (config.DATA, config.CONFIG_PATH, config._cfg)
        config.DATA = os.path.join(TMP, "data")
        config.CONFIG_PATH = os.path.join(config.DATA, "config.json")
        config._cfg = None
        vault = os.path.join(TMP, "vault")
        os.makedirs(os.path.join(vault, "Claude", "Videos"))
        cls.note = os.path.join(vault, "Claude", "Videos", "A test video (abcdefghijk).md")
        with open(cls.note, "w", encoding="utf-8") as fh:
            fh.write("---\ntitle: x\n---\n\n# A test video\n\n## Stat log\n| a |\n\n## My notes\n- keep me\n")
        config.load()
        config.save({"obsidian": {"vault": vault, "videos_dir": r"Claude\Videos"}})
        from raio import db
        db.init(os.path.join(TMP, "cap.db"))

    @classmethod
    def tearDownClass(cls):
        config.DATA, config.CONFIG_PATH, config._cfg = cls.old

    def test_pairing(self):
        from raio import capture
        code = capture.pair_start()["code"]
        with self.assertRaises(PermissionError):
            capture.pair_finish(code, "https://evil.example")
        with self.assertRaises(PermissionError):
            capture.pair_finish("000000" if code != "000000" else "111111", "chrome-extension://abc")
        key = capture.pair_finish(code, "chrome-extension://abc")["key"]
        self.assertTrue(capture.ext_key_ok("chrome-extension://abc", key))
        self.assertTrue(capture.ext_key_ok("", key))                       # GETs carry no Origin
        self.assertFalse(capture.ext_key_ok("chrome-extension://other", key))
        self.assertFalse(capture.ext_key_ok("chrome-extension://abc", "nope"))
        with self.assertRaises(PermissionError):                          # a code works once
            capture.pair_finish(code, "chrome-extension://abc")
        capture.unpair("chrome-extension://abc")
        self.assertFalse(capture.ext_key_ok("", key))

    def test_capture_writes_studio_block_and_keeps_my_notes(self):
        from raio import capture
        capture._resync = lambda vid: None                                  # no Sceneboard in tests
        body = {"platform": "youtube", "page": "engagement", "video_id": "abcdefghijk",
                "metrics": {"views": 1000, "engaged_views": 600, "stayed_to_watch_pct": 70.5, "traffic_sources": {"Shorts feed": 95}},
                "series": {"retention": [[0, 150], [3, 120], [6, 100], [9, 90], [12, 80]]}}
        r = capture.capture(body)
        self.assertEqual(r["obsidian"], self.note)
        capture.capture({**body, "page": "overview", "metrics": {"views": 1100, "likes": 12}})
        text = open(self.note, encoding="utf-8").read()
        self.assertEqual(text.count("## Studio stats"), 1)
        self.assertIn("| 2", text)                                         # a dated row
        self.assertIn("1,100", text)                                       # newest capture wins for the day
        self.assertIn("70.5", text)
        self.assertIn("0:12 → 80%", text)
        self.assertTrue(text.rstrip().endswith("- keep me"))
        self.assertLess(text.index("## Studio stats"), text.index("## My notes"))
        latest = capture.latest_by_video()["abcdefghijk"]
        self.assertEqual((latest["views"], latest["engaged_views"], latest["likes"]), (1100, 600, 12))
        with self.assertRaises(ValueError):
            capture.capture({"video_id": "not-an-id!"})


class StatsMathTests(unittest.TestCase):
    def test_value_at_and_points(self):
        from raio import stats
        card = {"uploadIso": "2026-11-20T00:00:00+00:00",
                "statLog": [{"at": "2026-11-21T00:00:00Z", "views": 100}, {"at": "2026-11-23T00:00:00Z", "views": 300}]}
        up = time.mktime(time.strptime("2026-11-20", "%Y-%m-%d")) - time.timezone
        pts = stats.points(card)
        self.assertEqual(pts[0][1], 0)
        mid = pts[1][0] + 86400
        self.assertAlmostEqual(stats.value_at(pts, mid), 200)
        self.assertIsNone(stats.value_at(pts, pts[-1][0] + 10))           # after the last sync: unknown
        self.assertEqual(stats._last_known(pts, pts[-1][0] + 10), 300)
        # a Studio curve adds hourly points and stays monotonic
        curve = [[(pts[1][0] + h * 3600) * 1000, 100 + h * 5 - (3 if h == 4 else 0)] for h in range(10)]
        pts2 = stats.points(card, curve)
        vals = [v for _, v in pts2]
        self.assertEqual(vals, sorted(vals))
        self.assertGreater(len(pts2), len(pts))
        void = up


if __name__ == "__main__":
    unittest.main()
