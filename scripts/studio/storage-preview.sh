#!/usr/bin/env bash
# Read only. No media filenames, identities or application data in public logs.
set -euo pipefail
cd /opt/content-factory
df -Pm . | awk 'NR==2{print "Free MiB", $4, "used", $5}'
# Avoid a recursive walk of historical backups on a shared disk.
awk '/^some / {print "I/O pressure", $2}' /proc/pressure/io || true
