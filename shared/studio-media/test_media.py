import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import media
from delivery import deliver


class StudioMediaTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name)
        self.job = self.base / "job"
        self.inputs = self.job / "inputs"
        self.out = self.job / "output"
        self.inputs.mkdir(parents=True)
        self.out.mkdir()
        self.src = self.inputs / "source.mp4"

    def manifest(self, **changes):
        meta = {"id": "shot", "path": self.src.name, "name": "source.mp4", "role": "video", "sha256": media.sha(self.src)}
        media.dump(self.job / "assets.json", [{**meta, **changes}])

    def test_original_hash_and_exclusion(self):
        self.src.write_bytes(b"fixture")
        for overrides in ({"name": "IMG_4702.MOV"}, {"sha256": "0" * 64}, {"path": "../outside"}):
            self.manifest(**overrides)
            with self.assertRaises(ValueError):
                media.verified_assets(self.job)
        self.manifest()
        self.assertEqual(media.verified_assets(self.job)["shot"]["file"], self.src)

    def test_render_decodes_and_qa_uses_real_master(self):
        subprocess.run(["ffmpeg", "-v", "error", "-threads", "1", "-f", "lavfi", "-i",
                        "testsrc2=size=180x320:rate=30:duration=1.6", "-f", "lavfi", "-i",
                        "sine=frequency=330:duration=1.6", "-c:v", "libx264", "-threads", "1",
                        "-c:a", "aac", self.src], check=True)
        self.manifest()
        edit = {"clips": [{"assetId": "shot", "start": .1, "end": 1.3, "zoom": 1.1}], "width": 360, "height": 640}
        rows = media.load(self.job / "assets.json")
        rows += [{**rows[0], "id": role, "role": role, "rights": "fixture"} for role in ("music", "voice")]
        media.dump(self.job / "assets.json", rows)
        edit.update({"hook": {"text": "Проверка", "start": 0, "end": .6},
                     "voice": {"assetId": "voice", "start": .1}, "music": {"assetId": "music", "start": 0}})
        media.dump(self.job / "edit.json", edit)
        with patch.dict("os.environ", {"STUDIO_HOOK_FONT": str(media.SHARED / "brand/fonts/Glanz.otf")}):
            with tempfile.TemporaryDirectory(dir=self.out) as scratch:
                rendered = media.render(self.job, self.out, Path(scratch))
        with tempfile.TemporaryDirectory(dir=self.out) as scratch:
            qa = media.quality(self.out, Path(scratch), None)
        self.assertEqual(rendered["sha256"], qa["sha256"])
        self.assertEqual(qa["asr"]["status"], "ASR_RUNTIME_MISSING")
        self.assertEqual(qa["fps"], 30)
        self.assertEqual(qa["transfer"], "bt709")
        self.assertEqual(len(qa["frames"]), 3)
        self.assertIsNotNone(qa["signals"]["meanDb"])

    def test_rendered_caption_roles_fonts_and_entrances(self):
        """Measure the encoded frames. A changed manifest alone cannot satisfy these assertions."""
        subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i",
                        "color=c=black:s=360x640:r=30:d=3", "-threads", "1", self.src], check=True)
        self.manifest()
        installed = os.environ.get("STUDIO_VERIFY_INSTALLED_DESIGN_FONTS") == "1"
        title = {"font": "mv-weekend" if installed else "glanz", "animation": "fade"}
        heading = {"font": "aa-logotyper" if installed else "noto-serif", "animation": "slide"}
        body = {"font": "glanz", "animation": "pop"}
        edit = {"clips": [{"assetId":"shot", "start":0, "end":3}], "width":360, "height":640,
                "hook":{"text":"Привет", "start":0, "end":1},
                "captions":[{"role":"heading", "text":"Привет", "start":1, "end":2},
                            {"role":"body", "text":"Բարեւ", "start":2, "end":3}],
                "design":{"title":title, "heading":heading, "body":body}}
        def run_edit(out):
            media.dump(self.job / "edit.json", edit)
            with tempfile.TemporaryDirectory(dir=out) as scratch:
                media.render(self.job, out, Path(scratch))
            return out / "master.mp4"

        def pixels(master, seconds):
            raw = subprocess.check_output(["ffmpeg", "-v", "error", "-ss", str(seconds), "-i", str(master),
                                          "-frames:v", "1", "-threads", "1", "-pix_fmt", "gray", "-f", "rawvideo", "-"])
            self.assertEqual(len(raw), 360*640)
            return [(i % 360, i // 360) for i, pixel in enumerate(raw) if pixel > 100]

        master = run_edit(self.out)
        self.assertFalse(pixels(master, 0), "fade starts with no visible white letters")
        title_pixels = pixels(master, .6)
        self.assertTrue(title_pixels)
        start, end = pixels(master, 1.09), pixels(master, 1.6)
        self.assertGreater(min(y for x,y in start)-min(y for x,y in end), 10, "heading slides up")
        start, end = pixels(master, 2.09), pixels(master, 2.6)
        self.assertGreater(len(end), len(start) * 1.2, "body grows on appearance")
        self.assertTrue(all(15 < x < 335 and y < 535 for x,y in title_pixels + end), "safe area")
        alternate = self.job / "alternate"
        alternate.mkdir()
        title.update(font="noto-serif", animation="none")
        changed = run_edit(alternate)
        other = pixels(changed, .6)
        self.assertTrue(pixels(changed, 0), "static title appears immediately")
        self.assertGreater(len(set(title_pixels) ^ set(other)), 50, "selected font changes encoded glyphs")

    def test_delivery_requires_exact_approvals_and_remote_download(self):
        master = self.out / "master.mp4"
        master.write_bytes(b"private mock master")
        digest = media.sha(master)
        stamps = self.base / "approval.json"
        config = self.base / "config.json"
        creds = self.base / "rclone.conf"
        creds.write_text("[archive]\ntype = drive\n")
        media.dump(config, {"remote": "archive", "outputFolderId": "outputid", "rcloneConfig": str(creds)})
        doc = {"sha256": digest, "cardId": "card_1", "versionId": "v2", "ownerApproved": True, "artApproved": True}
        media.dump(stamps, doc)
        with self.assertRaisesRegex(ValueError, "Approval"):
            deliver(self.job, stamps, config)
        media.dump(stamps, {**doc, "editorApproved": True})
        objects = {}
        def fake_drive(args, timeout):
            if "lsjson" in args:
                return json.dumps([{"ID": "driveid", "Name": n, "Size": len(b)} for n, b in objects.items()])
            if "hashsum" in args:
                import hashlib
                self.assertIn("--download", args)
                name = args[-1].split(":", 1)[1]
                return hashlib.sha256(objects[name]).hexdigest() + "  " + name
            a, b = args[-2:]
            if isinstance(a, Path):
                objects[b.split(":", 1)[1]] = a.read_bytes()
            else:
                Path(b).write_bytes(objects[a.split(":", 1)[1]])
            return ""
        with patch("delivery.run", side_effect=fake_drive):
            first = deliver(self.job, stamps, config)
            second = deliver(self.job, stamps, config)
            self.assertEqual(first, second)
            self.assertTrue(first["downloadVerified"])
            objects[first["fileName"]] = b"x" * master.stat().st_size
            with self.assertRaisesRegex(ValueError, "checksum"):
                deliver(self.job, stamps, config)


if __name__ == "__main__":
    unittest.main()
