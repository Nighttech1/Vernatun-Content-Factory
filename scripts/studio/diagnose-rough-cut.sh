#!/usr/bin/env bash
# Replay a failed chat rough cut in an isolated work directory. Only diagnostic stage names and source line numbers leave the service.
set -euo pipefail
umask 077
id="${1:?missing job}"
[[ "$id" =~ ^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$ ]]
root=/var/lib/vernatun-content
worker=/opt/vernatun-media/worker/current
stage="$(mktemp -d /var/lib/vernatun-worker-private/attempts/rough-probe.XXXXXXXX)"
trap 'rm -rf -- "$stage"' EXIT
python3 -I -B - "$id" "$root" "$stage/job.json" <<'PY'
import json, sqlite3, sys
from pathlib import Path
job, root, dest = sys.argv[1:]
failed = json.loads((Path(root)/"failed"/(job+".json")).read_text())
assert failed["jobId"] == job and failed["type"] == "reel_rough_cut" and failed["status"] == "failed"
with sqlite3.connect("file:"+root+"/web/studio.sqlite3?mode=ro", uri=True) as db:
    payload, = db.execute("SELECT payload FROM jobs WHERE id=? AND type='reel_rough_cut'",(job,)).fetchone()
assert json.loads(payload)["context"].get("chatBuild") is not None
Path(dest).write_text(payload)
PY
chown -R vernatun-worker:vernatun-studio "$stage"
systemd-run --quiet --wait --pipe --collect \
  --property=User=vernatun-worker --property=Group=vernatun-studio \
  --property=UMask=0077 --property=NoNewPrivileges=true --property=PrivateTmp=true \
  --property=ProtectHome=true --property=ProtectSystem=strict --property=PrivateDevices=true \
  --property="ReadWritePaths=$stage /var/lib/vernatun-worker-private/codex" \
  --property="ReadOnlyPaths=$root" --property=CapabilityBoundingSet= --property=AmbientCapabilities= \
  --property=CPUQuota=125% --property=MemoryMax=950M --property=RuntimeMaxSec=680 \
  --property=EnvironmentFile=/etc/vernatun-content-worker.env \
  --working-directory="$worker/shared/studio-worker" \
  --setenv=CODEX_HOME=/var/lib/vernatun-worker-private/codex \
  /usr/bin/python3 -B - "$root" "$stage" <<'PY'
import json, sys, traceback
from pathlib import Path
import production
from runtime import Failure, MESSAGES
root, stage = map(Path,sys.argv[1:])
job=json.loads((stage/"job.json").read_text())
(stage/"job.json").unlink()
work = stage / "workspace"
work.mkdir()
for name in ("inputs","output"):
    (work/name).mkdir()
def trace(name):
    run=getattr(production,name)
    def traced(*args, **kwargs):
        print("ROUGH_PROBE_ENTER",name,flush=True)
        value=run(*args,**kwargs)
        print("ROUGH_PROBE_EXIT",name,flush=True)
        if name=="model_json":
            print("ROUGH_PROBE_EDIT",isinstance(value.get("data"),dict) and isinstance(value["data"].get("edit"), dict),flush=True)
        return value
    setattr(production,name,traced)
for name in ("stage_assets","transcribe","model_json"):
    trace(name)
try:
    production.execute(root,job,work,lambda:production.disk_check(work),lambda name,value: print("ROUGH_PROBE",name,value,flush=True))
except Exception as exc:
    for frame, lineno in traceback.walk_tb(exc.__traceback__):
        if Path(frame.f_code.co_filename).name in ("production.py","runtime.py","drive_files.py"):
            print("ROUGH_PROBE_LINE",Path(frame.f_code.co_filename).name,lineno,flush=True)
    print("ROUGH_PROBE_ERROR",exc.code if isinstance(exc,Failure) and exc.code in MESSAGES else type(exc).__name__,flush=True)
    sys.exit(1)
print("ROUGH_PROBE_RENDERED",flush=True)
PY
