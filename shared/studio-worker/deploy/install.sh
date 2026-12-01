#!/bin/sh
# Prepare the service; deployment/activation is a separate explicit release action.
set -eu
test "$(id -u)" = 0 || { echo "Run as root"; exit 1; }
web_user=${1:?Usage: install.sh WEB_UNIX_USER}
id "$web_user" >/dev/null
repo=/opt/vernatun-media/worker/current
test -f "$repo/shared/studio-worker/worker.py"
test -f "$repo/shared/studio-production/worker-contract.mjs"
test -f "$repo/shared/studio-media/media.py"
getent group vernatun-studio >/dev/null || groupadd --system vernatun-studio
id vernatun-worker >/dev/null 2>&1 || useradd --system --no-create-home --home-dir /var/lib/vernatun-worker-private --shell /usr/sbin/nologin --gid vernatun-studio vernatun-worker
# Worker-only home. The site's supplementary group grants zero access to login state.
install -d -m 0700 -o vernatun-worker -g vernatun-studio /var/lib/vernatun-worker-private /var/lib/vernatun-worker-private/codex /var/lib/vernatun-worker-private/attempts
root=/var/lib/vernatun-content
install -d -m 2750 -o root -g vernatun-studio "$root"
install -d -m 0700 -o "$web_user" -g vernatun-studio "$root/web"
install -d -m 2750 -o "$web_user" -g vernatun-studio "$root/cards"
for name in queue cancel; do install -d -m 2770 -o root -g vernatun-studio "$root/$name"; done
for name in running results failed jobs scout; do install -d -m 2750 -o vernatun-worker -g vernatun-studio "$root/$name"; done
install -o root -g root -m 0644 "$repo/shared/studio-worker/deploy/systemd/vernatun-content-worker.service" /etc/systemd/system/
systemctl daemon-reload
echo "Service installed. Initialize its private ChatGPT login and run doctor before enabling it."
