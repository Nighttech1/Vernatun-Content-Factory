#!/usr/bin/env bash
# The web runtime has a persistent public/ mount. Provision this single immutable brand asset.
set -Eeuo pipefail
umask 077
revision=$1; expected=$2
[[ "$(id -u)" = 0 && "$revision" =~ ^[0-9a-f]{40}$ && "$expected" =~ ^[0-9a-f]{64}$ ]]
exec 8>/run/lock/vernatun-studio-install.lock
flock -w 60 8
web=/opt/content-factory/releases/$revision
worker=/opt/vernatun-media/worker/releases/$revision
[[ "$(readlink -e /opt/content-factory/current)" = "$web" && "$(readlink -e /opt/vernatun-media/worker/current)" = "$worker" ]]
public=/var/lib/content-factory/public
name=vernatun-emblem-nav.webp
source="$worker/веб/public/brand/$name"
parent="$public/brand"
target="$parent/$name"
[[ "$(readlink -e "$web/public")" = "$public" && "$(realpath -e "$parent")" = "$parent" ]]
[[ "$(realpath -e "$source")" = "$source" && -f "$source" && "$(stat -c %u "$source")" = 0 ]]
check() { printf '%s  %s\n' "$expected" "$1" | sha256sum --check --status; }
check "$source"
temporary=$(mktemp "$parent/.navigation-emblem.XXXXXXXX")
trap 'rm -f -- "$temporary"' EXIT
if [[ -e "$target" || -L "$target" ]]; then
  [[ -f "$target" && ! -L "$target" ]]
  check "$target"
else
  install -m 0644 -- "$source" "$temporary"
  check "$temporary"
  ln -T -- "$temporary" "$target"
fi
rm -- "$temporary"
temporary=$(mktemp)
verify_local() {
  curl --fail --silent --max-time 5 "http://127.0.0.1:3087/brand/$name" -o "$temporary" && check "$temporary"
}
if ! verify_local; then
  # Standalone Next caches the list of local public file names until the next start.
  systemctl restart content-factory.service
  for attempt in {1..20}; do if verify_local; then break; fi; sleep 1; done
  verify_local
fi
systemctl is-active --quiet content-factory.service vernatun-content-worker.service
echo STUDIO_NAVIGATION_EMBLEM_VERIFIED
