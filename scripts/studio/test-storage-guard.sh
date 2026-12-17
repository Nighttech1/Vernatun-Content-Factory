#!/usr/bin/env bash
# Simulate the remote channel locally without SSH or a privileged lock.
set -euo pipefail
source scripts/studio/storage-guard.sh
test_root="$(mktemp -d)"
trap 'rm -rf -- "$test_root"' EXIT
ssh() {
  local cmd="${!#}"
  bash -c "${cmd/\/run\/lock/$test_root}"
}
studio_lock fake
studio_locked
if flock -n "$test_root/vernatun-studio-transfer.lock" true; then
  echo "Concurrent transfer permitted" >&2
  exit 1
fi
echo STUDIO_TRANSFER_EXCLUSION_OK
