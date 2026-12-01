#!/usr/bin/env bash
# Keep the current standalone full backup. Replace only individually verified redundant bytes.
set -Eeuo pipefail
umask 077
export LC_ALL=C
stage=${1:?}
[[ "$(id -u)" = 0 && "$stage" =~ ^/var/tmp/cf-recovery\.[A-Za-z0-9]+$ ]]
base=/opt/content-factory
backups=$base/backups
reference=20261123T133807Z-393c71cc0c35988e5e79b6ac3cf28fed5aa69bc0
refsum=8efd6756647289840edc7bbc3124f2d56e2f6148750a3d8a5c9bba280919baca
ref="$backups/$reference/runtime-live-copy.tar.gz"
exec 8>/run/lock/vernatun-studio-install.lock
flock -n 8
[[ "$(realpath -e "$ref")" = "$ref" && "$(stat -c '%U' "$backups")" = root && -s "$ref" ]]
systemctl is-active --quiet content-factory.service vernatun-content-worker.service
[[ "$(sha256sum "$ref" | cut -d' ' -f1)" = "$refsum" ]]
# Read the entire newest runtime tar and preceding release archive before touching older copies.
tar -tzf "$ref" > /dev/null
tar -tzf "$backups/$reference/previous-release.tar.gz" > /dev/null
tools="$base/backup-tools"
install -d -m 0700 "$tools"
bin="$tools/xdelta3"
if [[ ! -x "$bin" ]]; then
  candidate=$(apt-cache policy xdelta3 | sed -n 's/^[[:space:]]*Candidate:[[:space:]]*//p')
  [[ "$candidate" =~ ^[a-zA-Z0-9.+:~-]+$ ]]
  mkdir "$stage/download"; chmod 0711 "$stage"; chown _apt "$stage/download"
  (cd "$stage/download" && runuser -u _apt -- apt-get -o Acquire::Retries=2 download "xdelta3=$candidate")
  debs=("$stage"/download/xdelta3_*.deb)
  [[ ${#debs[@]} = 1 && "$(dpkg-deb -f "${debs[0]}" Package)" = xdelta3 && "$(dpkg-deb -f "${debs[0]}" Version)" = "$candidate" ]]
  dpkg-deb -x "${debs[0]}" "$stage/bin"
  install -m 0700 "$stage/bin/usr/bin/xdelta3" "$bin"
fi
"$bin" -V >/dev/null 2>&1
for pair in \
  "20261109T223551Z-3ac253b6ad9ec307bc82dcde3fcc5465f01e7115 23d05045afb725a98fe2416a11147685517b2be5c7676e2420f482836a9ca43f" \
  "20261110T130007Z-a1f83cfe792a074fdae0fbac27d2051ad45a6385 46ea22226ecfc31a61e1dfd527e02f29a6e416e9b5d2f2bfb8a53ce416ce275a" \
  "20261111T123321Z-4d5d674bd4b52d72bee153f0898824d74686f11a 5e2c5ecc3866ec6c049b8ca1b6752076493aeb374902bb5b718b24887a38943d"; do
  read -r name expected <<< "$pair"
  dir="$backups/$name"; src="$dir/runtime-live-copy.tar.gz"
  [[ "$(realpath -e "$dir")" = "$dir" && "$(stat -c %U "$dir")" = root ]]
  if [[ ! -e "$src" ]]; then bash "$dir/restore-runtime.sh" --verify; continue; fi
  [[ -f "$src" && ! -L "$src" && "$(stat -c %h "$src")" = 1 ]]
  [[ "$(sha256sum "$src" | cut -d' ' -f1)" = "$expected" ]]
  if [[ ! -f "$dir/runtime-recovery.info" ]]; then
    [[ "$(df -PB1 "$dir" | awk 'NR==2{print $4}')" -gt 1073741824 ]]
    patch=$(mktemp "$stage/delta.XXXXXXXX")
    mode=gzip; digest=$expected
    if ! (ulimit -f 196608; "$bin" -1 -e -A -D -S none -B 67108864 -W 4194304 -c -s "$ref" "$src") > "$patch" 2>/dev/null; then
      mode=tar
      digest=$(gzip -dc "$src" | sha256sum | cut -d' ' -f1)
      (ulimit -f 196608; gzip -dc "$src" | "$bin" -1 -e -A -D -S none -B 67108864 -W 4194304 -c -s <(gzip -dc "$ref")) > "$patch"
    fi
    [[ -s "$patch" && "$(stat -c %s "$patch")" -le 201326592 ]]
    printf '%s\n' "$reference" "$refsum" "$digest" "$mode" > "$stage/record"
    install -m 0700 "$stage/restore-runtime.sh" "$dir/restore-runtime.sh"
    mv -T "$patch" "$dir/runtime-live-copy.vcdiff"
    install -m 0600 "$stage/record" "$dir/runtime-recovery.info.new"
    mv -T "$dir/runtime-recovery.info.new" "$dir/runtime-recovery.info"
  fi
  bash "$dir/restore-runtime.sh" --verify
  sync -f "$dir"
  [[ "$(sha256sum "$src" | cut -d' ' -f1)" = "$expected" ]]
  echo "CF_VERIFIED_REPLACEMENT $name original=$(stat -c %s "$src") delta=$(stat -c %s "$dir/runtime-live-copy.vcdiff") mode=$(tail -1 "$dir/runtime-recovery.info")"
  rm -- "$src"
done
# These two first-install placeholders were empty in the audit. rmdir refuses a nonempty folder.
for name in studio-200be90725159fa8b0ef41e02bf557409056860a-20261130T220548 studio-200be90725159fa8b0ef41e02bf557409056860a-20261130T220747; do
  [[ ! -d "$backups/$name" ]] || rmdir -- "$backups/$name"
done
df -PB1 "$base"
