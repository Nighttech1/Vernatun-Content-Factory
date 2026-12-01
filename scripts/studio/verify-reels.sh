#!/usr/bin/env bash
# Exercise the same identity, subscription, sandbox and model as a prototype conversation.
set -euo pipefail
candidate="${1:-}"
if [[ -n "$candidate" ]]; then
  [[ "$candidate" =~ ^/var/tmp/vernatun-runtime-qa\.[[:alnum:]]+$ ]]
  [[ ! -L "$candidate" && "$(stat -c '%u:%a' "$candidate")" = 0:755 ]]
  [[ -f "$candidate/runtime.py" && ! -L "$candidate/runtime.py" && "$(stat -c '%u:%a' "$candidate/runtime.py")" = 0:644 ]]
fi
systemctl is-active --quiet vernatun-content-worker.service
systemd-run --quiet --wait --pipe --collect \
  --property=User=vernatun-worker --property=Group=vernatun-studio \
  --property=UMask=0077 --property=NoNewPrivileges=true \
  --property=EnvironmentFile=/etc/vernatun-content-worker.env \
  --setenv=CODEX_HOME=/var/lib/vernatun-worker-private/codex \
  --setenv=STUDIO_MODEL_TIMEOUT=150 \
  --working-directory=/opt/vernatun-media/worker/current/shared/studio-worker \
  /usr/bin/python3 -B - "$candidate" <<'PY'
from pathlib import Path
from tempfile import TemporaryDirectory
import re
import sys
if sys.argv[1]:
    sys.path.insert(0, sys.argv[1])
import runtime
if sys.argv[1] and Path(runtime.__file__).resolve() != Path(sys.argv[1]) / "runtime.py":
    raise SystemExit("Could not select candidate runtime")

from runtime import Failure, model_json, subscription_session

original_checked_run = runtime.checked_run


def test_native_profile(argv, cwd, guard, **kwargs):
    if argv[1] != "sandbox":
        return original_checked_run(argv, cwd, guard, **kwargs)
    version = runtime.run([argv[0], "--version"], cwd, guard, env=kwargs["env"])[1]
    match = re.search(rb"\b\d+\.\d+\.\d+\b", version)
    if match:
        print("STUDIO_CODEX_VERSION=" + match[0].decode(), flush=True)
    indicators = ("unexpected argument", "unrecognized subcommand", "usage:", "permission denied",
                  "operation not permitted", "failed to spawn", "no such file", "bubblewrap", "bwrap",
                  "failed to parse", "unknown field", "invalid type", "unknown variant", "unrecognized",
                  "invalid config", "not found", "failed to load", "not supported", "apparmor", "cannot create",
                  "permission profile", "read-only", "sandbox", "namespace")
    for label, candidate in [("installed", argv), ("linux", [*argv[:2], "linux", *argv[2:]])]:
        rc, out, err = runtime.run(candidate, cwd, guard, env=kwargs["env"], timeout=30)
        diagnostic = (err + out).decode(errors="replace").lower()
        hints = ",".join(term for term in indicators if term in diagnostic)
        print(f"STUDIO_SANDBOX_PROBE syntax={label} exit={rc} signals={hints or 'none'}", flush=True)
        if rc and label == "installed":
            # These diagnostics come only from the fixed offline shell probe. Never
            # print login, model, configuration, environment or subprocess stdout.
            for line in err.decode(errors="replace").splitlines():
                if line.startswith(("bwrap:", "error: ", "Error: ", "sandbox:", "failed to spawn")):
                    line = line.replace(str(cwd), "<workspace>")
                    line = re.sub(r"/var/lib/vernatun-worker-private/attempts/[^ '/:]+", "<testfile>", line)
                    if re.search(r"(?:bearer|token=|secret=|api[_-]?key=|://.*@)", line, re.I):
                        continue
                    print("STUDIO_OFFLINE_DIAGNOSTIC " + line[:500], flush=True)
        if rc == 0:
            return out
    raise Failure("sandbox_unavailable")


runtime.checked_run = test_native_profile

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
