#!/usr/bin/env bash
# Exercise the same identity, subscription, sandbox and model as a prototype conversation.
set -euo pipefail
systemctl is-active --quiet vernatun-content-worker.service
systemd-run --quiet --wait --pipe --collect \
  --property=User=vernatun-worker --property=Group=vernatun-studio \
  --property=UMask=0077 --property=NoNewPrivileges=true \
  --property=EnvironmentFile=/etc/vernatun-content-worker.env \
  --setenv=CODEX_HOME=/var/lib/vernatun-worker-private/codex \
  --setenv=STUDIO_MODEL_TIMEOUT=150 \
  --working-directory=/opt/vernatun-media/worker/current/shared/studio-worker \
  /usr/bin/python3 -B - <<'PY'
from pathlib import Path
from tempfile import TemporaryDirectory
from runtime import Failure, model_json, subscription_session

try:
    with TemporaryDirectory(dir="/var/lib/vernatun-worker-private/attempts") as temp:
        work = Path(temp)
        session = subscription_session(work, lambda: None)
        print("STUDIO_CHATGPT_LOGIN_OK", flush=True)
        schema = {"type": "object", "properties": {"ready": {"type": "boolean"}},
                  "additionalProperties": False, "required": ["ready"]}
        result = model_json(work, 'Return precisely {"ready":true}.', lambda: None, session=session,
                            schema=schema, requested_model="gpt-6.2-astra", reasoning="high")
        if result != {"ready": True}:
            raise Failure("invalid_result")
        print("STUDIO_ASTRA_HIGH_INFERENCE_OK")
except Failure as exc:
    print("STUDIO_ASTRA_HIGH_FAILED " + exc.code, flush=True)
    raise SystemExit(1)
PY
