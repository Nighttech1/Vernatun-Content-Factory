#!/usr/bin/env bash
# Verify the installed web store and worker together in a disposable environment.
set -euo pipefail
systemctl is-active --quiet vernatun-content-worker.service
worker=/opt/vernatun-media/worker/current
web=/opt/content-factory/current
test -r "$worker/scripts/studio/connect-drive.py"
stage=$(mktemp -d /run/vernatun-edit-check.XXXXXXXX)
trap 'rm -rf -- "$stage"' EXIT
chgrp vernatun-studio "$stage"
chmod 0750 "$stage"
# The web release is only traversable by its service identity. Expose just the
# installed program files to the test account, without access to the live data.
install -m 0444 "$web/scripts/studio-production-store.py" "$web/scripts/studio_prototypes.py" "$web/scripts/studio_reel_story.py" "$stage/"
systemd-run --quiet --wait --pipe --collect \
  --property=User=vernatun-worker --property=Group=vernatun-studio \
  --property=UMask=0077 --property=NoNewPrivileges=true --property=PrivateTmp=true \
  --property=Nice=10 --property=LimitCORE=0 --property=RuntimeMaxSec=600 \
  --property=EnvironmentFile=/etc/vernatun-content-worker.env \
  --setenv=CODEX_HOME=/var/lib/vernatun-worker-private/codex --setenv=STUDIO_MODEL_TIMEOUT=360 \
  /usr/bin/python3 -B "$worker/shared/studio-worker/verify_reel_editing.py" "$stage/studio-production-store.py"
