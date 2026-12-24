#!/usr/bin/env bash
# Read only. No media filenames, identities or application data in public logs.
set -euo pipefail
cd /opt/content-factory
for dir in . /opt/vernatun-media /opt/vernatun-media/worker /var/tmp /var/lib /var/lib/vernatun-content /var/lib/vernatun-worker-private; do
  df -Pm "$dir" | awk -v dir="$dir" 'NR==2{print dir,"Free MiB", $4, "used", $5}'
done
# Report memory pressure alongside I/O before encoding high-resolution camera footage.
awk '/^some / {print "Memory pressure", $2}' /proc/pressure/memory || true
# Avoid a recursive walk of historical backups on a shared disk.
awk '/^some / {print "I/O pressure", $2}' /proc/pressure/io || true
# Identify active media phases without logging command lines, job IDs or filenames.
ps -u vernatun-worker -o comm=,etime=,rss=,pcpu= | awk '$1 ~ /^(ffmpeg|ffprobe|whisper-cli|yt-dlp|bwrap)$/ {print "STUDIO_MEDIA_PROCESS", $1, "elapsed", $2, "rssKiB", $3, "cpu", $4}' || true

# Compare the filesystem, partition and parent independently. No serials or mount list.
if [[ "$(findmnt -nro SOURCE -T .)" = "$(findmnt -nro SOURCE -T /var/lib/vernatun-content)" ]]; then
  src=$(findmnt -nro SOURCE -T .)
  parent=$(lsblk -dnro PKNAME -- "$src")
  if [[ "$parent" =~ ^[a-zA-Z0-9]+$ && -b "$src" && -b "/dev/$parent" ]]; then
    echo "STUDIO_CAPACITY fs=$(findmnt -nro FSTYPE -T .) fs_bytes=$(df -PB1 . | awk 'NR==2{print $2}') part_bytes=$(blockdev --getsize64 "$src") disk_bytes=$(blockdev --getsize64 "/dev/$parent")"
    echo "STUDIO_LAYOUT part=$(cat "/sys/class/block/${src##*/}/partition") start=$(cat "/sys/class/block/${src##*/}/start") sector=$(blockdev --getss "/dev/$parent") root=$([[ "$(findmnt -nro TARGET -T .)" == / ]] && echo yes || echo no)"
    if command -v growpart >/dev/null && command -v resize2fs >/dev/null; then echo STUDIO_GROW_TOOLS_AVAILABLE; fi
  fi
fi
if [[ "${src:-}" == /dev/sda1 && "$(findmnt -nro TARGET -T .)" == / ]]; then
  sfdisk --verify /dev/sda >/dev/null 2>&1
  echo STUDIO_PARTITION_VERIFIED
fi
