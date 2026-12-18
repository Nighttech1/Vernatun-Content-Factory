"""Durable chat/queue integration without credentials or subscription usage."""
import base64
import hashlib
import importlib.util
import io
import json
import os
import shutil
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
import wave
from unittest.mock import patch
from uuid import uuid4

from production import transcribe_dictation, download_references, revision_source
from reference_chat import get_evidence
from runtime import model_json
from runtime import Failure, read_json
from worker import Queue

WEB = Path(__file__).resolve().parents[2] / "веб/scripts"
sys.path.insert(0, str(WEB))
import studio_prototypes
spec = importlib.util.spec_from_file_location("chat_store_test", WEB / "studio-production-store.py")
store = importlib.util.module_from_spec(spec)
spec.loader.exec_module(store)


class ReferenceChatTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.work = Path(tmp.name)
        self.root = self.work / "state"
        self.root.mkdir()
        self.ref = str(uuid4())
        self.query = {"op":"readReferenceChat","refId":self.ref}
        self.send = {**self.query,"op":"sendReferenceChat","message":"Разбери хук","requestId":str(uuid4()),"analyze":True}
        root = patch.object(store, "ROOT", self.root)
        root.start(); self.addCleanup(root.stop)
        environment = patch.dict(os.environ, {"STUDIO_RESERVE_MIB":"0"})
        environment.start(); self.addCleanup(environment.stop)
        with store.db_open() as db:
            studio_prototypes.schema(db)
            db.execute("INSERT INTO reel_prototypes VALUES(?,?,?,?,?,?,?,?,?,?)",
                       (self.ref,"abc","https://www.instagram.com/reel/abc/","Рилс","[]","scout",0,store.stamp(),None,None))
        repo = patch.object(store, "REPO", WEB.parents[1])
        repo.start(); self.addCleanup(repo.stop)
        self.queue = Queue(self.root,self.work / "scratch")

    def edit_request(self, message="Нужен рилс, распиши по дублям до 20 секунд"):
        card = "recovery"
        with store.db_open() as db:
            db.execute("INSERT OR IGNORE INTO cards VALUES(?,?,?,?,?)", (card,"custom-reels","Погоня","","[]"))
        req = {"op":"sendEditChat","cardId":card,"requestId":str(uuid4()),"message":message}
        turn = store.run(req)["turns"][-1]
        return req, self.root / "queue" / (turn["id"] + ".json")

    def run_answer(self, path, *responses):
        with (patch("reference_chat.subscription_session", return_value=object()),
              patch("reference_chat.model_json", side_effect=responses) as model,
              patch("reference_chat.make_insert") as insert):
            self.queue.attempt(path)
        insert.assert_not_called()
        self.assertEqual(model.call_count, len(responses))
        return model

    @staticmethod
    def plan_answer(start=0):
        takes = [{"id":None, "framing":"Средний", "angle":"Сбоку", "movement":"Штатив",
                  "start":i, "end":i+4, "actions":[{"start":i if i else start,"end":i+4,
                  "action":"Шаг вперёд", "dialogue":None}]} for i in range(0,20,4)]
        return {"reply":"План на пять дублей.", "shootingPlan":{"script":"Длительность: 20 секунд. Погоня.", "shots":takes}}

    def test_repair_timing_once_and_persist_one_revision(self):
        req, path = self.edit_request()
        model = self.run_answer(path, self.plan_answer(1), {**self.plan_answer(),"insertRequest":{"mode":"create"}})
        self.assertIn("Дубль 1, действие 1. Ожидается начало 0 с", model.call_args.args[1])
        self.assertIs(model.call_args_list[0].kwargs["session"], model.call_args.kwargs["session"])
        turn, = store.run(req)["turns"]
        self.assertEqual((turn["status"],turn["planStatus"]), ("succeeded","applied"))
        query = {"op":"readShootPlan","cardId":req["cardId"]}
        plan = store.run(query)
        self.assertEqual((plan["revision"],len(plan["shots"]),plan["shots"][-1]["timing"]), (1,5,"00:16–00:20"))
        self.assertEqual(store.run(query),plan)
        self.assertFalse(list((self.root/"queue").glob("*.json")))

    def test_keep_new_text_only_after_failed_correction_and_add_shots_later(self):
        req, path = self.edit_request()
        bad = self.plan_answer()
        bad["shootingPlan"]["shots"] = []
        self.run_answer(path,bad,self.plan_answer(1))
        turn, = store.run(req)["turns"]
        self.assertIn("без раскадровки", turn["reply"])
        query = {"op":"readShootPlan","cardId":req["cardId"]}
        self.assertEqual(store.run(query), {**bad["shootingPlan"],"revision":1})
        _, path = self.edit_request("Распиши дубли по сохранённому сценарию")
        self.run_answer(path,self.plan_answer())
        self.assertEqual(len(store.run(query)["shots"]),5)

    def test_no_partial_replacement_of_existing_plan_or_marks(self):
        req, path = self.edit_request()
        self.run_answer(path,self.plan_answer())
        query = {"op":"readShootPlan","cardId":req["cardId"]}
        shot = store.run(query)["shots"][0]
        saved = store.run({**query,"op":"checkShot","shotId":shot["id"],"done":True})
        req, path = self.edit_request("Уточни крупность")
        bad = self.plan_answer()
        bad["shootingPlan"]["shots"][0] = {"keepId":"foreign"}
        self.run_answer(path,bad,self.plan_answer(1))
        turn = store.run(req)["turns"][-1]
        self.assertEqual((turn["status"],turn["errorCode"]),("failed","chat_takes"))
        self.assertIn("таймкоды",turn["error"])
        self.assertEqual(store.run(query),saved)

    def test_manual_edit_wins_during_repair(self):
        req, path = self.edit_request()
        query = {"op":"readShootPlan","cardId":req["cardId"]}
        saved = store.run({**query,"op":"saveShootPlan","revision":0,"script":"Моя правка","shots":[]})
        self.run_answer(path,self.plan_answer(1),self.plan_answer(1))
        self.assertEqual(store.run(req)["turns"][0]["planStatus"],"conflict")
        self.assertEqual(store.run(query),saved)

    def test_malformed_json_repaired_but_auth_and_question_not_retried(self):
        req, path = self.edit_request()
        self.run_answer(path, Failure("invalid_result"), self.plan_answer())
        self.assertEqual(store.run(req)["turns"][0]["planStatus"],"applied")
        req, path = self.edit_request("Что думаешь о свете?")
        self.run_answer(path,{"reply":"Свет справа.","shootingPlan":None})
        self.assertEqual(store.run(req)["turns"][-1]["planStatus"],"unchanged")
        req, path = self.edit_request()
        self.run_answer(path,Failure("auth_required"))
        self.assertEqual(store.run(req)["turns"][-1]["errorCode"],"auth_required")

    def test_empty_or_oversized_script_never_saved(self):
        for script, code in (("  ","chat_plan"),("X"*12001,"chat_size")):
            req, path = self.edit_request()
            bad = self.plan_answer()
            bad["shootingPlan"]["script"] = script
            self.run_answer(path,bad,bad)
            self.assertEqual(store.run(req)["turns"][-1]["errorCode"],code)
            self.assertEqual(store.run({"op":"readShootPlan","cardId":req["cardId"]})["revision"],0)

    def test_initial_brief_requires_a_plan_even_if_reply_is_plain_text(self):
        req, path = self.edit_request("Привет! Нужен рилс, 3 дубля с бегом, раскидай чтобы не дольше 20 сек")
        self.run_answer(path,{"reply":"Вижу задачу","shootingPlan":None}, self.plan_answer())
        self.assertEqual(store.run(req)["turns"][0]["planStatus"],"applied")

    def test_empty_reply_does_not_discard_valid_takes(self):
        req, path = self.edit_request()
        self.run_answer(path,{**self.plan_answer(),"reply":" "})
        turn, = store.run(req)["turns"]
        self.assertEqual(turn["planStatus"],"applied")
        self.assertEqual(len(turn["shootingPlan"]["shots"]),5)

    def test_managed_reference_keeps_approval_gate_and_no_extra_shots(self):
        from reference_chat import edit_answer
        from unittest.mock import Mock
        valid = {"script":"Сценарий до согласования", "shots":[]}
        infer = Mock(side_effect=[self.plan_answer(), {"reply":"Проверьте сценарий","shootingPlan":valid}])
        ctx = {"message":"Напиши сценарий","shootingPlan":{"script":"","shots":[]}}
        _, proposal, _ = edit_answer(infer, ctx, True, lambda:None, lambda *args:None)
        self.assertEqual(proposal,valid)
        self.assertEqual(infer.call_count,2)

    def test_cancellation_prevents_correction_and_partial_save(self):
        req, path = self.edit_request()
        def cancel(*args,**kwargs):
            (self.root / "cancel" / path.name).touch()
            return self.plan_answer(1)
        with (patch("reference_chat.subscription_session",return_value=object()),
              patch("reference_chat.model_json",side_effect=cancel) as model):
            self.queue.attempt(path)
        self.assertEqual(model.call_count,1)
        self.assertEqual(store.run(req)["turns"][0]["status"],"cancelled")
        self.assertEqual(store.run({"op":"readShootPlan","cardId":req["cardId"]})["revision"],0)

    def test_team_results_are_separate_from_this_reel(self):
        first = store.run(self.send)["turns"][0]
        path = self.root / "queue" / (first["id"]+".json")
        job = read_json(path)
        job["context"]["instagramTeam"] = {"account":"mosarmclub.vibe","asOf":"2026-12-14",
            "posts":[{"title":"Сюжет клуба","code":"AbC","likes":0,"views":None,"private":"hidden"}]}
        path.write_text(json.dumps(job))
        with (patch("reference_chat.subscription_session",return_value=object()),
              patch("reference_chat.download_references",side_effect=Failure("waiting_material")),
              patch("reference_chat.model_json",return_value={"reply":"Обзор."}) as model):
            self.queue.attempt(path)
        packet = json.loads(model.call_args.args[1].rsplit("\n",1)[1])
        self.assertEqual(packet["instagramTeam"]["posts"],[{"title":"Сюжет клуба","code":"AbC","likes":0}])
        self.assertEqual(packet["metrics"], job["context"].get("metrics") or {})

    def test_chat_retry_followup_and_explicit_removal(self):
        first = store.run(self.send)["turns"][0]
        self.assertEqual(store.run(self.send)["turns"][0]["id"], first["id"])
        with self.assertRaises(store.Problem):
            store.run({**self.send,"message":"Другой вопрос"})
        with self.assertRaises(store.Problem):
            store.run({**self.send,"requestId":str(uuid4())})
        with store.db_open() as db:
            self.assertEqual(db.execute("SELECT pinned FROM reel_prototypes WHERE id=?",(self.ref,)).fetchone()[0],1)
        job_path = self.root / "queue" / (first["id"]+".json")
        with (patch("reference_chat.subscription_session",return_value=object()),
              patch("reference_chat.download_references",side_effect=Failure("waiting_material")),
              patch("reference_chat.model_json",return_value={"reply":"Видео недоступно. Пришлите описание."}) as model):
            self.queue.attempt(job_path)
            self.assertEqual(model.call_args.kwargs["requested_model"],"gpt-6.2-astra")
            self.assertEqual(model.call_args.kwargs["reasoning"],"high")
            self.assertEqual(model.call_args.kwargs["images"],[])
        first = store.run(self.query)["turns"][0]
        self.assertEqual((first["status"],first["evidence"],first["model"]),("succeeded","unavailable","gpt-6.2-astra"))
        second = store.run({**self.send,"message":"Сделай сценарий","requestId":str(uuid4()),"analyze":False})["turns"][1]
        context = read_json(self.root / "queue" / (second["id"]+".json"))["context"]
        self.assertFalse(context["observe"])
        self.assertEqual(context["history"][-1]["text"],first["reply"])
        with store.db_open() as db:
            db.execute("PRAGMA foreign_keys=ON")
            store.cancel_reference_chat(db,self.ref)
            db.execute("DELETE FROM reel_prototypes WHERE id=?",(self.ref,))
            self.assertEqual(db.execute("SELECT COUNT(*) FROM jobs").fetchone()[0],0)
        self.assertTrue((self.root / "cancel" / (second["id"]+".json")).exists())
        with self.assertRaises(store.Problem):
            store.run(self.query)

    def test_commons_search_accepts_verified_ogg_without_tracking_parameters(self):
        import io
        from insert_material import commons_clips, make_insert
        video = {"url":"https://upload.wikimedia.org/wikipedia/commons/8/8b/Cat.ogv?utm_content=original",
                 "mime":"application/ogg","size":2000,"extmetadata":{"LicenseShortName":{"value":"Public domain"}}}
        pages = [{"pageid":1,"title":"File:Cat.ogv","imageinfo":[video]},
                 {"pageid":2,"title":"File:Audio.oga","imageinfo":[{**video,"url":video["url"].replace(".ogv",".oga")}]},
                 {"pageid":3,"imageinfo":[{**video,"url":video["url"].replace("upload.wikimedia.org","elsewhere.invalid")}]},
                 {"pageid":4,"imageinfo":[{**video,"extmetadata":{}}]}]
        with patch("insert_material.fetch",return_value=io.BytesIO(json.dumps({"query":{"pages":pages}}).encode())):
            clip, = commons_clips("cat",lambda:None)
        self.assertEqual((clip["url"],clip["sourceUrl"]),
                         (video["url"].split("?")[0],"https://commons.wikimedia.org/?curid=1"))
        with patch("insert_material.commons_clips",return_value=[]):
            info,note = make_insert(self.work,{"mode":"find","title":"Кот","query":"cat","captions":[]},lambda:None)
        self.assertIsNone(info)
        self.assertIn("не удалось",note)
        self.assertFalse((self.work/"output/insert.mp4").exists())

    def test_original_chat_insert_plays_and_stages_without_drive(self):
        from production import hydrate_asset
        from runtime import sha256
        card = "empty-edit-desk"
        with store.db_open() as db:
            db.execute("INSERT INTO cards VALUES(?,?,?,?,?)",(card,"custom-reels","Пустой рилс","","[]"))
        send = {"op":"sendEditChat","cardId":card,"requestId":str(uuid4()),"message":"Сделай смешную видеовставку"}
        turn = store.run(send)["turns"][0]["id"]
        model = {"reply":"Добавляю перебивку.","shootingPlan":None,"insertRequest":{
            "mode":"create","query":"","title":"Уже уходим","captions":["Ну всё, мы пошли","40 минут спустя…"]}}
        q = Queue(self.root,self.work/"private")
        with (patch("reference_chat.subscription_session",return_value=object()), patch("reference_chat.model_json",return_value=model),
              patch("insert_material.sandbox", return_value=[]), patch("production.sandbox",return_value=[]),
              patch("drive_files.Drive.from_config",side_effect=Failure("drive_not_connected"))):
            q.attempt(self.root/"queue"/(turn + ".json"))
            data = store.run({"op":"card","cardId":card})
            source, = data["assets"]
            self.assertEqual(source["insertMaterial"]["provider"],"Студия")
            self.assertEqual(source["metadata"]["videoCodec"],"h264")
            path = self.root / store.run({"op":"file","cardId":card,"id":source["id"],"name":None})["relative"]
            self.assertEqual(sha256(path),source["sha256"])
            hydrate_asset(self.root,card,source,self.work/"edit-input.mp4",lambda:None)
            self.assertEqual(sha256(self.work/"edit-input.mp4"),source["sha256"])
            self.assertFalse((self.root/"queue"/(source["id"]+".json")).exists())
            self.assertNotIn("driveVideo", source)
            self.assertTrue(path.is_file())

    @patch("production.sandbox",return_value=[])
    def test_revision_hydrates_exact_legacy_master_without_edit_list(self, _sandbox):
        card, uid = "legacy-revision", str(uuid4())
        path = self.root/"jobs"/uid/"output"/"master.mp4"
        path.parent.mkdir(parents=True)
        subprocess.run(["ffmpeg","-v","error","-f","lavfi","-i","color=red:s=32x48:r=3:d=2",
                        "-threads","1","-c:v","mpeg4",str(path)],check=True)
        (self.work/"inputs").mkdir()
        (self.work/"output").mkdir()
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        prior = {"type":"reel_render","cardId":card,"jobId":uid,"result":{"data":{"masterSha256":digest}}}
        other = {**prior,"jobId":str(uuid4())}
        job = {"cardId":card,"assetIds":[],"context":{"revisionBase":uid,"assets":[]}}
        assets = []
        result = revision_source(self.root,job,self.work,[prior,other],assets,lambda:None)
        self.assertEqual(result["edit"]["clips"],[{"assetId":uid,"start":0,"end":2}])
        self.assertEqual(assets[0]["sha256"],digest)
        self.assertEqual((self.work/"inputs"/uid).read_bytes(),path.read_bytes())
        self.assertEqual(job["assetIds"],[uid])

    def test_final_dictation_replaces_only_own_preview(self):
        card = "dictation-replace"
        with store.db_open() as db:
            db.execute("INSERT INTO cards VALUES(?,?,?,?,?)",(card,"custom-reels","Монтаж","","[]"))
        first, final = str(uuid4()), str(uuid4())
        req = {"op":"sendDictation","cardId":card,"id":first,"mime":"audio/webm","bytes":base64.b64encode(b"partial").decode()}
        self.assertEqual(store.run({**req,"preview":True})["status"],"queued")
        with self.assertRaises(store.Problem):
            store.run({**req,"id":final,"supersedes":str(uuid4())})
        self.assertFalse((self.root/"cancel"/(first+".json")).exists())
        full = {**req,"id":final,"supersedes":first,"bytes":base64.b64encode(b"full recording").decode()}
        self.assertEqual(store.run(full)["status"],"queued")
        self.assertTrue((self.root/"cancel"/(first+".json")).is_file())
        self.assertEqual(store.run(full)["status"],"queued")
        with self.assertRaises(store.Problem):
            store.run({**req,"id":str(uuid4()),"supersedes":final})

    @patch("production.sandbox",return_value=[])
    def test_dictation_trims_only_trailing_zero_samples_after_full_duration_check(self, _sandbox):
        def decode(name, samples, rate=16000):
            work = self.work/name
            (work/"inputs").mkdir(parents=True)
            (work/"output").mkdir()
            data = io.BytesIO()
            with wave.open(data,"wb") as wav:
                wav.setparams((1,2,rate,0,"NONE","not compressed"))
                wav.writeframes(samples)
            source = data.getvalue()
            uid = str(uuid4())
            job = {"jobId":uid,"context":{"audio":base64.b64encode(source).decode(),"mime":"audio/wav",
                                          "sha256":hashlib.sha256(source).hexdigest()}}
            with patch("production.transcribe",return_value=[{"segments":[{"text":"тест"}]}]):
                transcribe_dictation(job,work,lambda:None)
            self.assertEqual((work/"inputs"/"recording").read_bytes(),source)
            with wave.open(str(work/"inputs"/uid)) as wav:
                return wav.readframes(wav.getnframes())

        # A one-bit sample after two seconds of internal silence must survive, including both halves of its frame.
        for last in (b"\x01\x00", b"\x00\x01", b"\xff\xff"):
            keep = b"\xff\x7f" + b"\x00\x00"*32000 + last
            self.assertEqual(decode(last.hex(),keep + b"\x00\x00"*416000),keep + b"\x00\x00"*8000)
        self.assertEqual(decode("short",b"\x01\x00"*30 + b"\x00\x00"*1000),b"\x01\x00"*30 + b"\x00\x00"*1000)
        for name, body, code in (("silent",b"\x00\x00"*8000,"no_dictation_speech"),
                                 ("long",b"\xff\x7f"+b"\x00\x00"*(121*8000),"dictation_too_long")):
            with self.assertRaises(Failure) as raised:
                decode(name,body,8000)
            self.assertEqual(raised.exception.code,code)

    def test_dictation_admission_and_legacy_outbox_with_low_space(self):
        card, rid = "dictation-space", str(uuid4())
        audio = b"bounded voice payload"
        data = base64.b64encode(audio).decode()
        digest = hashlib.sha256(audio).hexdigest()
        req = {"op":"sendDictation","cardId":card,"id":rid,"mime":"audio/webm","bytes":data}
        with store.db_open() as db:
            db.execute("INSERT INTO cards VALUES(?,?,?,?,?)",(card,"custom-reels","Монтаж","","[]"))
        space = shutil.disk_usage(self.root)._replace(free=128*1024**2)
        with patch("shutil.disk_usage",return_value=space):
            with self.assertRaises(store.Problem) as failure:
                store.run(req)
            self.assertEqual((failure.exception.code,failure.exception.status),("dictation_space",507))
        self.assertFalse((self.root/"queue"/(rid+".json")).exists())
        # An outbox written before this release can still be published after a restart.
        intent = {"jobId":rid,"cardId":card,"type":"reel_dictation","assetIds":[],
                  "context":{"audio":data,"sha256":digest,"mime":"audio/webm"}}
        with store.db_open() as db:
            db.execute("INSERT INTO jobs(id,card,type,notes,created,payload) VALUES(?,?,?,?,?,?)",
                       (rid,card,"reel_dictation","",store.stamp(),json.dumps(intent)))
        with patch("shutil.disk_usage",return_value=space):
            self.assertEqual(store.run(req)["id"],rid)
            self.assertEqual(store.run(req)["id"],rid)
            with self.assertRaises(store.Problem) as conflict:
                store.run({**req,"bytes":base64.b64encode(b"different recording").decode()})
            self.assertEqual(conflict.exception.code,"id_conflict")
        self.assertEqual(read_json(self.root/"queue"/(rid+".json")),intent)
        with store.db_open() as db:
            row = db.execute("SELECT payload FROM jobs WHERE id=?",(rid,)).fetchone()
            self.assertNotIn("audio",json.loads(row["payload"])["context"])

    @patch("production.sandbox",return_value=[])
    def test_dictation_decodes_webm_and_clears_outbox_audio(self, _sandbox):
        card, uid = "dictation-test", str(uuid4())
        # Reproduce the incident: the mounted volume has only 716 MiB left, below both video reserves.
        self.enterContext(patch("shutil.disk_usage",return_value=shutil.disk_usage(self.root)._replace(free=716*1024**2)))
        with store.db_open() as db:
            db.execute("INSERT INTO cards VALUES(?,?,?,?,?)",(card,"custom-reels","Монтаж","","[]"))
        audio = subprocess.check_output(["ffmpeg","-v","error","-f","lavfi","-i","sine=duration=0.5","-c:a","libopus","-f","webm","-"])
        request = {"op":"sendDictation","cardId":card,"id":uid,"mime":"audio/webm","bytes":base64.b64encode(audio).decode()}
        self.assertEqual(store.run(request)["status"],"queued")
        with self.assertRaises(store.Problem):
            store.run({**request,"id":str(uuid4())})
        with store.db_open() as db:
            payload, = db.execute("SELECT payload FROM jobs WHERE id=?",(uid,)).fetchone()
            self.assertNotIn("audio",json.loads(payload)["context"])
        def whisper(work,guard,assets):
            with wave.open(str(work/"inputs"/uid)) as wav:
                self.assertEqual((wav.getnchannels(),wav.getframerate(),wav.getnframes()),(1,16000,8000))
            return [{"segments":[{"text":"Сократи паузу"}]}]
        path = self.root/"queue"/(uid+".json")
        with patch("production.transcribe",side_effect=whisper):
            self.queue.attempt(path)
        self.assertFalse(path.exists())
        self.assertFalse((self.root/"jobs"/uid).exists())
        self.assertFalse(any(self.queue.scratch.glob("attempt-*")))
        self.assertEqual(store.run({**request,"op":"readDictation"})["text"],"Сократи паузу")

    @patch("production.sandbox", return_value=[])
    def test_edit_chat_binds_current_frame_and_project(self, _offline_probe):
        card, uid = "editor-1", str(uuid4())
        original = self.root / "cards" / card / "assets" / uid / "original"
        original.parent.mkdir(parents=True)
        subprocess.run(["ffmpeg","-v","error","-f","lavfi","-i","color=s=32x48:r=2:d=6",
                        "-c:v","mpeg4","-f","mp4",str(original)], check=True)
        data = original.read_bytes()
        with store.db_open() as db:
            for key in (card, "other"):
                db.execute("INSERT INTO cards VALUES(?,?,?,?,?)",(key,"custom-reels","Пилот","Летний клуб","[]"))
            db.execute("INSERT INTO assets VALUES(?,?,?,?,?,?,?,?)",
                       (uid,card,json.dumps({"name":"лето.mp4","role":"footage","mime":"video/mp4"}),len(data),
                        len(data),hashlib.sha256(data).hexdigest(),"{}",0))
        design = {"heading":{"font":"glanz","animation":"blur","size":92,"color":"#AABBCC"},
                  "hook":{"intro":False,"animation":"pulse","duration":1.4}}
        store.run({"op":"update","cardId":card,"fields":{"design":design}})
        send = {"op":"sendEditChat","cardId":card,"requestId":str(uuid4()),"message":"Где сменить план?", "assetId":uid,"time":3.0}
        with self.assertRaises(store.Problem):
            store.run({**send,"cardId":"other"})
        first, = store.run(send)["turns"]
        self.assertEqual(first["time"],3)
        self.assertEqual(store.run(send)["turns"][0]["id"],first["id"])
        for conflict in ({**send,"time":2}, {**send,"requestId":str(uuid4())}):
            with self.assertRaises(store.Problem):
                store.run(conflict)
        proposal = {"script":"Встреча клуба","shots":[{"id":None,"framing":"Крупный","angle":"На уровне глаз","movement":"Штатив",
                                                       "start":0,"end":3,"actions":[{"start":0,"end":3,"action":"Показать героя","dialogue":None}]}]}
        with (patch("reference_chat.subscription_session",return_value=object()),
              patch("reference_chat.sandbox",return_value=[]),
              patch("reference_chat.model_json",return_value={"reply":"Смена плана на отметке 3 с.","shootingPlan":proposal}) as model):
            self.queue.attempt(self.root / "queue" / (first["id"]+".json"))
            for rule in ("0–2 секунды", "финальную реакцию", "одного возраста"):
                self.assertIn(rule, model.call_args.args[1])
            packet = json.loads(model.call_args.args[1].rsplit("\n",1)[1])
            self.assertEqual(packet["design"]["heading"], design["heading"])
            self.assertEqual(packet["design"]["hook"], design["hook"])
            self.assertNotIn("designGuide", packet)
            self.assertEqual(packet["sourceKind"],"footage")
            self.assertEqual(packet["time"],3)
            self.assertEqual(packet["frameSeconds"],[0,2,3,4])
            self.assertEqual(len(model.call_args.kwargs["images"]),4)
        reply, = store.run({"op":"readEditChat","cardId":card})["turns"]
        self.assertEqual((reply["status"],reply["evidence"]),("succeeded","frames"))
        self.assertEqual(reply["shootingPlan"]["shots"][0],{"id":None,"scene":"Крупность: Крупный\nРакурс: На уровне глаз\nКамера: Штатив",
                                                           "timing":"00:00–00:03","text":"00:00–00:03 — Показать героя"})
        output_id = str(uuid4())
        output_dir = self.root / "jobs" / output_id / "output"
        output_dir.mkdir(parents=True)
        master = output_dir / "master.mp4"
        subprocess.run(["ffmpeg","-v","error","-f","lavfi","-i","color=red:s=32x48:r=2:d=6",
                        "-c:v","mpeg4","-f","mp4",str(master)], check=True)
        with store.db_open() as db:
            db.execute("INSERT INTO jobs(id,card,type,notes,created,payload,state) VALUES(?,?,?,?,?,?,?)",
                       (output_id,card,"reel_render","",store.stamp(),"{}","{}"))
        store.atomic_json(self.root / "results" / (output_id + ".json"), {
            "jobId":output_id,"cardId":card,"type":"reel_render","status":"succeeded",
            "result":{"data":{"masterSha256":hashlib.sha256(master.read_bytes()).hexdigest()}},
            "artifacts":[{"name":"master.mp4"}]})
        with self.assertRaises(store.Problem):
            store.run({**send,"cardId":"other","assetId":None,"jobId":output_id})
        out_turn = store.run({"op":"sendEditChat","cardId":card,"requestId":str(uuid4()),
                              "message":"Сдвинь титр","jobId":output_id,"time":2.5})["turns"][-1]
        self.assertEqual(out_turn["jobId"],output_id)
        self.assertEqual(out_turn["assetId"],uid)  # source auto-resolved alongside the selected output

        def compare(_work, prompt, _guard, *, images, **kwargs):
            packet = json.loads(prompt.rsplit("\n",1)[1])
            roles = packet["evidenceByVideo"]
            self.assertEqual(roles["source"]["status"], "frames")
            self.assertEqual(roles["result"]["status"], "frames")
            self.assertEqual(roles[packet["activeSource"]]["frameSeconds"],[0,1.5,2.5,3.5])
            def pixels(role):
                ids = roles[role]["frameNumbers"]
                self.assertTrue(ids)
                return {hashlib.sha256(images[i-1].read_bytes()).hexdigest() for i in ids}
            self.assertFalse(pixels("source") & pixels("result"), "source and rendered frames must be visually distinct")
            return {"reply":"Сдвинь титр на полсекунды."}

        with (patch("reference_chat.subscription_session",return_value=object()),
              patch("reference_chat.sandbox",return_value=[]),patch("reference_chat.model_json",side_effect=compare)):
            self.queue.attempt(self.root / "queue" / (out_turn["id"]+".json"))
        reply = store.run({"op":"readEditChat","cardId":card})["turns"][-1]
        self.assertEqual(reply["contextEvidence"],{"source":"frames","result":"frames"})

        ref_send = {"op":"sendEditChat","cardId":card,"requestId":str(uuid4()),
                    "message":"Сравни с референсом","referenceId":self.ref, "time":2.5}
        second = store.run(ref_send)["turns"][-1]
        job_path = self.root / "queue" / (second["id"]+".json")
        job = read_json(job_path)
        self.assertEqual(job["context"]["links"][0]["url"],"https://www.instagram.com/reel/abc/")
        self.assertEqual(job["context"]["history"][0]["source"],"лето.mp4")

        def linked_video(job, work, guard):
            # Only provider transport is simulated; the worker decodes the delivered MP4 normally.
            (work / "inputs" / uid).write_bytes(data)
            return [{"id":uid,"role":"reference","sha256":hashlib.sha256(data).hexdigest()}], []
        with (patch("reference_chat.subscription_session",return_value=object()),patch("reference_chat.sandbox",return_value=[]),
              patch("reference_chat.download_references",side_effect=linked_video),patch("reference_chat.model_json",side_effect=compare)):
            self.queue.attempt(job_path)
        reply = store.run({"op":"readEditChat","cardId":card})["turns"][-1]
        self.assertEqual(reply["contextEvidence"],{"source":"frames","result":"frames"})
        turn = store.run({**ref_send,"requestId":str(uuid4())})["turns"][-1]
        with (patch("reference_chat.subscription_session",return_value=object()),patch("reference_chat.sandbox",return_value=[]),
              patch("reference_chat.download_references",side_effect=Failure("waiting_material")),
              patch("reference_chat.model_json",return_value={"reply":"Доступны кадры результата."})):
            self.queue.attempt(self.root / "queue" / (turn["id"]+".json"))
        reply = store.run({"op":"readEditChat","cardId":card})["turns"][-1]
        self.assertEqual(reply["contextEvidence"],{"source":"unavailable","result":"frames"})
        with store.db_open() as db:
            self.assertEqual([r["id"] for r in store.jobs_for(db,card)], [output_id])

    def test_open_linked_draft_reuses_card_context_and_prior_reference_conversation(self):
        old = store.run(self.send)["turns"][0]
        with (patch("reference_chat.subscription_session",return_value=object()),
              patch("reference_chat.download_references",side_effect=Failure("waiting_material")),
              patch("reference_chat.model_json",return_value={"reply":"Добавим хук."})):
            self.queue.attempt(self.root / "queue" / (old["id"]+".json"))
        cmd = {"op":"prototypeOpenDraft","id":self.ref}
        first = store.run(cmd)
        self.assertEqual(first["id"], "prototype-"+self.ref)
        self.assertEqual(first,store.run(cmd))
        card = store.run({"op":"card","cardId":first["id"]})
        self.assertEqual(card["prototype"], {"id":self.ref,"title":"Рилс","url":"https://www.instagram.com/reel/abc/"})
        query = {"op":"readEditChat","cardId":card["id"]}
        self.assertEqual(store.run(query)["turns"][0]["reply"],"Добавим хук.")
        current = store.run({**query,"op":"sendEditChat","requestId":str(uuid4()),"message":"Что дальше?"})["turns"][-1]
        ctx = read_json(self.root / "queue" / (current["id"]+".json"))["context"]
        self.assertEqual(ctx["history"][-1]["text"],"Добавим хук.")
        self.assertEqual((ctx["referenceId"],ctx["links"][0]["url"]), (self.ref,card["prototype"]["url"]))
        # Explicitly deleting the library entry does not remove the saved draft or change its video.
        store.run({"op":"prototypeDelete", "id":self.ref})
        self.assertEqual(store.run({"op":"card","cardId":card["id"]})["prototype"], card["prototype"])
        self.assertEqual(store.run(query)["turns"][0]["reply"],"Добавим хук.")

    def test_login_blocks_before_download(self):
        first = store.run(self.send)["turns"][0]
        with patch("reference_chat.subscription_session",side_effect=Failure("auth_required")), patch("reference_chat.download_references") as dl:
            self.queue.attempt(self.root / "queue" / (first["id"]+".json"))
            dl.assert_not_called()
        first = store.run(self.query)["turns"][0]
        self.assertEqual(first["errorCode"],"auth_required")
        self.assertIsNone(first["reply"])

    def test_strict_subscription_invocation(self):
        home = self.work / "private-login"
        home.mkdir(mode=0o700)
        run_commands = []
        def fake_cli(argv, cwd, guard, **kwargs):
            run_commands.append(argv)
            self.assertNotIn("OPENAI_API_KEY", kwargs["env"])
            if argv[1:3] == ["login", "status"]:
                return 0, b"Logged in using ChatGPT", b""
            if argv[1] == "sandbox":
                return 0, b"", b""
            Path(argv[argv.index("-o")+1]).write_text('{"reply":"OK"}')
            return 0, b"", b""
        with (patch.dict(os.environ, {"CODEX_HOME":str(home), "STUDIO_CODEX_MODEL":"different-model",
                                      "OPENAI_API_KEY":"unit-test-must-not-be-inherited"}),
              patch("runtime.run",side_effect=fake_cli)):
            model_json(self.queue.scratch, "test", lambda:None, requested_model="gpt-6.2-astra", reasoning="high")
        argv = run_commands[-1]
        self.assertEqual(argv[argv.index("--model")+1],"gpt-6.2-astra")
        self.assertIn('model_reasoning_effort="high"',argv)
        self.assertIn('forced_login_method="chatgpt"',argv)
        self.assertIn('web_search="disabled"',argv)

    def test_public_card_fallback_only_after_missing_instagram_media(self):
        work = self.work / "video-test"
        (work / "inputs").mkdir(parents=True)
        guard = lambda: None
        job = {"jobId":str(uuid4()),"context":{"links":[{"url":"https://www.instagram.com/reel/abc/"}]}}
        def attempt(argv, cwd, check, *, timeout):
            if "--public-card" not in argv:
                return 2, b"", b""
            Path(argv[argv.index("--output")+1]).write_bytes(b"fixture")
            return 0, b'{"status":"downloaded","verifiedStats":[]}', b""
        with patch("production.run",side_effect=attempt) as run, patch("production.inspect_video") as probe:
            refs, stats = download_references(job,work,guard)
            self.assertEqual((len(refs),stats,run.call_count), (1,[],2))
            probe.assert_called_once_with(work,work/"inputs"/refs[0]["id"],guard)
        with patch("production.run",return_value=(2,b"",b"")) as run, self.assertRaises(Failure):
            download_references({**job,"context":{"links":[{"url":"https://www.youtube.com/watch?v=abcdefghijk"}]}},work,guard)
        self.assertEqual(run.call_count,1)

    def test_drive_requires_configured_source(self):
        job={"jobId":str(uuid4()),"context":{"links":[{"url":"https://drive.google.com/file/d/unit/view"}]}}
        with patch("reference_chat.Drive.from_config",side_effect=Failure("drive_unavailable")), patch("reference_chat.download_references") as public:
            self.assertEqual(get_evidence(job,self.work,lambda:None),([],[],[]))
            public.assert_not_called()
