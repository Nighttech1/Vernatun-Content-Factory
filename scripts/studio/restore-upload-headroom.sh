#!/usr/bin/env bash
set -euo pipefail
[[ "$(id -u)" = 0 ]]
exec 8>/run/lock/vernatun-studio-install.lock
flock -n 8
free() { df -PB1 /var/lib/vernatun-content | awk 'NR==2 {print $4}'; }
echo "STUDIO_DISK_BEFORE $(free)"
# apt downloads are reproducible independently of the installed packages.
if [[ "$(free)" -lt 1700000000 ]]; then
  timeout 30 apt-get clean
fi
# This directory came from a cancelled release activation. Remove only the
# reproducible deployment bundle. Leave unknown entries for inspection.
stale=/var/tmp/vernatun-studio-3266abcff9f326cac364b988c8b36771fe5f4ec9-46941342691-1
if [[ -d "$stale" && "$(realpath -e "$stale")" = "$stale" && "$(stat -c '%u:%a' "$stale")" = '0:700' ]]; then
  for name in app.tar.gz worker.tar.gz asr.tar.gz asr-installed.sha256 brand-fonts.tar.gz fonts.cms checksums web-release.sh apply-release.sh deploy-worker.sh dataset.json restore-runtime.sh stream-runtime.sh runtime-snapshot-mode verified-archive-mode; do
    item="$stale/$name"
    if [[ -f "$item" && ! -L "$item" && "$(stat -c %u "$item")" = 0 ]]; then rm -- "$item"; fi
  done
  rmdir -- "$stale" 2>/dev/null || true
fi
echo "STUDIO_DISK_AFTER $(free)"
for path in /var/cache/apt /var/log /var/lib/docker /var/lib/containerd /var/tmp /opt /var/lib/vernatun-content; do
  if [[ -d "$path" ]]; then timeout 15 du -sxB1 -- "$path" || true; fi
done
