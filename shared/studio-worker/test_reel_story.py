"""Public Studio store and worker queue integration, with a deterministic offline model."""
import importlib.util
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

from reel_story import execute_story
from runtime import Failure
from worker import Queue

REPO = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("story_store_test", REPO/"веб/scripts/studio-production-store.py")
store = importlib.util.module_from_spec(spec)
spec.loader.exec_module(store)
SHEET = {"shootingSheet":"План и контроль дублей","veoPrompt":"Демонстрация, вымышленные персонажи.",
         "shots":[{"scene":"Разговор","timing":"00:00–00:10","text":"Один дубль."}]}


class ReelStoryTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)/"state"
        self.root.mkdir()
        for k,v in (("ROOT",self.root),("REPO",REPO)):
            setter = patch.object(store,k,v)
            setter.start()
            self.addCleanup(setter.stop)
        self.card = "scout-draft"
        self.queue = Queue(self.root,Path(tmp.name)/"scratch")
        with store.db_open() as db:
            db.execute("INSERT INTO cards VALUES(?,?,?,?,?)",(self.card,"custom-reels","Шутка","","[]"))

    def attach(self,draft=None):
        with store.db_open() as db:
            store.story.attach(db,self.card,"reference",{"original_url":"https://www.youtube.com/shorts/aaaaabbbbbc",
                                                         "draft_script":draft,"is_daily_favorite":bool(draft),"search_profile_ids":["R01"]})

    def call(self,op,**p):
        return store.run({"op":op,"cardId":self.card,**p})

    def action(self,action,**p):
        return self.call("changeStory",action=action,requestId=str(uuid4()),**p)

    def finish(self,job,result):
        with patch("reel_story.model_json",return_value=result) as model:
            self.queue.attempt(self.root/"queue"/(job["id"]+".json"))
        self.assertEqual(model.call_count,1)
        return self.call("readStory")

    def test_legacy_draft_unchanged(self):
        self.assertEqual(self.call("readStory"),{"managed":False})
        self.call("saveShootPlan",script="Сохранённый сценарий",shots=[],revision=0)
        self.attach("Новый текст")
        self.assertEqual(self.call("readStory"),{"managed":False})
        self.assertEqual(self.call("readShootPlan")["script"],"Сохранённый сценарий")

    def test_approval_retry_edit_and_superseded_completion(self):
        self.attach("Старый хук")
        self.assertEqual(self.action("generate")["version"],1)
        with self.assertRaises(store.Problem):
            self.call("job",type="full",requestId=str(uuid4()),notes="")
        first = self.action("approve",version=1)
        job = first["job"]
        self.assertEqual(job["id"],self.action("approve",version=1)["job"]["id"])
        with (self.root/"queue"/(job["id"]+".json")).open() as fp:
            packet = json.load(fp)
        self.assertEqual(packet["context"]["script"],"Старый хук")
        self.assertTrue(packet["context"]["approvedAt"])
        self.call("saveShootPlan",revision=1,script="Новый хук",shots=[])
        unapproved = self.finish(job,SHEET)
        self.assertEqual(unapproved["stage"],"Сценарий на согласовании")
        self.assertIsNone(unapproved["director"])
        with self.assertRaises(store.Problem):
            self.action("approve",version=1)
        job = self.action("approve",version=2)["job"]
        ready = self.finish(job,SHEET)
        self.assertEqual(ready["stage"],"Готов к съёмке")
        self.assertEqual(ready["director"]["veoPrompt"],SHEET["veoPrompt"])
        self.assertEqual(self.action("approve",version=2)["job"]["id"],job["id"])
        shot, = self.call("readShootPlan")["shots"]
        self.call("checkShot",shotId=shot["id"],done=True)
        self.assertEqual(self.call("readStory")["stage"],"Снят")
        production = self.call("job",type="reel_script",requestId=str(uuid4()),notes="")
        packet = json.loads((self.root/"queue"/(production["id"]+".json")).read_text())
        self.assertEqual(packet["context"]["shootingPlan"]["script"],"Новый хук")
        self.assertEqual(packet["context"]["storyRevision"],2)

    def test_only_recorded_publication_is_published(self):
        self.attach("Сценарий")
        card = {"id":self.card,"column":"published","plannedDate":"2026-01-01"}
        with patch.dict(os.environ,{"GROWTH_WORKSPACE_DATA_DIR":str(self.root)}):
            state = self.root/"state.json"
            state.write_text(json.dumps({"cards":[card]}))
            self.assertNotEqual(self.call("readStory")["stage"],"Опубликован")
            card["publication"] = {"url":"https://www.instagram.com/reel/test123/","publishedAt":"2026-01-01"}
            state.write_text(json.dumps({"cards":[card]}))
            self.assertEqual(self.call("readStory")["stage"],"Опубликован")

    def test_writer_uses_queued_prompt_and_skips_director(self):
        self.attach()
        work = self.action("generate")["job"]
        story = self.finish(work,{"script":"Сценарий без режиссёрского листа","durationSeconds":10,"actors":1,"crew":1,"cuts":0,"memeInserts":0})
        self.assertEqual(story["version"],1)
        self.assertIsNone(story["director"])
        self.assertFalse(story["approvedAt"])

    def test_worker_requires_signed_revision_and_short_script(self):
        with self.assertRaises(Failure):
            execute_story({"type":"intel_director","context":{"reference":{},"prompt":"План"}} ,None,lambda:None,lambda *args:None)
        with (patch("reel_story.model_json",return_value={"script":"текст","durationSeconds":21,"actors":1,"crew":1,"cuts":0,"memeInserts":0}), self.assertRaises(Failure)):
            execute_story({"type":"intel_script","context":{"reference":{},"prompt":"Сценарий"}},None,lambda:None,lambda *args:None)
