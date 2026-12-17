#!/usr/bin/env bash
# Read only. No media filenames, identities or application data in public logs.
set -euo pipefail
cd /opt/content-factory
df -Pm . | awk 'NR==2{print "Free MiB", $4, "used", $5}'
if bytes=$(timeout 15 du -smx backups); then
  echo "Backups MiB ${bytes%%[[:space:]]*}"
else
  echo 'SKIP slow backup size scan'
fi
find backups -mindepth 2 -maxdepth 2 -type f -name previous-release.tar.gz -printf '%s\n' | awk '{sum+=$1}END{print "Program archives",NR,"MiB",int(sum/1048576)}'
find /var/tmp -mindepth 1 -maxdepth 1 -type d -name 'vernatun-studio-*' | awk 'END{print "Upload directories",NR}'
python3 -I -B - <<'PY'
import re,time
from pathlib import Path
for stage in Path('/var/tmp').glob('vernatun-studio-*'):
    if not re.fullmatch('vernatun-studio-[a-f0-9]{40}-[0-9]+-[0-9]+',stage.name) or stage.is_symlink() or not stage.is_dir():
        continue
    files=list(stage.iterdir())
    print('Upload age hours',int((time.time()-stage.stat().st_mtime)/3600),'count',len(files),'MiB',sum(f.lstat().st_size for f in files)//1048576,'release',stage.name[16:56])
PY
