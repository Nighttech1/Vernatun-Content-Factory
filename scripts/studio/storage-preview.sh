#!/usr/bin/env bash
# Read only. No media filenames, identities or application data in public logs.
set -euo pipefail
cd /opt/content-factory
for unit in content-factory vernatun-content-worker; do
  systemctl is-active --quiet "$unit.service"
  root=/opt/content-factory
  if [[ "$unit" = vernatun-content-worker ]]; then root=/opt/vernatun-media/worker; fi
  pid=$(systemctl show -p MainPID --value "$unit.service")
  path=$(readlink -e "$root/current")
  [[ "$path" =~ ^$root/releases/[a-f0-9]{40}$ && "$(readlink -e "/proc/$pid/cwd")" = "$path" ]]
  printf '%s current=%s\n' "$unit" "${path##*/}"
  for item in "$root"/releases/*; do
    [[ "$item" =~ ^$root/releases/[a-f0-9]{40}$ && ! -L "$item" && -d "$item" ]] || continue
    printf '  candidate inventory %s %s MiB\n' "${item##*/}" "$(du -smx "$item" | cut -f1)"
  done
done
df -Pm . | awk 'NR==2{print "Free MiB", $4, "used", $5}'
du -smx backups | awk '{print "Backups MiB", $1}'
find backups -mindepth 2 -maxdepth 2 -type f -name previous-release.tar.gz -printf '%s\n' | awk '{sum+=$1}END{print "Program archives",NR,"MiB",int(sum/1048576)}'
find /var/tmp -mindepth 1 -maxdepth 1 -type d -name 'vernatun-studio-*' | awk 'END{print "Upload directories",NR}'
for url in /growth /studio /studio/custom-reels; do
  curl -fsSL --max-time 25 -o /dev/null "https://content.vernatunspeakclub.com$url"
done
echo STUDIO_READ_ONLY_HEALTH_OK
