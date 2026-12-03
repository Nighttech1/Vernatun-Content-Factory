#!/usr/bin/env bash
# Run inside or alongside a compacted, root-only Content Factory backup.
set -Eeuo pipefail
umask 077
dir=$(cd -- "$(dirname -- "$0")" && pwd -P)
mapfile -t record < "$dir/runtime-recovery.info"
[[ "${#record[@]}" = 4 && "${record[0]}" =~ ^[0-9]{8}T[0-9]{6}Z-[0-9a-f]{40}$ ]]
[[ "${record[1]}" =~ ^[0-9a-f]{64}$ && "${record[2]}" =~ ^[0-9a-f]{64}$ ]]
mode=${record[3]}
[[ "$mode" = gzip || "$mode" = tar ]]
ref="$dir/../${record[0]}/runtime-live-copy.tar.gz"
delta="$dir/runtime-live-copy.vcdiff"
bin=/opt/content-factory/backup-tools/xdelta3
[[ -x "$bin" ]] || bin=$(command -v xdelta3)
[[ "$(sha256sum "$ref" | cut -d' ' -f1)" = "${record[1]}" ]]
decode() {
  if [[ "$mode" = gzip ]]; then
    "$bin" -d -D -R -B 67108864 -c -s "$ref" "$delta"
  else
    "$bin" -d -D -R -B 67108864 -c -s <(gzip -dc "$ref") "$delta"
  fi
}
if [[ "${1:-}" = --verify ]]; then
  restored=$(decode | sha256sum | cut -d' ' -f1)
  [[ "$restored" = "${record[2]}" ]]
  echo CONTENT_FACTORY_BACKUP_VERIFIED
  exit
fi
target=${1:?Usage: restore-runtime.sh --verify or restore-runtime.sh /destination/runtime.tar.gz}
[[ ! -e "$target" && ! -L "$target" ]]
tmp=$(mktemp -- "$(dirname -- "$target")/.runtime-restore.XXXXXXXX")
trap 'rm -f -- "$tmp"' EXIT
if [[ "$mode" = gzip ]]; then
  decode > "$tmp"
  restored=$(sha256sum "$tmp" | cut -d' ' -f1)
else
  decode | gzip -nc > "$tmp"
  restored=$(gzip -dc "$tmp" | sha256sum | cut -d' ' -f1)
fi
[[ "$restored" = "${record[2]}" ]]
ln -T -- "$tmp" "$target"
