from datetime import datetime, timezone
from pathlib import Path
import tempfile
import unittest

from prototype_scout import MONTH, RETRY, iso, recommendation, run_scout
from runtime import Failure, atomic_json, read_json


def utc(day, hour=7):
    return datetime(2026, 12, day, hour, tzinfo=timezone.utc).timestamp()


class ScoutTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.scratch = Path(tmp.name)
        self.folder = self.scratch / "scout"
        self.folder.mkdir()
        self.state = self.folder / "status.json"
        self.feed = self.folder / "reel-prototypes.json"
        self.now = utc(1, 12)
        self.url = "https://www.instagram.com/reel/Valid_1/"
        self.row = {"url": self.url, "tags": ["Диаспора", "not allowed"], "views": 9999999}
        self.info = {"webpage_url": self.url, "timestamp": self.now - 86400, "uploader_id": "example",
                     "description": "Armenian diaspora", "view_count": 11000, "like_count": 600,
                     "comment_count": 0, "save_count": -2, "repost_count": 320}

        self.info["peerReels"] = [{"author":"example","code":f"Other_{i}","views":3500,"likes":130,
                                  "published":self.info["timestamp"]-100-i} for i in range(8)]

    def candidates(self, *ids):
        return [{**self.row, "url": f"https://www.instagram.com/reel/Valid_{i}/"} for i in ids]

    def run_at(self, now=None, **kw):
        opts = {"now": self.now if now is None else now, "logged_in": True, "fallback": lambda *_: [], "cache": lambda *_: [],
                "find": lambda *_: [self.row, self.row],
                "observe": lambda _, url, __: {**self.info, "webpage_url": url}}
        opts.update(kw)
        run_scout(self.folder, self.scratch, lambda: None, **opts)
        return read_json(self.state)

    def test_one_pilot_then_top_three_on_each_calendar_day(self):
        def observe(_, url, __):
            return {**self.info, "webpage_url": url, "view_count": int(url[-2]) * 10000}

        def run_batch(ts, *ids):
            return self.run_at(ts, find=lambda *_: self.candidates(*ids), observe=observe)

        atomic_json(self.state, {"status": "ready", "nextRunAt": iso(utc(7))})  # legacy 72h state
        pilot = run_batch(self.now, 1, 2, 3, 4)
        self.assertEqual([i["views"] for i in read_json(self.feed)], [40000, 30000, 20000])
        self.assertEqual((pilot["nextRunAt"], pilot["deliveredCount"]), (iso(utc(3)), 3))
        self.run_at(utc(3)-1, find=self.fail)
        thursday = run_batch(utc(3), 4, 5, 6, 7)
        self.assertEqual(thursday["nextRunAt"], iso(utc(5)))
        self.run_at(utc(5)-1, find=self.fail)
        saturday = run_batch(utc(5), 7, 1, 8, 9)
        self.assertEqual(saturday["nextRunAt"], iso(utc(10)))
        self.assertEqual(len({i["url"] for i in read_json(self.feed)}), 9)

    def test_new_install_on_thursday_before_ten_waits_and_delivers_one_batch(self):
        state = self.run_at(utc(3)-60, find=self.fail)
        self.assertEqual(state["nextRunAt"], iso(utc(3)))
        self.run_at(utc(3), find=lambda *_: self.candidates(1, 2, 3))
        self.run_at(utc(3)+1, find=self.fail)
        self.assertEqual(len(read_json(self.feed)), 3)

    def test_partial_retry_excludes_delivered_and_rejected_and_uses_remaining_capacity(self):
        observed = []
        def observe(_, url, __):
            observed.append(url)
            return {**self.info, "webpage_url": url, "description": "off topic" if "Valid_2" in url else "երաժշտություն"}
        state = self.run_at(find=lambda *_: self.candidates(1, 1, 2), observe=observe)
        self.assertEqual((state["status"], state["deliveredCount"]), ("partial", 1))
        item, = read_json(self.feed)
        self.assertEqual((item["views"], item["likes"], item["comments"], item["tags"]),
                         (11000, 600, 0, ["Диаспора"]))
        self.assertNotIn("saves", item)
        self.assertNotIn("shares", item)
        self.assertEqual(item["metricsObservedAt"], iso(self.now))
        def find(_, __, ___, excluded):
            self.assertTrue({"Valid_1", "Valid_2"} <= set(excluded))
            return self.candidates(1, 2, 3, 4, 5)
        self.run_at(self.now + RETRY - 1, find=self.fail)
        state = self.run_at(self.now + RETRY, find=find, observe=observe)
        self.assertEqual((state["status"], state["deliveredCount"]), ("ready", 3))
        self.assertEqual(len(observed), 5)
        self.assertEqual(len(read_json(self.feed)), 3)

    def test_restart_after_feed_write_cannot_overdeliver(self):
        state = self.run_at(find=lambda *_: self.candidates(1, 2, 3))
        atomic_json(self.state, {**state, "deliveredCount": 0, "status": "running", "nextRunAt": iso(self.now + 10)})
        recovered = self.run_at(self.now + 10, find=self.fail)
        self.assertEqual((recovered["deliveredCount"], recovered["nextRunAt"]), (3, iso(utc(3))))

    def test_partial_failure_does_not_erase_previous_snapshot_or_block_next_slot(self):
        self.run_at()
        previous = self.feed.read_bytes()
        def fail(*_): raise Failure("quota")
        self.assertEqual(self.run_at(self.now + RETRY, find=fail)["status"], "quota")
        self.assertEqual(self.feed.read_bytes(), previous)
        state = self.run_at(utc(3), find=lambda *_: self.candidates(2, 3, 4))
        self.assertEqual((state["slotAt"], state["status"]), (iso(utc(3)), "ready"))
        self.assertEqual(len(read_json(self.feed)), 4)

    def test_waiting_for_account_does_not_start_search(self):
        self.assertEqual(self.run_at(logged_in=False, find=self.fail)["status"], "auth_required")
        self.assertEqual(self.run_at(self.now + 300)["status"], "partial")

    def test_unverified_search_recommendations_never_import(self):
        for changes in ({"timestamp": self.now - MONTH - 1}, {"uploader_id": "mosarmclub"},
                        {"description": "London museum"}, {"webpage_url": "https://example.org"},
                        {"view_count": None, "like_count": None}):
            self.assertIsNone(recommendation(self.row, {**self.info, **changes}, self.now))
        state = self.run_at(find=lambda *_: [{"url": "https://instagram.com.example.org/reel/x01/"}], observe=self.fail)
        self.assertEqual(state["status"], "empty")
        self.assertFalse(self.feed.exists())

    def test_preexisting_manual_or_hidden_codes_do_not_consume_quota(self):
        (self.scratch / "cards").mkdir()
        atomic_json(self.scratch / "cards/.prototype-exclusions.json", ["Valid_1", "Valid_2"])
        self.run_at(find=lambda *_: self.candidates(1, 2, 3, 4, 5))
        self.assertEqual(len(read_json(self.feed)), 3)
        self.assertNotIn(self.url, [i["url"] for i in read_json(self.feed)])

    def test_metadata_unavailable_and_genuine_zero_are_distinct(self):
        self.assertEqual(self.run_at(observe=lambda *_: None)["status"], "unavailable")
        self.assertFalse(self.feed.exists())
        self.assertEqual(read_json(self.state)["checkedCodes"], ["Valid_1"])
        result = recommendation(self.row, {**self.info, "view_count": None, "like_count": 1000}, self.now)
        self.assertIsNone(result)
        base = self.info["peerReels"]
        def rank(rows, **changes):
            return recommendation(self.row, {**self.info, "peerReels":rows, **changes}, self.now)
        self.assertIsNone(rank(base, like_count=250))
        self.assertIsNone(rank(base, view_count=6999))
        result = rank(base, view_count=7000, like_count=260)
        self.assertEqual(result[1]["comparison"], {"version":1,"author":"example","sampleSize":8,"medianViews":3500,"medianLikes":130})
        for invalid in ([base[0]]*10, base[:4], [{**r, "author":"another"} for r in base],
                        [{**r, "published":self.now} for r in base], [{**r, "likes":None} for r in base],
                        [{**r, "likes":0} for r in base], [{**r, "code":"Valid_1"} for r in base]):
            self.assertIsNone(rank(invalid))


    def test_source_upgrade_resumes_same_partial_slot_without_double_pilot(self):
        state = self.run_at()
        state.pop("sourceVersion")
        atomic_json(self.state, state)
        new, mirror = self.candidates(2, 3)
        def backup(*_):
            for row in (new, mirror):
                yield row, {**self.info, "webpage_url": row["url"]}, "https://picmany.com/example"
        def unavailable(*_): raise Failure("model_unavailable")
        done = self.run_at(self.now+1, find=unavailable, fallback=backup)
        self.assertEqual((done["slotAt"], done["deliveredCount"]), (state["slotAt"], 3))
        self.assertEqual(len(read_json(self.feed)), 3)
        self.run_at(self.now+2, find=self.fail)
        for item in read_json(self.feed)[:2]:
            self.assertEqual(item["metricSource"], "picmany")
            self.assertEqual(item["metricSourceUrl"], "https://picmany.com/example")

    def test_refresh_completed_legacy_thursday_from_verified_snapshot_before_discovery(self):
        ts = utc(3) + 3800
        state = self.run_at(utc(3), find=lambda *_: self.candidates(1, 2, 3))
        old = [{k:v for k,v in r.items() if k != "comparison"} for r in read_json(self.feed)]
        atomic_json(self.feed, old)
        atomic_json(self.state, {**state, "sourceVersion":2, "checkedCodes":["Valid_1"]})
        def cache(*_):
            yield self.row, self.info, "https://picmany.com/example", ts-300
        new = self.run_at(ts, cache=cache, logged_in=False, find=self.fail, fallback=self.fail)
        self.assertEqual((new["status"], new["slotAt"], new["deliveredCount"]), ("partial", iso(utc(3)), 1))
        row, = read_json(self.feed)
        self.assertEqual(row["comparison"]["sampleSize"], len(row["baselineReels"]))
        self.assertEqual(row["metricsObservedAt"], iso(ts-300))
        self.assertEqual(new["nextRunAt"], iso(ts+120))

    def test_public_fallback_honors_quota_and_auth_and_uses_cached_observation_time(self):
        def fail(*_): raise Failure("quota")
        self.assertEqual(self.run_at(find=fail, fallback=self.fail)["status"], "quota")
        def cache(*_):
            yield self.row, self.info, "https://picmany.com/example", self.now-100
        self.run_at(self.now + RETRY, find=lambda *_: [], cache=cache)
        item, = read_json(self.feed)
        self.assertEqual(item["metricsObservedAt"], iso(self.now-100))
        self.assertEqual(item["discoveredAt"], iso(self.now + RETRY))

    def test_can_verify_directly_unavailable_item_through_the_mirror(self):
        def backup(*_):
            yield self.row, self.info, "https://picmany.com/example"
        state = self.run_at(observe=lambda *_: None, fallback=backup)
        self.assertEqual(state["deliveredCount"], 1)
