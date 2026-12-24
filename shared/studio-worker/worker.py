#!/usr/bin/env python3
"""Consume atomically-enqueued production jobs. One heavy job per host."""
import argparse
import contextlib
from datetime import datetime, timezone
import fcntl
import mimetypes
import os
from pathlib import Path
import shutil
import signal
import tempfile
import time

from drive_files import Drive, checked_receipt, file_name
from production import DICTATION_WORK_BYTES, NAME, UUID, checked_file, disk_check, execute, video_cover
from legacy_video import migrate_master
from prototype_scout import run_scout
from runtime import sha256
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
        self.legacy_jobs = iter(())
        self.next_legacy_scan = 0
        self.next_scout_check = 0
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

    def clear_completed_transfer(self, uid):
        pending = self.scratch / ("transfer-" + uid)
        if pending.is_dir() and not pending.is_symlink():
            # The committed receipt remains authoritative even if cleanup must be retried.
            with contextlib.suppress(OSError):
                shutil.rmtree(pending)

    def attempt(self, request):
        uid = request.stem
        if not UUID.fullmatch(uid):
            return False
        names = {k: self.root / k / request.name for k in ("running", "results", "failed", "cancel")}
        pending = self.scratch / ("transfer-" + uid)
        if names["results"].exists() or names["failed"].exists():
            if (names["results"].is_file() or
                    (names["failed"].is_file() and read_json(names["failed"]).get("status") == "cancelled")):
                self.clear_completed_transfer(uid)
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
            voice = base["type"] == "reel_dictation"
            disk_check(self.scratch, dictation=voice)
            disk_check(self.root, dictation=voice)
        def progress(stage, percent):
            atomic_json(names["running"], {**base, "status": "running", "stage": stage, "attempt": attempt,
                                          "progress": percent, "updatedAt": now()})

        try:
            job = read_json(request, limit=4_300_000)  # a 3 MiB microphone recording expands to 4 MiB as JSON
            if job.get("type") != "reel_dictation" and request.stat().st_size > 2_000_000:
                raise Failure("invalid_job")
            validate(job, uid)
            base.update(cardId=job["cardId"], type=job["type"])
            guard()
            if job["type"] == "reel_dictation":
                disk_check(self.scratch, DICTATION_WORK_BYTES, dictation=True)
            transfer = job["type"] in ("drive_asset_archive", "drive_asset_import", "drive_folder_scan", "reel_delivery")
            if attempt > 3 and not transfer and not pending.exists() and status.get("error", {}).get("code") not in {"drive_unavailable", "drive_not_connected"}:
                raise Failure("interrupted")
            progress("preparing", 5)
            with tempfile.TemporaryDirectory(prefix="attempt-", dir=self.scratch) as tmp:
                work = Path(tmp)
                if pending.is_dir() and not pending.is_symlink():
                    result = read_json(checked_file(pending, "manifest.json"))
                else:
                    result = self.runner(self.root, job, work, guard, progress)
                    # Chat inserts are new source footage. Publish a bounded staging file
                    # immediately, then the normal source archive job transfers it to Drive.
                    insert = job["type"] == "reel_edit_chat" and result["data"].get("insertMaterial")
                    if insert:
                        source = checked_file(work / "output", "insert.mp4")
                        if (result["artifacts"] != [{"key":"insert","path":"insert.mp4"}] or
                                not 0 < source.stat().st_size <= 5*1024**2 or source.stat().st_size != insert.get("bytes")
                                or sha256(source) != insert.get("sha256")):
                            raise Failure("invalid_result")
                    else:
                        self.checkpoint_videos(work, pending, result, guard)
                guard()
                if job["type"] == "reel_dictation":
                    if result["artifacts"]:
                        raise Failure("invalid_result")
                    artifacts = []  # Only the terminal text is durable. The private recording leaves with this attempt.
                elif pending.is_dir():
                    progress("drive", 96)
                    artifacts = self.publish_videos(job, pending, result, guard)
                else:
                    artifacts = self.publish(uid, work / "output", result["artifacts"], guard)
                # Terminal record is the commit marker; API never serves uncommitted bytes.
                guard()
                atomic_json(names["results"], {**base, "status": "succeeded", "finishedAt": now(),
                                              "result": result, "artifacts": artifacts})
                self.clear_completed_transfer(uid)
                if job["type"] == "drive_asset_archive":
                    self.release_insert_staging(job, result)
        except Shutdown:
            raise
        except Exception as exc:
            code = exc.code if isinstance(exc, Failure) else "worker_error"
            retry_drive = code in {"drive_unavailable", "drive_not_connected"} or (
                code in {"disk_space", "timeout"} and (pending.is_dir() or base["type"] in ("drive_asset_archive", "drive_asset_import", "drive_folder_scan")))
            if retry_drive or (code in ("model_unavailable", "timeout", "quota") and attempt < 3):
                delay = min(900, 30 * (2 ** min(attempt - 1, 5))) if retry_drive else (900 if code == "quota" else 30) * attempt
                atomic_json(names["running"], {**base, "status": "retrying", "stage": "retry",
                                              "progress": 0, "attempt": attempt, "updatedAt": now(),
                                              "retryAfter": self.clock() + delay, "error": {"code": code, "message": MESSAGES[code]}})
                return True
            state = code if code in ("cancelled", "waiting_material") else "failed"
            atomic_json(names["failed"], {**base, "status": state, "finishedAt": now(),
                                         "retainedTransfer": pending.is_dir() and code != "cancelled",
                                         "error": {"code": code, "message": MESSAGES[code]}})
            if code == "cancelled":
                self.clear_completed_transfer(uid)
        for f in (names["running"], names["cancel"], request):
            f.unlink(missing_ok=True)
        return True

    def release_insert_staging(self, job, result):
        # The committed archive receipt is readable even if a preview still has the old file open.
        record, = job["context"]["assets"]
        if record.get("insertJobId"):
            from production import source_original
            receipt = checked_receipt(result["data"]["driveVideo"], record["sha256"])
            try:
                source = source_original(self.root, job["cardId"], record)
                if source.stat().st_size == receipt["bytes"] and sha256(source) == record["sha256"]:
                    source.unlink()
            except (OSError, Failure):
                pass

    def checkpoint_videos(self, work, pending, result, guard):
        descriptors = result["artifacts"]
        video_names = [d["path"] for d in descriptors if d["path"].lower().endswith(".mp4")]
        if not video_names:
            return
        names = [d["path"] for d in descriptors]
        if len(set(names)) != len(names) or any(not NAME.fullmatch(name) for name in names):
            raise Failure("invalid_result")
        # Same private filesystem as the render. After a failed upload only retry transfer,
        # without generating a new master, charging inference or making a full local copy.
        with tempfile.TemporaryDirectory(prefix="attempt-handoff-", dir=self.scratch) as staging:
            ready = Path(staging) / "ready"
            output = ready / "output"
            output.mkdir(mode=0o700, parents=True)
            for i, name in enumerate(video_names):
                cover = "cover.jpg" if i == 0 else f"cover-{i}.jpg"
                if cover in names:
                    raise Failure("invalid_result")
                video_cover(work, checked_file(work / "output", name), work / "output" / cover, guard)
                names.append(cover)
            for name in names:
                src = checked_file(work / "output", name)
                with src.open("rb") as f:
                    os.fsync(f.fileno())
                os.rename(src, output / name)
            atomic_json(ready / "manifest.json", result)
            sync_dir(output)
            sync_dir(ready)
            ready.rename(pending)
            sync_dir(self.scratch)

    def publish_videos(self, job, pending, result, guard):
        output = pending / "output"
        records = []
        local = []
        drive = None
        if job["type"] in {"reel_rough_cut", "reel_motion", "reel_render", "reel_revision"}:
            try:
                drive = Drive.from_config(guard)
            except Failure as exc:
                if exc.code != "drive_not_connected":
                    raise
                master = checked_file(output, "master.mp4")
                if sha256(master) != result["data"].get("masterSha256"):
                    raise Failure("invalid_result")
                return self.publish(job["jobId"], output, result["artifacts"], guard)
        for d in result["artifacts"]:
            name = d["path"]
            if not name.lower().endswith(".mp4"):
                local.append(d)
                continue
            source = checked_file(output, name)
            digest = sha256(source)
            if name == "master.mp4" and result["data"].get("masterSha256") != digest:
                raise Failure("invalid_result")
            if job["type"] == "reel_delivery":
                receipt = checked_receipt(result["data"].get("delivery"), digest)
                if receipt["bytes"] != source.stat().st_size:
                    raise Failure("invalid_result")
            else:
                drive = drive or Drive.from_config(guard)
                receipt = drive.put(source, file_name("render", job["jobId"], digest, "mp4"), digest)
            cover = "cover.jpg" if not records else f"cover-{len(records)}.jpg"
            records.append({"name": name, "mimeType": "video/mp4", "driveVideo": receipt, "coverName": cover})
            local.append({"path": cover})
        return records + self.publish(job["jobId"], output, local, guard)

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

    def migrate_idle(self):
        uid = next(self.legacy_jobs, None)
        if uid is None:
            if self.clock() < self.next_legacy_scan:
                return False
            self.next_legacy_scan = self.clock() + 300
            self.legacy_jobs = (p.parent.parent.name for p in (self.root / "jobs").glob("*/output/master.mp4"))
            uid = next(self.legacy_jobs, None)
        if not uid or not UUID.fullmatch(uid):
            return False
        deadline = time.monotonic() + int(os.environ.get("STUDIO_JOB_TIMEOUT", "3600"))
        next_poll = 0
        def guard():
            nonlocal next_poll
            if self.stopping:
                raise Shutdown()
            now = time.monotonic()
            if now > deadline:
                raise Failure("timeout")
            if now >= next_poll:
                if any((self.root / "queue").glob("*.json")):
                    raise Failure("interrupted")
                next_poll = now + 1
            disk_check(self.scratch)
            disk_check(self.root)
        try:
            # A completed card may be moving to quarantine on the same filesystem.
            directory = os.open(self.root / "jobs", os.O_DIRECTORY | os.O_NOFOLLOW)
            try:
                fcntl.flock(directory, fcntl.LOCK_SH | fcntl.LOCK_NB)
                migrate_master(self.root, self.scratch, uid, guard)
            finally:
                os.close(directory)
        except (Failure, OSError, ValueError, KeyError):
            # Keep the legacy original and try again on the next idle sweep.
            return False
        return True

    def scout_idle(self):
        if self.clock() < self.next_scout_check or os.environ.get("REELS_SCOUT_ENABLED") == "0":
            return
        self.next_scout_check = self.clock() + 8
        def guard():
            if self.stopping:
                raise Shutdown()
            if any((self.root / "queue").glob("*.json")):
                raise Failure("interrupted")
        # A corrupt scout checkpoint cannot reset the cadence or stall production jobs.
        with contextlib.suppress(OSError, ValueError, TypeError, Failure):
            run_scout(self.root / "scout", self.scratch, guard)

    def serve(self, once=False):
        with self.lock() as acquired:
            if not acquired:
                return
            # Only this worker can own paths in this private directory.
            for orphan in self.scratch.glob("attempt-*"):
                if orphan.is_dir() and not orphan.is_symlink():
                    shutil.rmtree(orphan)
            for orphan in self.scratch.glob("transfer-*"):
                uid = orphan.name.removeprefix("transfer-")
                if UUID.fullmatch(uid) and (self.root / "results" / (uid + ".json")).is_file():
                    self.clear_completed_transfer(uid)
            while not self.stopping:
                worked = False
                for file in sorted((self.root / "queue").glob("*.json"), key=lambda p: p.name):
                    if self.attempt(file):
                        worked = True
                        if once:
                            return
                if not worked:
                    worked = self.migrate_idle()
                if once:
                    return
                if not worked:
                    self.scout_idle()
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
