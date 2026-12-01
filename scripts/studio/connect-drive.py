"""Enroll a Drive profile as the private Studio worker. Input comes from secure stdin."""
import base64
import configparser
import pwd
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import urllib.parse
import urllib.request

PRIVATE = Path("/var/lib/vernatun-worker-private/drive")
FOLDER = "application/vnd.google-apps.folder"


def token_data(raw):
    try:
        value = json.loads(raw)
    except json.JSONDecodeError:
        value = json.loads(base64.urlsafe_b64decode(raw + "=" * (-len(raw) % 4)))
    if isinstance(value, dict) and "token" in value:
        value = value["token"]
        if isinstance(value, str):
            value = json.loads(value)
    if not isinstance(value, dict):
        raise ValueError("Expected rclone OAuth JSON")
    for key in ("refresh_token", "access_token"):
        if not isinstance(value.get(key), str) or not re.fullmatch(r"[!-~]+", value[key]):
            raise ValueError("Expected renewable OAuth credentials")
    return {key: value[key] for key in ("refresh_token", "access_token", "expiry", "token_type")
            if isinstance(value.get(key), str)}


def validate_folder(data, folder_id, *, private=False, writable=False):
    if (data.get("id") != folder_id or data.get("mimeType") != FOLDER or data.get("trashed") is not False
            or writable and data.get("capabilities", {}).get("canAddChildren") is not True):
        raise ValueError("Drive folder missing, trashed or inaccessible")
    if private:
        acl = data.get("permissions")
        if not acl or any(p.get("type") not in ("user", "group") for p in acl):
            raise ValueError("Private media folder requires verifiable restricted access")


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def enroll(request, directory=PRIVATE):
    fields = ("mediaFolderId", "outputFolderId")
    sources = request.get("sourceFolderIds") or []
    if not isinstance(sources, list) or len(sources) > 100:
        raise ValueError("Invalid source folder list")
    ids = [request[key] for key in fields] + sources
    if not all(isinstance(v, str) and re.fullmatch(r"[a-zA-Z0-9_-]{8,200}", v) for v in ids):
        raise ValueError("Supply Drive folder IDs")
    if ids[0] == ids[1] or ids[0] in sources:
        raise ValueError("Use a separate private working folder")
    auth = token_data(request["authorization"].strip())
    os.umask(0o077)
    directory.mkdir(mode=0o700, exist_ok=True)
    if directory.is_symlink() or directory.stat().st_uid != os.getuid() or directory.stat().st_mode & 0o077:
        raise ValueError("Expected private worker directory")
    fd, path = tempfile.mkstemp(prefix="profile-", suffix=".conf", dir=directory)
    descriptor = None
    try:
        with os.fdopen(fd, "w") as profile:
            profile.write("[studio]\ntype = drive\nscope = drive\ntoken = " + json.dumps(auth) + "\n")
        # Let rclone refresh the token if necessary. Suppress provider diagnostics
        # since they can contain account metadata. Never enumerate customer files.
        subprocess.run(["rclone", "--config", path, "--drive-root-folder-id", ids[0], "lsjson",
                        "--stat", "studio:"], timeout=60, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        parsed = configparser.ConfigParser(interpolation=None)
        parsed.read(path)
        current = json.loads(parsed["studio"]["token"])["access_token"]
        opener = urllib.request.build_opener(NoRedirect())
        query = urllib.parse.urlencode({"supportsAllDrives": "true", "fields":
            "id,mimeType,trashed,permissions(type),capabilities(canAddChildren)"})
        for folder_id in dict.fromkeys(ids):
            url = f"https://www.googleapis.com/drive/v3/files/{folder_id}?{query}"
            req = urllib.request.Request(url, headers={"Authorization": "Bearer " + current})
            with opener.open(req, timeout=20) as response:
                validate_folder(json.load(response), folder_id, private=folder_id == ids[0], writable=folder_id in ids[:2])

        settings = dict(zip(fields, ids[:2]))
        settings.update(remote="studio", rcloneConfig=path, sourceFolderIds=sources,
                        lockDirectory=str(directory / "locks"))
        with tempfile.NamedTemporaryFile(mode="w", dir=directory, delete=False) as temporary:
            descriptor = Path(temporary.name)
            json.dump(settings, temporary)
            temporary.flush()
            os.fsync(temporary.fileno())
        # Existing jobs may still use the immediately preceding token path.
        os.replace(descriptor, directory / "config.json")
    except BaseException:
        Path(path).unlink(missing_ok=True)
        if descriptor:
            descriptor.unlink(missing_ok=True)
        raise


if __name__ == "__main__":
    try:
        if pwd.getpwuid(os.getuid()).pw_name != "vernatun-worker":
            raise ValueError("Run under the Studio service account")
        enroll(json.load(sys.stdin))
    except Exception:
        sys.exit("Drive enrollment failed. Check OAuth, folder IDs and sharing. Existing configuration was retained.")
    print("STUDIO_DRIVE_FOLDERS_VERIFIED")
