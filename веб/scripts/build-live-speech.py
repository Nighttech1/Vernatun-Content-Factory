"""Pin and test the offline Linux runtime in the Studio release artifact only."""
import base64
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import zipfile

wheel = "https://files.pythonhosted.org/packages/fc/ca/83398cfcd557360a3d7b2d732aee1c5f6999f68618d1645f38d53e14c9ff/vosk-0.3.45-py3-none-manylinux_2_12_x86_64.manylinux2010_x86_64.whl"
model = "https://alphacephei.com/vosk/models/vosk-model-small-ru-0.22.zip"


def fetch(url, digest, output, cache=None):
    if cache:
        shutil.copyfile(cache, output)
    else:
        subprocess.run(["curl","--proto","=https","--proto-redir","=https","-fsSL","--retry","3",
                        "--max-time","150","-o",output,url],check=True)
    if hashlib.sha256(output.read_bytes()).hexdigest() != digest:
        raise RuntimeError("Speech package checksum mismatch")
    return zipfile.ZipFile(output)


def build(dest, cached=()):
    dest.mkdir(parents=True, exist_ok=True)
    script = dest / "live-speech.py"
    shutil.copyfile("scripts/live-speech.py", script)
    kit = dest / "speech-ru"
    kit.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        with fetch(wheel,"25e025093c4399d7278f543568ed8cc5460ac3a4bf48c23673ace1e25d26619f",
                   Path(tmp)/"vosk.whl",cached[0] if cached else None) as whl:
            (kit/"libvosk.so").write_bytes(whl.read("vosk/libvosk.so"))
        with fetch(model,"961d5ff98a17f4aa6de69864d0aa71fa5bac682301d2b5d17a3f24c5c99a46d4",
                   Path(tmp)/"model.zip",cached[1] if cached else None) as archive:
            archive.extractall(tmp)
            shutil.copytree(Path(tmp)/"vosk-model-small-ru-0.22",kit/"model",dirs_exist_ok=True)
    fixture = "../shared/skills/reel-dialogue-transcription/fixtures/ru-studio-check.ogg"
    pcm = subprocess.check_output(["ffmpeg","-v","error","-i",fixture,"-ar","16000","-ac","1","-f","s16le","-"])
    size = 9600
    packets = [json.dumps({"audio":base64.b64encode(pcm[i:i+size]).decode(),"final":i+size>=len(pcm)})
               for i in range(0,len(pcm),size)]
    out = subprocess.check_output(["python3","-I",script],input="\n".join(packets)+"\n",text=True,timeout=40)
    texts = [json.loads(line)["text"] for line in out.splitlines()]
    if len(texts)!=len(packets) or not any(texts[:-1]) or "вечер" not in texts[-1]:
        raise RuntimeError("Streaming Russian audio self-test failed")
    print("Russian speech passed:",texts[-1])


if __name__ == "__main__":
    if len(sys.argv)>1:
        build(Path(sys.argv[1]),sys.argv[2:])
    elif os.environ.get("GITHUB_WORKFLOW") == "Release Studio web and worker":
        build(Path(".next/standalone/scripts"))
