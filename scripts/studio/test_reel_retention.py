import contextlib
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
from uuid import uuid4

sys.path.insert(0,str(Path(__file__).resolve().parent))
import reel_retention as r

class ArchiveTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.scratch = self.root / "attempts"
        for name in ("queue","running","cancel","failed","results","jobs","cards","attempts"):
            (self.root/name).mkdir()
        self.card = "vernatun-flirt-pilot"
        self.url = "https://www.instagram.com/reel/Dgvq8wNy-LI/"
        self.aid, self.jid = str(uuid4()), str(uuid4())
        for obj,key,val in [(r,"ROOT",self.root),(r.store,"ROOT",self.root),(r,"SCRATCH",self.scratch),
                            (r.store,"REPO",r.REPO)]:
            p = patch.object(obj,key,val)
            p.start()
            self.addCleanup(p.stop)
        self.db = r.store.db_open()
        self.addCleanup(self.db.close)
        self.db.execute("INSERT INTO cards VALUES(?,?,?,?,?)",(self.card,"custom-reels","demo","","[]"))
        self.source = r.store.asset_dir(self.card,self.aid)/"original"
        self.master = self.root/"jobs"/self.jid/"output/master.mp4"
        for path in (self.source,self.master):
            path.parent.mkdir(parents=True)
            path.write_bytes(b"sample")
            os.utime(path,(100,100))
        self.sha = hashlib.sha256(b"sample").hexdigest()
        self.db.execute("INSERT INTO assets VALUES(?,?,?,?,?,?,?,?)",
                        (self.aid,self.card,'{"role":"footage","mime":"video/mp4"}',6,6,self.sha,"{}",100))
        self.job(self.jid,"reel_render",{"masterSha256":self.sha},movie=True)
        self.db.commit()

    def job(self,uid,kind,data,second=0,approved=0,movie=False,ctx=None):
        created = f"2026-12-05T12:00:{second:02d}Z"
        self.db.execute("INSERT INTO jobs VALUES(?,?,?,?,?,?,?,?,?)",
                        (uid,self.card,kind,"",created,json.dumps({"context":ctx or {},"assetIds":[self.aid]}),approved,None,"{}"))
        (self.root/"results"/(uid+".json")).write_text(json.dumps({
            "jobId":uid,"cardId":self.card,"status":"succeeded","type":kind,"finishedAt":created,
            "result":{"data":data},"artifacts":[{"name":"master.mp4"}] if movie else []}))

    def plan(self):
        return r.preview(self.db,self.card)["fingerprint"]

    def apply(self,action="stage",key=None):
        return r.process(self.db,self.card,action,key or self.plan(),self.url)

    def test_full(self):
        report = r.preview(self.db,self.card)
        self.assertEqual(len(report["files"]),2)
        self.assertTrue(self.master.exists())
        key = report["fingerprint"]
        self.apply(key=key)
        self.assertFalse(self.source.exists())
        self.assertFalse(self.master.exists())
        view = r.store.run({"op":"card","cardId":self.card})
        self.assertEqual(view["archiveUrl"],self.url)
        self.assertFalse(view["assets"] or view["jobs"])
        listing = r.store.run({"op":"cards","format":"custom-reels"})["cards"][0]
        self.assertFalse({"previewUrl","coverUrl"}.intersection(listing))
        for op in ("job","file","upload","append","update","sendEditChat"):
            with self.assertRaises(r.store.Problem):
                r.store.run({"op":op,"cardId":self.card})
        self.assertEqual(self.apply("restore",key),"restored")
        self.assertEqual(self.source.read_bytes(),b"sample")
        self.apply()
        self.assertEqual(self.apply("purge",key),"done")
        self.assertEqual(self.apply("purge",key),"done")
        self.assertTrue((self.root/"results"/(self.jid+".json")).is_file())
        self.assertFalse(list((self.root/"web/reel-quarantine"/key).iterdir()))

    def test_no_approval(self):
        with self.assertRaises(r.Hold):
            r.process(self.db,self.card,"stage",self.plan())
        self.assertTrue(self.source.exists())

    def test_pending(self):
        for path in [self.root/"queue"/(self.jid+".json"), self.scratch/("transfer-"+self.jid),
                     self.root/"running"/(self.jid+".json"), self.source.with_name("partial")]:
            path.touch()
            with self.assertRaises(r.Hold): self.plan()
            path.unlink()

    def test_changed(self):
        key = self.plan()
        self.source.write_bytes(b"changed")
        with self.assertRaises(r.Hold): self.apply(key=key)

    def test_shared(self):
        os.link(self.source,self.root/"shared")
        with self.assertRaises(r.Hold): self.plan()

    def test_symlink(self):
        self.source.unlink()
        self.source.symlink_to(self.master)
        with self.assertRaises(r.Hold): self.plan()

    def test_new_work(self):
        self.db.execute("UPDATE assets SET touched=1900000000")
        with self.assertRaises(r.Hold): self.plan()

    def test_active_card(self):
        with patch.object(r,"published",return_value=None):
            with self.assertRaisesRegex(r.Hold,"in_development"): self.plan()

    def test_other_module(self):
        self.db.execute("UPDATE cards SET format='youtube-shorts'")
        with self.assertRaisesRegex(r.Hold,"wrong_card"): self.plan()

    def test_quarantine_changed(self):
        key = self.plan()
        self.apply()
        next((self.root/"web/reel-quarantine"/key).iterdir()).write_text("new")
        with self.assertRaises(r.Hold): self.apply("purge",key)

    def test_edit_after_hashing_blocks_whole_batch(self):
        key = self.plan()
        self.apply()
        files = list((self.root/"web/reel-quarantine"/key).iterdir())
        original = r.revalidate
        calls = 0
        def race(db,plan):
            nonlocal calls
            calls += 1
            original(db,plan)
            if calls == 2:
                files[-1].write_bytes(b"edited")
                os.utime(files[-1], (100,100))
        with patch.object(r,"revalidate",race), self.assertRaisesRegex(r.Hold,"changed_quarantine"):
            self.apply("purge",key)
        self.assertTrue(all(f.exists() for f in files))

    def test_interrupt(self):
        move = os.rename
        count = 0
        def interrupted(a,b):
            nonlocal count
            count += 1
            if count == 2: raise InterruptedError
            move(a,b)
        key = self.plan()
        with patch("os.rename",interrupted), self.assertRaises(InterruptedError): self.apply()
        self.apply("restore",key)
        self.assertTrue(self.source.exists() and self.master.exists())

    def test_busy(self):
        with r.locked_jobs(), self.assertRaises(BlockingIOError), r.locked_jobs(): pass

    def test_open(self):
        with self.master.open("rb"), self.assertRaisesRegex(r.Hold,"open_file"): self.apply()

    def test_verified_delivery(self):
        with patch.object(r,"published",return_value=None):
            self.job(str(uuid4()),"reel_art_review",dict(renderJobId=self.jid,masterSha256=self.sha,
                     artVerdict="ACCEPT",editorVerdict="ACCEPT",findings=[]),second=1,approved=1)
            self.job(str(uuid4()),"reel_delivery",dict(masterSha256=self.sha, delivery=dict(
                cardId=self.card, versionId=self.jid, sha256=self.sha, bytes=6, driveId="test",
                driveUrl="https://drive.google.com/open?id=test",downloadVerified=True)),second=2,
                ctx=dict(approvedMasterSha256=self.sha,approvedRenderJobId=self.jid))
            self.db.commit()
            self.assertEqual(r.preview(self.db,self.card)["url"],"https://drive.google.com/file/d/test/view")
            self.db.execute("UPDATE jobs SET approved=0")
            with self.assertRaises(r.Hold): self.plan()

    def test_transfer_started_after_stage(self):
        key = self.plan()
        self.apply()
        (self.scratch/("transfer-"+self.jid)).mkdir()
        with self.assertRaises(r.Hold): self.apply("purge",key)
        self.assertEqual(self.apply("restore",key),"restored")

    def test_queue_after_stage(self):
        key = self.plan()
        self.apply()
        (self.root/"queue"/(self.jid+".json")).touch()
        with self.assertRaises(r.Hold): self.apply("purge",key)

    def test_new_file_after_stage(self):
        key = self.plan()
        self.apply()
        self.master.with_name("new.mp4").touch()
        with self.assertRaises(r.Hold): self.apply("purge",key)

    def test_new_source_after_stage(self):
        key = self.plan()
        self.apply()
        self.source.with_name("partial").touch()
        with self.assertRaises(r.Hold): self.apply("purge",key)

    def test_new_reference_after_stage(self):
        key = self.plan()
        self.apply()
        self.db.execute("INSERT INTO assets VALUES(?,?,?,?,?,?,?,?)",
                        (str(uuid4()),"other",json.dumps({"insertJobId":self.jid}),6,6,self.sha,"{}",100))
        self.db.commit()
        with self.assertRaises(r.Hold): self.apply("purge",key)

    def test_requeued_after_stage(self):
        key = self.plan()
        self.apply()
        self.db.execute("UPDATE jobs SET state=NULL")
        self.db.commit()
        with self.assertRaises(r.Hold): self.apply("purge",key)

    def test_interrupted_purge(self):
        key = self.plan()
        self.apply()
        unlink = Path.unlink
        removed = []
        def fail_second(path):
            if removed: raise InterruptedError
            unlink(path)
            removed.append(path)
        with patch.object(Path,"unlink",fail_second), self.assertRaises(InterruptedError): self.apply("purge",key)
        with self.assertRaises(r.Hold): self.apply("restore",key)
        self.assertEqual(self.apply("purge",key),"done")

    def test_wrong_approval(self):
        with self.assertRaises(r.Hold): self.apply(key="f"*64)
        self.assertTrue(self.master.exists())

    def test_footprint(self):
        local = r.footprint(self.db,self.card)
        self.assertEqual(local["originals"]["bytes"],6)
        self.assertEqual(local["masters"]["bytes"],6)
        self.apply()
        self.assertEqual(r.footprint(self.db,self.card),{})

    def test_missing_original_keeps_counts(self):
        self.source.unlink()
        result = subprocess.run([sys.executable,"-IB",r.__file__,"preview"],
            env={**os.environ,"STUDIO_PRODUCTION_ROOT":str(self.root),"STUDIO_SCRATCH":str(self.scratch)},
            capture_output=True,text=True,check=True)
        report = json.loads(result.stdout)
        self.assertEqual(report["phase"],"hold")
        self.assertEqual(report["local"]["masters"]["count"],1)

    def test_cli(self):
        result = subprocess.run([sys.executable,"-IB",r.__file__,"preview"],
            env={**os.environ,"STUDIO_PRODUCTION_ROOT":str(self.root),"STUDIO_SCRATCH":str(self.scratch)},
            capture_output=True,text=True,check=True)
        self.assertEqual(json.loads(result.stdout)["fingerprint"],self.plan())
        self.assertTrue(self.source.exists())

if __name__ == "__main__":
    unittest.main()
