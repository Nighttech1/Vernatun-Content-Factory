import os
import subprocess
from pathlib import Path
import shutil
import sys
import tempfile
import time
import unittest
from unittest.mock import patch
from uuid import uuid4

import production
from runtime import Failure, atomic_json, read_json, run, subscription_env
from worker import Queue, Shutdown


class WorkerTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        base = Path(self.temp.name)
        self.root, self.scratch = base / "state", base / "private"
        self.count = 0
        self.q = Queue(self.root, self.scratch, self.render)
        self.id = str(uuid4())
        self.job = {"jobId": self.id, "cardId": "11111111-1111-4111-8111-111111111111", "type": "reel_script", "assetIds": [],
                    "context": {"formatId":"custom-reels", "assets":[]}}
        self.request = self.root / "queue" / (self.id + ".json")
        atomic_json(self.request, self.job)

    def render(self, root, job, work, guard, progress):
        self.count += 1
        (work / "output").mkdir()
        (work / "output/file.txt").write_text("example")
        return {"data": {}, "artifacts": [{"key": "demo", "path": "file.txt"}]}

    def status(self, name):
        return read_json(self.root / name / self.request.name)

    def test_durable_success_duplicate_and_cleanup(self):
        self.q.serve(once=True)
        self.assertEqual(self.status("results")["status"], "succeeded")
        self.assertEqual((self.root / "jobs" / self.id / "output/file.txt").read_text(), "example")
        atomic_json(self.request, self.job)
        self.q.serve(once=True)
        self.assertFalse(self.request.exists())
        self.assertEqual(self.count, 1)
        self.assertEqual(list(self.scratch.glob("attempt-*")), [])

    def test_local_render_publication_without_drive(self):
        pending = self.scratch / "test-render"
        output = pending / "output"
        output.mkdir(parents=True)
        master = output / "master.mp4"
        master.write_bytes(b"verified local master")
        job = {**self.job, "type": "reel_render"}
        result = {"data": {"masterSha256": production.sha256(master)},
                  "artifacts": [{"key": "master", "path": "master.mp4"}]}
        with patch("worker.Drive.from_config", side_effect=Failure("drive_not_connected")):
            records = self.q.publish_videos(job, pending, result, lambda: None)
        self.assertEqual(records, [{"name": "master.mp4", "mimeType": "video/mp4"}])
        self.assertEqual((self.root / "jobs" / self.id / "output" / "master.mp4").read_bytes(), master.read_bytes())

    def test_recovery_keeps_request_after_shutdown(self):
        def halt(*args):
            raise Shutdown()
        self.q.runner = halt
        with self.assertRaises(Shutdown):
            self.q.serve(once=True)
        self.assertTrue(self.request.exists())
        self.assertEqual(self.status("running")["attempt"], 1)
        self.q.runner = self.render
        self.q.serve(once=True)
        self.assertEqual(self.status("results")["status"], "succeeded")

    def test_dictation_keeps_its_floor_on_both_volumes_and_media_reserve(self):
        original = shutil.disk_usage(self.root)
        with patch.object(production,"RESERVE",768*1024**2), patch("shutil.disk_usage") as disk:
            space = original._replace(free=716*1024**2)
            disk.return_value = space
            with self.assertRaises(Failure) as media:
                production.disk_check(self.root)
            self.assertEqual(media.exception.code,"disk_space")
            production.disk_check(self.scratch,production.DICTATION_WORK_BYTES,dictation=True)
            disk.side_effect = lambda path: space._replace(free=(140 if path == self.scratch else 716)*1024**2)
            self.job["type"]="reel_dictation"
            atomic_json(self.request,self.job)
            self.q.serve(once=True)
            self.assertEqual(self.status("failed")["error"]["code"],"dictation_space")
            self.assertEqual(self.count,0)

    def test_single_worker(self):
        with self.q.lock() as first:
            self.assertTrue(first)
            other = Queue(self.root, self.scratch, self.render)
            other.serve(once=True)
        self.assertEqual(self.count, 0)
        self.assertTrue(self.request.exists())

    def test_quota_wait_cancel_immediately(self):
        def quota(*args):
            raise Failure("quota")
        self.q.runner = quota
        self.q.serve(once=True)
        self.assertEqual(self.status("running")["status"], "retrying")
        self.q.runner = self.render
        self.q.serve(once=True)
        self.assertEqual(self.count, 0)
        atomic_json(self.root / "cancel" / self.request.name, {})
        self.q.serve(once=True)
        self.assertEqual(self.status("failed")["status"], "cancelled")

    def test_transient_retry_limit(self):
        def down(*args):
            raise Failure("model_unavailable")
        self.q.runner = down
        for value in [1000, 2000, 3000]:
            self.q.clock = lambda: value
            self.q.serve(once=True)
        self.assertEqual(self.status("failed")["error"]["code"], "model_unavailable")

    def test_asset_escape_and_foreign_history(self):
        with self.assertRaises(Failure):
            production.checked_file(self.root, "cards", "../x")
        other = dict(self.job, cardId="foreign", status="succeeded")
        atomic_json(self.root / "results" / self.request.name, other)
        self.job["context"]["previousJobIds"] = [self.id]
        with self.assertRaises(Failure):
            production.previous_jobs(self.root, self.job)

    def test_deny_symlink_output(self):
        def bad(root, job, work, guard, progress):
            result = self.render(root, job, work, guard, progress)
            path = work / "output/file.txt"
            path.unlink()
            path.symlink_to(self.request)
            return result
        self.q.runner = bad
        self.q.serve(once=True)
        self.assertEqual(self.status("failed")["error"]["code"], "invalid_job")

    def test_subscription_environment_no_inherited_credentials(self):
        with patch.dict(os.environ, {"SAMPLE_SECRET": "present", "OPENAI_API_KEY":"example",
                                     "STUDIO_CODEX_PROXY":"http://127.0.0.1:10809"}):
            env = subscription_env(self.scratch)
        self.assertFalse({"SAMPLE_SECRET","OPENAI_API_KEY"} & env.keys())
        self.assertEqual(env["HTTPS_PROXY"], "http://127.0.0.1:10809")
        with patch.dict(os.environ, {"STUDIO_CODEX_PROXY":"https://arbitrary.example"}), self.assertRaises(Failure):
            subscription_env(self.scratch)

    def test_cancel_or_timeout_kills_command(self):
        marker = self.scratch / "late"
        cmd = [sys.executable, "-c", "import subprocess,sys,time;subprocess.Popen([sys.executable,'-c',"
               "'import time,pathlib;time.sleep(.8);pathlib.Path('+repr(sys.argv[1])+').touch()']);time.sleep(20)", str(marker)]
        with self.assertRaisesRegex(Failure, "время"):
            run(cmd, self.scratch, lambda:None, timeout=.25)
        time.sleep(.8)
        self.assertFalse(marker.exists())

    def test_invalid_final_approval(self):
        sha = "a" * 64
        review = {"type":"reel_art_review","jobId":self.id,"result":{"data":{"masterSha256":sha,
                  "renderJobId":"v1","modelArtVerdict":"ACCEPT","modelEditorVerdict":"ACCEPT",
                  "requiresPlayback":True,"findings":[]}}}
        proof = {"confirmed":True,"masterSha256":sha,"renderJobId":"v1","reviewJobId":self.id}
        self.assertTrue(production.playback_approved([review], proof, "v1", sha))
        self.assertFalse(production.playback_approved([review], {}, "v1", sha))
        review["result"]["data"]["findings"].append({"timecode":"0:02"})
        self.assertFalse(production.playback_approved([review], proof, "v1", sha))

    def test_master_remains_blocked_until_human_playback_then_verified_delivery(self):
        render_id, script_id, delivery_id = (str(uuid4()) for _ in range(3))
        location = self.root / "jobs" / render_id / "output"
        location.mkdir(parents=True)
        master = location / "master.mp4"
        subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=s=2160x3840:r=60:d=0.04",
                        "-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono", "-t", "0.04",
                        "-c:v", "libx264", "-preset", "ultrafast", "-threads", "1", "-c:a", "aac", str(master)], check=True)
        digest = production.sha256(master)
        qa = {"sha256":digest, "decoded":True, "status":"technical_checks_passed", "width":2160,
              "height":3840,"fps":60,"videoCodec":"h264","audioCodec":"aac","duration":.04}
        atomic_json(location / "qa.json", qa)
        for uid, stage, data in [(render_id, "reel_render", {"masterSha256":digest}),
                                 (script_id, "reel_script", {"caption":"Подпись к публикации"})]:
            atomic_json(self.root / "results" / (uid+".json"), {"jobId":uid,"cardId":"11111111-1111-4111-8111-111111111111","type":stage,
                        "status":"succeeded","result":{"data":data,"artifacts":[]}})
        self.job.update(type="reel_art_review")
        self.job["context"]["previousJobIds"] = [script_id, render_id]
        atomic_json(self.request, self.job)
        def media_fixture(work, guard, *_):
            self.assertEqual(production.sha256(work/"output/master.mp4"), digest)
            (work/"output/frame-0.jpg").write_bytes(b"frame-provided-by-media-fixture")
            atomic_json(work/"output/qa.json",{**qa,"frames":[{"file":"frame-0.jpg"}],
                        "asr":{"sha256":digest,"segments":[{"text":"Реплика"}]}})
        def review_fixture(*_, **kwargs):
            self.assertEqual(len(kwargs["images"]),1)
            return {"data":{"artVerdict":"ACCEPT","editorVerdict":"ACCEPT","findings":[],
                        "checklist":[{"criterion":str(i),"observation":"0:00 замечаний нет"} for i in range(10)]},"artifacts":[]}
        self.q.runner = production.execute
        with patch.dict(os.environ, {"STUDIO_NODE_BIN":shutil.which("node")}), patch(
                "production.model_json", side_effect=review_fixture), patch("production.media", side_effect=media_fixture):
            self.q.serve(once=True)
        data = self.status("results")["result"]["data"]
        self.assertTrue(data["requiresPlayback"])
        self.assertEqual(data["artVerdict"],"BLOCKED")
        self.assertEqual(data["modelArtVerdict"],"ACCEPT")
        self.job["context"].update(previousJobIds=[script_id,render_id,self.id],approvedJobIds=[script_id],
                                  approvedRenderJobId=render_id,approvedMasterSha256=digest,
                                  playbackApproval={"confirmed":True,"masterSha256":digest,"renderJobId":render_id,"reviewJobId":self.id})
        self.job.update(type="reel_delivery",jobId=delivery_id)
        delivery = self.root/"queue"/(delivery_id+".json")
        atomic_json(delivery,self.job)
        def delivery_fixture(work,job,uid,digest,caption,guard):
            self.assertEqual(uid,render_id)
            self.assertEqual(production.sha256(work/"output/master.mp4"),digest)
            receipt={"sha256":digest,"bytes":master.stat().st_size,"versionId":uid,"cardId":"11111111-1111-4111-8111-111111111111",
                     "driveId":"fixture","fileName":"fixture.mp4","driveUrl":"https://drive.google.com/open?id=fixture",
                     "downloadVerified":True}
            atomic_json(work/"output/delivery.json",receipt)
            return {"data":{"masterSha256":digest,"caption":caption,"delivery":receipt},"artifacts":[{"key":"master","path":"master.mp4"}]}
        with patch.dict(os.environ, {"STUDIO_NODE_BIN":shutil.which("node")}), patch("production.deliver",side_effect=delivery_fixture), patch("production.sandbox", return_value=[]):
            self.q.serve(once=True)
        final=read_json(self.root/"results"/delivery.name)
        self.assertEqual(final["result"]["data"]["caption"],"Подпись к публикации")
        delivered = final["artifacts"][0]
        self.assertEqual(delivered["driveVideo"]["sha256"], digest)
        self.assertEqual(delivered["driveVideo"]["driveUrl"], "https://drive.google.com/file/d/fixture/view")
        self.assertTrue((self.root/"jobs"/delivery_id/"output"/delivered["coverName"]).is_file())
        self.assertFalse((self.root/"jobs"/delivery_id/"output/master.mp4").exists())

    def test_script_uses_real_catalog_validation(self):
        result = {"data":{"title":"Заголовок","hook":"Начало","script":"Сцена встречи","caption":"Описание",
                          "participants":["Участник"], "props":["Стол"]},"artifacts":[]}
        with patch.dict(os.environ, {"STUDIO_NODE_BIN":shutil.which("node")}), patch("production.model_json",return_value=result):
            self.q.runner = production.execute
            self.q.serve(once=True)
        self.assertEqual(self.status("results")["result"]["data"]["title"], "Заголовок")


if __name__ == "__main__":
    unittest.main()
