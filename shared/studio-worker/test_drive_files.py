"""Exercise custody of private videos, including interrupted transfers and rehydration."""
import hashlib
import io
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch
from uuid import uuid4

from drive_files import Drive, file_name
from production import hydrate_asset, master_source
from runtime import atomic_json, Failure, read_json, sha256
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

    def add(self, fid, name, content, folder):
        self.rows[fid] = dict(id=fid, name=name, size=str(len(content)), mimeType="video/mp4",
                              parents=[folder], trashed=False, sha256Checksum=hashlib.sha256(content).hexdigest(),
                              md5Checksum=hashlib.md5(content, usedforsecurity=False).hexdigest())
        self.content[fid] = content

    def _json(self, path, **params):
        if path.endswith("/permissions"):
            return {"permissions": [{"type": "anyone" if path.split("/")[1] in self.public else "user"}]}
        if path:
            return self.rows[path[1:]]
        rows = [v for v in self.rows.values() if "'" + v["name"] + "'" in params["q"] and self.folder in v["parents"]]
        return {"files": rows}

    def _request(self, path, **params):
        if self.refuse_download:
            raise Failure("drive_unavailable")
        return io.BytesIO(self.content[path[1:]])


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
        patch("production.sandbox", return_value=[]).start()
        patch("drive_files.Drive.from_config", return_value=self.drive).start()

    def terminal(self):
        return read_json(self.root / "results" / self.request.name)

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
