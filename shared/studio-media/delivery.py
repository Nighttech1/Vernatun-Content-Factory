#!/usr/bin/env python3
"""Trusted post-approval delivery of the byte-identical version to the configured Drive folder."""
import argparse
import configparser
import fcntl
import json
from pathlib import Path
import re
import tempfile

from media import ID, dump, file_in, load, publish, run, sha


def trusted_file(path, job):
    path = path.resolve(strict=True)
    if path.is_relative_to(job):
        raise ValueError("Trusted settings and approval must be supplied outside the agent workspace")
    return path


def approval(review, digest):
    if review.get("sha256") != digest or any(review.get(k) is not True for k in ("artApproved", "editorApproved", "ownerApproved")):
        raise ValueError("Approval missing or for a different master")
    if not all(isinstance(review.get(k), str) and ID.fullmatch(review[k]) for k in ("cardId", "versionId")):
        raise ValueError("Missing card or version")
    return f"{review['cardId']}-{review['versionId']}-{digest[:16]}.mp4"


def deliver(job, review_file, settings):
    job = job.resolve(strict=True)
    out = job / "output"
    if out.is_symlink():
        raise ValueError("Invalid output directory")
    master = file_in("master.mp4", out)
    digest = sha(master)
    review = load(trusted_file(review_file, job))
    target = approval(review, digest)
    config = load(trusted_file(settings, job))
    remote = config["remote"]
    folder = config["outputFolderId"]
    if not re.fullmatch(r"[A-Za-z0-9_-]+", remote) or not re.fullmatch(r"[A-Za-z0-9_-]+", folder):
        raise ValueError("Invalid Drive destination")
    credentials = trusted_file(Path(config["rcloneConfig"]), job)
    parsed = configparser.ConfigParser(interpolation=None)
    parsed.read(credentials)
    if parsed.get(remote, "type", fallback="") != "drive":
        raise ValueError("Expected a Google Drive profile")
    def drive(*args):
        return run(["rclone", "--config", credentials, "--drive-root-folder-id", folder,
                    "--retries", "3", "--low-level-retries", "3", *args], 3600)
    def matching():
        return [r for r in json.loads(drive("lsjson", remote + ":", "--files-only", "--max-depth", "1"))
                if r.get("Name") == target]

    # This lock is in the trusted configuration directory so model-written workspaces cannot replace it.
    lock_dir = Path(config.get("lockDirectory", settings.resolve().parent / "delivery-locks")).resolve()
    if lock_dir.is_relative_to(job):
        raise ValueError("Invalid trusted delivery lock directory")
    lock_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (lock_dir / (".delivery-" + digest + ".lock")).open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        found = matching()
        if not found:
            drive("copyto", "--immutable", "--no-traverse", master, remote + ":" + target)
            found = matching()
        if len(found) != 1 or not re.fullmatch(r"[A-Za-z0-9_-]+", found[0].get("ID", "")):
            raise ValueError("Cannot uniquely verify the uploaded Drive file")
        if found[0].get("Size") != master.stat().st_size:
            raise ValueError("Drive size mismatch")
        with tempfile.TemporaryDirectory(dir=out, prefix=".delivery-") as scratch:
            tmp = Path(scratch)
            # --download computes the hash from the bytes returned by Drive; rclone
            # streams them and does not retain another full master on this VPS.
            verification = drive("hashsum", "SHA256", "--download", remote + ":" + target).splitlines()
            if len(verification) != 1 or verification[0].split(None, 1)[:1] != [digest]:
                raise ValueError("Drive download checksum mismatch")
            receipt = {"sha256": digest, "bytes": master.stat().st_size, "versionId": review["versionId"],
                       "cardId": review["cardId"], "driveId": found[0]["ID"], "fileName": target,
                       "driveUrl": "https://drive.google.com/open?id=" + found[0]["ID"],
                       "downloadVerified": True}
            if (out / "delivery.json").exists():
                if load(file_in("delivery.json", out)) != receipt:
                    raise ValueError("Conflicting previous delivery receipt")
            else:
                dump(tmp / "receipt.json", receipt)
                publish(tmp / "receipt.json", out / "delivery.json")
        return receipt


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for param in ("job", "review", "config"):
        parser.add_argument("--" + param, required=True, type=Path)
    args = parser.parse_args()
    print(json.dumps(deliver(args.job, args.review, args.config)))
