#!/usr/bin/env bash
# Allow-listed host observations. Never inspect auth content or dump service environments.
set -euo pipefail
python3 - <<'PY'
import json, os, shutil, stat, subprocess
from pathlib import Path
def out(args):
    try: return subprocess.run(args,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True,timeout=8,check=True).stdout.strip()
    except (OSError,subprocess.SubprocessError): return ""
def active(unit):return out(["systemctl","is-active",unit])=="active"
path=Path("/opt/content-factory/current").resolve()
def tree_bytes(p):
    measured=out(["du","-sb","--",str(p)]).split()
    return int(measured[0]) if measured and measured[0].isdigit() else None
def drive_configured():
    env_path=Path("/etc/vernatun-content-worker.env")
    default=Path("/var/lib/vernatun-worker-private/drive/config.json")
    if not env_path.is_file():return default.is_file()
    # Report a boolean only. Do not open oauth tokens or inspect other services.
    for line in env_path.read_text().splitlines():
        name,sep,value=line.partition("=")
        if sep and name=="STUDIO_DRIVE_CONFIG":
            target=Path(value.strip().strip("'\""))
            return target.is_absolute() and target.is_file()
    return default.is_file()
def video_totals(root):
    count=size=0
    extensions={".mov",".mp4",".m4v",".mkv",".webm",".avi",".mpeg",".mpg",".mts",".m2ts",".3gp"}
    for parent,_,files in os.walk(root,followlinks=False):
        for name in files:
            if Path(name).suffix.lower() in extensions:
                record=os.lstat(os.path.join(parent,name))
                if stat.S_ISREG(record.st_mode):
                    count+=1
                    size+=record.st_size
    return {"count":count,"bytes":size}
disk=shutil.disk_usage("/var/lib")
candidate=out(["apt-cache","policy","rclone"])
print("STUDIO_HOST="+json.dumps({
  "runningRelease":path.name if path.parent==Path("/opt/content-factory/releases") else None,
  "webActive":active("content-factory.service"),"workerActive":active("vernatun-content-worker.service"),
  "announceActive":active("vernatun-announce.service"),"backups":sum(p.is_dir() for p in Path("/opt/content-factory/backups").glob("*")),
  "diskTotalBytes":disk.total,"diskFreeBytes":disk.free,"freeMiB":disk.free//1048576,
  "backupBytes":tree_bytes("/opt/content-factory/backups"),"generatedMediaBytes":tree_bytes("/var/lib/content-factory/generatedMedia"),
  "legacyVideoFiles":video_totals("/var/lib/content-factory/generatedMedia"),
  "liveWebBytes":tree_bytes(path),"webDataBytes":tree_bytes("/var/lib/content-factory"),
  "studioStateBytes":tree_bytes("/var/lib/vernatun-content"),"workerPrivateBytes":tree_bytes("/var/lib/vernatun-worker-private"),
  "workerSoftwareBytes":tree_bytes("/opt/vernatun-media"),"sameDisk":os.stat("/var/lib").st_dev==os.stat("/opt/content-factory").st_dev,
  "ytDlp":bool(shutil.which("yt-dlp")),"rclone":bool(shutil.which("rclone")),"rcloneAptCandidate":next((x.partition(":")[2].strip() for x in candidate.splitlines() if x.strip().startswith("Candidate:")),None),"driveConfigPresent":drive_configured(),"ramMiB":int(Path("/proc/meminfo").read_text().split("MemAvailable:")[1].split()[0])//1024,
  "vCPUs":os.cpu_count(),"load1":os.getloadavg()[0],
  "ffmpeg":bool(shutil.which("ffmpeg")),"ffprobe":bool(shutil.which("ffprobe")),"python3":bool(shutil.which("python3")),
  "node":out(["node","--version"]),"systemd":out(["systemctl","--version"]).splitlines()[0],
  "sandbox":bool(shutil.which("bwrap")),"landlockOrUserNS":Path("/proc/self/ns/user").exists(),
  "codex":bool(shutil.which("codex")) or Path("/opt/vernatun-announce/runtime/node_modules/.bin/codex").exists(),
  "whisperCLI":bool(shutil.which("whisper-cli")) or Path("/opt/vernatun-media/asr/whisper-cli").exists(),
  "whisperWeights":any(p.stat().st_size>10000000 for p in Path("/opt/vernatun-media/asr/models").glob("ggml-*.bin") if not p.name.endswith(".en.bin")),
  "chromium":bool(shutil.which("chromium")) or any(Path("/var/cache/content-factory/ms-playwright").glob("chromium-*")),
  "existingMediaRoot":Path("/opt/vernatun-media").is_dir(),
  "dedicatedAuthConfigured":Path("/var/lib/vernatun-worker-private/codex/auth.json").is_file(),
},separators=(",",":")))
PY
python3 -I - <<'PY'
from pathlib import Path
from time import sleep
import json
root = Path("/var/lib/vernatun-worker-private/attempts")
for _ in range(2):
    for run in root.glob("attempt-*"):
        edit = run / "edit.json"
        if edit.is_file():
            try:
                clips = json.loads(edit.read_text())["clips"]
                durations = [round(c["end"]-c["start"],3) for c in clips]
                files = sorted((run/"output").glob(".media-*/*.mp4"))
                print("ROUGH_RENDER_HEALTH", json.dumps({"durations":durations,"bytes":[p.stat().st_size for p in files]}),flush=True)
            except (OSError, KeyError, ValueError, TypeError):
                pass
    sleep(12)
PY
python3 -I - <<'PY'
from pathlib import Path
from time import sleep
import subprocess, re
unit = "vernatun-content-worker.service"
group = subprocess.check_output(["systemctl","show","-p","ControlGroup","--value",unit],text=True).strip()
assert group == "/system.slice/"+unit
base = Path("/sys/fs/cgroup") / group.lstrip("/")
for _ in range(2):
    pids = {int(pid) for pid in (base/"cgroup.procs").read_text().split()}
    for pid in pids:
        proc = Path("/proc")/str(pid)
        try:
            if (proc/"comm").read_text().strip() != "ffmpeg":
                continue
            cmd = (proc/"cmdline").read_bytes().split(b"\0")
            filt = next((cmd[i+1].decode() for i,a in enumerate(cmd[:-1]) if a==b"-vf"),"")
            size = re.search(r"scale=([0-9]+:[0-9]+)",filt)
            stat = (proc/"stat").read_text().rsplit(")",1)[1].split()
            print("RENDER_RESOURCES",pid,stat[0],stat[11],stat[12],size.group(1) if size else "concat","hdr="+str("tonemap=" in filt),"zoom="+str("zoompan=" in filt),flush=True)
        except (OSError, ValueError, IndexError):
            continue
    for field in ("memory.current","memory.events","memory.swap.current","cpu.stat"):
        path = base/field
        if path.is_file():
            print("RENDER_RESOURCES",field,",".join(path.read_text().splitlines()),flush=True)
    sleep(8)
PY
