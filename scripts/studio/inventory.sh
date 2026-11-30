#!/usr/bin/env bash
# Allow-listed host observations. Never inspect auth content or dump service environments.
set -euo pipefail
python3 - <<'PY'
import json, os, pathlib, pwd, shutil, subprocess
from pathlib import Path
def out(args):
    try: return subprocess.run(args,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True,timeout=8,check=True).stdout.strip()
    except (OSError,subprocess.SubprocessError): return ""
def active(unit):return out(["systemctl","is-active",unit])=="active"
path=Path("/opt/content-factory/current").resolve()
print("STUDIO_HOST="+json.dumps({
  "runningRelease":path.name if path.parent==Path("/opt/content-factory/releases") else None,
  "webActive":active("content-factory.service"),"workerActive":active("vernatun-content-worker.service"),
  "announceActive":active("vernatun-announce.service"),"backups":sum(p.is_dir() for p in Path("/opt/content-factory/backups").glob("*")),
  "freeMiB":shutil.disk_usage("/var/lib").free//1048576,"ramMiB":int(Path("/proc/meminfo").read_text().split("MemAvailable:")[1].split()[0])//1024,
  "vCPUs":os.cpu_count(),"load1":os.getloadavg()[0],
  "ffmpeg":bool(shutil.which("ffmpeg")),"ffprobe":bool(shutil.which("ffprobe")),"python3":bool(shutil.which("python3")),
  "node":out(["node","--version"]),"systemd":out(["systemctl","--version"]).splitlines()[0],
  "sandbox":bool(shutil.which("bwrap")),"landlockOrUserNS":Path("/proc/self/ns/user").exists(),
  "codex":bool(shutil.which("codex")) or Path("/opt/vernatun-announce/runtime/node_modules/.bin/codex").exists(),
  "whisperCLI":bool(shutil.which("whisper-cli")) or Path("/opt/vernatun-media/bin/whisper-cli").exists(),
  "whisperWeights":any(p.stat().st_size>10000000 for p in Path("/opt/vernatun-media/models").glob("ggml-*.bin") if not p.name.endswith(".en.bin")),
  "chromium":bool(shutil.which("chromium")) or any(Path("/var/cache/content-factory/ms-playwright").glob("chromium-*")),
  "existingMediaRoot":Path("/opt/vernatun-media").is_dir(),
  "dedicatedAuthConfigured":any(p.is_file() for p in [Path("/var/lib/vernatun-content/codex-home/auth.json"),Path("/var/lib/vernatun-content-worker/codex-home/auth.json")]),
},separators=(",",":")))
PY
