"""Migrate a historical worker-owned local master after byte-verified remote custody."""
import os
from pathlib import Path
import tempfile

from drive_files import Drive, file_name
from production import copy_verified, video_cover
from runtime import atomic_json, checked_file, Failure, read_json, sha256, sync_dir


def migrate_master(root, scratch, uid, guard):
    packet = read_json(checked_file(root, "results", uid + ".json"))
    if packet.get("jobId") != uid or packet.get("status") != "succeeded" or not isinstance(packet.get("cardId"), str):
        raise Failure("invalid_job")
    record = next((a for a in packet.get("artifacts", []) if a.get("name") == "master.mp4"), None)
    if not record or record.get("driveVideo"):
        raise Failure("invalid_job")
    data = packet["result"]["data"]
    digest = data["masterSha256"]
    source = checked_file(root, "jobs", uid, "output", "master.mp4")
    stat = source.stat()
    if stat.st_nlink != 1:
        raise Failure("invalid_result")
    drive = Drive.from_config(guard)
    with tempfile.TemporaryDirectory(prefix="attempt-migrate-", dir=scratch) as area:
        work = Path(area)
        (work / "output").mkdir()
        safe_source = work / "video.mp4"
        copy_verified(source, safe_source, digest, guard)
        cover = work / "output/drive-cover.jpg"
        video_cover(work, safe_source, cover, guard)
        if packet["type"] == "reel_delivery":
            remote = drive.verify_delivered(data["delivery"], digest)
        else:
            remote = drive.put(safe_source, file_name("render", uid, digest, "mp4"), digest)
        if remote["bytes"] != stat.st_size:
            raise Failure("invalid_result")
        guard()
        # Never overwrite an existing different preview or receipt. Retain the local original
        # when a historical file is inconsistent, including when storage was restored by an owner.
        jpg = source.parent / "drive-cover.jpg"
        if not jpg.exists():
            fd, name = tempfile.mkstemp(dir=source.parent)
            try:
                with os.fdopen(fd, "wb") as dest:
                    dest.write(cover.read_bytes())
                    os.fchmod(dest.fileno(), 0o640)
                    dest.flush()
                    os.fsync(dest.fileno())
                os.link(name, jpg)
                sync_dir(source.parent)
            finally:
                Path(name).unlink(missing_ok=True)
        if jpg.is_symlink() or sha256(jpg) != sha256(cover):
            raise Failure("invalid_result")
        info = {"jobId": uid, "cardId": packet["cardId"], "sha256": digest, "bytes": stat.st_size,
                "driveVideo": remote, "coverName": jpg.name}
        index = source.parent.parent / "drive-master.json"
        if index.exists() and read_json(index) != info:
            raise Failure("invalid_result")
        atomic_json(index, info)
        guard()
        current = source.stat()
        if (current.st_dev, current.st_ino, current.st_size, current.st_ctime_ns) != (
                stat.st_dev, stat.st_ino, stat.st_size, stat.st_ctime_ns):
            raise Failure("invalid_result")
        source.unlink()
        sync_dir(source.parent)
