#!/usr/bin/env bash
# Check the installed store, model and renderer with disposable synthetic footage.
set -euo pipefail
umask 077
test "$(id -u)" = 0
systemctl is-active --quiet vernatun-content-worker.service
worker=$(readlink -e /opt/vernatun-media/worker/current)
web=$(readlink -e /opt/content-factory/current)
[[ "$worker" = /opt/vernatun-media/worker/releases/* && "$web" = /opt/content-factory/releases/* ]]
test -r "$worker/shared/studio-worker/test_drive_files.py"
test -r /opt/vernatun-media/asr/SMOKE-RU.ogg
stage=$(mktemp -d /run/vernatun-mixed-check.XXXXXXXX)
attempt=''
cleanup() {
  rm -rf -- "$stage"
  if [[ -n "$attempt" ]]; then rm -rf -- "$attempt"; fi
}
trap cleanup EXIT
attempt=$(mktemp -d /var/lib/vernatun-worker-private/attempts/mixed-check.XXXXXXXX)
chown vernatun-worker:vernatun-studio "$attempt"
chgrp vernatun-studio "$stage"
chmod 0750 "$stage"
install -m 0444 "$web/scripts/studio-production-store.py" "$web/scripts/studio_reel_story.py" "$stage/"

# The store and queue use a temporary root. The service has no access to live content.
systemd-run --quiet --wait --pipe --collect \
  --property=User=vernatun-worker --property=Group=vernatun-studio \
  --property=UMask=0077 --property=NoNewPrivileges=true --property=PrivateTmp=true \
  --property=PrivateDevices=true --property=ProtectHome=true --property=ProtectSystem=strict \
  --property=ProtectKernelTunables=true --property=ProtectKernelModules=true \
  --property=ProtectControlGroups=true --property=ProtectClock=true --property=LockPersonality=true \
  --property=CapabilityBoundingSet= --property=AmbientCapabilities= \
  --property=InaccessiblePaths=/var/lib/vernatun-content \
  --property="ReadWritePaths=$attempt /var/lib/vernatun-worker-private/codex" \
  --property=CPUQuota=125% --property=MemoryHigh=700M --property=MemoryMax=950M \
  --property=TasksMax=96 --property=LimitNOFILE=2048 --property=LimitCORE=0 \
  --property=Nice=10 --property=RuntimeMaxSec=600 \
  --property=EnvironmentFile=/etc/vernatun-content-worker.env \
  --working-directory="$worker/shared/studio-worker" \
  --setenv=CODEX_HOME=/var/lib/vernatun-worker-private/codex --setenv=STUDIO_MODEL_TIMEOUT=360 \
  --setenv=STUDIO_ASR_KIT=/opt/vernatun-media/asr --setenv=STUDIO_TEST_LIVE_MIXED_EDIT=1 \
  --setenv="TMPDIR=$attempt" --setenv="STUDIO_TEST_WEB_STORE=$stage/studio-production-store.py" \
  --setenv="STUDIO_REPO_ROOT=$worker" --setenv=REELS_SCOUT_ENABLED=0 \
  /usr/bin/python3 -B - <<'CHECK'
from pathlib import Path
import traceback
import unittest
from runtime import Failure, MESSAGES
import test_drive_files

counts = {'model_calls': 0, 'model_completed': 0}
subscription = test_drive_files.model_json
def observed_model(*args, **kwargs):
    counts['model_calls'] += 1
    response = subscription(*args, **kwargs)
    counts['model_completed'] += 1
    return response

test_drive_files.model_json = observed_model

class Outcome(unittest.TestResult):
    reason = 'assertion_failed'
    position = 0
    exception = 'none'

    def locate(self, error):
        name = error[0].__name__
        self.exception = name if name.isascii() and name.isidentifier() else 'unknown'
        source = Path(test_drive_files.__file__).resolve()
        for frame, lineno in traceback.walk_tb(error[2]):
            if Path(frame.f_code.co_filename).resolve() == source:
                self.position = lineno

    def addError(self, test, error):
        self.locate(error)
        exc = error[1]
        self.reason = exc.code if isinstance(exc, Failure) and exc.code in MESSAGES else 'runtime_error'
        super().addError(test, error)

    def addFailure(self, test, error):
        self.locate(error)
        super().addFailure(test, error)

result = Outcome()
test_drive_files.CustodyTest('test_mixed_folder_with_optional_photos_and_individual_audio_rehydrate_and_mix').run(result)
print('STUDIO_MIXED_MODEL', *(f'{k}={v}' for k,v in counts.items()), flush=True)
if not result.wasSuccessful() or result.skipped or result.testsRun != 1 or counts['model_completed'] != 1:
    print('STUDIO_MIXED_MONTAGE_FAILED', result.reason, f'test_line={result.position}',
          f'exception={result.exception}', flush=True)
    raise SystemExit(1)
print('STUDIO_MIXED_MONTAGE_OK subscribed_photo_choice=blue rendered=video+photo audio=voice+music', flush=True)
CHECK
