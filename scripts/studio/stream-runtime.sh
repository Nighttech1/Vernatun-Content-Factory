#!/usr/bin/env bash
# Sourced by the guarded deploy preflight and the pinned web release.
stream_anchor_name=20261201T074131Z-18ccac527cce59ec9c4cc2c3546135f75de126af
stream_anchor_digest=8545529760ae6d6f3dc77f3b1a688e1457588238dc3953f947a321c4f45c6fcf
# The last verified delta was 42,444 bytes. Enforce a 16-MiB ceiling
# on the actual encoder before it can consume the reserved working space.
# Larger changes abort the release before switching the web service.
stream_delta_limit=$((16 * 1024 * 1024))
stream_safety=$((256 * 1024 * 1024))

stream_check_anchor() {
  local base=/opt/content-factory path perms
  local anchor="$base/backups/$stream_anchor_name/runtime-live-copy.tar.gz"
  for path in "$base/backup-tools/xdelta3" "$anchor"; do
    [[ -s "$path" && -f "$path" && "$(realpath -e "$path")" = "$path" && "$(stat -c %u "$path")" = 0 ]] || return 1
    perms=$(stat -c %a "$path") || return 1
    (( (8#$perms & 8#022) == 0 )) || return 1
  done
  [[ -x "$base/backup-tools/xdelta3" ]] &&
    printf '%s  %s\n' "$stream_anchor_digest" "$anchor" | sha256sum --check --status
}

# Reuse only a complete, identical predecessor archive after a rollback. Compare
# the entire tar stream, including directory entries, ownership, links and modes.
stream_find_previous_archive() (
  set -euo pipefail
  local root=$1 backups=$2 receipt archive current archived owner
  owner=$(id -u)
  [[ "$(realpath -e -- "$root")" = "$root" && "$(realpath -e -- "$backups")" = "$backups" ]]
  current=''
  for receipt in "$backups"/????????T??????Z-*/old-current; do
    [[ -f "$receipt" && ! -L "$receipt" && "$(<"$receipt")" = "$root" ]] || continue
    archive="${receipt%/*}/previous-release.tar.gz"
    [[ -f "$archive" && -s "$archive" && "$(realpath -e -- "$archive")" = "$archive" ]] || continue
    [[ "$(stat -c '%u:%a' "$archive")" = "$owner:600" ]] || continue
    if [[ -z "$current" ]]; then
      current=$(tar -C "$root" -cf - . | sha256sum | cut -d' ' -f1) || return 1
    fi
    archived=$(gzip -dc -- "$archive" | sha256sum | cut -d' ' -f1) || return 1
    if [[ "$current" = "$archived" ]]; then printf '%s\n' "$archive"; return 0; fi
  done
  return 1
)

# The immutable web program can be compressed to a byte counter before staging.
# Reserve the measured output plus 4 MiB and enforce that same bound on the writer.
stream_archive_budget() (
  set -euo pipefail
  local root=$1 bytes
  [[ -d "$root" ]]
  bytes=$(tar -C "$root" -czf - . | wc -c)
  [[ "$bytes" =~ ^[[:space:]]*[1-9][0-9]*$ ]]
  echo $((bytes + 4194304))
)

stream_web_budget() {
  local old=$1 app=$2 db archive_budget=0
  if [[ "${3:-}" != verified ]]; then
    archive_budget=$(stream_archive_budget /opt/content-factory/current) || return 1
    (( archive_budget <= 2 * old + 33554432 )) || return 1
  fi
  db=$(find /var/lib/content-factory -type f \( -path '*/analytics/events.sqlite3' -o -path '*/analytics/events.sqlite3-wal' \) -printf '%s\n' | awk '{s+=$1}END{printf "%.0f",s}') || return 1
  # The prior release tar has an enforced bound even for many small files.
  echo $((archive_budget + 2 * db + app + stream_delta_limit + stream_safety))
}

# A read of the live growth workspace creates/deletes state.lock. GNU tar
# otherwise treats the parent directory's mtime change as a failed backup
# during the entire multi-GiB traversal. Capture the complete member list,
# archive each entry once, then compare membership. Preserve native order
# for xdelta, link metadata and NUL-delimited names. SQLite is backed up
# separately by the pinned installer. Never restore a transient PID lock.
stream_members() (
  set -euo pipefail
  cd -P -- "$1" || exit 2
  find -P . ! -path './data/local/growth-workspace/state.lock' \
    ! -path '*/analytics/events.sqlite3' ! -path '*/analytics/events.sqlite3-wal' \
    ! -path '*/analytics/events.sqlite3-shm' ! -path '*/analytics/events.sqlite3-journal' -print0
)

stream_runtime_tar() (
  set -euo pipefail
  local root=$1 tmp=$2
  export LC_ALL=C
  stream_members "$root" > "$tmp/members" || exit 2
  tar -C "$root" --no-recursion --null -cf - -T "$tmp/members" || exit $?
  sort -z "$tmp/members" > "$tmp/before" || exit 2
  stream_members "$root" | sort -z > "$tmp/after" || exit 2
  cmp -s "$tmp/before" "$tmp/after"
)

# The temporary directory is a sibling of the new backup so the installed
# recovery tool can independently resolve its reference using its normal path.
stream_encode_runtime() (
  set -euo pipefail
  trap - ERR
  ulimit -c 0
  umask 077
  local runtime=$1 backup=$2 restore=$3 bin=$4 anchor_name=$5 digest=$6 limit=$7
  local parent anchor tmp original archive_size name
  parent=$(dirname -- "$backup")
  anchor="$parent/$anchor_name/runtime-live-copy.tar.gz"
  tmp=$(mktemp -d "$parent/.runtime-stream.XXXXXXXX")
  trap 'rm -rf -- "$tmp"' EXIT
  [[ -d "$runtime" && -d "$backup" && "$limit" =~ ^[1-9][0-9]*$ && "$limit" -ge 1024 ]]
  for name in restore-runtime.sh runtime-live-copy.vcdiff runtime-recovery.info runtime-live-copy.tar.gz; do
    [[ ! -e "$backup/$name" && ! -L "$backup/$name" ]]
  done
  mkfifo -m 600 "$tmp/original"
  local attempt hash_pid
  local -a codes
  for attempt in 1 2 3; do
    sha256sum < "$tmp/original" > "$tmp/sha256" &
    hash_pid=$!
    if stream_runtime_tar "$runtime" "$tmp" |
      tee "$tmp/original" |
      (ulimit -f "$((limit / 1024))"; exec "$bin" -1 -e -A -D -S none -B 67108864 -W 4194304 -c -s <(gzip -dc "$anchor")) > "$tmp/runtime-live-copy.vcdiff"; then
      wait "$hash_pid"
      break
    else
      codes=("${PIPESTATUS[@]}")
      wait "$hash_pid"
      # Retry changed members only. A read, hash, encoder or size failure is fatal.
      [[ "${codes[*]}" = '1 0 0' && "$attempt" != 3 ]] || exit 1
      echo "STUDIO_RUNTIME_CHANGED retry=$attempt" >&2
      sleep "$attempt"
    fi
  done
  read -r original _ < "$tmp/sha256"
  archive_size=$(stat -c %s "$tmp/runtime-live-copy.vcdiff")
  [[ "$original" =~ ^[0-9a-f]{64}$ && "$archive_size" -gt 0 && "$archive_size" -le "$limit" ]]
  printf '%s\n' "$anchor_name" "$digest" "$original" tar > "$tmp/runtime-recovery.info"
  install -m 0700 "$restore" "$tmp/restore-runtime.sh"
  bash "$tmp/restore-runtime.sh" --verify
  for name in restore-runtime.sh runtime-live-copy.vcdiff runtime-recovery.info; do
    mv -T "$tmp/$name" "$backup/$name"
  done
  sync -f "$backup"
  echo "STUDIO_RUNTIME_STREAM_VERIFIED bytes=$archive_size"
)
