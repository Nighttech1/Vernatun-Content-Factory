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
opts=(-i "$temp/key" -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$temp/hosts" -o ConnectTimeout=15)
remote="/var/tmp/vernatun-studio-$STUDIO_SOURCE-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
python3 scripts/studio/prepare-fonts.py "$temp/fonts"
tar -C "$temp/fonts" -czf payload/brand-fonts.tar.gz .
cd payload
sha256sum brand-fonts.tar.gz >> checksums
sha256sum --check checksums
size="$(du -sb . | cut -f1)"
app="$(gzip -l app.tar.gz | awk 'NR==2{print $2}')"
asr="$(gzip -l asr.tar.gz | awk 'NR==2{print $2}')"
[[ "$size" =~ ^[0-9]+$ && "$app" =~ ^[0-9]+$ && "$asr" =~ ^[0-9]+$ ]]
ssh "${opts[@]}" -p "$port" "$host" "bash -se -- '$STUDIO_PREVIOUS' '$size' '$app' '$asr' '$remote'" <<'PREFLIGHT'
set -eu
[[ "$(readlink -f /opt/content-factory/current)" = "/opt/content-factory/releases/$1" ]]
systemctl is-active --quiet content-factory.service
old="$(du -sb /opt/content-factory/releases/"$1" | cut -f1)"
data="$(du -sb /var/lib/content-factory | cut -f1)"
# Reserve space for the original application's verified backup gate and the model.
need=$(( 2 * (old + data) + $2 + $3 + $4 + 268435456 + 33554432 ))
avail="$(df -PB1 /opt/content-factory | awk 'NR==2{print $4}')"
stageavail="$(df -PB1 /var/tmp | awk 'NR==2{print $4}')"
printf 'Studio capacity: available=%s required=%s staging=%s\n' "$avail" "$need" "$2"
if (( avail < need || stageavail < $2 + 268435456 )); then echo INSUFFICIENT_CAPACITY_FOR_BACKUP_AND_STAGING; exit 3; fi
umask 077
mkdir "$5"
PREFLIGHT
# Clean only the freshly created directory owned by this run, including after SCP failure.
cleanup() {
  ssh "${opts[@]}" -p "$port" "$host" "rm -f -- '$remote'/{app.tar.gz,worker.tar.gz,asr.tar.gz,brand-fonts.tar.gz,checksums,web-release.sh,apply-release.sh,dataset.json}; rmdir -- '$remote'" || true
  rm -rf "$temp"
}
trap cleanup EXIT
scp "${opts[@]}" -P "$port" app.tar.gz worker.tar.gz asr.tar.gz brand-fonts.tar.gz checksums web-release.sh apply-release.sh dataset.json "$host:$remote/"
ssh "${opts[@]}" -p "$port" "$host" "bash '$remote/apply-release.sh' '$STUDIO_SOURCE' '$STUDIO_PREVIOUS' '$remote'"
