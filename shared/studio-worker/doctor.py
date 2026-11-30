#!/usr/bin/env python3
"""Report observed capabilities. --inference additionally exercises the subscription and sandbox."""
import argparse
import json
import os
from pathlib import Path
import platform
import shutil
import tempfile

from production import sandbox
from runtime import Failure, checked_run, model_json, run, subscription_env


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--inference", action="store_true")
    args = p.parse_args()
    home = Path(os.environ.get("CODEX_HOME", "/var/lib/vernatun-worker-private/codex"))
    code = os.environ.get("STUDIO_CODEX_BIN", "/usr/local/bin/codex")
    scratch = Path(os.environ.get("STUDIO_SCRATCH", "/var/lib/vernatun-worker-private/attempts"))
    tools = {}
    for name, argv in {
        "codex": [code, "--version"], "node": [os.environ.get("STUDIO_NODE_BIN", "/usr/bin/node"), "--version"],
        "ffmpeg": ["ffmpeg", "-version"], "ffprobe": ["ffprobe", "-version"],
        "bwrap": [os.environ.get("STUDIO_BWRAP_BIN", "/usr/bin/bwrap"), "--version"],
        "chromium": ["chromium", "--version"], "yt-dlp": ["yt-dlp", "--version"],
        "remotion": ["remotion", "--version"], "hyperframes": ["hyperframes", "--version"],
    }.items():
        try:
            status, out, err = run(argv, "/tmp", lambda: None, timeout=10)
            tools[name] = (out or err).decode(errors="replace").splitlines()[0][:150] if status == 0 else None
        except (Failure, IndexError):
            tools[name] = None
    report = {"python": platform.python_version(), "cpu": os.cpu_count(), "load": os.getloadavg(),
              "freeMiB": shutil.disk_usage(scratch if scratch.exists() else "/").free // (1024**2),
              "versions": tools, "login": "auth_required", "models": [], "inference": "not_requested"}
    report["mediaSandbox"] = "unchecked"
    try:
        if not scratch.is_absolute() or scratch.is_symlink() or not scratch.is_dir():
            raise Failure("sandbox_unavailable")
        with tempfile.TemporaryDirectory(dir=scratch) as folder, tempfile.NamedTemporaryFile(dir=scratch) as hidden:
            work = Path(folder)
            (work / "output").mkdir()
            (work / "input-test").touch()
            checked_run([*sandbox(work), "/bin/sh", "-c",
                         'test -r input-test && ! test -w input-test && ! test -r "$1" && touch output/probe',
                         "probe", hidden.name], work, lambda:None, timeout=20, error="sandbox_unavailable")
            report["mediaSandbox"] = "passed" if (work / "output/probe").is_file() else "sandbox_unavailable"
    except (Failure, OSError):
        report["mediaSandbox"] = "sandbox_unavailable"
    try:
        mem = Path("/proc/meminfo").read_text().splitlines()
        report["availableRAMMiB"] = next(int(line.split()[1])//1024 for line in mem if line.startswith("MemAvailable:"))
    except (OSError, ValueError, StopIteration):
        report["availableRAMMiB"] = None
    try:
        env = subscription_env(home)
        rc, out, err = run([code, "login", "status"], "/tmp", lambda: None, env=env, timeout=15)
        if not rc and b"logged in using chatgpt" in (out + err).lower():
            report["login"] = "chatgpt"
            rc, out, _ = run([code, "debug", "models"], "/tmp", lambda: None, env=env, timeout=25)
            if not rc:
                models = json.loads(out)
                report["models"] = [m.get("slug") for m in models.get("models", []) if m.get("slug")]
        if args.inference:
            with tempfile.TemporaryDirectory(dir=scratch) as folder:
                result = model_json(Path(folder), 'Return precisely {"ready":true} as JSON.', lambda: None,
                                    schema={"type":"object", "properties":{"ready":{"type":"boolean"}},
                                            "required":["ready"], "additionalProperties":False})
                report["inference"] = "passed" if result == {"ready":True} else "invalid_result"
    except (OSError, ValueError, Failure, AttributeError) as exc:
        report["inference"] = exc.code if isinstance(exc, Failure) else "check_installation"
    print(json.dumps(report, ensure_ascii=False, indent=2))
    if args.inference and report["inference"] != "passed":
        raise SystemExit(1)


if __name__ == "__main__":
    main()
