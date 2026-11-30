#!/usr/bin/env python3
"""Run the provisioned offline whisper.cpp kit against explicit local media. No network."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

MODEL = "models/ggml-small-q5_1.bin"
MODEL_SHA = "ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb"

def digest(p):
    with p.open("rb") as f:
        h = hashlib.sha256()
        for block in iter(lambda: f.read(1024 * 1024), b""):
            h.update(block)
        return h.hexdigest()

def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--kit", required=True, type=Path, help="Extracted offline kit")
    p.add_argument("--out", type=Path, default=Path("transcripts"))
    p.add_argument("--language", default="ru")
    p.add_argument("--threads", type=int, default=2)
    p.add_argument("--preflight", action="store_true")
    p.add_argument("sources", nargs="*", type=Path)
    a = p.parse_args()
    kit = a.kit.resolve()
    cli = kit / "whisper-cli"
    model = kit / MODEL
    if not (cli.is_file() and model.is_file() and (kit/"SHA256SUMS").is_file() and shutil.which("ffmpeg")):
        print(json.dumps({"status":"ASR_RUNTIME_MISSING","kit":str(kit)}))
        return 2
    if digest(model) != MODEL_SHA:
        raise SystemExit("Model hash mismatch; reject kit")
    manifest = {}
    for line in (kit/"SHA256SUMS").read_text().splitlines():
        h, name = line.split(maxsplit=1)
        manifest[name] = h
    if manifest.get("whisper-cli") != digest(cli):
        raise SystemExit("CLI hash mismatch; reject kit")
    # The kit must come from our reviewed build; hashes alone are not signatures.
    if not os.access(cli, os.X_OK):
        raise SystemExit("Provision whisper-cli with executable permissions before mounting the kit")
    subprocess.run([str(cli), "--help"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)
    if a.preflight:
        print(json.dumps({"status":"OFFLINE_CLI_AND_MODEL_VERIFIED","note":"Actual speech test still required"}))
        return 0
    if not a.sources:
        p.error("Specify source paths")
    a.out.mkdir(parents=True, exist_ok=True)
    if (a.out/"index.json").exists():
        raise FileExistsError(a.out/"index.json")
    index = []
    with tempfile.TemporaryDirectory(prefix="vernatun-asr-") as temp:
        for i, src in enumerate(a.sources):
            if not src.is_file():
                raise FileNotFoundError(src)
            wav = Path(temp) / f"{i}.wav"
            stem = a.out / f"{i:02d}_{src.stem}"
            for extension in (".srt", ".txt", ".json"):
                if Path(str(stem)+extension).exists():
                    raise FileExistsError(Path(str(stem)+extension))
            subprocess.run(["ffmpeg","-nostdin","-v","error","-i",str(src),"-map","0:a:0","-vn","-ar","16000","-ac","1","-c:a","pcm_s16le",str(wav)],check=True)
            subprocess.run([str(cli),"-m",str(model),"-f",str(wav),"-l",a.language,"-t",str(a.threads),"-otxt","-osrt","-oj","-of",str(stem)],check=True)
            # whisper-cli appends extensions to the supplied prefix.
            for ext in (".txt",".srt",".json"):
                if not Path(str(stem)+ext).is_file():
                    raise RuntimeError(f"Missing transcription output: {stem}{ext}")
            index.append({"source":src.name,"source_sha256":digest(src),"language":a.language,"srt":str(stem)+".srt","text":str(stem)+".txt","json":str(stem)+".json","status":"MACHINE_TRANSCRIPT_REQUIRES_REVIEW"})
    (a.out/"index.json").write_text(json.dumps(index,ensure_ascii=False,indent=2),encoding="utf-8")
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
