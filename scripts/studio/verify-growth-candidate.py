"""Run a staged analytics migration against an online backup using the web app's Python."""
from contextlib import closing
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory


def verify(script, database):
    if not script.is_file() or script.resolve() != script:
        raise SystemExit("GROWTH_CANDIDATE_SCRIPT_MISSING")
    if not database.is_file() or database.resolve() != database:
        raise SystemExit("GROWTH_LIVE_DATABASE_MISSING")
    with TemporaryDirectory() as temp:
        copy = Path(temp) / "events.sqlite3"
        with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True, timeout=4)) as source:
            with closing(sqlite3.connect(copy)) as snapshot:
                source.backup(snapshot, pages=256)
        now = datetime.now(timezone.utc)
        month = (now + timedelta(hours=3)).strftime("%Y-%m")
        for request in [
            {"op": "archiveClosedMonths", "received": now.isoformat()},
            {"op": "read", "month": month, "module": "all"},
        ]:
            result = subprocess.run([sys.executable, "-I", "-B", str(script), str(copy)],
                                    input=json.dumps(request), capture_output=True, text=True, timeout=35)
            if result.returncode:
                # Print only exception type and source line number. Neither user data nor paths leave the host.
                errors = re.findall(r"^([\w.]+(?:Error|Exception)):", result.stderr, re.MULTILINE)
                lines = re.findall(r'File "[^"]*growth-analytics-store\.py", line (\d+)', result.stderr)
                raise SystemExit(f"GROWTH_CANDIDATE_FAILED op={request['op']} class={errors[-1:]} line={lines[-1:]}")
            payload = json.loads(result.stdout)
            field = "changed" if request["op"] == "archiveClosedMonths" else "counts"
            if not isinstance(payload.get(field), int if field == "changed" else dict):
                raise SystemExit(f"GROWTH_CANDIDATE_INVALID op={request['op']}")
            print("GROWTH_CANDIDATE_OK", request["op"], flush=True)


if __name__ == "__main__":
    revision = sys.argv[1]
    if not re.fullmatch(r"[0-9a-f]{40}", revision):
        raise SystemExit("GROWTH_CANDIDATE_REVISION_INVALID")
    candidates = list(Path("/var/lib/content-factory/data").rglob("analytics/events.sqlite3"))
    if len(candidates) != 1:
        raise SystemExit(f"GROWTH_DATABASE_LOCATIONS={len(candidates)}")
    verify(Path("/opt/content-factory/releases") / revision / "scripts/growth-analytics-store.py", candidates[0])
