#!/usr/bin/env bash
# Archived program only. Restore exact original gzip bytes with restore-program.sh TARGET.
set -Eeuo pipefail
umask 077
base=/opt/content-factory
bin="$base/backup-tools/xdelta3"
anchor_name='20261202T071539Z-64af6b6083d89513876b0a7c94579dadcb63dbab'
anchor="$base/backups/$anchor_name/previous-release.tar.gz"
anchor_sha='c5d1ebe2eee7327291f7c04cbe9b1348b15a2851e2c7668c94846b14f8c5df57'
checksum() { sha256sum -- "$1" | cut -d' ' -f1; }
[[ "$(realpath -e "$anchor")" = "$anchor" && "$(checksum "$anchor")" = "$anchor_sha" ]]
decode() {
  "$bin" -d -D -R -B 67108864 -c -s <(gzip -dc "$anchor") "$1" | gzip -nc
}
if [[ "${0##*/}" = restore-program.sh ]]; then
  dir=$(cd "$(dirname "$0")" && pwd -P)
  read -r expected < "$dir/previous-release.sha256"
  [[ "$expected" =~ ^[0-9a-f]{64}$ ]]
  if [[ "${1:-}" = --verify ]]; then
    actual=$(decode "$dir/previous-release.vcdiff" | sha256sum | cut -d' ' -f1)
    [[ "$actual" = "$expected" ]]
  else
    target=${1:?Supply destination archive path}
    [[ ! -e "$target" && ! -L "$target" ]]
    tmp=$(mktemp "$(dirname "$target")/.program-restore.XXXXXXXX")
    trap 'rm -f -- "$tmp"' EXIT
    decode "$dir/previous-release.vcdiff" > "$tmp"
    [[ "$(checksum "$tmp")" = "$expected" ]]
    ln -T "$tmp" "$target"
  fi
  exit 0
fi
[[ "$(id -u)" = 0 && "$(realpath -e "$bin")" = "$bin" ]]
exec 8>/run/lock/vernatun-studio-install.lock
flock -n 8
systemctl is-active --quiet content-factory.service vernatun-content-worker.service
current=$(readlink -e "$base/current")
rollback=$(cat "$base"/backups/????????T??????Z-"${current##*/}"/old-current)
[[ "$current" != "$rollback" && -d "$rollback" ]]
available() { df -PB1 "$base" | awk 'NR==2 {print $4}'; }
# A retried release can have two backup receipts for one verified tarball.
same_retry_archive() {
  local src=$1 links=$2 peer
  [[ "$links" = 2 ]] || return 1
  case "$name" in
    20261204T082815Z-e2c75a12b5984a5d70f2fd5ad4a87a4ef7d7a56e) peer=20261204T085138Z-478977fd8d4ed638dc9fb09f85f3ad5a9c7f91f4 ;;
    20261204T085138Z-478977fd8d4ed638dc9fb09f85f3ad5a9c7f91f4) peer=20261204T082815Z-e2c75a12b5984a5d70f2fd5ad4a87a4ef7d7a56e ;;
    *) return 1 ;;
  esac
  peer="$base/backups/$peer/previous-release.tar.gz"
  [[ "$(realpath -e "$peer")" = "$peer" && "$src" -ef "$peer" ]]
}
while read -r name expected; do
  # Preserve enough space for this release, its backup and regular worker tasks.
  if (( $(available) >= 1350000000 )); then break; fi
  dir="$base/backups/$name"
  [[ "$(realpath -e "$dir")" = "$dir" && "$(stat -c '%u:%a' "$dir")" = 0:700 ]]
  original=$(cat "$dir/old-current")
  [[ "$original" = "$base"/releases/* && "$original" != "$current" && "$original" != "$rollback" ]]
  src="$dir/previous-release.tar.gz"
  if [[ ! -f "$src" ]]; then
    # Existing compacted receipts are read-only here. Their own restore tool verifies them on demand.
    [[ -f "$dir/previous-release.vcdiff" && -x "$dir/restore-program.sh" && "$(<"$dir/previous-release.sha256")" = "$expected" ]]
    continue
  fi
  echo "STUDIO_PROGRAM_VERIFYING $name"
  [[ ! -L "$src" && "$(stat -c %u "$src")" = 0 && "$(checksum "$src")" = "$expected" ]]
  links=$(stat -c %h "$src")
  [[ "$links" = 1 ]] || same_retry_archive "$src" "$links"
  tmp=$(mktemp -d "$dir/.program.XXXXXXXX")
  trap 'rm -rf -- "$tmp"' EXIT
  if [[ ! -e "$dir/previous-release.vcdiff" ]]; then
    # Cap the compressed replacement before writing it; leave the original on any failure.
    (ulimit -f 32768; gzip -dc "$src" | "$bin" -1 -e -A -D -S none -B 67108864 -W 4194304 -c -s <(gzip -dc "$anchor")) > "$tmp/delta"
    [[ -s "$tmp/delta" && "$(stat -c %s "$tmp/delta")" -lt 33554432 ]]
    mv -T "$tmp/delta" "$dir/previous-release.vcdiff"
  fi
  printf '%s\n' "$expected" > "$tmp/hash"
  install -m 0700 "$0" "$tmp/restore-program.sh"
  mv -T "$tmp/hash" "$dir/previous-release.sha256"
  mv -T "$tmp/restore-program.sh" "$dir/restore-program.sh"
  bash "$dir/restore-program.sh" --verify
  sync -f "$dir"
  [[ "$(checksum "$src")" = "$expected" ]]
  rm -- "$src"
  rmdir -- "$tmp"
  trap - EXIT
  echo "STUDIO_PROGRAM_ARCHIVE_VERIFIED $name free=$(available)"
done <<'RECEIPTS'
20261201T074131Z-18ccac527cce59ec9c4cc2c3546135f75de126af 5e45bf632f4ef2f48feb0230ca4f5a6be102a9cd6f833b4b6208605ffb165235
20261201T094423Z-ade07ef34f58960fe23c5831f744b947056a2274 a98d274c7de2ddf5979c3f1af7639963f2e2f91673f22df5480e7f8b6782e25a
20261201T122928Z-306c21a251328879ffd0d9f300916530c50563b7 84aa389a3787112bd2d4654c5cd1a5568072609e4917464617b0e49aba390a16
20261201T123903Z-793f399a2f30c06d60bd22d4a42716d3c72a27f0 3ffd1c6ca1d131e688f2c8840003341abe99ba8e4b9091f794e39de87d6b730b
20261201T153229Z-c374e295d7b2171f15ca59510ca249b0da46acbe ca7647d22ed383f12ed82513d58ca4a3f510aebfb35f0ad9638a72d3eae65bd6
20261202T083157Z-9d6f4adc6e0b2722dd91656c6b0a45a31aa0690f cd18950c2afb6e350511d7f4843782f3d4bb6e3b003b6a3e43c801466c3332fa
20261202T095732Z-53c53f71ca01a895468178ec2e0e30db0724f066 82ab926db4d7c81a66c0dd0b83a21573ca680860bd2f28242aa4253f43114182
20261202T115103Z-4acfd3a5021ca44a12d5e54f744a323ff464f5b0 89e8462007f3846ab63746ec0a54b435aed77a92469e763578d55a875c94598a
20261202T150641Z-0264cd277a7f7048e212c63168a6ec377b04b9c1 093e328d3a520ce8a25430d8352c489fc1fc8da6b0319c8a558ff565d42dfe1a
20261202T155024Z-c240c33ecdfd19d0e1bd933eb0949c27bc0653fb 9f94b4dd82ccb26f8126a25488fa5e321eb4c107e176d1261f5188e0914e48b5
20261202T190841Z-3266abcff9f326cac364b988c8b36771fe5f4ec9 cf652d4f08db844026b3dd6b1c7c035a3b9b60163973de8cdc555ce7d3c7f16f
20261203T082145Z-aac323c5960ecdfdad2bfb2b1350a4a6d97192ba 133e33b6799c0b7aff3d32dc30ae048e85f6741e9001ddabea930454f99b6ecb
20261203T101508Z-05e561dd3e1f2d0450903670b4a753bf1b922771 553a378c851db2c9d0756f43c34faa77158c29256b78fd5c746a497bdeb700d3
20261203T133732Z-844863e75235a52dcdda9e61d269b07558e7f372 1369805c852f1505254503af73fc54fe9ac61a67e0475ebbaa41f3504894613c
20261203T201019Z-833da68f02d1e1cb3adaf70df3590f215dd94ac0 e0c37b34470ed3c153aa6daf3346e8a3cdfdd45bbbb656194b3b7be3fffec5f5
20261204T082815Z-e2c75a12b5984a5d70f2fd5ad4a87a4ef7d7a56e 59be0c57f5d76e22f651a26c9e199fdb42ad8322ada7ee4db4fd7134aaed8e70
20261204T085138Z-478977fd8d4ed638dc9fb09f85f3ad5a9c7f91f4 59be0c57f5d76e22f651a26c9e199fdb42ad8322ada7ee4db4fd7134aaed8e70
20261204T132618Z-51031e2f04f6be5c7731bd2f213a9adaaae50676 c773cb05361026b481ce139b674d7a5874620455e8e527f46953a4349271e3cd
20261205T090504Z-a06cd2f2843ae365a75d1a7a93e4f12c75c431c6 4c9eb8985fc9e59840f2a4b449c084fc0c6aafd3540e8383f171f6475fc6cdd4
20261205T101538Z-dc5a7b33e11eb04c99f9bb543f0fa23f87b5c646 e28bd028ac1981a64c5c02b7eca2bcfb27bc73bb93fde2fe8d1123a78b7633e0
20261205T132943Z-05f8beffa4a76b3b2ac49ab28f8814f446d0a9e5 dd7e24afba9c36b33435d0025685bd2d3770ec500d0814df55bc5f7b519cee9e
RECEIPTS
