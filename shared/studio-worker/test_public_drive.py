"""Use real media, worker result records, staging and hashing; simulate Google HTTP only."""
from email.message import Message
from io import BytesIO
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from uuid import uuid4

from production import execute, stage_assets
from public_drive import DOWNLOAD, PublicDrive, source_reader
from runtime import Failure, atomic_json, sha256


def reply(data, mime="text/html", name=None):
    body = BytesIO(data)
    body.headers = Message()
    body.headers["Content-Type"] = mime
    body.headers["Content-Length"] = str(len(data))
    if name:
        body.headers["Content-Disposition"] = f'attachment; filename="{name}"'
    body.status = 200
    return body


def folder(names):
    return reply(("<title>Видео</title>" + "".join(
        f'<a href="https://drive.google.com/file/d/{i}/view?usp=drive_web"><div>{name}</div></a>'
        for i, name in enumerate(names))).encode())


class TestPublicDrive(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name)
        self.drive = PublicDrive(lambda: None)

    def test_scan_import_and_stage_anonymous_sources(self):
        names = ["take.mov", "voice.wav", "pic.png"]
        raw = []
        for name, source in zip(names, ["color=red:s=64x96:d=0.2", "sine=d=0.3", "color=blue:s=64x96:d=0.04"]):
            path = self.base / name
            subprocess.run(["ffmpeg","-v","error","-f","lavfi","-i",source,"-threads","1",path],check=True)
            raw.append(path.read_bytes())

        def downloads():
            return [reply(data,"application/octet-stream",name) for name,data in zip(names,raw)]

        card = str(uuid4())
        assets = []
        (self.base/"results").mkdir()
        def run(job):
            work = self.base / job["jobId"]
            work.mkdir()
            return execute(self.base, {**job,"cardId":card}, work, lambda:None, lambda *args:None)

        with (patch("production.sandbox",return_value=[]),
              patch("drive_files.Drive.from_config",side_effect=Failure("drive_not_connected")),
              patch("urllib.request.OpenerDirector.open",side_effect=[
                  folder([*names,"unrelated.pdf", "skip.zip"]), *downloads()]) as http):
            files = run({"jobId":str(uuid4()), "type":"drive_folder_scan", "assetIds":[],
                         "context":{"folderId":"originals"}})["data"]["files"]
            self.assertEqual([f["name"] for f in files],names)
            for f in files:
                uid = str(uuid4())
                record = {"id":uid,"role":"footage","sourceDriveId":f["id"]}
                result = run({"jobId":uid,"assetIds":[uid],"type":"drive_asset_import","context":{"assets":[record]}})
                receipt = result["data"]["driveVideo"]
                self.assertTrue(receipt["publicSource"] and receipt["downloadVerified"])
                self.assertEqual(receipt["driveId"],f["id"])
                atomic_json(self.base/"results"/(uid+".json"),{"jobId":uid,"cardId":card,
                           "type":"drive_asset_import","status":"succeeded","result":result})
                assets.append({**record,**result["data"]["asset"]})
            self.assertEqual(http.call_count,4)

        (self.base/"inputs").mkdir()
        with (patch("drive_files.Drive.from_config",side_effect=AssertionError("anonymous reads only")),
              patch("urllib.request.OpenerDirector.open",side_effect=downloads())):
            staged = stage_assets(self.base,{"type":"reel_rough_cut","cardId":card,
                                  "assetIds":[a["id"] for a in assets],"context":{"assets":assets}},
                                  self.base,lambda:None)
        self.assertEqual([a["role"] for a in staged],["video","voice","image"])
        for a in staged:
            self.assertEqual(a["sha256"],sha256(self.base/"inputs"/a["id"]))

    def test_access_denied_and_no_private_fallback(self):
        with patch.object(self.drive.http,"open",side_effect=HTTPError("url",401,"login",{},None)):
            with self.assertRaises(Failure) as error:
                self.drive.list_source_folder("folder")
            self.assertEqual(error.exception.code,"drive_public_access")
        with patch("drive_files.Drive.from_config",side_effect=Failure("drive_unavailable")):
            with self.assertRaises(Failure) as error:
                source_reader(lambda:None)
            self.assertEqual(error.exception.code,"drive_unavailable")
        with patch.object(self.drive.http,"open",return_value=folder(["take.mp4"]*33)):
            with self.assertRaises(Failure) as error:
                self.drive.list_source_folder("folder")
            self.assertEqual(error.exception.code,"drive_folder_limit")

    def test_large_file_confirmation_and_replaced_file(self):
        form = (f'<form id="download-form" action="{DOWNLOAD}"><input name="id" value="take">'
                '<input name="confirm" value="t"><input name="uuid" value="abc"></form>')
        dest = self.base/"original"
        with patch.object(self.drive.http,"open",side_effect=[
                reply(form.encode()),reply(b"abc","video/mp4"),reply(b"xyz","video/mp4")]) as http:
            asset = self.drive.import_source("take",dest)
            self.assertIn("uuid=abc",http.call_args.args[0])
            receipt = self.drive.receipt("take",asset,"target")
            dest.unlink()
            with self.assertRaises(Failure) as error:
                self.drive.get(receipt,asset["sha256"],"target",dest)
            self.assertEqual(error.exception.code,"drive_public_changed")
            self.assertFalse(dest.exists())

    def test_wrong_size_or_hash(self):
        for key,value in (("Content-Length","10"),("X-Goog-Hash","md5=dummy")):
            response = reply(b"abc","video/mp4")
            del response.headers[key]
            response.headers[key] = value
            with patch.object(self.drive.http,"open",return_value=response):
                with self.assertRaises(Failure) as error:
                    self.drive.import_source("take",self.base/key)
                self.assertEqual(error.exception.code,"drive_unavailable")
