#!/usr/bin/env bash
# Only the previously reviewed online ext4 layout. Neither format nor move a partition.
set -euo pipefail
export LC_ALL=C
umask 077
[[ "$(id -u)" == 0 ]]
exec 5</var/lib/nt-direct 6</run/nt-release-install.lock 7</var/lib/nt-release/site.lock
exec 8>>/run/lock/vernatun-studio-transfer.lock 9>>/run/lock/vernatun-studio-install.lock 10>>/run/lock/content-factory-deploy.lock
for fd in 5 6 7 8 9 10; do flock -n "$fd" || { echo STUDIO_BUSY; exit 1; }; done
device=$(findmnt -nro SOURCE -T /)
[[ "$device" == /dev/sda1 && -b "$device" && "$(findmnt -nro FSTYPE -T /)" == ext4 ]]
for path in /opt/content-factory /var/lib/vernatun-content /opt/vernatun-media/worker; do
  [[ "$(findmnt -nro TARGET -T "$path")" == / ]]
done
disk=/dev/sda
[[ "$(lsblk -dnro PKNAME -- "$device")" == sda && "$(lsblk -dnro TYPE -- "$disk")" == disk ]]
[[ "$(blockdev --getro "$device")" == 0 && "$(blockdev --getro "$disk")" == 0 ]]
[[ "$(blockdev --getss "$disk")" == 512 && "$(cat /sys/class/block/sda1/partition)" == 1 ]]
[[ "$(cat /sys/class/block/sda1/start)" == 18432 ]]
total=$(blockdev --getsize64 "$disk")
part=$(blockdev --getsize64 "$device")
fs=$(df -PB1 / | awk 'NR==2{print $2}')
echo "STUDIO_GEOMETRY $total $part $fs"
[[ "$total" == 85899345920 ]]
[[ "$(findmnt -nro OPTIONS -T /)" =~ (^|,)rw(,|$) ]]
for info in /sys/class/block/sda/sda*/partition; do
  [[ "$(cat "$info")" == 1 ]] && continue
  start=$(cat "$(dirname "$info")/start")
  size=$(cat "$(dirname "$info")/size")
  (( start > 0 && size > 0 && start + size <= 18432 ))
done
for tool in growpart sfdisk resize2fs; do command -v "$tool" >/dev/null; done
systemctl is-active --quiet content-factory
systemctl is-active --quiet vernatun-content-worker
# Pin this request to the reviewed dry run, including the exact inclusive end.
old=64415055360
target=$((167753695 * 512))
expected='CHANGE: partition=1 start=18432 old: size=125810655 end=125829086 new: size=167753695 end=167772126'
[[ "$(lsblk -dnro PTTYPE -- "$disk")" == gpt ]]
(( $(df -Pm / | awk 'NR==2{print $4}') >= 8192 ))
(( $(awk '/^MemAvailable:/{print $2}' /proc/meminfo) >= 524288 ))
if (( part == old )); then
  [[ "$fs" == 63367901184 ]]
  proposal=$(growpart -N "$disk" 1 2>&1) || { echo STUDIO_PLAN_UNAVAILABLE; exit 1; }
  [[ "$(printf '%s\n' "$proposal" | grep '^CHANGE:')" == "$expected" ]]
  backup=$(mktemp -d /root/studio-geometry.XXXXXXXX)
  sfdisk --dump "$disk" > "$backup/partition-table"
  test -s "$backup/partition-table"
  sync -f "$backup/partition-table"
  echo STUDIO_GEOMETRY_SAVED
  [[ "$(blockdev --getsize64 "$device")" == "$old" && "$(blockdev --getsize64 "$disk")" == "$total" ]]
  growpart "$disk" 1
  udevadm settle --timeout=20
else
  # Permit resuming after a successful partition update only.
  (( part == target ))
fi
[[ "$(blockdev --getsize64 "$device")" == "$target" && "$(cat /sys/class/block/sda1/start)" == 18432 ]]
[[ "$(findmnt -nro SOURCE -T /)" == "$device" && "$(findmnt -nro FSTYPE -T /)" == ext4 ]]
if [[ "$fs" == 63367901184 ]]; then
  resize2fs "$device"
fi
read -r capacity available < <(df -PB1 / | awk 'NR==2{print $2,$4}')
(( capacity >= 77*1024*1024*1024 && capacity < target && available >= 11*1024*1024*1024 ))
systemctl is-active --quiet content-factory
systemctl is-active --quiet vernatun-content-worker
echo "STUDIO_VOLUME_EXPANDED fs_bytes=$capacity free_bytes=$available"
