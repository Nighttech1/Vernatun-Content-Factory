"""Exercise the two pinned upstream tools via the Studio render and QA entry points."""
import json
import os
from pathlib import Path
import subprocess
import tempfile

import media


def check():
    width, height = 360, 640
    with tempfile.TemporaryDirectory(prefix="studio-toolkit-") as directory:
        job = Path(directory)
        inputs = job / "inputs"
        out = job / "output"
        inputs.mkdir()
        out.mkdir()
        shot = inputs / "shot.mp4"
        media.ffmpeg("-f", "lavfi", "-i", "color=black:s=360x640:r=30:d=1",
                     "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
                     "-c:v", "libx264", "-threads", 1, "-c:a", "aac", shot)
        media.dump(job / "assets.json", [{"id": "shot", "name": shot.name, "path": shot.name,
                                          "role": "video", "sha256": media.sha(shot)}])
        media.dump(job / "edit.json", {"clips": [{"assetId": "shot", "start": 0, "end": 1}],
                                       "width": width, "height": height, "fps": 30,
                                       "hook": {"text": "Разговорный клуб", "start": 0, "end": .70}})
        font = Path("/opt/vernatun-media/fonts/AA-Logotyper-Regular.otf")
        if not font.is_file():
            font = media.SHARED / "brand/fonts/Glanz.otf"
        os.environ.setdefault("STUDIO_HOOK_FONT", str(font))
        with tempfile.TemporaryDirectory(dir=out) as staging:
            media.render(job, out, Path(staging))
        with tempfile.TemporaryDirectory(dir=out) as staging:
            qa = media.quality(out, Path(staging), None)
        # A black source allows the real white hook to be measured in the decoded master.
        pixels = subprocess.check_output(["ffmpeg", "-nostdin", "-v", "error", "-ss", "0.2",
                                          "-i", str(out / "master.mp4"), "-frames:v", "1", "-pix_fmt", "gray",
                                          "-f", "rawvideo", "-threads", "1", "-"], timeout=30)
        if len(pixels) != width * height:
            raise ValueError("The master did not decode")
        ink = [i for i, value in enumerate(pixels) if value > 180]
        if not ink:
            raise ValueError("No white hook was visible")
        bbox = [min(i % width for i in ink), min(ink) // width,
                max(i % width for i in ink), max(ink) // width]
        margins = media.safe_margins_px("reels", width, height)
        if not (bbox[0] >= margins["left"] and bbox[2] < width - margins["right"] and
                bbox[1] >= margins["top"] and bbox[3] < height - margins["bottom"]):
            raise ValueError("The decoded hook overlaps the app controls")
        sheet = out / qa["contactSheet"]["file"]
        if qa["contactSheet"]["sha256"] != media.sha(sheet):
            raise ValueError("Wrong contact sheet")
        probe = json.loads(media.run(["ffprobe", "-v", "error", "-show_entries", "stream=width,height",
                                      "-of", "json", sheet]))
        if probe["streams"][0] != {"width": 1080, "height": 640}:
            raise ValueError("Expected three 360×640 frames")
        if qa["sha256"] != media.sha(out / "master.mp4"):
            raise ValueError("QA refers to a different render")
        return {"rendered": True, "hookBounds": bbox, "contactSheet": "1080x640", "qaMasterVerified": True}


if __name__ == "__main__":
    print(json.dumps(check()))
