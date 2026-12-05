"""Run the installed Russian fixture through the real worker decoder in service isolation."""
import base64
import hashlib
import json
import re
from pathlib import Path
import sys
import tempfile

sys.path.insert(0, str(Path("/opt/vernatun-media/worker/current/shared/studio-worker").resolve()))
import production
from runtime import Failure, run

root = Path("/var/lib/vernatun-worker-private/attempts")
audio = Path("/opt/vernatun-media/asr/SMOKE-RU.ogg").read_bytes()
with tempfile.TemporaryDirectory(dir=root) as directory:
    work = Path(directory)
    (work/"inputs").mkdir()
    (work/"output").mkdir()
    raw = work/"inputs"/"recording"
    raw.write_bytes(audio)
    flags = ["-nostdin","-v","error","-protocol_whitelist","file","-format_whitelist","mov,matroska,ogg,wav",
             "-threads","1","-i",str(raw),"-map","0:a:0","-vn","-t","121","-ac","1","-ar","16000","-c:a","pcm_s16le"]
    for label, argv in (("namespace", [*production.sandbox(work),"/usr/bin/true"]),
                       ("decoder", [*production.sandbox(work),"/usr/bin/ffmpeg",*flags,str(work/"output"/"test.wav")])):
        rc, _, err = run(argv, work, lambda:None, timeout=45)
        # Only fixed synthetic bytes and the runner's own paths enter these diagnostic commands.
        text = err.decode(errors="replace") if isinstance(err,bytes) else str(err)
        detail = re.sub(r"/[^ :\n]+","<path>",text).strip()[-360:]
        print("STUDIO_DICTATION_PROBE",json.dumps(dict(stage=label,rc=rc,reason=detail)),flush=True)
    try:
        result = production.transcribe_dictation({"jobId":"00000000-0000-4000-a000-000000000121",
            "context":{"audio":base64.b64encode(audio).decode(),"sha256":hashlib.sha256(audio).hexdigest(),"mime":"audio/ogg"}},
            work,lambda:None)
        words = result["data"]["text"].lower()
        print("STUDIO_DICTATION_REAL_PIPELINE",all(t in words for t in ("добрый вечер","в клубе","завершена")),flush=True)
    except Failure as error:
        print("STUDIO_DICTATION_REAL_PIPELINE",str(error.code),flush=True)

# Exercise an empty /proc in the isolated decoder, without changing the running service.
    installed_sandbox = production.sandbox
    def empty_proc(directory):
        args = installed_sandbox(directory)
        if "--proc" in args:
            idx = args.index("--proc")
            assert args[idx+1] == "/proc"
            args[idx] = "--dir"
        return args
    production.sandbox = empty_proc
    (work/"output"/"recording.wav").unlink(missing_ok=True)
    status, _, errors = run([*empty_proc(work), "/usr/bin/true"], work,lambda:None)
    if status:
        print("STUDIO_EMPTY_PROC_FAILED",status,flush=True)
    else:
        result = production.transcribe_dictation({"jobId":"00000000-0000-4000-a000-000000000122",
            "context":{"audio":base64.b64encode(audio).decode(),"sha256":hashlib.sha256(audio).hexdigest(),"mime":"audio/ogg"}},
            work,lambda:None)
        print("STUDIO_EMPTY_PROC_DICTATION",all(t in result["data"]["text"].lower() for t in ("добрый вечер","в клубе","завершена")),flush=True)
        import subprocess
        subprocess.run([*empty_proc(work),"/usr/bin/python3","-B",str(production.MEDIA/"check_toolkit.py")],check=True,timeout=60)
        print("STUDIO_EMPTY_PROC_TOOLKIT_OK",flush=True)
