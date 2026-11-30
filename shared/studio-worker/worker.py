#!/usr/bin/env python3
"""Consume atomically-enqueued production jobs. One heavy job per host."""
import argparse
import contextlib
from datetime import datetime, timezone
import fcntl
import json
import mimetypes
import os
from pathlib import Path
import shutil
import signal
import tempfile
import time

from production import NAME, REPO, UUID, checked_file, disk_check, execute
from runtime import Failure, MESSAGES, atomic_json, read_json, sync_dir


class Shutdown(Exception):
    pass


def now():
    return datetime.now(timezone.utc).isoformat()


def validate(job, uid):
    if (not isinstance(job, dict) or job.get("jobId") != uid or
            not isinstance(job.get("cardId"), str) or not NAME.fullmatch(job["cardId"]) or
            not isinstance(job.get("type"), str) or not NAME.fullmatch(job["type"]) or
            not isinstance(job.get("context"), dict) or not isinstance(job.get("assetIds"), list) or
            len(job["assetIds"]) > 300 or not all(isinstance(i, str) and UUID.fullmatch(i) for i in job["assetIds"]) or
            len(set(job["assetIds"])) != len(job["assetIds"])):
        raise Failure("invalid_job")


class Queue:
    def __init__(self, root, scratch, runner=execute):
        self.root, self.scratch, self.runner = root, scratch, runner
        self.stopping = False
        self.clock = time.time
        for name in ("queue", "running", "results", "failed", "cancel", "jobs"):
            (root / name).mkdir(exist_ok=True, parents=True)
            if (root / name).is_symlink():
                raise ValueError("Invalid state root")
        scratch.mkdir(mode=0o700, parents=True, exist_ok=True)
        if scratch.is_symlink() or scratch.stat().st_mode & 0o077 or scratch.stat().st_uid != os.getuid():
            raise ValueError("Private scratch must belong to the worker, mode 0700")

    @contextlib.contextmanager
    def lock(self):
        # The private lock is never writable by the web account.
        with (self.scratch / "worker.lock").open("a") as f:
            try:
                fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                yield False
                return
            try:
                yield True
            finally:
                fcntl.flock(f, fcntl.LOCK_UN)

    def attempt(self, request):
        uid = request.stem
        if not UUID.fullmatch(uid):
            return False
        names = {k: self.root / k / request.name for k in ("running", "results", "failed", "cancel")}
        if names["results"].exists() or names["failed"].exists():
            request.unlink(missing_ok=True)
            names["running"].unlink(missing_ok=True)
            names["cancel"].unlink(missing_ok=True)
            return True
        status = read_json(names["running"]) if names["running"].exists() else {}
        if status.get("retryAfter", 0) > self.clock() and not names["cancel"].exists():
            return False
        attempt = int(status.get("attempt", 0)) + 1
        base = {"jobId": uid, "cardId": "", "type": ""}
        deadline = time.monotonic() + int(os.environ.get("STUDIO_JOB_TIMEOUT", "3600"))
        def guard():
            if self.stopping:
                raise Shutdown()
            if names["cancel"].exists():
                raise Failure("cancelled")
            if time.monotonic() >= deadline:
                raise Failure("timeout")
            disk_check(self.scratch)
            disk_check(self.root)
        def progress(stage, percent):
            atomic_json(names["running"], {**base, "status": "running", "stage": stage, "attempt": attempt,
                                          "progress": percent, "updatedAt": now()})

        output = self.root / "jobs" / uid / "output"
        try:
            job = read_json(request)
            validate(job, uid)
            base.update(cardId=job["cardId"], type=job["type"])
            guard()
            if attempt > 3:
                raise Failure("interrupted")
            progress("preparing", 5)
            with tempfile.TemporaryDirectory(prefix="attempt-", dir=self.scratch) as tmp:
                work = Path(tmp)
                result = self.runner(self.root, job, work, guard, progress)
                guard()
                artifacts = self.publish(uid, work / "output", result["artifacts"], guard)
                # Terminal record is the commit marker; API never serves uncommitted bytes.
                guard()
                atomic_json(names["results"], {**base, "status": "succeeded", "finishedAt": now(),
                                              "result": result, "artifacts": artifacts})
        except Shutdown:
            raise
        except Exception as exc:
            code = exc.code if isinstance(exc, Failure) else "worker_error"
            if code in ("model_unavailable", "timeout", "quota") and attempt < 3:
                delay = (900 if code == "quota" else 30) * attempt
                atomic_json(names["running"], {**base, "status": "retrying", "stage": "retry",
                                              "progress": 0, "attempt": attempt, "updatedAt": now(),
                                              "retryAfter": self.clock() + delay, "error": {"code": code, "message": MESSAGES[code]}})
                return True
            state = code if code in ("cancelled", "waiting_material") else "failed"
            atomic_json(names["failed"], {**base, "status": state, "finishedAt": now(),
                                         "error": {"code": code, "message": MESSAGES[code]}})
        for f in (names["running"], names["cancel"], request):
            f.unlink(missing_ok=True)
        return True

    def publish(self, uid, source, descriptors, guard):
        directory = self.root / "jobs" / uid
        directory.mkdir(mode=0o750, exist_ok=True)
        if directory.is_symlink():
            raise Failure("invalid_job")
        records = []
        merged = directory / "output"
        # This branch only runs when no results/<id>.json exists. It is safe to replace
        # partial bytes left by a crash before the terminal commit.
        if merged.is_dir() and not merged.is_symlink():
            shutil.rmtree(merged)
        with tempfile.TemporaryDirectory(dir=directory) as tmp:
            target = Path(tmp) / "output"
            target.mkdir(mode=0o750)
            for entry in descriptors:
                name = entry["path"]
                if not NAME.fullmatch(name) or any(r["name"] == name for r in records):
                    raise Failure("invalid_result")
                asset = checked_file(source, name)
                disk_check(directory, asset.stat().st_size)
                with asset.open("rb") as src, (target / name).open("xb") as dest:
                    while block := src.read(2**20):
                        guard()
                        dest.write(block)
                    os.fchmod(dest.fileno(), 0o640)
                    dest.flush()
                    os.fsync(dest.fileno())
                records.append({"name": name, "mimeType": mimetypes.guess_type(name)[0] or "application/octet-stream"})
            sync_dir(target)
            os.rename(target, merged)
            sync_dir(directory)
        return records

    def serve(self, once=False):
        with self.lock() as acquired:
            if not acquired:
                return
            # Only this worker can own paths in this private directory.
            for orphan in self.scratch.glob("attempt-*"):
                if orphan.is_dir() and not orphan.is_symlink():
                    shutil.rmtree(orphan)
            while not self.stopping:
                worked = False
                for file in sorted((self.root / "queue").glob("*.json"), key=lambda p: p.name):
                    if self.attempt(file):
                        worked = True
                        if once:
                            return
                if once:
                    return
                if not worked:
                    time.sleep(1)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--once", action="store_true")
    args = parser.parse_args()
    os.umask(0o027)
    queue = Queue(Path(os.environ.get("STUDIO_PRODUCTION_ROOT", "/var/lib/vernatun-content")),
                  Path(os.environ.get("STUDIO_SCRATCH", "/var/lib/vernatun-worker-private/attempts")))
    def stop(*_):
        queue.stopping = True
    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    try:
        queue.serve(args.once)
    except Shutdown:
        pass


if __name__ == "__main__":
    main()
