"""Read-only VPS audit. Exercise the installed worker with disposable local fixtures."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile


def emit(label, value):
    print(label + "=" + json.dumps(value, ensure_ascii=False), flush=True)


def digest(path):
    with path.open("rb") as stream:
        return hashlib.sha256(stream.read()).hexdigest()


def smoke_asr(work, production):
    kit = Path("/opt/vernatun-media/asr")
    source = work / "inputs/speech.ogg"
    shutil.copyfile(kit / "SMOKE-RU.ogg", source)
    (work / "assets.json").write_text(json.dumps([{"id":"speech","path":source.name,"name":source.name,
                                                   "role":"voice","sha256":digest(source)}]))
    production.media(work, lambda: None, "transcribe", "--asset", "speech", "--kit", str(kit))
    out = work / "output/transcripts/speech"
    result = json.loads((out / "index.json").read_text())
    text = " ".join(row["text"] for row in result["segments"]).lower()
    if result["sha256"] != digest(source) or "-->" not in (out / "transcript.srt").read_text() or not all(
            phrase in text for phrase in ("добрый вечер","в клубе","проверка звука","завершена")):
        raise ValueError("Russian speech or timestamps failed verification")
    return {"runtime":"local whisper.cpp","language":result["language"],"segments":len(result["segments"])}


def smoke_motion(work, production):
    source = work / "inputs/square.mp4"
    subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-f", "lavfi", "-i",
                    "color=black:s=360x640:r=30:d=1.5,drawbox=x=150:y=290:w=60:h=60:color=white:t=fill",
                    "-f", "lavfi", "-i", "sine=frequency=440:duration=1.5","-c:v","libx264",
                    "-threads","1","-c:a","aac",str(source)], check=True, timeout=30)
    (work / "assets.json").write_text(json.dumps([{"id":"shot","path":source.name,"name":source.name,
                                                  "role":"video","sha256":digest(source)}]))
    (work / "edit.json").write_text(json.dumps({"width":360,"height":640,"fps":30,
        "clips":[{"assetId":"shot","start":0,"end":1.4,"zoom":1.5}]}))
    production.media(work, lambda: None, "render")
    production.media(work, lambda: None, "qa")
    out = work / "output"
    master = out / "master.mp4"
    qa = json.loads((out / "qa.json").read_text())
    if not qa["decoded"] or qa["sha256"] != digest(master) or qa["contactSheet"]["sha256"] != digest(out/"contact-sheet.jpg"):
        raise ValueError("Master validation failed")
    def white_pixels(at):
        frame = subprocess.check_output(["ffmpeg","-nostdin","-v","error","-ss",str(at), "-i",str(master),
                                         "-frames:v","1","-f","rawvideo","-pix_fmt","gray","-threads","1","-"], timeout=30)
        if len(frame) != 360*640:
            raise ValueError("Unexpected decoded frame dimensions")
        return sum(value>180 for value in frame)
    start,end = white_pixels(.1),white_pixels(1.2)
    if not (start > 0 and end/start > 1.5):
        raise ValueError("Expected visibly increasing scale in the decoded master")
    return {"renderer":"Studio FFmpeg","size":[qa["width"],qa["height"]],"fps":qa["fps"],
            "codecs":[qa["videoCodec"],qa["audioCodec"]],"zoomAreaRatio":round(end/start,2),"contactSheetVerified":True}


def main():
    worker = Path("/opt/vernatun-media/worker/current").resolve(strict=True)
    sys.path.insert(0,str(worker/"shared/studio-worker"))
    import production
    scratch = Path("/var/lib/vernatun-worker-private/attempts")
    emit("STUDIO_AUDIT_TARGET",{"worker":worker.name,"freeMiB":shutil.disk_usage(scratch).free//1048576})
    tools = {}
    for tool in ["ffmpeg","ffprobe","node","python3","bwrap","yt-dlp","rclone","chromium","remotion","hyperframes","codex"]:
        exe = os.environ.get("STUDIO_CODEX_BIN") if tool == "codex" else None
        exe = exe or shutil.which(tool)
        if not exe:
            tools[tool] = None
            continue
        flag = "-version" if tool in {"ffmpeg","ffprobe"} else "--version"
        try:
            result = subprocess.run([exe,flag], capture_output=True, text=True, timeout=15)
            tools[tool] = result.stdout.splitlines()[0][:120] if not result.returncode and result.stdout.strip() else "version unavailable"
        except (OSError, subprocess.TimeoutExpired):
            tools[tool] = "version unavailable"
    emit("STUDIO_TOOL_VERSIONS",tools)
    failures = []
    for label, test in [("ASR",smoke_asr),("MOTION",smoke_motion)]:
        try:
            with tempfile.TemporaryDirectory(dir=scratch,prefix="tools-audit-") as folder:
                work = Path(folder)
                (work/"inputs").mkdir()
                (work/"output").mkdir()
                result = test(work,production)
            emit("STUDIO_"+label+"_OK",result)
        except Exception as exc:
            emit("STUDIO_"+label+"_FAILED",type(exc).__name__)
            failures.append(label)
    return int(bool(failures))


if __name__ == "__main__":
    raise SystemExit(main())
