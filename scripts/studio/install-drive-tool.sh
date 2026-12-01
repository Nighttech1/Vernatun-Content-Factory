#!/usr/bin/env bash
# Install only the Google Drive transport CLI from this host's trusted Ubuntu package index.
set -Eeuo pipefail
umask 077
[[ "$(id -u)" = 0 ]]
work="$(mktemp -d /var/tmp/vernatun-drive-tool.XXXXXX)"
target_tmp=
cleanup() {
  if [[ -n "$target_tmp" ]]; then rm -f -- "$target_tmp"; fi
  rm -rf -- "$work"
}
trap cleanup EXIT
if ! command -v rclone >/dev/null; then
  [[ "$(df -PB1 "$work" | awk 'NR==2{print $4}')" -ge 1073741824 ]]
  candidate="$(apt-cache policy rclone | sed -n 's/^[[:space:]]*Candidate:[[:space:]]*//p')"
  [[ "$candidate" =~ ^[a-zA-Z0-9.+:~-]+$ ]]
  mkdir "$work/download"
  chmod 0711 "$work"
  chown _apt "$work/download"
  (cd "$work/download" && runuser -u _apt -- apt-get -o Acquire::Retries=2 download "rclone=$candidate")
  debs=("$work"/download/rclone_*.deb)
  [[ "${#debs[@]}" = 1 && -f "${debs[0]}" ]]
  [[ "$(dpkg-deb -f "${debs[0]}" Package)" = rclone && "$(dpkg-deb -f "${debs[0]}" Version)" = "$candidate" ]]
  dpkg-deb -x "${debs[0]}" "$work/unpack"
  binary="$work/unpack/usr/bin/rclone"
  [[ -f "$binary" && ! -L "$binary" ]]
  "$binary" version >/dev/null
  # An atomic no-clobber link preserves any independently installed copy.
  target_tmp="$(mktemp /usr/local/bin/.vernatun-rclone.XXXXXX)"
  install -o root -g root -m 0755 "$binary" "$target_tmp"
  ln -T -- "$target_tmp" /usr/local/bin/rclone
fi
rclone="$(command -v rclone)"
"$rclone" version
runuser -u vernatun-worker -- "$rclone" help backend drive >/dev/null
probe="$work/probe"
chmod 0711 "$work"
install -d -m 0700 -o vernatun-worker -g "$(id -gn vernatun-worker)" "$probe"
runuser -u vernatun-worker -- bash -se -- "$probe" "$rclone" <<'PROBE'
set -eu
cd "$1"
printf 'Vernatun Drive transport probe\n' > source
"$2" --config /dev/null copyto source copy
cmp -- source copy
PROBE
echo STUDIO_RCLONE_INSTALLED_DRIVE_BACKEND_AND_LOCAL_BYTES_OK
