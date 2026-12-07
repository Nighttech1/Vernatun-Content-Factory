#!/usr/bin/env bash
set -euo pipefail
[[ "$(id -u)" = 0 ]]
exec 8>/run/lock/vernatun-studio-install.lock
flock -n 8
mountpoint=$(findmnt -nro TARGET --target /var/lib/vernatun-content)
device=$(findmnt -nro SOURCE --target "$mountpoint")
filesystem=$(findmnt -nro FSTYPE --target "$mountpoint")
disk=$(lsblk -dnro PKNAME -- "$device")
echo "STUDIO_MOUNT $mountpoint $device $filesystem"
lsblk -b -o NAME,SIZE,TYPE,MOUNTPOINTS
df -PB1 /var/lib/vernatun-content
if [[ "$filesystem" != ext4 || ! -b "$device" ]]; then exit 0; fi
if [[ "$(blockdev --getsize64 "$device")" -lt 59000000000 ]]; then
  if [[ ! "$disk" =~ ^[a-zA-Z0-9]+$ ]] || [[ "$(blockdev --getsize64 "/dev/$disk")" -lt 59000000000 ]]; then
    echo STUDIO_KERNEL_DISK_NOT_EXPANDED
    exit 0
  fi
  number=$(lsblk -dnro PARTN -- "$device")
  [[ "$number" =~ ^[1-9][0-9]*$ ]]
  command -v growpart >/dev/null
  growpart -N "/dev/$disk" "$number"
  growpart "/dev/$disk" "$number"
fi
[[ "$(blockdev --getsize64 "$device")" -ge 59000000000 ]]
resize2fs "$device"
df -PB1 /var/lib/vernatun-content
echo STUDIO_VOLUME_EXPANDED
