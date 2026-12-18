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
