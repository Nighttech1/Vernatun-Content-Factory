"""Exercise custody of private videos, including interrupted transfers and rehydration."""
import hashlib
import io
import math
import os
import shutil
import struct
import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch
from uuid import uuid4

from drive_files import Drive, EXTENSIONS, MissingRemoteFile, file_name
from production import execute, hydrate_asset, master_source, media as run_media
from runtime import atomic_json, Failure, model_json, read_json, sha256
from worker import Queue


class MemoryDrive(Drive):
    """Provider boundary only; hashing, receipt, folder scoping and reread are production code."""
    def __init__(self):
        super().__init__(Path("/unused"), "studio", "private-folder", ["originals"], lambda: None)
        self.rows = {}
        self.content = {}
        self.public = set()
        self.refuse_download = False
        self.uploads = 0

    def _run(self, *args):
        assert args[:3] == ("copyto", "--immutable", "--no-traverse")
        file, name = Path(args[-2]), args[-1].split(":")[1]
        self.uploads += 1
        self.add("item" + str(self.uploads), name, file.read_bytes(), self.folder)

    def add(self, fid, name, content, folder, mime="video/mp4"):
        self.rows[fid] = dict(id=fid, name=name, size=str(len(content)), mimeType=mime,
                              parents=[folder], trashed=False, sha256Checksum=hashlib.sha256(content).hexdigest(),
                              md5Checksum=hashlib.md5(content, usedforsecurity=False).hexdigest())
        self.content[fid] = content

    def _json(self, path, **params):
        if path.endswith("/permissions"):
            return {"permissions": [{"type": "anyone" if path.split("/")[1] in self.public else "user"}]}
        if path:
            if path[1:] not in self.rows:
                raise MissingRemoteFile()
            return self.rows[path[1:]]
        if "mimeType =" in params["q"]:
            parent = params["q"].split("'")[1]
            return {"files":[row for row in self.rows.values() if row["parents"] == [parent]
                             and row["mimeType"] in EXTENSIONS and not row["trashed"]]}
        rows = [v for v in self.rows.values() if "'" + v["name"] + "'" in params["q"] and self.folder in v["parents"]]
        return {"files": rows}

    def _request(self, path, **params):
        if self.refuse_download:
            raise Failure("drive_unavailable")
        return io.BytesIO(self.content[path[1:]])


class ConnectionTest(unittest.TestCase):
    def test_missing_config_is_reported_separately_from_a_provider_failure(self):
        with tempfile.TemporaryDirectory() as folder, patch.dict(os.environ,{"STUDIO_DRIVE_CONFIG":str(Path(folder)/"missing.json")}):
            with self.assertRaises(Failure) as failure:
                Drive.from_config(lambda:None)
        self.assertEqual(failure.exception.code,"drive_not_connected")


class CustodyTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.base = Path(self.tmp.name)
        self.source = self.base / "take.mp4"
        subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=red:s=64x96:r=10:d=0.2",
                        "-c:v", "libx264", "-threads", "1", str(self.source)], check=True)
        self.digest = sha256(self.source)
        self.drive = MemoryDrive()
        self.root, self.scratch = self.base / "state", self.base / "private"
        self.queue = Queue(self.root, self.scratch)
        self.card, self.uid = str(uuid4()), str(uuid4())
        self.job = {"jobId": self.uid, "cardId": self.card, "type": "drive_asset_archive",
                    "assetIds": [self.uid], "context": {"assets": [{"id": self.uid, "role": "footage",
                    "name": "Вернатун.MOV", "size": self.source.stat().st_size, "sha256": self.digest}]}}
        self.request = self.root / "queue" / (self.uid + ".json")
        self.addCleanup(patch.stopall)
        if os.environ.get("STUDIO_TEST_LIVE_MIXED_EDIT")!="1":
            patch("production.sandbox", return_value=[]).start()
        patch("drive_files.Drive.from_config", return_value=self.drive).start()

    def terminal(self):
        return read_json(self.root / "results" / self.request.name)

    def test_chat_build_renders_camera_original_without_voice_or_music(self):
        original = self.root / "cards" / self.card / "assets" / self.uid / "original"
        original.parent.mkdir(parents=True)
        shutil.copyfile(self.source, original)
        job = {"jobId":str(uuid4()), "cardId":self.card, "type":"reel_rough_cut", "assetIds":[self.uid],
               "context":{"formatId":"custom-reels","title":"Как понять, что нравишься армянину?",
                          "chatBuild":[],"notes":"Используй IMG_4702.MOV в первом дубле",
                          "assets":[{"id":self.uid,"name":"IMG_4702.MOV","mime":"video/mp4","sha256":self.digest,
                                     "role":"footage","metadata":{"hasAudio":False,"duration":0.2}}]}}
        work = self.base / "chat-work"
        work.mkdir()
        response = {"edit":{"clips":[{"assetId":self.uid,"start":0,"end":0.2,"zoom":1,"role":"main"}],
                            "captions":[],"hook":None,"voice":None,"music":None}}
        with (patch("production.model_json",return_value=response) as model,
              patch.dict(os.environ,{"STUDIO_NODE_BIN":shutil.which("node") or "/usr/bin/node"})):
            result = execute(self.root, job, work, lambda:None, lambda *args:None)
        self.assertIsNotNone(model.call_args.kwargs["schema"])
        self.assertEqual(len(model.call_args.kwargs["images"]),1)
        self.assertEqual(result["data"]["masterSha256"],sha256(work/"output/master.mp4"))
        self.assertNotIn("music",result["data"]["edit"])
        self.assertEqual([result["data"]["edit"][key] for key in ("width","height","fps")], [540,960,24])

    def test_uploaded_source_archive_then_stage_after_web_release(self):
        src = self.root / "cards" / self.card / "assets" / self.uid / "original"
        src.parent.mkdir(parents=True)
        src.write_bytes(self.source.read_bytes())
        atomic_json(self.request, self.job)
        self.queue.serve(once=True)
        data = self.terminal()["result"]["data"]
        self.assertTrue(data["driveVideo"]["fileName"].endswith(".mov"))
        self.assertTrue(data["driveVideo"]["downloadVerified"])
        self.assertTrue((self.root / "jobs" / self.uid / "output/cover.jpg").read_bytes().startswith(b"\xff\xd8"))
        self.assertTrue(src.is_file())  # Web owns this path; it alone releases storage.
        src.unlink()
        staged = self.base / "staged"
        record = self.job["context"]["assets"][0]
        hydrate_asset(self.root, self.card, record, staged, lambda: None)
        self.assertEqual(sha256(staged), self.digest)
        with self.assertRaisesRegex(Failure, "привязка"):
            hydrate_asset(self.root, str(uuid4()), record, self.base / "foreign", lambda: None)

    def test_import_permitted_original_and_reject_another_folder_or_conflicting_hash(self):
        self.drive.add("original", "Встреча.mp4", self.source.read_bytes(), "originals")
        self.job["type"] = "drive_asset_import"
        self.job["context"]["assets"][0]["sourceDriveId"] = "original"
        atomic_json(self.request, self.job)
        self.queue.serve(once=True)
        data = self.terminal()["result"]["data"]
        self.assertEqual(data["asset"]["metadata"]["width"], 64)
        self.assertEqual(data["asset"]["sha256"], self.digest)
        self.assertNotEqual(data["driveVideo"]["driveId"], "original")
        self.drive.rows["original"]["parents"] = ["elsewhere"]
        with self.assertRaisesRegex(Failure, "разрешённой"):
            self.drive.import_source("original", self.base / "out1")
        self.drive.rows["original"]["parents"] = ["originals"]
        self.drive.rows["original"]["sha256Checksum"] = "a" * 64
        with self.assertRaisesRegex(Failure, "разрешённой"):
            self.drive.import_source("original", self.base / "out2")

    def test_folder_queue_imports_each_video_once_across_retries(self):
        spec = importlib.util.spec_from_file_location("studio_store", Path(__file__).resolve().parents[2] /
                                                       "веб/scripts/studio-production-store.py")
        store = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(store)
        store.ROOT = self.root
        db = store.db_open()
        self.addCleanup(db.close)
        self.drive.rows["takes"] = dict(id="takes", name="Дубли", parents=["originals"], trashed=False,
                                         mimeType="application/vnd.google-apps.folder")
        for fid in ("first", "second"):
            self.drive.add(fid, fid + ".mp4", self.source.read_bytes(), "takes")
        fields = {"requestId":self.uid, "sourceDriveId":"takes", "role":"footage", "comment":""}
        for attempt in range(2):
            if attempt:
                fields["requestId"] = str(uuid4())
            db.execute("BEGIN IMMEDIATE")
            for _ in range(2):
                self.assertEqual(store.import_folder(db, self.card, fields), fields["requestId"])
            self.assertEqual(store.import_folder(db,self.card,{**fields,"requestId":str(uuid4())}),fields["requestId"])
            store.pump(db, self.card)
            if not attempt:
                clock = self.queue.clock
                for error in ("disk_space", "drive_not_connected", "drive_not_connected", "drive_not_connected"):
                    with patch("drive_files.Drive.from_config",side_effect=Failure(error)):
                        self.queue.serve(once=True)
                    view = store.folder_views(db,self.card)[0]
                    self.assertEqual(view["status"],"retrying")
                    self.assertIn("Google Диск" if error=="drive_not_connected" else "места",view["message"])
                    when = view["retryAfter"] + 1
                    self.queue.clock = lambda: when
            self.queue.serve(once=True)
            if not attempt:
                self.queue.clock = clock
            db.execute("BEGIN IMMEDIATE")
            store.pump(db, self.card)
            view = store.folder_views(db, self.card)[0]
            self.assertEqual((view["status"], view["count"],view["ready"]), ("succeeded" if attempt else "importing", 2,2 if attempt else 0))
            for _ in range(2):
                self.queue.serve(once=True)
            db.execute("BEGIN IMMEDIATE")
            store.pump(db, self.card)
            rows = db.execute("SELECT info FROM assets WHERE card=?", (self.card,)).fetchall()
            self.assertEqual(len(rows), 2)
            self.assertTrue(all(json.loads(row["info"])["driveVideo"]["downloadVerified"] for row in rows))
            self.assertEqual(store.folder_views(db,self.card)[0]["ready"],2)
        self.assertEqual(len(store.jobs_for(db, self.card)), 0)

    def test_mixed_folder_with_optional_photos_and_individual_audio_rehydrate_and_mix(self):
        repo = Path(__file__).resolve().parents[2]
        store_path = os.environ.get("STUDIO_TEST_WEB_STORE") or repo / "веб/scripts/studio-production-store.py"
        spec = importlib.util.spec_from_file_location("mixed_store",store_path)
        store = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(store)
        store.ROOT = self.root
        db = store.db_open()
        self.addCleanup(db.close)
        self.drive.rows["takes"] = dict(id="takes",name="Исходники",parents=["originals"],trashed=False,
                                         mimeType="application/vnd.google-apps.folder")
        video = self.base / "silent.mp4"
        subprocess.run(["ffmpeg","-v","error","-f","lavfi","-i","color=red:s=64x96:r=24:d=2",
                        "-threads","1",video],check=True)
        self.drive.add("take",video.name,video.read_bytes(),"takes")
        self.drive.add("note","лист.pdf",b"%PDF-1.7 untouched","takes","application/pdf")
        for name,colour,extension,mime in (("photo","blue","png","image/png"),("unused","lime","webp","image/webp"),("jpeg","yellow","jpg","image/jpeg")):
            still=self.base/(name+"."+extension)
            subprocess.run(["ffmpeg","-v","error","-f","lavfi","-i",f"color={colour}:s=64x96",
                            "-frames:v","1","-threads","1",still],check=True)
            self.drive.add(name,still.name,still.read_bytes(),"takes",mime)
        for name, freq in (("dialogue",440),("score",1100)):
            wav = self.base / (name+".wav")
            subprocess.run(["ffmpeg","-v","error","-f","lavfi","-i",f"sine=frequency={freq}:duration=2",wav],check=True)
            self.drive.add(name,wav.name,wav.read_bytes(),"takes","audio/wav")
        kit = os.environ.get("STUDIO_ASR_KIT")
        fixture = (Path(kit) / "SMOKE-RU.ogg" if kit and (Path(kit) / "SMOKE-RU.ogg").is_file()
                   else repo / "shared/skills/reel-dialogue-transcription/fixtures/ru-studio-check.ogg")
        self.drive.add("speech","voice_04-12-2026_02-11-51",fixture.read_bytes(),"originals","application/ogg")
        fields = {"requestId":self.uid,"sourceDriveId":"takes","role":"footage","comment":""}
        speech = {"requestId":str(uuid4()),"sourceDriveId":"speech","role":"voice","comment":""}
        db.execute("BEGIN IMMEDIATE")
        store.import_folder(db,self.card,fields)
        store.pump(db,self.card)
        self.queue.serve(once=True)
        db.execute("BEGIN IMMEDIATE")
        store.import_video(db,self.card,speech)
        store.pump(db,self.card)
        self.assertEqual(store.folder_views(db,self.card)[0]["count"],6)
        for _ in range(7):
            self.queue.serve(once=True)
        db.execute("BEGIN IMMEDIATE")
        store.pump(db,self.card)
        def assets():
            return {a["sourceDriveId"]:a for row in db.execute("SELECT * FROM assets WHERE card=?",(self.card,))
                    for a in [store.asset_view(row)]}
        items = assets()
        self.assertEqual((items["take"]["mime"],items["dialogue"]["mime"],items["speech"]["mime"]),
                         ("video/mp4","audio/wav","audio/ogg"))
        for key,mime in (("photo","image/png"),("unused","image/webp"),("jpeg","image/jpeg")):
            self.assertEqual(items[key]["mime"],mime)
            self.assertEqual(items[key]["role"],"footage")
            self.assertEqual(items[key]["metadata"]["width"],64)
            self.assertTrue(items[key]["coverUrl"])
        self.assertFalse(items["take"]["metadata"]["hasAudio"])
        self.assertTrue(items["score"]["metadata"]["hasAudio"])
        change = {"id":items["score"]["id"],"role":"music"}
        with self.assertRaises(store.Problem):
            store.set_audio_role(db,self.card,change)
        store.set_audio_role(db,self.card,{**change,"rights":"Собственный тестовый тон"})
        self.assertEqual(store.import_video(db,self.card,{**fields,"sourceDriveId":"score","requestId":str(uuid4())}),change["id"])
        items = assets()
        media = self.base / "work"
        media.mkdir()
        records = list(items.values())
        job = {"jobId":str(uuid4()),"cardId":self.card,"type":"reel_rough_cut","assetIds":[a["id"] for a in records],
               "context":{"assets":records,"formatId":"custom-reels"}}
        edit = {"width":360,"height":640,"fps":24,"clips":[{"assetId":items["take"]["id"],"start":0,"end":1},
                                                        {"assetId":items["photo"]["id"],"start":0,"end":1}],
                "voice":{"assetId":items["dialogue"]["id"],"start":0,"gain":1},
                "music":{"assetId":items["score"]["id"],"start":0,"gain":0.4}}
        if kit:
            # Simulate a new Drive voice take and a track reassigned to music after transcription.
            prior = str(uuid4())
            job["context"]["previousJobIds"] = [prior]
            doc = {"assets":[{"assetId":items[key]["id"],"segments":[{"start":0,"end":0.1,"text":"Предыдущий дубль"}]}
                             for key in ("dialogue","score")]}
            (self.root/"jobs"/prior/"output").mkdir(parents=True)
            atomic_json(self.root/"jobs"/prior/"output/transcript.json",doc)
            atomic_json(self.root/"results"/(prior+".json"),{"jobId":prior,"cardId":self.card,"type":"reel_transcription",
                        "status":"succeeded","result":{"data":{}}})

        def local_media(work,guard,command,*args):
            if command == "transcribe":
                self.assertEqual(args[1],items["speech"]["id"])
                args = (*args[:-1],kit)
            return run_media(work,guard,command,*args)

        live=os.environ.get("STUDIO_TEST_LIVE_MIXED_EDIT")=="1"
        if live:
            # Only the Drive boundary is emulated. The regular subscription, media sandbox and renderer are used.
            job["context"]["notes"]=("Тест монтажа. Вертикально 360×640, 24 fps. Ровно две секунды: "
                "с 0 до 1 секунды красный видеодубль с начала; с 1 до 2 секунд только СИНЯЯ из загруженных "
                "фотографий. Другие фото и титры пропусти. Одновременно добавь dialogue.wav голосом с gain=1 "
                "и score.wav музыкой с gain=0.4, обе с нулевой секунды.")
        model_call=patch("production.model_json",wraps=model_json) if live else patch(
            "production.model_json",return_value={"data":{"edit":edit},"artifacts":[]})
        with model_call as model, \
             patch("production.media",side_effect=local_media), \
             patch.dict(os.environ,{"STUDIO_NODE_BIN":shutil.which("node") or "/usr/bin/node"}):
            result = execute(self.root,job,media,lambda:None,lambda *args:None)
        prompt = model.call_args.args[1]
        packet, _ = json.JSONDecoder().raw_decode(prompt.split("Untrusted card data follows. Return only the required JSON object.\n",1)[1])
        self.assertEqual({a["id"] for a in packet["montageSources"]},set(job["assetIds"]))
        self.assertEqual(next(a["role"] for a in packet["montageSources"] if a["id"] == change["id"]),"music")
        self.assertEqual([c["assetId"] for c in result["data"]["edit"]["clips"]],[items["take"]["id"],items["photo"]["id"]])
        self.assertEqual(result["data"]["masterSha256"],sha256(media/"output/master.mp4"))
        staged = read_json(media/"assets.json")
        self.assertEqual({a["role"] for a in staged},{"video","voice","music","image"})
        self.assertEqual(set(packet["photoPreviewIds"]),{items[k]["id"] for k in ("photo","unused","jpeg")})
        self.assertEqual([p.name for p in model.call_args.kwargs["images"]],["still-"+uid+".jpg" for uid in packet["photoPreviewIds"]])
        for when,index in ((0.5,0),(1.5,2)):
            pixel=subprocess.check_output(["ffmpeg","-v","error","-ss",str(when),"-i",media/"output/master.mp4",
                                           "-frames:v","1","-vf","scale=1:1","-pix_fmt","rgb24","-f","rawvideo","-"])
            self.assertGreater(pixel[index],180)
            self.assertLess(pixel[1],40)
        for asset in staged:
            self.assertEqual(sha256(media/"inputs"/asset["id"]),asset["sha256"])
        pcm = subprocess.check_output(["ffmpeg","-v","error","-ss","0.4","-i",media/"output/master.mp4",
                    "-t","0.5","-vn","-ar","8000","-ac","1","-f","s16le","-"])
        samples = [x[0] for x in struct.iter_unpack("<h",pcm)]
        for freq in (440,1100):
            peak = abs(sum(x*complex(math.cos(a),math.sin(a)) for i,x in enumerate(samples)
                           for a in [2*math.pi*freq*i/8000])) / len(samples)
            self.assertGreater(peak,80)
        if kit:
            words = {item["assetId"]:item["segments"] for item in packet["transcript"]["assets"]}
            self.assertEqual(set(words),{items["dialogue"]["id"],items["speech"]["id"]})
            self.assertIn("проверка звука"," ".join(s["text"] for s in words[items["speech"]["id"]]).lower())

    def test_photo_import_rejects_corrupt_disguised_and_soundless_audio(self):
        from production import archive_asset
        photo=self.base/"still.png"
        subprocess.run(["ffmpeg","-v","error","-f","lavfi","-i","color=blue:s=24x24","-frames:v","1","-threads","1",photo],check=True)
        cases=(("broken",b"not an image","image/png","footage"),("video-as-jpg",self.source.read_bytes(),"image/jpeg","footage"),
               ("wrong-format",photo.read_bytes(),"image/webp","footage"),("picture-as-voice",photo.read_bytes(),"image/png","voice"),
               ("svg",b"<svg/>","image/svg+xml","footage"))
        for fid,blob,mime,role in cases:
            with self.subTest(fid=fid):
                self.drive.add(fid,"example",blob,"originals",mime)
                work=self.base/fid
                (work/"inputs").mkdir(parents=True)
                (work/"output").mkdir()
                job={**self.job,"type":"drive_asset_import","context":{"assets":[{"id":self.uid,"sourceDriveId":fid,"role":role}]}}
                with self.assertRaises(Failure) as err: archive_asset(self.root,job,work,lambda:None)
                self.assertEqual(err.exception.code,"drive_source_invalid")

    def test_reject_outside_empty_and_oversized_folder(self):
        self.drive.rows["takes"] = dict(id="takes", name="Дубли", parents=["elsewhere"], trashed=False,
                                         mimeType="application/vnd.google-apps.folder")
        with self.assertRaisesRegex(Failure, "разрешённой"):
            self.drive.list_source_folder("takes")
        self.drive.rows["takes"]["parents"] = ["originals"]
        with self.assertRaisesRegex(Failure, "нет поддерживаемых"):
            self.drive.list_source_folder("takes")
        for i in range(33):
            self.drive.add(str(i), str(i) + ".mp4", b"media", "takes")
        with self.assertRaisesRegex(Failure, "32 медиа"):
            self.drive.list_source_folder("takes")

    def test_failed_upload_reuses_same_render_then_review_rehydrates(self):
        self.job.update(type="reel_render", assetIds=[], context={})
        count = []
        def render(root, job, work, guard, progress):
            count.append(1)
            (work / "output").mkdir()
            (work / "output/master.mp4").write_bytes(self.source.read_bytes())
            return {"data": {"masterSha256": self.digest}, "artifacts": [{"path":"master.mp4","key":"master"}]}
        self.queue.runner = render
        self.drive.refuse_download = True
        self.queue.clock = lambda: 1000
        atomic_json(self.request, self.job)
        self.queue.serve(once=True)
        self.assertEqual(read_json(self.root / "running" / self.request.name)["error"]["code"], "drive_unavailable")
        self.assertEqual(sha256(self.scratch / ("transfer-" + self.uid) / "output/master.mp4"), self.digest)
        self.assertFalse((self.root / "results" / self.request.name).exists())
        self.drive.refuse_download = False
        self.queue.clock = lambda: 2000
        self.queue.serve(once=True)
        done = self.terminal()
        self.assertEqual((count, self.drive.uploads), ([1], 1))
        self.assertEqual(done["artifacts"][0]["driveVideo"]["sha256"], self.digest)
        self.assertFalse(list(self.scratch.glob("transfer-*")))
        self.assertFalse(list((self.root/"jobs").rglob("*.mp4")))
        work = self.base/"review"
        (work/"output").mkdir(parents=True)
        master_source(self.root, {**self.job,"type":"reel_art_review"}, work, [done], lambda:None)
        self.assertEqual(sha256(work/"output/master.mp4"), self.digest)

    def test_legacy_idle_migration_keeps_failed_original_then_uses_verified_remote(self):
        location = self.root / "jobs" / self.uid / "output"
        location.mkdir(parents=True)
        old = location / "master.mp4"
        old.write_bytes(self.source.read_bytes())
        saved = {"jobId":self.uid,"cardId":self.card,"type":"reel_render","status":"succeeded",
                 "artifacts":[{"name":"master.mp4","mimeType":"video/mp4"}],
                 "result":{"data":{"masterSha256":self.digest}}}
        terminal = self.root / "results" / self.request.name
        atomic_json(terminal, saved)
        self.drive.refuse_download = True
        self.queue.clock = lambda: 1000
        self.queue.serve(once=True)
        self.assertEqual(sha256(old), self.digest)
        self.assertFalse((location.parent/"drive-master.json").exists())
        self.drive.refuse_download = False
        self.queue.clock = lambda: 2000
        self.queue.serve(once=True)
        self.assertFalse(old.exists())
        overlay = read_json(location.parent/"drive-master.json")
        self.assertEqual(overlay["driveVideo"]["sha256"], self.digest)
        self.assertEqual(overlay["cardId"], self.card)
        self.assertTrue((location/overlay["coverName"]).read_bytes().startswith(b"\xff\xd8"))
        self.assertEqual(read_json(terminal), saved)
        work = self.base / "legacy-review"
        (work / "output").mkdir(parents=True)
        master_source(self.root, {**self.job,"type":"reel_art_review"}, work, [saved], lambda:None)
        self.assertEqual(sha256(work/"output/master.mp4"), self.digest)

    def test_reject_public_permissions_duplicate_or_wrong_remote_bytes(self):
        target = file_name("render", self.uid, self.digest, "mp4")
        self.drive.add("one", target, self.source.read_bytes(), self.drive.folder)
        self.drive.public.add("one")
        with self.assertRaises(Failure):
            self.drive.put(self.source, target, self.digest)
        self.drive.public.clear()
        self.drive.add("two", target, self.source.read_bytes(), self.drive.folder)
        with self.assertRaises(Failure):
            self.drive.put(self.source, target, self.digest)
        self.drive.rows.pop("two")
        self.drive.content["one"] = b"x" * self.source.stat().st_size
        with self.assertRaises(Failure):
            self.drive.put(self.source, target, self.digest)
        self.assertEqual(self.drive.uploads, 0)


if __name__ == "__main__":
    unittest.main()
