#!/usr/bin/env python3
"""Offline-first ASR helper. Never changes originals or uploads audio."""
import argparse
import json
import pathlib
import shutil
import subprocess
import sys
import tempfile

def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--model", required=True, help="Local directory with complete CTranslate2 Whisper model")
    p.add_argument("--language", default="ru")
    p.add_argument("--output", default="transcripts.json")
    p.add_argument("--preflight", action="store_true")
    p.add_argument("sources", nargs="*")
    a = p.parse_args()
    missing = []
    for tool in ("ffmpeg", "ffprobe"):
        if not shutil.which(tool):
            missing.append(tool)
    try:
        from faster_whisper import WhisperModel
    except ImportError:
        missing.append("faster-whisper")
    m = pathlib.Path(a.model)
    if not m.is_dir():
        missing.append("local model directory")
    else:
        for f in ("model.bin", "config.json", "tokenizer.json"):
            if not (m / f).is_file():
                missing.append(str(m / f))
    if missing:
        print(json.dumps({"status":"ASR_RUNTIME_MISSING","missing":missing}, ensure_ascii=False))
        return 2
    model = WhisperModel(str(m.resolve()), device="cpu", compute_type="int8", local_files_only=True)
    if a.preflight:
        print(json.dumps({"status":"MODEL_LOADED","note":"Speech smoke test still required"}))
        return 0
    if not a.sources:
        p.error("Provide explicit source file paths")
    result = []
    with tempfile.TemporaryDirectory(prefix="reel-asr-") as d:
        for idx, source in enumerate(a.sources):
            src = pathlib.Path(source)
            if not src.is_file():
                raise FileNotFoundError(src)
            wav = pathlib.Path(d) / f"{idx}.wav"
            subprocess.run(["ffmpeg","-nostdin","-v","error","-y","-i",str(src),"-map","0:a:0","-vn","-ac","1","-ar","16000","-c:a","pcm_s16le",str(wav)],check=True)
            segments, info = model.transcribe(str(wav), language=a.language, word_timestamps=True, vad_filter=True, condition_on_previous_text=False)
            records = []
            for s in segments:
                records.append({"start":s.start,"end":s.end,"text":s.text,"avg_logprob":s.avg_logprob,"no_speech_prob":s.no_speech_prob,"words":[{"start":w.start,"end":w.end,"word":w.word,"probability":w.probability} for w in (s.words or [])]})
            result.append({"source":src.name,"model":m.name,"language":info.language,"status":"MACHINE_TRANSCRIPT_REQUIRES_REVIEW","segments":records})
    pathlib.Path(a.output).write_text(json.dumps(result, ensure_ascii=False,indent=2),encoding="utf-8")
    print(f"Saved {len(result)} source transcripts to {a.output}; manual dialogue verification required.")
    return 0

if __name__ == "__main__":
    sys.exit(main())
