#!/usr/bin/env python3
"""Local, deterministic media commands. No cloud calls, package installation or shell eval."""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
from fractions import Fraction

from vendor.ffmpeg_skill.platforms import safe_margins_px
from text_overlays import overlay_filter, verified_design

SHARED = Path(__file__).resolve().parents[1]
ASR = SHARED / "skills/reel-dialogue-transcription/transcribe_cpp.py"
FORMATS = "mov,matroska,avi,wav,mp3,flac,aac,ogg,jpeg_pipe,png_pipe,webp_pipe"
ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,127}\Z")


def run(args, timeout=1200, cwd=None):
    return subprocess.run(list(map(str, args)), stdin=subprocess.DEVNULL,
                          stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=True,
                          timeout=timeout, cwd=cwd, text=True).stdout


def sha(path):
    with path.open("rb") as source:
        digest = hashlib.sha256()
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
        return digest.hexdigest()


def load(path):
    return json.loads(path.read_text(encoding="utf-8"))


def dump(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def publish(src, dest):
    # Fail if another attempt published this immutable result first.
    try:
        os.link(src, dest)
    except FileExistsError:
        if dest.is_symlink() or not dest.is_file() or sha(src) != sha(dest):
            raise ValueError("Conflicting artifact in this job: " + dest.name)


def file_in(path, root):
    path = Path(path)
    if path.is_absolute() or ".." in path.parts:
        raise ValueError("Invalid relative asset path")
    result = root / path
    if not result.is_file() or result.is_symlink() or not result.resolve().is_relative_to(root):
        raise ValueError("Asset outside mounted inputs")
    return result


def verified_assets(job):
    inputs = job / "inputs"
    if inputs.is_symlink():
        raise ValueError("Invalid inputs directory")
    assets = {}
    for item in load(job / "assets.json"):
        key = item["id"]
        if not isinstance(key, str) or not ID.fullmatch(key) or key in assets:
            raise ValueError("Invalid or duplicate asset ID")
        file = file_in(item["path"], inputs)
        if sha(file) != item["sha256"]:
            raise ValueError("Original checksum mismatch: " + key)
        assets[key] = {**item, "file": file}
    return assets


def num(value, minimum, maximum):
    if type(value) not in (float, int) or not math.isfinite(value) or not minimum <= value <= maximum:
        raise ValueError("Numeric parameter outside allowed range")
    return value


def probe(file):
    return json.loads(run(["ffprobe", "-v", "error", "-protocol_whitelist", "file,pipe",
                           "-format_whitelist", FORMATS, "-show_format", "-show_streams", "-of", "json", file], 90))


def ffmpeg(*args, cwd=None, threads=2):
    return run(["ffmpeg", "-nostdin", "-hide_banner", "-v", "error", "-filter_threads", str(threads),
                "-filter_complex_threads", str(threads), *args], cwd=cwd)


def source(path, start=0, *, threads=2):
    return ["-protocol_whitelist", "file,pipe", "-format_whitelist", FORMATS,
            "-ss", str(start), "-threads", str(threads), "-i", path]


def crop_filter(stream, width, height, fps, zoom, duration, focus=.5):
    filters = [f"fps={fps}", f"scale={width}:{height}:force_original_aspect_ratio=increase", f"crop={width}:{height}"]
    if width==2160 or focus!=.5:
        # Crop after autorotation, BEFORE upscaling horizontal footage to 4K.
        # Keep the chosen face inside the frame, even near an edge.
        focus=num(focus,0,1)
        filters=[f"fps={fps}","crop=w='min(iw,ih*9/16)':h='min(ih,iw*16/9)'"
                 +f":x='max(0,min(iw-ow,iw*{focus}-ow/2))':y='(ih-oh)/2'",
                 f"scale={width}:{height}:flags=lanczos"]
    if stream.get("color_transfer")=="arib-std-b67" and width>=2160:
        # Direct HLG conversion avoids two concurrent 95 MiB float RGB frames.
        filters += ["zscale=t=bt709:p=bt709:m=bt709:r=tv:npl=575:dither=ordered"]
    elif stream.get("color_transfer") in {"smpte2084", "arib-std-b67"}:
        filters += ["zscale=t=linear:npl=100", "format=gbrpf32le", "zscale=p=bt709",
                    "tonemap=tonemap=hable:desat=0", "zscale=t=bt709:m=bt709:r=tv"]
    if zoom != 1:
        count = max(1, round(duration * fps) - 1)
        filters += [f"zoompan=z='1+{zoom-1}*min(on/{count},1)':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2':d=1:s={width}x{height}:fps={fps}"]
    return ",".join([*filters, "setsar=1", "format=yuv420p"])


def fit_hook(tmp, width, height, usable_width):
    """Measure the real font raster against the mobile safe area before encoding."""
    size = round(width * .071)
    for _ in range(4):
        paint = ("drawtext=fontfile=hook-font:textfile=hook.txt:expansion=none:fontcolor=white:"
                 f"fontsize={size}:line_spacing={max(2, size//8)}:x=0:y=0,bbox=min_val=32")
        result = subprocess.run(["ffmpeg", "-nostdin", "-hide_banner", "-v", "info", "-f", "lavfi",
                                 "-i", f"color=c=black:s={width*2}x{height}:d=0.04", "-vf", paint,
                                 "-frames:v", "1", "-f", "null", "-"], cwd=tmp, capture_output=True,
                                text=True, timeout=30, check=True)
        box = re.search(r"\bw:(\d+) h:(\d+) crop=", result.stderr)
        if not box:
            raise ValueError("Unreadable hook glyphs")
        fit = min(usable_width / int(box[1]), height * .23 / int(box[2]))
        if fit >= 1:
            return size
        size = int(size * fit * .98)
        if size < width * .034:
            break
    raise ValueError("Hook exceeds the mobile safe area; shorten the text or add a line break")


def playback_edit(edit):
    """Apply an explicit opening-take cut to the full EDL timeline, preserving the title overlay."""
    clips = edit["clips"]
    if "design" not in edit or edit["design"]["hook"]["intro"] or clips[0].get("role") != "intro":
        return edit, {}
    if len(clips) < 2 or any(c.get("role") == "intro" for c in clips[1:]):
        raise ValueError("An intro must be followed by main footage")

    def length(clip):
        start = num(clip["start"], 0, 1e9)
        return num(clip["end"], start, 1e9) - start

    removed = length(clips[0])
    remaining = sum(length(clip) for clip in clips[1:])
    total = removed + remaining
    revised = {**edit, "clips": clips[1:]}
    if edit.get("hook") is not None:
        # The opening title belongs to the opening of the finished video, even without a separate take.
        hook = edit["hook"]
        start = num(hook["start"], 0, total)
        end = num(hook["end"], start, total+.002)
        at = max(0, start-removed)
        if at < remaining:
            revised["hook"] = {**hook, "start": at, "end": min(remaining, at+end-start)}
        else:
            revised.pop("hook")
    if "captions" in edit:
        if not isinstance(edit["captions"], list) or len(edit["captions"]) > 150:
            raise ValueError("Invalid caption list")
        revised["captions"] = []
        for cue in edit["captions"]:
            start = num(cue["start"], 0, total)
            end = num(cue["end"], start, total+.002)
            if end > removed:
                revised["captions"].append({**cue, "start": max(0, start-removed), "end": end-removed})
    audio_seeks = {}
    for role in ("voice", "music"):
        track = edit.get(role)
        if track:
            start = num(track["start"], 0, total)
            revised[role] = {**track, "start": max(0, start-removed)}
            if "end" in track:
                end=num(track["end"],start,total+.002)
                if end<=removed:
                    revised.pop(role)
                    continue
                revised[role]["end"]=end-removed
            audio_seeks[role] = max(0, removed-start)
    return revised, audio_seeks


def render(job, out, tmp):
    assets = verified_assets(job)
    edit = load(job / "edit.json")
    clips = edit["clips"]
    if not isinstance(clips, list) or not 1 <= len(clips) <= 100:
        raise ValueError("Expected 1–100 selected clips")
    if "design" in edit:
        edit["design"] = verified_design(edit["design"])
    edit, audio_seeks = playback_edit(edit)
    width, height, fps = (edit.get("width", 1080), edit.get("height", 1920), edit.get("fps", 30))
    if (width, height) not in {(360, 640), (540, 960), (720, 1280), (1080, 1920), (2160, 3840)} or fps not in (24, 25, 30, 50, 60):
        raise ValueError("Unsupported portrait output")
    uhd = width==2160
    threads = 1 if width <= 540 or uhd else 2
    bounds = ":rc-lookahead=0:sync-lookahead=0:ref=1:bframes=0:vbv-maxrate=75000:vbv-bufsize=37500" if uhd else ""
    encode = ["-c:v","libx264","-threads",threads,"-preset","veryfast",
              "-x264-params","colorprim=bt709:transfer=bt709:colormatrix=bt709"+bounds]
    # Bake ASS in the original decode pass on UHD, then remux the H.264
    # elementary stream. This saves one lossy generation and a second 4K encode.
    single = uhd and ("design" in edit or not edit.get("hook"))
    styled = None
    if single and "design" in edit:
        length=sum(c["end"]-c["start"] for c in edit["clips"])
        styled=overlay_filter(edit,tmp,width,height,length)
    parts = []
    footage_has_audio = False
    duration = 0
    for index, clip in enumerate(edit["clips"]):
        asset = assets[clip["assetId"]]
        if asset["role"] not in ("video","image"):
            raise ValueError("Expected footage")
        meta = probe(asset["file"])
        vstream = next(s for s in meta["streams"] if s["codec_type"] == "video")
        still=asset["role"]=="image"
        if still and (meta["format"]["format_name"] not in ("jpeg_pipe","png_pipe","webp_pipe")
                      or not 0<vstream.get("width",0)*vstream.get("height",0)<=50_000_000 or clip["start"]!=0):
            raise ValueError("Expected a bounded still image starting at zero")
        end = num(clip["end"], 0, 600 if still else float(meta["format"]["duration"]) + .002)
        start = num(clip["start"], 0, end)
        seconds = end - start
        if seconds < 1 / fps or duration + seconds > 600:
            raise ValueError("Invalid edit duration")
        zoom = num(clip.get("zoom", 1), 1, 1.8)
        video = crop_filter(vstream, width, height, fps, zoom, seconds,clip.get("focusX",.5))
        if still:
            video=f"trim=end_frame=1,tpad=stop_mode=clone:stop_duration={seconds},"+video
        if styled:
            video+=f",setpts=PTS-STARTPTS+{duration}/TB,{styled},setpts=PTS-STARTPTS"
        cmd = source(asset["file"], start, threads=threads)
        audio = "0:a:0"
        mute = clip.get("mute", False)
        if not isinstance(mute, bool):
            raise ValueError("Clip mute must be a boolean")
        if not mute and any(s["codec_type"] == "audio" for s in meta["streams"]):
            footage_has_audio = True
        else:
            cmd += ["-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo"]
            audio = "1:a:0"
        part = tmp / f"clip-{index:03}.mp4"
        ffmpeg(*cmd, "-t", seconds, "-map", "0:v:0", "-map", audio, "-map_metadata", "-1",
               "-vf", video, "-af", "aresample=48000,apad", "-ar", "48000", "-ac", "2",
               *encode, "-crf", "14" if uhd else "16",
               "-color_primaries", "bt709", "-colorspace", "bt709", "-color_trc", "bt709",
               "-c:a", "aac", "-b:a", "192k", part, cwd=tmp, threads=threads)
        duration += seconds
        parts.append(part)
    (tmp / "clips.txt").write_text("\n".join(f"file '{p.name}'\nduration {round((c['end']-c['start'])*fps)/fps:.8f}" for p,c in zip(parts,edit["clips"])), encoding="utf-8")
    cmd = ["-threads",threads,"-f", "concat", "-safe", "1", "-protocol_whitelist", "file,pipe", "-i", "clips.txt"]
    streams = []
    for role in ("voice", "music"):
        track = edit.get(role)
        if not track:
            continue
        asset = assets[track["assetId"]]
        if asset["role"] != role or (role == "music" and not str(asset.get("rights") or "").strip()):
            raise ValueError("Unlicensed or incorrect audio asset")
        if not any(s["codec_type"] == "audio" for s in probe(asset["file"])["streams"]):
            raise ValueError("Missing audio track")
        offset = round(num(track["start"], 0, duration - .01) * 1000)
        gain = num(track.get("gain", .15 if role == "music" else 1), .001, .5 if role == "music" else 2)
        cmd += source(asset["file"], audio_seeks.get(role, 0))
        idx = len(streams) + 1
        trim = ""
        if "end" in track:
            length=num(track["end"],track["start"]+.01,duration+.002)-track["start"]
            trim=f"atrim=duration={length},asetpts=PTS-STARTPTS,afade=t=out:st={max(0,length-.12)}:d={min(.12,length)},"
        streams.append(f"[{idx}:a]{trim}volume={gain},adelay={offset}:all=1[a{idx}]")
    if streams:
        audio = "[0:a]" + "".join(f"[a{i+1}]" for i in range(len(streams)))
        audio += f"amix=inputs={len(streams)+1}:duration=first:normalize=0,loudnorm=I=-16:TP=-1.5:LRA=11[mix]"
        cmd += ["-filter_complex", ";".join([*streams, audio]), "-map", "0:v:0", "-map", "[mix]"]
    else:
        cmd += ["-map", "0:v:0", "-map", "0:a:0"]
        if footage_has_audio:
            cmd += ["-af", "loudnorm=I=-16:TP=-1.5:LRA=11"]
    cmd += ["-c:a", "aac", "-b:a", "192k", "-ar", "48000"]
    hook = edit.get("hook")
    if single:
        pass
    elif "design" in edit:
        overlay = overlay_filter(edit, tmp, width, height, duration)
        if overlay:
            cmd += ["-vf", overlay]
    elif hook:
        text = hook["text"]
        if not isinstance(text, str) or not 1 <= len(text.strip()) <= 200:
            raise ValueError("Invalid hook text")
        font = Path(os.environ.get("STUDIO_HOOK_FONT", "/opt/vernatun-media/fonts/AA-Logotyper-Regular.otf"))
        if not font.is_file():
            raise ValueError("MISSING_HOOK_FONT: provision the approved AA Logotyper face")
        shutil.copyfile(font, tmp / "hook-font")
        (tmp / "hook.txt").write_text(text, encoding="utf-8")
        end = num(hook["end"], .01, duration)
        start = num(hook["start"], 0, end - .01)
        margins = safe_margins_px("reels", width, height)
        border = round(width * .012)
        usable_width = width - margins["left"] - margins["right"] - 2 * border
        size = fit_hook(tmp, width, height, usable_width)
        center_x = margins["left"] + border + usable_width / 2
        top = max(round(height * .16), margins["top"] + border)
        overlay = f"drawtext=fontfile=hook-font:textfile=hook.txt:expansion=none:fontcolor=white:fontsize={size}:text_align=center:box=1:boxcolor=black@0.55:boxborderw={border}:shadowcolor=black@0.35:shadowy=1:line_spacing={max(2,size//8)}:x={center_x}-text_w/2:y={top}:enable='between(t,{start},{end})'"
        cmd += ["-vf", overlay]
    cmd += ["-c:v","copy"] if single else [*encode, "-crf", "15" if uhd else "17",
            "-r", str(fps), "-fps_mode", "cfr",
            "-bsf:v", "h264_metadata=colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1", "-color_primaries", "bt709", "-colorspace", "bt709", "-color_trc", "bt709"]
    dst = tmp / "master.mp4"
    ffmpeg(*cmd, "-map_metadata", "-1", "-movflags", "+faststart", dst, cwd=tmp, threads=threads)
    publish(dst, out / "master.mp4")
    return {"artifact": "master.mp4", "sha256": sha(dst), "clips": len(parts), "duration": duration}


def transcribe(file, kit, scratch):
    if not kit:
        raise ValueError("ASR_RUNTIME_MISSING")
    run([sys.executable, ASR, "--kit", kit, "--out", scratch, "--language", "ru", file], 1800)
    index = load(scratch / "index.json")[0]
    raw = load(Path(index["json"]))
    duration = float(probe(file)["format"]["duration"])
    segments = [{"start": r["offsets"]["from"] / 1000, "end": min(duration, r["offsets"]["to"] / 1000),
                 "text": r["text"].strip()} for r in raw["transcription"]
                if r["text"].strip() and r["offsets"]["from"] / 1000 < duration]
    return {"sha256": index["source_sha256"], "language": "ru", "segments": segments,
            "status": "machine_transcript_requires_review" if segments else "no_speech_recognized"}, Path(index["srt"])


def signal_evidence(file):
    scan = subprocess.run(["ffmpeg", "-nostdin", "-hide_banner", "-v", "info", "-xerror",
                           *source(file, threads=1), "-map", "0:v:0", "-map", "0:a:0",
                           "-vf", "blackdetect=d=0.5:pix_th=0.10,freezedetect=n=-60dB:d=2",
                           "-af", "silencedetect=n=-45dB:d=1,volumedetect", "-f", "null", "-"],
                          stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
                          text=True, check=True, timeout=1200).stderr
    def values(key):
        return [float(x) for x in re.findall(re.escape(key) + r"[:=]\s*(-?[0-9]+(?:\.[0-9]+)?)", scan)]
    levels = values("max_volume")
    return {"maxDb": levels[-1] if levels else None, "meanDb": next(iter(values("mean_volume")), None),
            "silenceStarts": values("silence_start"), "silenceEnds": values("silence_end"),
            "blackStarts": values("black_start"), "blackEnds": values("black_end"),
            "freezeStarts": values("freeze_start"), "freezeEnds": values("freeze_end")}


def quality(out, tmp, kit):
    file = file_in("master.mp4", out)
    metadata = probe(file)
    v = next(s for s in metadata["streams"] if s["codec_type"] == "video")
    a = next(s for s in metadata["streams"] if s["codec_type"] == "audio")
    duration = num(float(metadata["format"]["duration"]), .01, 620)
    if v["codec_name"] != "h264" or a["codec_name"] != "aac" or v["width"] * 16 != v["height"] * 9:
        raise ValueError("Expected portrait H.264/AAC master")
    signals = signal_evidence(file)
    frames = []
    for i, time in enumerate([min(.4, duration / 8), duration / 2, max(0, duration - .3)]):
        frame = f"frame-{i}.jpg"
        ffmpeg(*source(file, time, threads=1), "-map", "0:v:0", "-frames:v", "1", "-vf", "scale=360:640",
               "-threads", "1", tmp / frame)
        if not (tmp / frame).stat().st_size:
            raise ValueError("Missing review frame")
        frames.append({"file": frame, "at": round(time, 3), "sha256": sha(tmp / frame)})
    sheet = tmp / "contact-sheet.jpg"
    run(["bash", SHARED / "studio-media/vendor/iart_motion/contact-sheet.sh",
         sheet, *(tmp / frame["file"] for frame in frames)], timeout=40)
    publish(sheet, out / sheet.name)
    asr = {"status": "ASR_RUNTIME_MISSING"}
    if kit:
        asr, srt = transcribe(file, kit, tmp / "asr")
        publish(srt, out / "master.srt")
    info = {"sha256": sha(file), "bytes": file.stat().st_size, "duration": duration,
            "width": v["width"], "height": v["height"], "fps": float(Fraction(v["avg_frame_rate"])),
            "videoCodec": v["codec_name"], "audioCodec": a["codec_name"], "transfer": v.get("color_transfer"),
            "decoded": True, "signals": signals, "frames": frames,
            "contactSheet": {"file": sheet.name, "sha256": sha(sheet)}, "asr": asr, "status": "technical_checks_passed",
            "artReview": "requires_full_playback_and_editor_review"}
    for frame in frames:
        publish(tmp / frame["file"], out / frame["file"])
    dump(tmp / "qa.json", info)
    publish(tmp / "qa.json", out / "qa.json")
    return info


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("transcribe", "render", "qa"))
    parser.add_argument("--job", required=True, type=Path)
    parser.add_argument("--asset")
    parser.add_argument("--kit", type=Path, default=os.environ.get("STUDIO_ASR_KIT"))
    args = parser.parse_args()
    job = args.job.resolve(strict=True)
    out = job / "output"
    if out.is_symlink():
        raise ValueError("Invalid output directory")
    out.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out, prefix=".media-") as scratch:
        tmp = Path(scratch)
        if args.command == "render":
            result = render(job, out, tmp)
        elif args.command == "qa":
            result = quality(out, tmp, args.kit)
        else:
            item = verified_assets(job)[args.asset]
            result, srt = transcribe(item["file"], args.kit, tmp / "asr")
            dump(tmp / "transcript.json", result)
            base = out / "transcripts"
            if base.is_symlink():
                raise ValueError("Invalid transcript directory")
            base.mkdir(exist_ok=True)
            target = base / args.asset
            if target.is_symlink():
                raise ValueError("Invalid transcript directory")
            target.mkdir(exist_ok=True)
            publish(srt, target / "transcript.srt")
            publish(tmp / "transcript.json", target / "index.json")
        print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    try:
        main()
    except subprocess.CalledProcessError as exc:
        sys.exit("Media process failed: " + str(exc.stderr or "")[-1200:])
    except (KeyError, ValueError, OSError, StopIteration, subprocess.TimeoutExpired) as exc:
        sys.exit("Media command failed: " + str(exc))
