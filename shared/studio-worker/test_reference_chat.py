"""Durable chat/queue integration without credentials or subscription usage."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
from uuid import uuid4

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
        self.queue = Queue(self.root,self.work / "scratch")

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

    def test_edit_chat_binds_current_frame_and_project(self):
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
        send = {"op":"sendEditChat","cardId":card,"requestId":str(uuid4()),"message":"Где сменить план?", "assetId":uid,"time":3.0}
        with self.assertRaises(store.Problem):
            store.run({**send,"cardId":"other"})
        first, = store.run(send)["turns"]
        self.assertEqual(first["time"],3)
        self.assertEqual(store.run(send)["turns"][0]["id"],first["id"])
        for conflict in ({**send,"time":2}, {**send,"requestId":str(uuid4())}):
            with self.assertRaises(store.Problem):
                store.run(conflict)
        with (patch("reference_chat.subscription_session",return_value=object()),
              patch("reference_chat.sandbox",return_value=[]),
              patch("reference_chat.model_json",return_value={"reply":"Смена плана на отметке 3 с."}) as model):
            self.queue.attempt(self.root / "queue" / (first["id"]+".json"))
            packet = json.loads(model.call_args.args[1].split("JSON с полем reply.\n",1)[1])
            self.assertEqual(packet["sourceKind"],"footage")
            self.assertEqual(packet["time"],3)
            self.assertEqual(packet["frameSeconds"],[0,2,3,4])
            self.assertEqual(len(model.call_args.kwargs["images"]),4)
        reply, = store.run({"op":"readEditChat","cardId":card})["turns"]
        self.assertEqual((reply["status"],reply["evidence"]),("succeeded","frames"))
        output_id = str(uuid4())
        output_dir = self.root / "jobs" / output_id / "output"
        output_dir.mkdir(parents=True)
        (output_dir / "master.mp4").write_bytes(data)
        with store.db_open() as db:
            db.execute("INSERT INTO jobs(id,card,type,notes,created,payload,state) VALUES(?,?,?,?,?,?,?)",
                       (output_id,card,"reel_render","",store.stamp(),"{}","{}"))
        store.atomic_json(self.root / "results" / (output_id + ".json"), {
            "jobId":output_id,"cardId":card,"type":"reel_render","status":"succeeded",
            "result":{"data":{"masterSha256":hashlib.sha256(data).hexdigest()}},
            "artifacts":[{"name":"master.mp4"}]})
        with self.assertRaises(store.Problem):
            store.run({**send,"cardId":"other","assetId":None,"jobId":output_id})
        with patch.object(store, "REPO", WEB.parents[1]):
            out_turn = store.run({"op":"sendEditChat","cardId":card,"requestId":str(uuid4()),
                                  "message":"Сдвинь титр","jobId":output_id,"time":2.5})["turns"][-1]
        self.assertEqual(out_turn["jobId"],output_id)
        with (patch("reference_chat.subscription_session",return_value=object()),
              patch("reference_chat.sandbox",return_value=[]),
              patch("reference_chat.model_json",return_value={"reply":"Подвинь титр на полсекунды."}) as model):
            self.queue.attempt(self.root / "queue" / (out_turn["id"]+".json"))
            packet = json.loads(model.call_args.args[1].split("JSON с полем reply.\n",1)[1])
            self.assertEqual((packet["sourceKind"],packet["time"]),("edit",2.5))
            self.assertEqual(len(model.call_args.kwargs["images"]),4)
        second = store.run({"op":"sendEditChat","cardId":card,"requestId":str(uuid4()),
                            "message":"Сравни с референсом","referenceId":self.ref})["turns"][-1]
        job = read_json(self.root / "queue" / (second["id"]+".json"))
        self.assertEqual(job["context"]["links"][0]["url"],"https://www.instagram.com/reel/abc/")
        self.assertEqual(job["context"]["history"][0]["source"],"лето.mp4")
        with store.db_open() as db:
            self.assertEqual([r["id"] for r in store.jobs_for(db,card)], [output_id])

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

    def test_drive_requires_configured_source(self):
        job={"jobId":str(uuid4()),"context":{"links":[{"url":"https://drive.google.com/file/d/unit/view"}]}}
        with patch("reference_chat.Drive.from_config",side_effect=Failure("drive_unavailable")), patch("reference_chat.download_references") as public:
            self.assertEqual(get_evidence(job,self.work,lambda:None),([],[],[]))
            public.assert_not_called()
