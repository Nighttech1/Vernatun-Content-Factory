#!/usr/bin/env bash
# Retain this release's runtime snapshot as an independently verified delta.
# The standalone December anchor is also used by four November restores.
set -Eeuo pipefail
umask 077
export LC_ALL=C
base=/opt/content-factory
backups=$base/backups
anchor_name=20261201T074131Z-18ccac527cce59ec9c4cc2c3546135f75de126af
anchor_digest=8545529760ae6d6f3dc77f3b1a688e1457588238dc3953f947a321c4f45c6fcf
anchor=$backups/$anchor_name/runtime-live-copy.tar.gz
release=${1:?}; previous=${2:?}; stage=${3:?}
[[ "$(id -u)" = 0 && "$release" =~ ^[a-f0-9]{40}$ && "$previous" =~ ^[a-f0-9]{40}$ ]]
[[ "$stage" =~ ^/var/tmp/vernatun-studio-[a-f0-9]{40}-[0-9]+-[0-9]+$ && "$(realpath -e "$stage")" = "$stage" ]]
exec 8>/run/lock/vernatun-studio-install.lock
flock -n 8
[[ "$(readlink -e "$base/current")" = "$base/releases/$release" ]]
systemctl is-active --quiet content-factory.service vernatun-content-worker.service
[[ "$(realpath -e "$anchor")" = "$anchor" && "$(sha256sum "$anchor" | cut -d' ' -f1)" = "$anchor_digest" ]]
matches=("$backups"/????????T??????Z-"$release")
# An earlier failed attempt may also have a partial backup. Preserve both if ambiguous.
[[ ${#matches[@]} = 1 ]]
dir=${matches[0]}
[[ "$dir" != "$backups/$anchor_name" && "$(realpath -e "$dir")" = "$dir" && "$(stat -c %U "$dir")" = root ]]
[[ "$(cat "$dir/old-current")" = "$base/releases/$previous" ]]
src=$dir/runtime-live-copy.tar.gz
if [[ ! -e "$src" ]]; then bash "$dir/restore-runtime.sh" --verify; exit; fi
[[ "$(realpath -e "$src")" = "$src" && -f "$src" && "$(stat -c '%u:%h' "$src")" = 0:1 ]]
bin=$base/backup-tools/xdelta3
[[ -x "$bin" && "$(df -PB1 "$base" | awk 'NR==2{print $4}')" -gt 1342177280 ]]
tmp=$(mktemp -d "$dir/.delta.XXXXXXXX"); trap 'rm -rf -- "$tmp"' EXIT
if [[ ! -f "$dir/runtime-recovery.info" ]]; then
  original=$(gzip -dc "$src" | sha256sum | cut -d' ' -f1)
  (ulimit -f 196608; gzip -dc "$src" | "$bin" -1 -e -A -D -S none -B 67108864 -W 4194304 -c -s <(gzip -dc "$anchor")) > "$tmp/delta"
  [[ -s "$tmp/delta" && "$(stat -c %s "$tmp/delta")" -le 201326592 ]]
  printf '%s\n' "$anchor_name" "$anchor_digest" "$original" tar > "$tmp/info"
  install -m 0700 "$stage/restore-runtime.sh" "$dir/restore-runtime.sh"
  mv -T "$tmp/delta" "$dir/runtime-live-copy.vcdiff"
  mv -T "$tmp/info" "$dir/runtime-recovery.info"
fi
mapfile -t record < "$dir/runtime-recovery.info"
[[ ${#record[@]} = 4 && "${record[0]}" = "$anchor_name" && "${record[1]}" = "$anchor_digest" && "${record[3]}" = tar ]]
cmp -- "$stage/restore-runtime.sh" "$dir/restore-runtime.sh"
bash "$dir/restore-runtime.sh" --verify
[[ "$(gzip -dc "$src" | sha256sum | cut -d' ' -f1)" = "${record[2]}" ]]
sync -f "$dir"
echo "STUDIO_BACKUP_VERIFIED original=$(stat -c %s "$src") delta=$(stat -c %s "$dir/runtime-live-copy.vcdiff")"
rm -- "$src"
sync -f "$dir"
df -PB1 "$base"
