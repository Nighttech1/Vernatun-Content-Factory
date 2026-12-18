#!/usr/bin/env bash
set -euo pipefail
umask 077
here=$(cd -- "$(dirname -- "$0")" && pwd -P)
source "$here/stream-runtime.sh"
bin=$(command -v xdelta3)
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
anchor_name=20000101T000000Z-1111111111111111111111111111111111111111
# A rollback can leave an already verified copy of the unchanged running program.
program="$tmp/release"; backups="$tmp/backups"; prior="$backups/$anchor_name"
mkdir -p "$program" "$prior"
printf original > "$program/server.js"
ln -s /var/lib/content-factory/data "$program/data"
printf '%s\n' "$program" > "$prior/old-current"
tar -C "$program" -czf "$prior/previous-release.tar.gz" .
[[ "$(stream_find_previous_archive "$program" "$backups")" = "$prior/previous-release.tar.gz" ]]
budget=$(stream_archive_budget "$program")
(( budget == 4194304 + $(stat -c %s "$prior/previous-release.tar.gz") ))
printf changed > "$program/server.js"
if stream_find_previous_archive "$program" "$backups"; then echo 'Accepted changed program archive' >&2; exit 1; fi
runtime="$tmp/runtime"
backup="$tmp/backup"
anchor="$tmp/$anchor_name/runtime-live-copy.tar.gz"
mkdir -p "$tmp/$anchor_name" "$runtime/project/analytics" "$backup"
head -c 131072 /dev/urandom > "$runtime/original"
chmod 0640 "$runtime/original"
ln -s original "$runtime/latest"
tar -C "$runtime" -czf "$anchor" .
digest=$(sha256sum "$anchor" | cut -d' ' -f1)
head -c 32768 /dev/urandom > "$runtime/new"
for suffix in '' -wal -shm -journal; do
  printf fixture > "$runtime/project/analytics/events.sqlite3$suffix"
done
tar -C "$runtime" --exclude='*/analytics/events.sqlite3' --exclude='*/analytics/events.sqlite3-wal' \
  --exclude='*/analytics/events.sqlite3-shm' --exclude='*/analytics/events.sqlite3-journal' -cf "$tmp/expected.tar" .
stream_encode_runtime "$runtime" "$backup" "$here/restore-runtime.sh" "$bin" "$anchor_name" "$digest" 2097152
bash "$backup/restore-runtime.sh" --verify
bash "$backup/restore-runtime.sh" "$tmp/restored.tar.gz"
gzip -dc "$tmp/restored.tar.gz" | cmp "$tmp/expected.tar" -
[[ "$(stat -c %a "$backup/runtime-recovery.info")" = 600 ]]
[[ "$(stat -c %a "$backup/restore-runtime.sh")" = 700 ]]

# A new shell preserves errexit while testing the failing calls below.
must_fail_encode() {
  local destination=$1 expected_digest=$2 limit=$3
  mkdir "$destination"
  if bash -ec 'source "$1/stream-runtime.sh"; shift; stream_encode_runtime "$@"' _ "$here" \
    "$runtime" "$destination" "$here/restore-runtime.sh" "$bin" "$anchor_name" "$expected_digest" "$limit"; then
    echo 'Unexpectedly created an invalid backup' >&2; exit 1
  fi
  [[ ! -e "$destination/runtime-recovery.info" && ! -e "$destination/runtime-live-copy.vcdiff" ]]
}
must_fail_encode "$tmp/wrong-base" "$(printf '%064d' 0)" 2097152
must_fail_encode "$tmp/oversize" "$digest" 1024
printf broken > "$backup/runtime-live-copy.vcdiff"
if bash "$backup/restore-runtime.sh" --verify; then echo 'Accepted corrupt delta' >&2; exit 1; fi
echo STUDIO_STREAM_RECOVERY_TEST_PASSED

# A persistent member appearing during a read must trigger a fresh snapshot,
# even if a transient workspace lock exists for the whole test.
workspace="$runtime/data/local/growth-workspace"
mkdir -p "$workspace" "$tmp/retry"
printf lock > "$workspace/state.lock"
tar() {
  command tar "$@" || return $?
  if [[ ! -e "$workspace/new.json" ]]; then printf added > "$workspace/new.json"; fi
}
stream_encode_runtime "$runtime" "$tmp/retry" "$here/restore-runtime.sh" "$bin" "$anchor_name" "$digest" 2097152
unset -f tar
bash "$tmp/retry/restore-runtime.sh" "$tmp/retry.tar.gz"
tar -tzf "$tmp/retry.tar.gz" > "$tmp/entries"
grep -Fxq ./data/local/growth-workspace/new.json "$tmp/entries"
if grep -Fq 'state.lock' "$tmp/entries"; then exit 1; fi
echo STUDIO_STREAM_RETRY_VERIFIED
