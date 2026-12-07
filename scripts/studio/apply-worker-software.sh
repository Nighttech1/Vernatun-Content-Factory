#!/usr/bin/env bash
# Update just the existing worker's immutable software. All queued and media data live elsewhere.
set -Eeuo pipefail
umask 022
expected="$1"; source_sha="$2"; digest="$3"; stage="$4"
[[ "$(id -u)" = 0 && "$expected" =~ ^[a-f0-9]{40}$ && "$source_sha" =~ ^[a-f0-9]{40}$ && "$digest" =~ ^[a-f0-9]{64}$ && "$stage" =~ ^/var/tmp/vernatun-worker-code\.[a-zA-Z0-9]+$ ]]
exec 8>/run/lock/vernatun-studio-install.lock
flock -n 8
base=/opt/vernatun-media/worker
old="$base/releases/$expected"
release="$base/releases/$source_sha"
link="$base/current"
unit=vernatun-content-worker.service
[[ "$(readlink -f "$link")" = "$old" && ! -e "$release" ]]
systemctl is-active --quiet "$unit"
[[ "$(df -PB1 "$base" | awk 'NR==2{print $4}')" -ge 939524096 ]]
(cd "$stage" && printf '%s  worker.tgz\n' "$digest" | sha256sum --check)
candidate="$(mktemp -d "$base/releases/.candidate.XXXXXX")"
switching=0
cleanup() {
  rc=$?
  trap - EXIT
  if [[ "$switching" = 1 ]]; then
    systemctl stop "$unit"
    ln -sfnT "$old" "$base/.rollback-$$" && mv -Tf "$base/.rollback-$$" "$link"
    systemctl start "$unit"
    systemctl is-active --quiet "$unit" && echo STUDIO_WORKER_PREVIOUS_RESTORED
  fi
  if [[ -d "$candidate" ]]; then rm -rf -- "$candidate"; fi
  exit "$rc"
}
trap cleanup EXIT
python3 - "$stage/worker.tgz" "$candidate" <<'EXTRACT'
from pathlib import Path
import sys,tarfile
with tarfile.open(sys.argv[1]) as archive:
    members=archive.getmembers()
    assert len(members)<10000 and sum(m.size for m in members)<128*1024**2
    assert all((p:=Path(m.name)) and not p.is_absolute() and ".." not in p.parts
               and (m.isfile() or m.isdir()) and m.size>=0 for m in members)
    archive.extractall(sys.argv[2],members=members,filter="data")
EXTRACT
chmod -R u=rwX,go=rX "$candidate"
cmp -- "$candidate/shared/studio-worker/deploy/systemd/$unit" "/etc/systemd/system/$unit"
runuser -u vernatun-worker -- /usr/bin/python3 -B - "$candidate" <<'SMOKE'
from pathlib import Path
import subprocess,sys,tempfile
base=Path(sys.argv[1])
sys.path.insert(0,str(base/"shared/studio-worker"))
from production import sandbox
with tempfile.TemporaryDirectory(dir="/var/lib/vernatun-worker-private/attempts") as folder:
    work=Path(folder)
    (work/"output").mkdir()
    subprocess.run([*sandbox(work),"/usr/bin/python3","-B",str(base/"shared/studio-media/check_toolkit.py")],check=True,timeout=100)
print("STUDIO_TOOLKIT_SANDBOX_RENDER_OK")
SMOKE
# Recheck the idle queue on both sides of a graceful stop before switching.
# Drive tasks waiting for credentials remain durable and resume in the next worker.
idle() {
  python3 -I - <<'QUEUE'
import json
from pathlib import Path

root = Path("/var/lib/vernatun-content")
queued = {p.name:p for p in (root/"queue").glob("*.json")}
running = {p.name:p for p in (root/"running").glob("*.json")}
for name in queued.keys() | running.keys():
    if name not in queued or name not in running:
        raise SystemExit(1)
    with queued[name].open() as f:
        job = json.load(f)
    with running[name].open() as f:
        state = json.load(f)
    if (job.get("type") not in {"drive_folder_scan","drive_asset_import","drive_asset_archive"}
            or state.get("jobId") != job.get("jobId") or state.get("cardId") != job.get("cardId")
            or state.get("status") != "retrying" or state.get("error",{}).get("code") != "drive_not_connected"):
        raise SystemExit(1)
QUEUE
}
idle || { echo STUDIO_WORKER_BUSY_RETRY_AFTER_CURRENT_JOB; exit 2; }
switching=1
systemctl stop "$unit"
idle || { echo STUDIO_WORKER_BUSY_RETRY_AFTER_CURRENT_JOB; exit 2; }
mv -T "$candidate" "$release"
ln -s "$release" "$base/.next-$$"
mv -Tf "$base/.next-$$" "$link"
systemctl start "$unit"
sleep 3
systemctl is-active --quiet "$unit"
pid="$(systemctl show -p MainPID --value "$unit")"
[[ "$pid" =~ ^[1-9][0-9]*$ && "$(readlink -f "/proc/$pid/cwd")" = "$release" ]]
switching=0
echo "STUDIO_WORKER_SOFTWARE_RELEASE_OK=$source_sha"
