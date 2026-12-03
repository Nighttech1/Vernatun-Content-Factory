import copy
import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import sys
import tempfile
import unittest
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parent))
from intelligence_config import ConfigError, config_operation, load_defaults, load_settings, remember_worker_settings, versioned, REQUEST, validate, TOPIC_SCOPE, OLD_SCOPE

REPO = Path(__file__).resolve().parents[2]


class IntelligenceSettingsTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        (self.root / "scout").mkdir()
        self.default = load_defaults(REPO)
        self.validate = lambda s: validate(s, self.default)

    def call(self, op, **args):
        return config_operation({"op": "intelligence" + op, **args}, self.root, REPO)

    def start(self, request=None, **args):
        return self.call("Start", requestId=request or str(uuid4()), **args)

    def change(self, **settings):
        return self.call("SaveSettings", expectedRevision=self.default["revision"], settings=settings)

    def test_full_prompt_bundle(self):
        self.validate(self.default)
        self.assertEqual([p["id"] for p in self.default["profiles"]], self.default["profile_ids"])
        self.assertTrue(all(len(p["prompt"]) > 60 and len(p["queries"]) >= 4 for p in self.default["profiles"]))
        self.assertEqual(self.default["schedule_days"], list(range(1,8)))
        self.assertEqual(self.default["schedule_time"], "10:00")
        self.assertEqual(self.default["target_count"], 5)

    def test_immutable_revisions_and_stale_editor(self):
        old_version = self.default["revision"]
        saved = self.change(schedule_time="16:45", schedule_days=[])
        self.assertEqual(saved["prompt_version"], self.default["prompt_version"])
        self.assertEqual(load_settings(self.root,REPO)["revision"], saved["revision"])
        self.assertEqual(load_settings(self.root,REPO,old_version), self.default)
        with self.assertRaises(ConfigError) as cm:
            self.change(target_count=6)
        self.assertEqual(cm.exception.status,409)
        profiles = copy.deepcopy(saved["profiles"])
        profiles[0]["prompt"] += " Ищи короткую паузу перед финалом."
        edited = self.call("SaveSettings", expectedRevision=saved["revision"], settings={"profiles":profiles})
        self.assertNotEqual(edited["prompt_version"],saved["prompt_version"])
        self.assertEqual(load_settings(self.root,REPO,saved["revision"]),saved)

    def test_scheduled_prompt_survives_new_deployed_defaults(self):
        current = copy.deepcopy(self.default)
        current["prompts"]["system"] += " Включи короткое описание механизма юмора."
        previous = versioned(current)
        remember_worker_settings(self.root, previous)
        self.assertEqual(load_settings(self.root, REPO, previous["revision"]), previous)
        self.assertEqual(load_settings(self.root, REPO), self.default)

    def test_existing_profiles_are_scoped_without_rewriting_history(self):
        old = copy.deepcopy(self.default)
        old.pop("topic_policy")
        old["prompts"]["system"] = OLD_SCOPE
        old["profiles"][0].update(prompt="Моя инструкция", queries=["solo actor POV", "армянский юмор"])
        old = versioned(old)
        cards = self.root/"cards"
        cards.mkdir()
        (cards/".reels-intelligence-settings.json").write_text(json.dumps(old))
        remember_worker_settings(self.root,old)
        updated = self.call("ReadSettings")
        self.assertNotIn(OLD_SCOPE,updated["prompts"]["system"])
        self.assertIn("Моя инструкция",updated["profiles"][0]["prompt"])
        self.assertTrue(all(TOPIC_SCOPE in p["prompt"] for p in updated["profiles"]))
        self.assertEqual(updated["profiles"][0]["queries"],["Armenian comedy solo actor POV", "армянский юмор"])
        self.assertEqual(load_settings(self.root,REPO,old["revision"]),old)
        self.call("SaveSettings",expectedRevision=updated["revision"],settings={"target_count":8})
        self.assertEqual(self.call("ReadSettings")["profiles"],updated["profiles"])

    def test_disabled_scraper_and_invalid_filters(self):
        for patch in ({"sources":["apify"]},{"sources":["open_web","https://scraperapi.com"]},
                      {"foo":1},{"max_queries":0},{"max_retries":-1},{"views_72h":None},
                      {"schedule_time":"27:59"},{"meme_insert_required":1},
                      {"prompts":{"writer":"x"}},{"profile_ids":["R99"]}):
            with self.subTest(patch=patch), self.assertRaises(ConfigError):
                self.change(**patch)
        with self.assertRaises(ConfigError) as cm:
            self.start(profile_ids=["R06"],overrides={"max_actors":1})
        self.assertEqual(cm.exception.code, "intelligence_filter_conflict")
        # Alternative actor profiles are OR; the independent constraint is AND.
        started = self.start(profile_ids=["R01","R06"],overrides={"max_actors":1,"platforms":["youtube"],"target_count":3})
        snap = json.loads((self.root/"cards"/REQUEST).read_text())
        self.assertEqual(snap["settings"]["priority_platform"],"youtube")
        self.assertEqual(snap["settings"]["target_count"],3)
        self.assertEqual(snap["settings"]["max_actors"],1)
        self.assertEqual(self.call("ReadSettings")["target_count"],5)
        self.assertEqual(self.call("ReadRuns")["pending"]["requestId"],started["requestId"])

    def test_archived_editions_and_index_budget(self):
        run_id = "scheduled-2026-12-03"
        details = {"run_id": run_id, "reserve_candidates": [{"reason": "Популярность подтверждена"}]}
        archive = self.root / "scout" / "intelligence-editions"
        archive.mkdir()
        (archive / (run_id + ".json")).write_text(json.dumps(details))
        self.assertEqual(self.call("ReadEdition", runId=run_id), details)
        with self.assertRaises(ConfigError):
            self.call("ReadEdition", runId="../cards/settings")
        (self.root / "scout" / "intelligence-runs.json").write_text(json.dumps([{
            "runId": run_id, "status": "ready", "sourceChecks": ["a" * 10000] * 12,
        }]))
        self.assertEqual(self.call("ReadRuns")["runs"], [{"runId": run_id, "status": "ready"}])

    def test_aliases_and_tombstones_only_affect_new_requests(self):
        self.change(humor_tags=["Раньше", "Удалён"])
        def mapped(tags):
            return ["Сейчас" if x == "Раньше" else x for x in tags if x != "Удалён"]
        receipt = config_operation({"op":"intelligenceStart", "requestId":str(uuid4()), "tags":["Раньше","Удалён"]},
                                   self.root, REPO, mapped)
        request = json.loads((self.root / "cards" / REQUEST).read_text())
        self.assertEqual(receipt["requestId"], request["requestId"])
        self.assertEqual(request["settings"]["humor_tags"], ["Сейчас"])
        self.assertEqual(request["tags"], ["Сейчас"])
        self.assertEqual(self.call("ReadSettings")["humor_tags"], ["Раньше","Удалён"])

    def test_concurrent_clicks_and_history(self):
        ids = [str(uuid4()) for _ in range(6)]
        with ThreadPoolExecutor(6) as pool:
            receipts = list(pool.map(self.start, ids))
        self.assertEqual(len({r["requestId"] for r in receipts}),1)
        self.assertEqual(sum(r["state"]=="queued" for r in receipts),1)
        first = receipts[0]["requestId"]
        self.change(max_queries=2)
        self.assertEqual(json.loads((self.root/"cards"/REQUEST).read_text())["settings"]["max_queries"],15)
        (self.root/"scout"/"intelligence-runs.json").write_text(json.dumps([{"requestId":first,"status":"empty"}]))
        self.assertIsNone(self.call("ReadRuns")["pending"])
        second = self.start()
        self.assertNotEqual(second["requestId"],first)
        self.assertTrue(all(self.start(id_)["requestId"] == first for id_ in ids))
        self.assertEqual(self.call("ReadRuns")["pending"]["requestId"],second["requestId"])


if __name__ == "__main__":
    unittest.main()
