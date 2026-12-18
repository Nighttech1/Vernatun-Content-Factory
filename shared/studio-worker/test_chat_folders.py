"""Owner chat → scan → per-card originals. Simulate only the Drive boundary."""
import json
import subprocess
import unittest
from unittest.mock import patch
import test_reference_chat as chat
import studio_chat_folder as parser
from test_drive_files import MemoryDrive
from test_public_drive import reply, folder
from runtime import Failure

store = chat.store
DIRECTORY = "application/vnd.google-apps.folder"
LINK = "https://drive.google.com/drive/folders/project_1"


class Projects(MemoryDrive):
    def __init__(self):
        super().__init__()
        self.add("originals","incoming",b"","root",DIRECTORY)
        self.add("project_1","Зов Гондора",b"","originals",DIRECTORY)
        self.add("other","Зов Гондора",b"","elsewhere",DIRECTORY)

    def _json(self,path,**params):
        if not path and DIRECTORY in params["q"]:
            assert "Гондора" not in params["q"] and "'originals' in parents" in params["q"]
            return {"files":[v for v in self.rows.values() if v["parents"] == ["originals"] and v["mimeType"]==DIRECTORY]}
        return super()._json(path,**params)


class FolderTests(unittest.TestCase):
    setUp = chat.ReferenceChatTests.setUp
    edit_request = chat.ReferenceChatTests.edit_request
    read = lambda self: store.run({"op":"readEditChat","cardId":"recovery"})["turns"][-1]

    def scan(self):
        return self.root/"queue"/(self.read()["sourceImport"]["id"]+".json")

    def clip(self):
        path = self.work/"clip.mov"
        subprocess.run(["ffmpeg","-v","error","-f","lavfi","-i","color=red:s=64x96:d=0.2","-threads","1",path],check=True)
        return path.read_bytes()

    def test_owner_directions(self):
        brief = "Распиши дубли до 20 сек\nпапка с исходниками - зов гондора"
        self.assertEqual(parser.explicit(brief),{"folderName":"зов гондора","only":False})
        self.assertEqual(parser.requested("Обнови исходники",[{"message":brief,"reply":LINK}],"other"),{"folderName":"зов гондора","only":True})
        for msg in ["Подгрузи исходники из папки «Зов Гондора»","папка Зов Гондора на гугл диске","Исходники в папке Зов Гондора"]:
            self.assertEqual(parser.explicit(msg),{"folderName":"Зов Гондора","only":True},msg)
        for msg in [LINK, "Подключи папку с исходниками "+LINK+"?usp=drive_link"]:
            self.assertEqual(parser.explicit(msg),{"folderId":"project_1","only":True})
        for msg in ["Не подключай папку «Зов Гондора»","не загружай "+LINK,LINK.replace(".com",".com.invalid"),"Как мне найти папку «Бег»?"]:
            self.assertIsNone(parser.explicit(msg))
        self.assertTrue(parser.explicit(LINK+" "+LINK+"b")["ambiguous"])

    def test_exact_folder_scope(self):
        drive = Projects()
        self.assertEqual(drive.find_source_folder("ЗОВ  гондора"),"project_1")
        with self.assertRaises(Failure) as failure:
            drive.find_source_folder("Зов")
        self.assertEqual(failure.exception.code,"drive_folder_missing")
        with self.assertRaises(Failure) as failure:
            drive.list_source_folder("project_1")
        self.assertEqual(failure.exception.code,"drive_folder_empty")
        with self.assertRaises(Failure) as failure:
            drive.list_source_folder("other")
        self.assertEqual(failure.exception.code,"drive_source_invalid")
        drive.add("same","зов гондора",b"","originals",DIRECTORY)
        with self.assertRaises(Failure) as failure:
            drive.find_source_folder("Зов Гондора")
        self.assertEqual(failure.exception.code,"drive_folder_ambiguous")

    def test_private_scan_and_script_receive_verified_file(self):
        drive = Projects()
        drive.add("video","clip.mov",self.clip(),"project_1","video/quicktime")
        req,path = self.edit_request("Напиши сценарий\nпапка с исходниками - зов гондора")
        self.assertFalse(path.exists())
        with patch("drive_files.Drive.from_config",return_value=drive),patch("production.sandbox",return_value=[]):
            self.queue.attempt(self.scan())
            self.assertEqual(self.read()["sourceImport"]["status"],"importing")
            self.assertFalse(path.exists())
            self.queue.attempt(next((self.root/"queue").glob("*.json")))
            view = self.read()["sourceImport"]
            self.assertEqual((view.get("ready"),view.get("url")),(1,LINK),view)
        payload = json.loads(path.read_text())
        self.assertEqual(payload["assetIds"],[payload["context"]["assetId"]])
        self.assertEqual(payload["context"]["assets"][0]["name"],"clip.mov")

    def test_link_only_replay_and_refresh(self):
        req,path = self.edit_request("Подключи папку с исходниками "+LINK)
        turn, = store.run(req)["turns"]
        self.assertIn("Папка",turn["reply"])
        self.assertFalse(path.exists())
        with patch("drive_files.Drive.from_config",side_effect=Failure("drive_not_connected")),patch(
            "urllib.request.OpenerDirector.open",side_effect=[folder(["clip.mov"]),reply(self.clip(),"application/octet-stream","clip.mov"),folder(["clip.mov"])]),patch("production.sandbox",return_value=[]):
            self.queue.attempt(self.scan())
            self.assertEqual(self.read()["sourceImport"]["status"],"importing")
            self.queue.attempt(next((self.root/"queue").glob("*.json")))
            self.assertEqual(self.read()["sourceImport"]["ready"],1)
            self.edit_request("Обнови исходники")
            self.queue.attempt(self.scan())
            self.assertEqual(self.read()["sourceImport"]["ready"],1)
        with store.db_open() as db:
            self.assertEqual(db.execute("SELECT count(*) FROM assets").fetchone()[0],1)
        self.assertFalse(list((self.root/"queue").glob("*.json")))

    def test_no_profile_preserves_script_request(self):
        _,path = self.edit_request("Нужен сценарий. Папка с исходниками - Зов Гондора")
        with patch("drive_files.Drive.from_config",side_effect=Failure("drive_not_connected")):
            self.queue.attempt(self.scan())
        self.assertEqual(self.read()["sourceImport"]["status"],"retrying")
        self.assertEqual(json.loads(path.read_text())["context"]["sourceScanStatus"],"retrying")

    def test_montage_blocked_if_folder_missing(self):
        _,path = self.edit_request("Смонтируй ролик из папки «Пусто»")
        with patch("drive_files.Drive.from_config",return_value=Projects()):
            self.queue.attempt(self.scan())
        self.assertEqual(self.read()["status"],"waiting_material")
        self.assertFalse(path.exists())

    def test_public_search_from_settings_nested_incoming_and_card_refresh(self):
        def directory(fid, title):
            return reply((f'<title>Reels</title><a href="https://drive.google.com/drive/folders/{fid}?usp=drive_web"><div>{title}</div></a>').encode())
        with store.db_open() as db:
            db.execute("INSERT INTO reel_input_folder VALUES(1,'root',1)")
        with patch("drive_files.Drive.from_config",side_effect=Failure("drive_not_connected")),patch(
            "urllib.request.OpenerDirector.open",side_effect=[
                directory("project","Погоня"),directory("project_1","Incoming "),directory("project_1","Incoming "),
                folder(["clip.mov"]),reply(self.clip(),"application/octet-stream","clip.mov"),folder(["clip.mov"])
            ]) as get, patch("production.sandbox",return_value=[]):
            self.edit_request("папка с исходниками - погоня")
            self.queue.attempt(self.scan())
            self.assertEqual(self.read()["sourceImport"]["url"],LINK)
            self.queue.attempt(next((self.root/"queue").glob("*.json")))
            self.assertEqual(self.read()["sourceImport"]["ready"],1)
            self.edit_request("Подключи папку «Погоня»")
            scan = self.scan()
            self.assertEqual(json.loads(scan.read_text())["context"]["folderId"],"project_1")
            self.queue.attempt(scan)
            self.assertEqual(self.read()["sourceImport"]["ready"],1)
            self.assertEqual(get.call_count,6)

    def test_multiple_public_matches_request_link(self):
        html = '<title>Reels</title>' + ''.join(f'<a href="https://drive.google.com/drive/folders/{i}">Погоня</a>' for i in (1,2))
        with store.db_open() as db:
            db.execute("INSERT INTO reel_input_folder VALUES(1,'root',1)")
        self.edit_request("Подключи папку «Погоня»")
        with patch("drive_files.Drive.from_config",side_effect=Failure("drive_not_connected")),patch(
            "urllib.request.OpenerDirector.open",return_value=reply(html.encode())):
            self.queue.attempt(self.scan())
        self.assertIn("точную ссылку",self.read()["sourceImport"]["message"])
