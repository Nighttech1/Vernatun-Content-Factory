# Source on the CI runner. A single SSH channel holds this project's upload
# lock through preflight, transfer, activation, postflight and staging cleanup.
studio_lock() {
  coproc STUDIO_LEASE { ssh "$@" 'flock -n /run/lock/vernatun-studio-transfer.lock bash -ec "echo LOCKED; cat >/dev/null"'; }
  lease_pid=$STUDIO_LEASE_PID
  read -r -t 30 reply <&"${STUDIO_LEASE[0]}" && [[ "$reply" = LOCKED ]] || return 1
}
studio_locked() { kill -0 "$lease_pid" 2>/dev/null; }

# Sent to the host before uploading. Reserve for the peak on every affected
# filesystem even if /var/tmp is on a different device.
studio_capacity() {
  local needed=$1 fs total used available
  [[ "$needed" =~ ^[1-9][0-9]*$ ]] || return 1
  for fs in /opt/content-factory /opt/vernatun-media /var/tmp /var/lib; do
    read -r total used available < <(df -PB1 "$fs" | awk 'NR==2{print $2,$3,$4}') || return 1
    printf 'Studio bytes total=%s used=%s free=%s peak_extra=%s\n' "$total" "$used" "$available" "$needed"
    if (( available - needed < 8589934592 || (used + needed) * 10 >= total * 9 )); then
      echo STUDIO_DISK_LIMIT >&2
      return 3
    fi
  done
}
