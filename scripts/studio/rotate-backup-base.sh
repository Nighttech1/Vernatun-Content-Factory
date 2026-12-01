#!/usr/bin/env bash
# Rebase four known November snapshots onto the independently verified December full.
# Old restore paths keep working through an interruption, including a partial switch.
set -Eeuo pipefail
umask 077
export LC_ALL=C
stage=${1:?}; newest=${2:?}; newest_sha=${3:?}
base=/opt/content-factory
backups=$base/backups
bin=$base/backup-tools/xdelta3
old=20261123T133807Z-393c71cc0c35988e5e79b6ac3cf28fed5aa69bc0
old_sha=8efd6756647289840edc7bbc3124f2d56e2f6148750a3d8a5c9bba280919baca
release=18ccac527cce59ec9c4cc2c3546135f75de126af
snapshots=(20261109T223551Z-3ac253b6ad9ec307bc82dcde3fcc5465f01e7115
  20261110T130007Z-a1f83cfe792a074fdae0fbac27d2051ad45a6385
  20261111T123321Z-4d5d674bd4b52d72bee153f0898824d74686f11a "$old")
stem=runtime-live-copy
ref=$backups/$newest/$stem.tar.gz
anchor=$backups/$old/$stem.tar.gz
hash() { sha256sum | cut -d' ' -f1; }
[[ $(id -u) = 0 && "$stage" =~ ^/var/tmp/cf-recovery\.[a-zA-Z0-9]+$ ]]
[[ "$newest" =~ ^202612[0-9]{2}T[0-9]{6}Z-${release}$ && "$newest_sha" =~ ^[a-f0-9]{64}$ ]]
exec 8>/run/lock/vernatun-studio-install.lock
flock -n 8
[[ "$(realpath -e "$stage")" = "$stage" && "$(stat -c %u "$stage")" = 0 ]]
[[ "$(realpath -e "$ref")" = "$ref" && "$(stat -c '%u:%h' "$ref")" = 0:1 ]]
[[ "$(readlink -e "$base/current")" = "$base/releases/$release" ]]
systemctl is-active --quiet content-factory.service vernatun-content-worker.service
[[ "$(hash < "$ref")" = "$newest_sha" && "$(hash < "$stage/restore-runtime.sh")" = 82318e1ac2d574d6b42a5686ac6ecd296b5fcef7d6256efd6cdbde145f78e0ca ]]
tar -tzf "$ref" > /dev/null
if [[ -e "$anchor" ]]; then
  [[ "$(realpath -e "$anchor")" = "$anchor" && "$(stat -c '%u:%h' "$anchor")" = 0:1 && "$(hash < "$anchor")" = "$old_sha" ]]
fi
cat > "$stage/route" <<'ROUTE'
#!/usr/bin/env bash
set -eu
dir=$(cd -- "$(dirname -- "$0")" && pwd -P)
exec bash "$dir/.runtime-v2/payload/restore-runtime.sh" "$@"
ROUTE

# Read original bytes using the pre-rotation manifest, irrespective of whether its launcher has switched.
original() {
  if [[ "$name" = "$old" ]]; then cat -- "$anchor"; return; fi
  if [[ "$old_mode" = gzip ]]; then "$bin" -d -D -R -B 67108864 -c -s "$anchor" "$dir/$stem.vcdiff"
  else "$bin" -d -D -R -B 67108864 -c -s <(gzip -dc "$anchor") "$dir/$stem.vcdiff"; fi
}
original_tar() { if [[ "$old_mode" = tar ]]; then original; else original | gzip -dc; fi; }
encode() { (ulimit -f 196608; "$bin" -1 -e -A -D -S none -B 67108864 -W 4194304 -c -s "$1"); }
for name in "${snapshots[@]}"; do
  dir=$backups/$name
  [[ "$(realpath -e "$dir")" = "$dir" && "$(stat -c %u "$dir")" = 0 ]]
  v2=$dir/.runtime-v2
  [[ ! -L "$v2" ]]
  candidate=$v2
  if [[ ! -d "$v2" ]]; then
    [[ -e "$anchor" ]]
    old_mode=gzip; digest=$old_sha
    if [[ "$name" != "$old" ]]; then
      mapfile -t meta < "$dir/runtime-recovery.info"
      [[ ${#meta[@]} = 4 && "${meta[0]}" = "$old" && "${meta[1]}" = "$old_sha" && "${meta[2]}" =~ ^[a-f0-9]{64}$ ]]
      digest=${meta[2]}; old_mode=${meta[3]}
      [[ "$old_mode" = gzip || "$old_mode" = tar ]]
      [[ "$(original | hash)" = "$digest" ]]
    fi
    [[ "$(df -PB1 "$dir" | awk 'NR==2{print $4}')" -gt 1342177280 ]]
    draft=$dir/.runtime-v2.pending
    [[ ! -L "$draft" ]]
    mkdir -p -m 0700 "$draft/payload"
    if [[ ! -L "$draft/$newest" ]]; then ln -s "../../$newest" "$draft/$newest"; fi
    [[ "$(realpath -e "$draft/$newest")" = "$backups/$newest" ]]
    payload=$draft/payload
    patch=$payload/$stem.vcdiff
    mode=gzip
    if [[ "$old_mode" = tar ]] || ! (original | encode "$ref") > "$patch" 2>/dev/null; then
      mode=tar
      if [[ "$old_mode" = gzip ]]; then digest=$(original_tar | hash); fi
      original_tar | encode <(gzip -dc "$ref") > "$patch"
    fi
    [[ -s "$patch" && "$(stat -c %s "$patch")" -le 201326592 ]]
    printf '%s\n' "$newest" "$newest_sha" "$digest" "$mode" > "$payload/runtime-recovery.info"
    install -m 0700 "$stage/restore-runtime.sh" "$payload/restore-runtime.sh"
    candidate=$draft
  fi
  [[ "$(realpath -e "$candidate/$newest")" = "$backups/$newest" ]]
  mapfile -t record < "$candidate/payload/runtime-recovery.info"
  [[ ${#record[@]} = 4 && "${record[0]}" = "$newest" && "${record[1]}" = "$newest_sha" ]]
  cmp -s "$candidate/payload/restore-runtime.sh" "$stage/restore-runtime.sh"
  bash "$candidate/payload/restore-runtime.sh" --verify
  if [[ "$candidate" != "$v2" ]]; then sync -f "$dir"; mv -T "$candidate" "$v2"; fi
  echo "CF_REBASED_VERIFIED $name delta=$(stat -c %s "$v2/payload/$stem.vcdiff") mode=${record[3]}"
done

# All four reconstructions passed from the new full. Publish every launcher before retiring any input.
for name in "${snapshots[@]}"; do
  dir=$backups/$name
  install -m 0700 "$stage/route" "$dir/.restore-runtime.switch"
  mv -Tf "$dir/.restore-runtime.switch" "$dir/restore-runtime.sh"
  cmp -s "$stage/route" "$dir/restore-runtime.sh"
done
sync -f "$backups"
if [[ -e "$anchor" ]]; then
  [[ "$(hash < "$anchor")" = "$old_sha" && "$(hash < "$ref")" = "$newest_sha" ]]
  echo "CF_RETIRED_BASE bytes=$(stat -c %s "$anchor")"
  rm -- "$anchor"
fi
for name in "${snapshots[@]}"; do
  [[ "$name" = "$old" ]] || rm -f -- "$backups/$name/$stem.vcdiff" "$backups/$name/runtime-recovery.info"
done
sync -f "$backups"
df -PB1 "$backups"
