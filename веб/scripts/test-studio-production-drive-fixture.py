"""Consume one real archive request in browser QA with a private local Drive double."""
import hashlib
import io
import os
from pathlib import Path
import shutil
import sys
import time
from unittest.mock import patch

repo = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(repo / "shared/studio-worker"))
import drive_files
import production
from worker import Queue


def digest(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()


def archive(root, job_id, mode):
    qa = root.parent
    # This helper is exclusively for the ephemeral production-browser fixture.
    if not qa.name.startswith("vernatun-studio-qa-") or root.name != "production":
        raise ValueError("Expected an isolated browser fixture")
    remote = qa / "stub-drive"
    remote.mkdir(exist_ok=True)

    class PrivateDriveTransport(drive_files.Drive):
        """The actual adapter with only Google's file endpoints and rclone copy replaced."""
        def __init__(self, guard):
            super().__init__(None, "fixture", "private_fixture", ["incoming"], guard)
            self.files = {}
            for existing in remote.iterdir():
                if existing.is_file():
                    self.register(existing)

        def register(self, file):
            source = file.name == "incoming-fixture.mp4"
            fid = "import_fixture_01" if source else "fixture_" + hashlib.sha256(file.name.encode()).hexdigest()[:32]
            self.files[fid] = {"name": file.name, "id": fid, "size": str(file.stat().st_size),
                               "parents": ["incoming" if source else self.folder], "mimeType": "video/mp4",
                               "sha256Checksum": digest(file), "trashed": False}

        def _json(self, path, **params):
            if path.endswith("/permissions"):
                return {"permissions": [{"type": "user"}]}
            if path:
                return self.files[path[1:]]
            return {"files": [entry for entry in self.files.values() if "'" + entry["name"] + "'" in params["q"]]}

        def _run(self, command, *args):
            if command != "copyto":
                raise AssertionError("Unexpected transport operation " + command)
            source = Path(args[-2])
            target = args[-1].removeprefix("fixture:")
            if not drive_files.FILE_NAME.fullmatch(target):
                raise ValueError("Invalid target")
            dest = remote / target
            if dest.exists():
                raise AssertionError("Repeated write")
            shutil.copyfile(source, dest)
            self.register(dest)
            return b""

        def _request(self, path, **params):
            if params.get("alt") != "media":
                raise AssertionError("Expected a byte readback")
            file = remote / self.files[path[1:]]["name"]
            if mode in {"corrupt-readback", "migrate-corrupt"}:
                bad = bytearray(file.read_bytes())
                bad[-1] ^= 1
                return io.BytesIO(bad)
            return file.open("rb")

    with patch.object(drive_files.Drive, "from_config", side_effect=PrivateDriveTransport), \
         patch.object(production, "sandbox", return_value=[]):
        # Only a generated test pattern enters local ffmpeg in this fixture.
        # The worker lifecycle and on-disk envelopes are the real implementation.
        queue = Queue(root, qa / "worker-attempts")
        if mode in {"migrate", "migrate-corrupt"}:
            # Exercise the actual idle scanner after a production job completes.
            if queue.migrate_idle() != (mode == "migrate"):
                raise AssertionError("Unexpected migration result")
            return
        # Advance the retry clock locally, leaving production delays intact.
        queue.clock = lambda: time.time() + (3600 if mode == "recover" else 0)
        queue.attempt(root / "queue" / (job_id + ".json"))
    result = root / "results" / (job_id + ".json")
    if mode == "corrupt-readback":
        assert not result.exists(), "corrupt file verified"
        return
    if not result.is_file():
        failure = root / "failed" / (job_id + ".json")
        raise RuntimeError(failure.read_text() if failure.exists() else "Archive did not finish")
    if any((qa / "worker-attempts").glob("attempt-*")):
        raise RuntimeError("Worker kept a temporary attempt")


if __name__ == "__main__":
    os.umask(0o027)
    archive(Path(sys.argv[1]), sys.argv[2], sys.argv[3] if len(sys.argv) == 4 else "normal")
