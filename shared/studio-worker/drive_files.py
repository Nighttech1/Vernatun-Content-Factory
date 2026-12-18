"""Trusted private Google Drive storage. Credentials are available only to this adapter."""
import configparser
import hashlib
from http.client import HTTPException
import json
import os
from pathlib import Path
import re
import shutil
import tempfile
import unicodedata
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import build_opener, HTTPRedirectHandler, Request

from runtime import checked_run, Failure, read_json, sha256

ID = re.compile(r"[A-Za-z0-9_-]{1,160}")
DIGEST = re.compile(r"[0-9a-f]{64}")
FILE_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,220}")
EXTENSIONS = {"image/jpeg":"jpg", "image/png":"png", "image/webp":"webp", "video/mp4": "mp4", "video/quicktime": "mov", "video/x-msvideo": "avi",
              "video/webm": "webm", "video/x-matroska": "mkv",
              "audio/mpeg": "mp3", "audio/mp3": "mp3", "audio/mp4": "m4a", "audio/x-m4a": "m4a",
              "audio/aac": "aac", "audio/wav": "wav", "audio/x-wav": "wav", "audio/vnd.wave": "wav",
              "audio/flac": "flac", "audio/x-flac": "flac", "audio/ogg": "ogg", "audio/opus": "opus",
              "audio/webm": "webm", "audio/x-matroska":"mka", "application/ogg": "ogg"}
MAX_SOURCE_BYTES = 8 * 1024**3
FILE_FIELDS = "id,name,size,mimeType,parents,trashed,md5Checksum,sha256Checksum,videoMediaMetadata"


class MissingRemoteFile(Failure):
    def __init__(self):
        super().__init__("drive_unavailable")


class DirectGoogleAPI(HTTPRedirectHandler):
    # Authorization is valid only for this origin. Never follow a provider redirect with it.
    def redirect_request(self, *args):
        return None


def file_name(kind, uid, checksum, ext):
    if kind not in ("source", "render") or not ID.fullmatch(uid) or not DIGEST.fullmatch(checksum) or ext not in EXTENSIONS.values():
        raise Failure("invalid_job")
    return f"{kind}-{uid}-{checksum}.{ext}"


def checked_receipt(receipt, digest, target=None):
    if not isinstance(receipt, dict) or not isinstance(receipt.get("driveId"), str):
        raise Failure("invalid_result")
    fid = receipt["driveId"]
    if (not ID.fullmatch(fid) or not DIGEST.fullmatch(digest) or receipt.get("sha256") != digest
            or receipt.get("downloadVerified") is not True or type(receipt.get("bytes")) is not int or receipt["bytes"] <= 0
            or receipt.get("driveUrl") not in (f"https://drive.google.com/file/d/{fid}/view", f"https://drive.google.com/open?id={fid}")
            or (target is not None and receipt.get("fileName") != target)):
        raise Failure("invalid_result")
    return {**receipt, "storage": "google-drive", "driveUrl": f"https://drive.google.com/file/d/{fid}/view"}


class Drive:
    def __init__(self, credentials, remote, folder, source_folders, guard, output_folder=None):
        self.credentials, self.remote, self.folder = credentials, remote, folder
        self.source_folders, self.guard = set(source_folders), guard
        self.output_folder = output_folder
        self.http = build_opener(DirectGoogleAPI())

    @classmethod
    def from_config(cls, guard):
        try:
            setting = Path(os.environ.get("STUDIO_DRIVE_CONFIG", "/var/lib/vernatun-worker-private/drive/config.json"))
            if not setting.is_absolute():
                raise ValueError()
            config = read_json(setting)
            credentials, remote = Path(config["rcloneConfig"]), config["remote"]
            folder, output = config["mediaFolderId"], config["outputFolderId"]
            approved_sources = config.get("sourceFolderIds", [])
            if (not credentials.is_absolute() or credentials.is_symlink() or not isinstance(approved_sources, list)
                    or len(approved_sources) > 100 or not all(isinstance(x, str) and ID.fullmatch(x)
                    for x in [remote, folder, output, *approved_sources]) or folder == output or folder in approved_sources):
                raise ValueError()
            result = cls(credentials, remote, folder, approved_sources, guard, output)
            if result._profile().get("type") != "drive":
                raise ValueError()
            # Triggers OAuth refresh by rclone without ever transporting a token in argv or logs.
            result._run("lsf", remote + ":", "--max-depth", "1", "--include", "/.studio-healthcheck")
            meta = result._meta(folder)
            if meta["mimeType"] != "application/vnd.google-apps.folder" or meta.get("trashed") is not False:
                raise ValueError()
            result._check_private(folder)
            return result
        except FileNotFoundError:
            raise Failure("drive_not_connected") from None
        except Failure as exc:
            if exc.code in {"disk_space", "cancelled", "timeout"}:
                raise
            raise Failure("drive_unavailable") from None
        except (KeyError, OSError, TypeError, ValueError, configparser.Error):
            raise Failure("drive_unavailable") from None

    def _profile(self):
        parsed = configparser.ConfigParser(interpolation=None)
        with self.credentials.open() as config:
            parsed.read_file(config)
        return parsed[self.remote]

    def _run(self, *args):
        return checked_run(["rclone", "--config", str(self.credentials), "--drive-root-folder-id", self.folder,
                            "--retries", "3", "--low-level-retries", "3", *map(str, args)],
                           "/", self.guard, timeout=1800, error="drive_unavailable")

    def _request(self, path, **params):
        self.guard()
        try:
            token = json.loads(self._profile()["token"])["access_token"]
            url = "https://www.googleapis.com/drive/v3/files" + path + "?" + urlencode(params)
            return self.http.open(Request(url, headers={"Authorization": "Bearer " + token}), timeout=20)
        except HTTPError as exc:
            if exc.code == 404:
                raise MissingRemoteFile() from None
            raise Failure("drive_unavailable") from None
        except (KeyError, OSError, HTTPException, TypeError, ValueError, configparser.Error):
            raise Failure("drive_unavailable") from None

    def _json(self, path, **params):
        try:
            with self._request(path, supportsAllDrives="true", **params) as response:
                return json.loads(response.read(256 * 1024))
        except (OSError, HTTPException, TypeError, ValueError):
            raise Failure("drive_unavailable") from None

    def _meta(self, fid):
        if not isinstance(fid, str) or not ID.fullmatch(fid):
            raise Failure("invalid_job")
        return self._json("/" + fid, fields=FILE_FIELDS)

    def _check_private(self, fid):
        page, found = "", False
        for _ in range(100):
            params = {"pageToken": page} if page else {}
            data = self._json("/" + fid + "/permissions", fields="nextPageToken,permissions(type)",
                              pageSize="100", **params)
            for acl in data.get("permissions", []):
                found = True
                if acl.get("type") not in {"user", "group"}:
                    raise Failure("drive_unavailable")
            page = data.get("nextPageToken")
            if not page:
                if not found:
                    raise Failure("drive_unavailable")
                return
        raise Failure("drive_unavailable")

    def _match(self, target):
        if not FILE_NAME.fullmatch(target):
            raise Failure("invalid_job")
        data = self._json("", q=f"'{self.folder}' in parents and name = '{target}' and trashed = false",
                          fields=f"nextPageToken,incompleteSearch,files({FILE_FIELDS})", pageSize="2",
                          includeItemsFromAllDrives="true")
        rows = data.get("files", [])
        if len(rows) > 1 or data.get("nextPageToken") or data.get("incompleteSearch"):
            raise Failure("drive_unavailable")
        if rows and (self.folder not in rows[0].get("parents", []) or rows[0].get("name") != target):
            raise Failure("drive_unavailable")
        return rows[0] if rows else None

    def _download(self, fid, size, dest=None):
        from contextlib import nullcontext
        if dest and (dest.exists() or dest.is_symlink()):
            raise Failure("invalid_job")
        if dest and shutil.disk_usage(dest.parent).free < size + int(os.environ.get("STUDIO_RESERVE_MIB", "768")) * 1024**2:
            raise Failure("disk_space")
        sha, md5, count = hashlib.sha256(), hashlib.md5(usedforsecurity=False), 0
        try:
            with self._request("/" + fid, alt="media", supportsAllDrives="true") as response, (
                    dest.open("xb") if dest else nullcontext()) as output:
                while chunk := response.read(1024**2):
                    self.guard()
                    count += len(chunk)
                    if count > size:
                        raise Failure("drive_unavailable")
                    sha.update(chunk)
                    md5.update(chunk)
                    if output is not None:
                        output.write(chunk)
            if count != size:
                raise Failure("drive_unavailable")
        except (OSError, HTTPException):
            raise Failure("drive_unavailable") from None
        return sha.hexdigest(), md5.hexdigest()

    def put(self, file, target, expected):
        self.guard()
        if not DIGEST.fullmatch(expected) or sha256(file) != expected:
            raise Failure("invalid_result")
        remote = self._match(target)
        if not remote:
            # Original uploads are stored under UUIDs without suffixes. A private
            # hardlink gives rclone the correct video MIME without a second byte copy.
            with tempfile.TemporaryDirectory(dir=file.parent) as staging:
                named = Path(staging) / target
                os.link(file, named)
                self._run("copyto", "--immutable", "--no-traverse", named, self.remote + ":" + target)
            remote = self._match(target)
        size = file.stat().st_size
        if not remote or not ID.fullmatch(remote.get("id", "")) or remote.get("size") != str(size):
            raise Failure("drive_unavailable")
        fid = remote["id"]
        self._check_private(fid)
        if self._download(fid, size)[0] != expected:
            raise Failure("drive_unavailable")
        return {"storage": "google-drive", "driveId": fid, "driveUrl": f"https://drive.google.com/file/d/{fid}/view",
                "sha256": expected, "bytes": size, "fileName": target, "downloadVerified": True}

    def get(self, receipt, expected, target, dest):
        receipt = checked_receipt(receipt, expected, target)
        fid = receipt["driveId"]
        meta = self._meta(fid)
        if (self.folder not in meta.get("parents", []) or meta.get("trashed") is not False
                or meta.get("size") != str(receipt["bytes"])):
            raise Failure("drive_unavailable")
        self._check_private(fid)
        if self._download(fid, receipt["bytes"], dest)[0] != expected:
            raise Failure("drive_unavailable")

    def verify_delivered(self, receipt, expected):
        receipt = checked_receipt(receipt, expected)
        fid = receipt["driveId"]
        meta = self._meta(fid)
        if (self.output_folder not in meta.get("parents", []) or meta.get("trashed") is not False
                or meta.get("size") != str(receipt["bytes"]) or self._download(fid, receipt["bytes"])[0] != expected):
            raise Failure("drive_unavailable")
        return receipt

    def _approved_source_parent(self, parents):
        # Walk the single-parent tree, bounded even for a malformed provider response.
        seen = set()
        for _ in range(12):
            if not isinstance(parents, list) or len(parents) != 1:
                return False
            folder = parents[0]
            if not isinstance(folder, str) or not ID.fullmatch(folder) or folder in seen or folder == self.folder:
                return False
            if folder in self.source_folders:
                return True
            seen.add(folder)
            try:
                meta = self._meta(folder)
            except MissingRemoteFile:
                return False
            if meta.get("trashed") is not False or meta.get("mimeType") != "application/vnd.google-apps.folder":
                return False
            parents = meta.get("parents")
        return False

    def find_source_folder(self, name, *, under=None):
        """Match direct project folders only. Never place user text in a Drive query."""
        def norm(value):
            return " ".join(unicodedata.normalize("NFC", value).casefold().split())
        if not isinstance(name, str) or not 1 <= len(name) <= 200 or not norm(name):
            raise Failure("invalid_job")
        matches = set()
        kind = "application/vnd.google-apps.folder"
        if under is not None and not self._approved_source_parent([under]):
            raise Failure("drive_source_invalid")
        for root in ([under] if under else sorted(self.source_folders)):
            if root in (self.folder, self.output_folder) or not ID.fullmatch(root):
                raise Failure("drive_source_invalid")
            try:
                parent = self._meta(root)
            except MissingRemoteFile:
                raise Failure("drive_source_invalid") from None
            if parent.get("trashed") is not False or parent.get("mimeType") != kind:
                raise Failure("drive_source_invalid")
            token = None
            for _ in range(16):
                data = self._json("", q=f"'{root}' in parents and trashed = false and mimeType = '{kind}'",
                                  fields="nextPageToken,incompleteSearch,files(id,name,parents,mimeType,trashed)",
                                  pageSize="100", includeItemsFromAllDrives="true",
                                  **({"pageToken":token} if token else {}))
                if data.get("incompleteSearch"):
                    raise Failure("drive_unavailable")
                for row in data.get("files", []):
                    fid = row.get("id")
                    if (not isinstance(fid, str) or not ID.fullmatch(fid) or row.get("parents") != [root]
                            or row.get("trashed") is not False or row.get("mimeType") != kind
                            or not isinstance(row.get("name"), str)):
                        raise Failure("drive_source_invalid")
                    if fid not in (self.folder, self.output_folder) and norm(row["name"]) == norm(name):
                        matches.add(fid)
                token = data.get("nextPageToken")
                if not token:
                    break
            else:
                raise Failure("drive_folder_ambiguous")
        if not matches:
            raise Failure("drive_folder_missing")
        if len(matches) != 1:
            raise Failure("drive_folder_ambiguous")
        return matches.pop()

    def list_source_folder(self, fid):
        try:
            folder = self._meta(fid)
        except MissingRemoteFile:
            raise Failure("drive_source_invalid") from None
        if (folder.get("mimeType") != "application/vnd.google-apps.folder" or folder.get("trashed") is not False
                or not self._approved_source_parent([fid])):
            raise Failure("drive_source_invalid")
        mime_filter = " or ".join(f"mimeType = '{mime}'" for mime in EXTENSIONS)
        files = {}
        token = None
        for _ in range(16):
            params = {"pageToken": token} if token else {}
            data = self._json("", q=f"'{fid}' in parents and trashed = false and ({mime_filter})",
                              fields="nextPageToken,incompleteSearch,files(id,name,mimeType,parents,trashed)",
                              orderBy="name", pageSize="33", includeItemsFromAllDrives="true", **params)
            if data.get("incompleteSearch"):
                raise Failure("drive_unavailable")
            for item in data.get("files", []):
                child = item.get("id")
                if (item.get("parents") != [fid] or item.get("trashed") is not False
                        or item.get("mimeType") not in EXTENSIONS or not isinstance(child,str) or not ID.fullmatch(child)):
                    raise Failure("drive_source_invalid")
                files[child] = {"id":child, "name":str(item.get("name") or "Исходник")[:200]}
            if len(files) > 32:
                raise Failure("drive_folder_limit")
            token = data.get("nextPageToken")
            if not token:
                if not files:
                    raise Failure("drive_folder_empty")
                return list(files.values())
        raise Failure("drive_folder_limit")

    def import_source(self, fid, dest):
        try:
            meta = self._meta(fid)
        except MissingRemoteFile:
            raise Failure("drive_source_invalid") from None
        if (meta.get("trashed") is not False or not self._approved_source_parent(meta.get("parents"))
                or meta.get("mimeType") not in EXTENSIONS):
            raise Failure("drive_source_invalid")
        try:
            size = int(meta["size"])
        except (KeyError, TypeError, ValueError):
            raise Failure("drive_source_invalid") from None
        if not 0 < size <= MAX_SOURCE_BYTES:
            raise Failure("drive_source_invalid")
        sha, md5 = self._download(fid, size, dest)
        verified = meta["sha256Checksum"] == sha if meta.get("sha256Checksum") else meta.get("md5Checksum") == md5
        if not verified or self._meta(fid).get("parents") != meta.get("parents"):
            raise Failure("drive_source_invalid")
        return {"name": meta["name"], "mime": meta["mimeType"], "size": size, "sha256": sha}
