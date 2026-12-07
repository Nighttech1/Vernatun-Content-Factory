import json
import os
from pathlib import Path
import struct
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import media
from delivery import deliver
from text_overlays import verified_design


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

    def test_original_hash_and_scoped_path(self):
        self.src.write_bytes(b"fixture")
        for overrides in ({"sha256": "0" * 64}, {"path": "../outside"}):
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

    def test_mute_only_selected_camera_take(self):
        subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=s=64x96:d=1",
                        "-f", "lavfi", "-i", "sine=frequency=330:duration=1", "-c:v", "libx264",
                        "-threads", "1", "-c:a", "aac", self.src], check=True)
        self.manifest()
        clip = {"assetId":"shot", "start":0, "end":1}
        master, _ = self.render_edit({"width":360, "height":640, "fps":24,
                                      "clips":[clip, {**clip, "mute":True}]}, "muted")
        def peak(start):
            pcm = subprocess.check_output(["ffmpeg", "-v", "error", "-ss", str(start), "-i", master,
                                           "-t", "0.25", "-vn", "-ac", "1", "-f", "s16le", "-"])
            return max(abs(n[0]) for n in struct.iter_unpack("<h", pcm))
        self.assertGreater(peak(.35), 500)
        self.assertLess(peak(1.35), 10)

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

    def render_edit(self, edit, label):
        out = self.job / label
        out.mkdir()
        media.dump(self.job / "edit.json", edit)
        with tempfile.TemporaryDirectory(dir=out) as scratch:
            result = media.render(self.job, out, Path(scratch))
        return out / "master.mp4", result

    def frame(self, master, t, fmt="gray"):
        return subprocess.check_output(["ffmpeg", "-v", "error", "-ss", str(t), "-i", str(master),
                                       "-frames:v", "1", "-threads", "1", "-pix_fmt", fmt, "-f", "rawvideo", "-"])

    def test_selected_hook_color_size_duration_and_optional_take(self):
        subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i",
                        "color=red:s=360x640:r=30:d=0.5[intro];color=black:s=360x640:r=30:d=2[main];"
                        "[intro][main]concat=n=2:v=1:a=0", "-threads", "1", self.src], check=True)
        self.manifest()
        style = {"font":"glanz", "animation":"none"}
        edit = {"width":360, "height":640,
                "clips":[{"assetId":"shot", "start":0, "end":.5, "role":"intro"},
                         {"assetId":"shot", "start":.5, "end":2.5}],
                "hook":{"text":"Привет", "start":0, "end":1.8},
                "captions":[{"role":"body","text":"Клуб","start":1.75,"end":2.5}],
                "design":{"title":{**style,"size":138,"color":"#00FF00"}, "heading":style, "body":style,
                          "hook":{"intro":False,"animation":"fade","duration":1.2}}}
        large, result = self.render_edit(edit, "large")
        self.assertEqual((result["duration"], result["clips"]), (2, 1))
        self.assertAlmostEqual(float(media.probe(large)["format"]["duration"]), 2, delta=.08)
        def green(raw):
            return [raw[i+1] for i in range(0, 360*260*3, 3)
                    if raw[i+1] > 25 and raw[i+1] > 1.5*max(raw[i], raw[i+2])]
        self.assertEqual(list(self.frame(large, 0, "rgb24")[:3]), [0,0,0], "starts on main black footage")
        self.assertFalse(green(self.frame(large, 0, "rgb24")))
        early, middle, full = [green(self.frame(large, t, "rgb24")) for t in (.2,.65,1.45)]
        self.assertLess(max(early)+40, max(middle))
        self.assertLess(max(middle)+40, max(full), "entrance lasts the selected 1.2 seconds")
        self.assertGreater(len(full), 200, "opening title remains visible after its entrance")
        self.assertFalse(green(self.frame(large, 1.9, "rgb24")), "title ends at cue end")
        self.assertGreater(max(self.frame(large, 1.4)[360*340:]), 200, "body caption rebased with main footage")

        edit["design"]["title"].update(size=69, color="#0000FF")
        edit["design"]["hook"].update(intro=True, animation="inherit")
        small, result = self.render_edit(edit, "small")
        self.assertEqual((result["duration"], result["clips"]), (2.5, 2))
        r, g, b = self.frame(small, 0, "rgb24")[:3]
        self.assertGreater(r, max(g,b)+120, "explicit intro preserved when requested")
        raw = self.frame(small, .8, "rgb24")
        blue = [raw[i+2] for i in range(0, 360*260*3, 3) if raw[i+2] > 50 and raw[i+2] > 1.5*max(raw[i],raw[i+1])]
        self.assertGreater(len(blue), 50)
        self.assertGreater(len(full), 2*len(blue), "doubling font size enlarges the actual glyph area")
        self.assertFalse(green(raw))
        edit["design"]["hook"]["intro"] = False
        edit["voice"] = {"assetId":"voice","start":.1}
        edit["music"] = {"assetId":"music","start":1}
        rebased, seeks = media.playback_edit(edit)
        self.assertEqual((seeks, rebased["voice"]["start"], rebased["music"]["start"]), ({"voice":.4, "music":0}, 0, .5))
        del edit["clips"][0]["role"]
        self.assertIs(media.playback_edit(edit)[0], edit, "never drop unmarked main footage")

    def test_rendered_animation_directions_and_shapes(self):
        subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i",
                        "color=c=black:s=360x640:r=30:d=3", "-threads", "1", self.src], check=True)
        self.manifest()
        def bounds(raw):
            coords = [(i%360, i//360) for i,v in enumerate(raw) if v > 85]
            self.assertTrue(coords)
            xs, ys = zip(*coords)
            return (min(xs), min(ys), max(xs)-min(xs), max(ys)-min(ys), len(xs))
        # Use the first and final raster of each entrance on the same word, at the same anchor.
        groups = [("slide-down", "slide-left", "slide-right"), ("zoom-out", "stretch", "pulse"),
                  ("rotate-left", "rotate-right", "blur"), ("bounce", "none", "fade")]
        values = {}
        for index, names in enumerate(groups):
            roles = ("title","heading","body")
            edit = {"width":360, "height":640, "clips":[{"assetId":"shot","start":0,"end":3}],
                    "design":{role:{"animation":a,"font":"glanz","size":102} for role,a in zip(roles,names)},
                    "captions":[{"role":role,"text":"Привет","start":i,"end":i+1} for i,role in enumerate(roles)]}
            master, _ = self.render_edit(edit, f"effects-{index}")
            for i, name in enumerate(names):
                # For blur, measure its initial low-contrast soft edges directly. For pulse, sample at peak.
                raw = self.frame(master, round(i+(.13 if name in ("pulse","bounce") else .035),3))
                final = self.frame(master, i+.7)
                if name == "blur":
                    self.assertLess(max(raw), max(final)-15)
                elif name != "fade":
                    values[name] = (bounds(raw), bounds(final))
        def difference(name, at):
            early, final = values[name]
            return early[at]-final[at]
        self.assertLess(difference("slide-down",1), -8)
        self.assertGreater(difference("slide-left",0), 16)
        self.assertLess(difference("slide-right",0), -16)
        self.assertGreater(difference("zoom-out",2), 10)
        self.assertLess(difference("stretch",2), -10)
        self.assertGreater(difference("pulse",2), 8)
        self.assertLess(difference("bounce",1), -3, "overshoots the resting position")
        for name in ("rotate-left","rotate-right"):
            self.assertGreater(difference(name,3), 7)
        self.assertLess(abs(difference("none",2)), 2)

    def test_rendered_typewriter_reveals_letters_without_recentering(self):
        subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i",
                        "color=c=black:s=360x640:r=30:d=2", "-threads", "1", self.src], check=True)
        self.manifest()
        style = {"font": "glanz", "animation": "typewriter", "size": 98}
        edit = {"width": 360, "height": 640, "clips": [{"assetId": "shot", "start": 0, "end": 2}],
                "design": {**dict.fromkeys(("title", "heading", "body"), style),
                           "hook": {"intro": True, "animation": "inherit", "duration": 1.2}},
                "hook": {"text": "Вернатун", "start": 0, "end": 2}}
        master, _ = self.render_edit(edit, "typewriter")
        left, right = [], []
        for time in (.04, .5, 1.3, 1.8):
            frame = self.frame(master, time)
            lit = [i % 360 for i, value in enumerate(frame) if value > 85]
            self.assertTrue(lit)
            left.append(min(lit))
            right.append(max(lit))
        self.assertLessEqual(max(left) - min(left), 1)
        self.assertLess(right[0] + 8, right[1])
        self.assertLess(right[1] + 8, right[2])
        self.assertLessEqual(abs(right[2] - right[3]), 1)

    def test_legacy_and_invalid_designs(self):
        base = {role:{"font":"glanz","animation":"none"} for role in ("title","heading","body")}
        stored = verified_design(base)
        self.assertEqual([stored[k]["size"] for k in base], [73,57,46])
        self.assertEqual(stored["hook"], {"intro":True,"animation":"inherit","duration":.3})
        for invalid in ({"size":11}, {"size":15.2}, {"color":"red"}, {"animation":"inherit"}):
            with self.subTest(invalid), self.assertRaises(ValueError):
                verified_design({**base, "title":{**base["title"], **invalid}})
        for invalid in ({"intro":1}, {"duration":3.001}, {"duration":False}, {"animation":"custom"}):
            with self.subTest(invalid), self.assertRaises(ValueError):
                verified_design({**base, "hook":invalid})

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
