#!/usr/bin/env bash
# Transfer compiled code, approved model weights and local tools only.
set -Eeuo pipefail
umask 077
[[ "$STUDIO_SOURCE" =~ ^[0-9a-f]{40}$ && "$STUDIO_PREVIOUS" =~ ^[0-9a-f]{40}$ && "$GITHUB_RUN_ID" =~ ^[0-9]+$ && "$GITHUB_RUN_ATTEMPT" =~ ^[0-9]+$ ]]
[[ "$STUDIO_SSH_USER" =~ ^[A-Za-z0-9_-]+$ ]]
port="${STUDIO_SSH_PORT:-22}"; [[ "$port" =~ ^[0-9]+$ ]]
temp="$(mktemp -d)"; trap 'rm -rf "$temp"' EXIT
printf '%s\n' "$STUDIO_SSH_KEY" > "$temp/key"
if [[ -n "$STUDIO_HOST_KEYS" ]]; then printf '%s\n' "$STUDIO_HOST_KEYS" > "$temp/hosts"; else cp previous-trust/known_hosts "$temp/hosts"; fi
host="$STUDIO_SSH_USER@content.vernatunspeakclub.com"
opts=(-i "$temp/key" -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$temp/hosts" -o ConnectTimeout=15
  -o ServerAliveInterval=10 -o ServerAliveCountMax=2 -o ControlMaster=auto -o ControlPersist=30 -o "ControlPath=$temp/ssh.sock")
remote="/var/tmp/vernatun-studio-$STUDIO_SOURCE-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
font_source=bundle
if [[ -f payload/fonts.cms ]]; then
  font_source=sealed
elif ssh "${opts[@]}" -p "$port" "$host" 'test -r /opt/vernatun-media/fonts/AA-Logotyper-Regular.otf && test -r /opt/vernatun-media/fonts/MV-WEEKEND.otf'; then
  font_source=installed
else
  python3 scripts/studio/prepare-fonts.py "$temp/fonts"
  tar -C "$temp/fonts" -czf payload/brand-fonts.tar.gz .
fi
source scripts/studio/storage-guard.sh
studio_lock "${opts[@]}" -p "$port" "$host"
mode="${STUDIO_DEPLOY_SCOPE:-full}"
[[ "$mode" = full || "$mode" = worker ]]
cd payload
if [[ "$font_source" = bundle ]]; then sha256sum brand-fonts.tar.gz >> checksums; fi
sha256sum --check checksums
# Retained artifacts predate streaming. Their web installer still takes the
# original full snapshot and receives the original capacity calculation.
stream_capable=0
verified_archive_capable=0
if [[ "$mode" = full && -f stream-runtime.sh && -f restore-runtime.sh ]]; then
  if sha256sum stream-runtime.sh restore-runtime.sh | while IFS= read -r entry; do grep -Fxq -- "$entry" checksums || exit 1; done; then
    stream_capable=1
    if grep -Fq 'stream_find_previous_archive' stream-runtime.sh && grep -Fq 'stream_find_previous_archive' web-release.sh; then verified_archive_capable=1; fi
  fi
fi
asr_input=asr.tar.gz
if [[ -f asr-installed.sha256 ]]; then
  [[ ! -e asr.tar.gz ]]
  asr_input=asr-installed.sha256
  asr=0
else
  asr="$(gzip -l "$asr_input" | awk 'NR==2{print $2}')"
fi
if [[ "$mode" = worker ]]; then
  # Application binaries, the web service and its data are excluded in this mode.
  cp ../scripts/studio/apply-release.sh deploy-worker.sh
  sha256sum "$asr_input" worker.tar.gz deploy-worker.sh > checksums
  size="$(du -bc "$asr_input" worker.tar.gz deploy-worker.sh checksums | tail -1 | cut -f1)"
else
  size="$(du -sb . | cut -f1)"
fi
app="$(gzip -l app.tar.gz | awk 'NR==2{print $2}')"
[[ "$size" =~ ^[0-9]+$ && "$app" =~ ^[0-9]+$ && "$asr" =~ ^[0-9]+$ ]]
worker="$(gzip -l worker.tar.gz | awk 'NR==2{print $2}')"
[[ "$worker" =~ ^[1-9][0-9]*$ ]]
cat ../scripts/studio/{storage-guard,stream-runtime}.sh - <<'PREFLIGHT' | ssh "${opts[@]}" -p "$port" "$host" "bash -se -- '$STUDIO_PREVIOUS' '$size' '$app' '$asr' '$remote' '$mode' '$worker' '$stream_capable' '$verified_archive_capable'"
set -euo pipefail
[[ "$(readlink -f /opt/content-factory/current)" = "/opt/content-factory/releases/$1" ]]
systemctl is-active --quiet content-factory.service
if [[ "$4" = 0 ]]; then
  kit=/opt/vernatun-media/asr
  [[ -x "$kit/whisper-cli" && -s "$kit/SHA256SUMS" ]]
  (cd "$kit" && sha256sum --check SHA256SUMS >/dev/null)
fi
old="$(du -sb /opt/content-factory/releases/"$1" | cut -f1)"
data="$(du -sb /var/lib/content-factory | cut -f1)"
db=0
for file in /var/lib/vernatun-content/web/studio.sqlite3{,-wal}; do
  if [[ -f "$file" ]]; then db=$((db + $(stat -c %s "$file"))); fi
done
# Account for the worker, SQLite snapshot, model and filesystem overhead.
need=$(( 2 * (old + data) + $2 + $3 + $4 + $7 + 2 * db + 268435456 + 33554432 ))
if [[ "$6" = worker ]]; then
  need=$(( $2 + $4 + $7 + 67108864 + 805306368 ))
fi
df -PB1 -T -x tmpfs -x devtmpfs -x overlay -x squashfs | awk 'NR>1 && $2 ~ /^(ext[234]|xfs|btrfs|zfs|f2fs)$/ {print "STUDIO_LOCAL_FS", $7, $2, $5}'
printf 'STUDIO_WEB_PREVIOUS_BYTES=%s STUDIO_WEB_RUNTIME_BYTES=%s\n' "$old" "$data"
avail="$(df -PB1 /opt/content-factory | awk 'NR==2{print $4}')"
stageavail="$(df -PB1 /var/tmp | awk 'NR==2{print $4}')"
snapshot_mode=full
if [[ "$6" = full && "$4" = 0 && "$8" = 1 ]]; then
  stream_check_anchor || { echo STUDIO_STREAM_ANCHOR_UNAVAILABLE; exit 3; }
  web_budget=$(stream_web_budget "$old" "$3")
  need=$((web_budget + $2 + $7 + 2 * db + 33554432))
  snapshot_mode=stream
  if (( avail < need + 8589934592 )) && [[ "$9" = 1 ]] && stream_find_previous_archive "/opt/content-factory/releases/$1" /opt/content-factory/backups > /dev/null; then
    web_budget=$(stream_web_budget "$old" "$3" verified)
    need=$((web_budget + $2 + $7 + 2 * db + 33554432))
    snapshot_mode=verified
  fi
fi
printf 'Studio snapshot mode: %s\n' "$snapshot_mode"
printf 'Studio capacity: available=%s required=%s staging=%s\n' "$avail" "$need" "$2"
if (( avail < need || stageavail < $2 + 268435456 )); then echo INSUFFICIENT_CAPACITY_FOR_BACKUP_AND_STAGING; exit 3; fi
studio_capacity "$((need + 268435456))"
if [[ "$6" = full ]]; then
  # Never clear unique backups to make a new one fit.
  saved=$(du -sxB1 /opt/content-factory/backups | cut -f1)
  (( saved + need < 12884901888 )) || { echo STUDIO_BACKUP_REVIEW_REQUIRED; exit 3; }
fi
umask 077
mkdir "$5"
printf '%s\n' "${5##*/}" > "$5/.studio-upload-v1"
if [[ "$snapshot_mode" = verified ]]; then printf '%s\n' "$1" > "$5/verified-archive-mode"; fi
if [[ "$snapshot_mode" != full ]]; then printf '%s\n' "$1" > "$5/runtime-snapshot-mode"; fi
PREFLIGHT
# Clean only the freshly created directory owned by this run, including after transfer failure.
cleanup() {
  timeout -k 5 25 ssh "${opts[@]}" -p "$port" "$host" "rm -f -- '$remote'/{app.tar.gz,worker.tar.gz,asr.tar.gz,asr-installed.sha256,brand-fonts.tar.gz,fonts.cms,checksums,web-release.sh,apply-release.sh,deploy-worker.sh,dataset.json,restore-runtime.sh,stream-runtime.sh,runtime-snapshot-mode,verified-archive-mode,.studio-upload-v1}; rmdir -- '$remote' && df -PB1 /opt/content-factory" || echo "::warning::Studio staging cleanup requires review"
  rm -rf "$temp"
}
trap cleanup EXIT
retention() {
  studio_locked
  ssh "${opts[@]}" -p "$port" "$host" "nice -n 10 ionice -c 3 python3 -I -B - '$1' '$STUDIO_SOURCE'" < ../scripts/studio/retention.py
}
retention before
files=(app.tar.gz worker.tar.gz "$asr_input" checksums web-release.sh apply-release.sh dataset.json)
if [[ "$stream_capable" = 1 ]]; then
  files+=(stream-runtime.sh restore-runtime.sh)
elif [[ "$mode" = full && "$asr_input" = asr-installed.sha256 ]]; then
  files+=(../scripts/studio/restore-runtime.sh)
fi
installer=apply-release.sh
if [[ "$mode" = worker ]]; then files=("$asr_input" worker.tar.gz checksums deploy-worker.sh); installer=deploy-worker.sh; fi
case "$font_source" in
  sealed) files+=(fonts.cms) ;;
  bundle) files+=(brand-fonts.tar.gz) ;;
esac

# Leave the rest of the activation job for backup, installation and verification.
upload_deadline=$((SECONDS + 720))
upload_file() {
  local source=$1 name=${1##*/} block=$((1024 * 1024)) size whole checksum offset index attempt write remaining
  # Names enter a remote shell command. Only simple basenames from our package are valid.
  [[ "$name" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]*$ ]]
  size=$(stat -c %s -- "$source")
  whole=$(sha256sum -- "$source" | cut -d' ' -f1)
  for ((index=0; index==0 || index*block<size; index++)); do
    offset=$((index * block))
    dd if="$source" of="$temp/chunk" bs="$block" skip="$index" count=1 status=none
    checksum=$(sha256sum "$temp/chunk" | cut -d' ' -f1)
    # Replaying a partial or unacknowledged write always targets the same range.
    # The remote lock serializes attempts even if a dropped SSH channel is still closing.
    write="set -euo pipefail; umask 077; cd '$remote'; exec 9>>'$name'; flock -w 5 9
      dd of='$name' bs=$block seek=$index conv=notrunc iflag=fullblock status=none
      dd if='$name' bs=$block skip=$index count=1 status=none | sha256sum --check --status <(printf '%s  -\n' '$checksum')"
    if ((offset + block >= size)); then
      write+="; printf '%s  %s\n' '$whole' '$name' | sha256sum --check --status"
    fi
    for attempt in 1 2 3 4 5; do
      remaining=$((upload_deadline - SECONDS))
      if ((remaining <= 0)); then echo "Studio upload deadline exceeded" >&2; return 1; fi
      if ((remaining > 60)); then remaining=60; fi
      if timeout -k 5 "$remaining" ssh "${opts[@]}" -p "$port" "$host" "$write" < "$temp/chunk"; then
        printf 'Studio upload verified: %s %s/%s bytes\n' "$name" "$((size < offset+block ? size : offset+block))" "$size"
        break
      fi
      printf 'Studio upload failed: %s offset=%s attempt=%s/5\n' "$name" "$offset" "$attempt" >&2
      if ((attempt == 5)); then return 1; fi
    done
  done
}
for file in "${files[@]}"; do studio_locked; upload_file "$file"; done
if [[ "$font_source" != bundle ]]; then
  ssh "${opts[@]}" -p "$port" "$host" "bash -se -- '$remote'" <<'OPEN_FONTS'
set -euo pipefail
umask 077
cd "$1"
installed=/opt/vernatun-media/fonts
fonts=(AA-Logotyper-Regular.otf MV-WEEKEND.otf)
# The recipient key is removed after enrollment. On later releases authenticate
# the already installed font bytes against the same two pinned hashes below.
if [[ -f "$installed/${fonts[0]}" && ! -L "$installed/${fonts[0]}" && -f "$installed/${fonts[1]}" && ! -L "$installed/${fonts[1]}" ]]; then
  tar -C "$installed" -czf brand-fonts.tar.gz "${fonts[@]}"
else
  openssl cms -decrypt -binary -inform DER -in fonts.cms -recip /etc/vernatun-content-provision/fonts.crt -inkey /etc/vernatun-content-provision/fonts.key -out brand-fonts.tar.gz
fi
python3 - <<'VERIFY_FONTS'
import hashlib, tarfile
expected={"AA-Logotyper-Regular.otf":"d014da723a114374672763a25eb4a844031911839278af4146e70c6e53ca2aea","MV-WEEKEND.otf":"3eff48d31c0b0d52d9131a638f5fa35594d72c6132615bf9ce2f76ffa350a92f"}
with tarfile.open("brand-fonts.tar.gz") as tar:
    found=set()
    for member in tar:
        assert member.isfile() and member.name in expected and member.name not in found and member.size<=100000
        assert hashlib.sha256(tar.extractfile(member).read()).hexdigest()==expected[member.name]
        found.add(member.name)
    assert found==set(expected)
VERIFY_FONTS
sha256sum brand-fonts.tar.gz >> checksums
echo STUDIO_TWO_APPROVED_FONTS_VERIFIED
OPEN_FONTS
fi
studio_locked
ssh "${opts[@]}" -p "$port" "$host" "bash '$remote/$installer' '$STUDIO_SOURCE' '$STUDIO_PREVIOUS' '$remote' '$mode'"

if [[ "$font_source" = sealed ]]; then
  ssh "${opts[@]}" -p "$port" "$host" 'rm -f -- /etc/vernatun-content-provision/fonts.key /etc/vernatun-content-provision/fonts.crt'
fi

if [[ "$mode" = full && "$asr_input" = asr-installed.sha256 ]]; then
  # Compaction is verified independently of the already healthy web release.
  # The original full backup stays in place on a failed reconstruction.
  if ! ssh "${opts[@]}" -p "$port" "$host" "nice -n 10 ionice -c 3 bash -se -- '$STUDIO_SOURCE' '$STUDIO_PREVIOUS' '$remote'" < ../scripts/studio/compact-release-snapshot.sh; then
    echo "::warning::Studio backup compaction was not verified. Inspect the retained snapshot before the next release."
  fi
fi

retention "$mode"
