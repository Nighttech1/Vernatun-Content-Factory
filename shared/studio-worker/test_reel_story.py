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
from shooting_takes import declared_duration, render_takes
from runtime import Failure
from worker import Queue

REPO = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("story_store_test", REPO/"веб/scripts/studio-production-store.py")
store = importlib.util.module_from_spec(spec)
spec.loader.exec_module(store)
SHEET = {"shootingSheet":"План и контроль дублей","veoPrompt":"Демонстрация, вымышленные персонажи.",
         "shots":[{"framing":"Средний план","angle":"На уровне глаз","movement":"Неподвижна на штативе","start":0,"end":10,
                  "actions":[{"start":0,"end":2,"action":"Герой открывает дверь","dialogue":None},
                             {"start":2,"end":10,"action":"Ждёт ответа","dialogue":"Уже ухожу!"}]}]}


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
        self.assertIn("зачем подписаться", model.call_args.args[1])
        return self.call("readStory")

    def test_actions_and_camera_are_required_through_the_final_second(self):
        import copy
        self.assertEqual(declared_duration("**Длительность ролика:** 10 секунд"),10)
        self.assertIsNone(declared_duration("00:00–00:02 — только хук"))
        shot=SHEET["shots"][0]
        rendered=render_takes([shot],duration=10)[0]
        self.assertEqual(rendered["scene"],"Крупность: Средний план\nРакурс: На уровне глаз\nКамера: Неподвижна на штативе")
        self.assertEqual(rendered["text"].splitlines()[-1],"00:02–00:10 — Ждёт ответа — Уже ухожу!")
        for field,value in (("angle",""),("movement",""),("framing",""),("start",1),("end",11)):
            with self.subTest(field=field),self.assertRaises(Failure):
                render_takes([{**shot,field:value}])
        for start,end in ((3,10),(1,10),(2,9),(2,11)):
            altered=copy.deepcopy(shot)
            altered["actions"][1].update(start=start,end=end)
            with self.subTest(start=start,end=end),self.assertRaises(Failure): render_takes([altered])
        with self.assertRaises(Failure): render_takes([shot],duration=12)
        legacy={"id":"old","scene":"За столом","timing":"в конце","text":"Пауза"}
        self.assertEqual(render_takes([{"keepId":"old"}],existing={"old":legacy}),[legacy])

    def test_storyboard_pipeline_preserves_timed_actions_in_legacy_storage_shape(self):
        import production
        take=SHEET["shots"][0]
        job={"type":"reel_storyboard","assetIds":[],"context":{"title":"Встреча в клубе"}}
        with (patch("production.stage_assets",return_value=[]),patch("production.previous_jobs",return_value=[]),
              patch("production.bridge",side_effect=[{"instructions":"Напиши раскадровку"},{"ok":True}]),
              patch("production.model_json",return_value={"shots":[take],"geminiPrompt":"Свет из окна"}) as model):
            board=production.execute(self.root,job,self.root,lambda:None,lambda *args:None)
        self.assertIn("0–2 секунды", model.call_args.args[1])
        row=board["data"]["storyboard"][0]
        self.assertEqual(row["time"],"00:00–00:10")
        self.assertEqual(row["dialogue"],"Уже ухожу!")
        self.assertIn("00:02–00:10 — Ждёт ответа",row["action"])
        self.assertIn("Ракурс: На уровне глаз",row["shot"])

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
        self.assertIn("| 00:02–00:10 | Средний план | На уровне глаз | Неподвижна на штативе | Ждёт ответа — Уже ухожу! |",ready["director"]["shootingSheet"])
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
        director=self.action("approve",version=story["version"])["job"]["id"]
        packet=json.loads((self.root/"queue"/(director+".json")).read_text())
        self.assertEqual(packet["context"]["approvedDurationSeconds"],10)

    def test_worker_requires_signed_revision_and_short_script(self):
        with self.assertRaises(Failure):
            execute_story({"type":"intel_director","context":{"reference":{},"prompt":"План"}} ,None,lambda:None,lambda *args:None)
        with (patch("reel_story.model_json",return_value={"script":"текст","durationSeconds":21,"actors":1,"crew":1,"cuts":0,"memeInserts":0}), self.assertRaises(Failure)):
            execute_story({"type":"intel_script","context":{"reference":{},"prompt":"Сценарий"}},None,lambda:None,lambda *args:None)


class MontageGuidanceTests(unittest.TestCase):
    def test_cut_prompts_before_render(self):
        import production
        class StopBeforeRender(Exception):
            pass
        for kind in production.CUTS:
            job = {"type":kind, "context":{"notes":"Сохрани взгляд"}}
            with (self.subTest(kind=kind), tempfile.TemporaryDirectory() as work,
                  patch("production.stage_assets", return_value=[{"id":"take","role":"video"}]),
                  patch("production.previous_jobs", return_value=[]),
                  patch("production.revision_source", return_value={"edit":{}}),
                  patch("production.bridge", return_value={"instructions":"Монтаж"}),
                  patch("production.model_json", side_effect=StopBeforeRender) as model):
                with self.assertRaises(StopBeforeRender):
                    production.execute(Path(work),job,Path(work),lambda:None,lambda *args:None)
                prompt = model.call_args.args[1]
                for phrase in ("Сохрани взгляд", "финальную реакцию", "0–2 секунды", "границы слов"):
                    self.assertIn(phrase,prompt)
