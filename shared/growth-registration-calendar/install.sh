#!/usr/bin/env bash
# Install the dedicated aggregate exporter. The live bot and its database schema stay in service.
set -Eeuo pipefail
umask 027
[[ "$(id -u)" = 0 ]]
source_dir="$(cd "$(dirname "$0")" && pwd)"
program=/opt/vernatun-growth-registrations
state=/var/lib/vernatun-growth-registrations
service=vernatun-growth-registrations.service
timer=vernatun-growth-registrations.timer
units=/etc/systemd/system

systemctl is-active --quiet vernatun-bot.service
bot_user="$(systemctl show vernatun-bot.service --property=User --value)"
[[ "$bot_user" =~ ^[a-zA-Z_][a-zA-Z0-9_-]*$ && "$bot_user" != root && "$bot_user" != content-factory ]]
node_bin="$(command -v node)"
[[ "$node_bin" =~ ^/[a-zA-Z0-9/._-]+$ ]]
runuser -u "$bot_user" -- test -r /opt/vernatun-bot/.env
runuser -u "$bot_user" -- test -r /opt/vernatun-bot/bot/node_modules/@prisma/client/package.json
getent group content-factory >/dev/null
[[ ! -L "$program" && ! -L "$state" ]]
install -d -m 755 "$program"
install -d -o "$bot_user" -g content-factory -m 2750 "$state"
chmod 2750 "$state"

saved="$(mktemp -d)"
was_active=0
was_enabled=0
if systemctl is-active --quiet "$timer"; then was_active=1; fi
if systemctl is-enabled --quiet "$timer"; then was_enabled=1; fi
for file in "$program/export.cjs" "$program/registrations.sql" "$units/$service" "$units/$timer"; do
  [[ ! -L "$file" ]]
  if [[ -f "$file" ]]; then cp -p "$file" "$saved/"; fi
done
rollback() {
  local code=$?
  trap - ERR
  set +e
  systemctl stop "$timer" "$service"
  if (( !was_enabled )); then systemctl disable "$timer"; fi
  for file in "$program/export.cjs" "$program/registrations.sql" "$units/$service" "$units/$timer"; do
    if [[ -f "$saved/${file##*/}" ]]; then cp -p "$saved/${file##*/}" "$file"; else rm -f "$file"; fi
  done
  systemctl daemon-reload
  if (( was_active )); then systemctl start "$timer"; fi
  exit "$code"
}
trap 'rm -rf "$saved"' EXIT
trap rollback ERR

if (( was_active )); then systemctl stop "$timer"; fi
systemctl stop "$service" 2>/dev/null || true
install -m 0644 "$source_dir/export.cjs" "$source_dir/registrations.sql" "$program/"
cat > "$units/$service" <<UNIT
[Unit]
Description=Aggregate Vernatun meeting registrations
After=network-online.target postgresql.service

[Service]
Type=oneshot
User=$bot_user
UMask=0027
ExecStart=$node_bin $program/export.cjs
TimeoutStartSec=25
NoNewPrivileges=true
PrivateTmp=true
PrivateDevices=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=$state
LimitCORE=0
UNIT
cat > "$units/$timer" <<'UNIT'
[Unit]
Description=Refresh the Vernatun registrations calendar

[Timer]
OnCalendar=*-*-* 09:00:00 Europe/Moscow
Persistent=true
AccuracySec=5s

[Install]
WantedBy=timers.target
UNIT
chmod 644 "$units/$service" "$units/$timer"
systemctl daemon-reload
# An existing snapshot stays in place across releases. Only initialize an empty installation.
if [[ ! -s "$state/calendar.json" ]]; then systemctl start "$service"; fi
runuser -u content-factory -- python3 -I - "$state/calendar.json" <<'PY'
import datetime as dt
import json
import sys

with open(sys.argv[1], encoding="utf-8") as stream:
    snapshot = json.load(stream)
age = dt.datetime.now(dt.timezone.utc) - dt.datetime.fromisoformat(snapshot["generatedAt"].replace("Z", "+00:00"))
assert snapshot["version"] == 1 and isinstance(snapshot["rows"], list)
assert age >= dt.timedelta(minutes=-1)
assert all(set(row) == {"date", "direction", "title", "registrations", "meetings"} for row in snapshot["rows"])
PY
systemctl enable --now "$timer"
systemctl is-active --quiet "$timer"
systemctl show "$timer" --property=TimersCalendar,NextElapseUSecRealtime
echo VERNATUN_REGISTRATION_CALENDAR_GATEWAY_OK
trap - ERR
