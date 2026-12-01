from datetime import datetime, timezone
from pathlib import Path
import tempfile
import unittest

from prototype_scout import CADENCE, MONTH, recommendation, run_scout
from runtime import Failure, read_json


class ScoutTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name) / "scout"
        self.folder.mkdir()
        self.scratch = Path(tmp.name)
        self.now = datetime(2026, 12, 1, tzinfo=timezone.utc).timestamp()
        self.url = "https://www.instagram.com/reel/Valid_1/"
        self.row = {"url": self.url, "tags": ["Диаспора", "not allowed"], "views": 9999999}
        self.info = {"webpage_url": self.url, "timestamp": self.now-86400, "uploader_id": "example",
                     "description": "Armenian diaspora", "view_count": 11000, "like_count": 600}

    def run_at(self, now=None, **kw):
        opts = {"now": self.now if now is None else now, "logged_in": True,
                "find": lambda *_: [self.row, self.row], "observe": lambda *_: self.info}
        opts.update(kw)
        run_scout(self.folder, self.scratch, lambda: None, **opts)

    def test_fresh_public_metadata_and_shared_schedule(self):
        seen = []
        self.run_at(observe=lambda _, url, __: seen.append(url) or self.info)
        self.assertEqual(seen, [self.url])
        items = read_json(self.folder / "reel-prototypes.json")
        self.assertEqual([(x["views"], x["tags"]) for x in items], [(11000, ["Диаспора"])])
        self.run_at(now=self.now+CADENCE-1, find=self.fail)
        self.run_at(now=self.now+CADENCE, find=lambda *_: [])
        self.assertEqual(read_json(self.folder / "status.json")["status"], "empty")

    def test_failure_preserves_previous_snapshot_and_cadence(self):
        self.run_at()
        previous = (self.folder / "reel-prototypes.json").read_bytes()
        def fail(*_): raise Failure("quota")
        self.run_at(now=self.now+CADENCE, find=fail)
        self.assertEqual(read_json(self.folder / "status.json")["status"], "quota")
        self.assertEqual((self.folder / "reel-prototypes.json").read_bytes(), previous)
        self.run_at(now=self.now+CADENCE+60, find=self.fail)

    def test_waiting_for_account_does_not_start_search(self):
        self.run_at(logged_in=False, find=self.fail)
        self.assertEqual(read_json(self.folder / "status.json")["status"], "auth_required")
        self.run_at(now=self.now+300)
        self.assertEqual(read_json(self.folder / "status.json")["status"], "ready")

    def test_unverified_search_recommendations_never_import(self):
        for changes in ({"timestamp": self.now-MONTH-1}, {"uploader_id": "mosarmclub"},
                        {"description": "London museum"}, {"webpage_url": "https://example.org"},
                        {"view_count": None, "like_count": None}):
            self.assertIsNone(recommendation(self.row, {**self.info, **changes}, self.now))
        def bad(*_): self.fail("untrusted link should never be fetched")
        self.run_at(find=lambda *_: [{"url": "https://instagram.com.example.org/reel/x01/"}], observe=bad)
        self.assertEqual(read_json(self.folder / "reel-prototypes.json"), [])

    def test_metadata_unavailable_retains_last_good(self):
        self.run_at()
        self.run_at(now=self.now+CADENCE, observe=lambda *_: None)
        self.assertEqual(read_json(self.folder / "status.json")["status"], "unavailable")
        self.assertEqual(len(read_json(self.folder / "reel-prototypes.json")), 1)
