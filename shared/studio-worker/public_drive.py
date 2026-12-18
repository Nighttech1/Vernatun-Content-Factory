"""Anonymous Google Drive source reads. No Studio credentials, uploads or arbitrary URLs."""
import base64
from contextlib import contextmanager
import hashlib
from html.parser import HTMLParser
from http.client import HTTPException
import os
import re
import shutil
import unicodedata
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import build_opener

from drive_files import DirectGoogleAPI, Drive, EXTENSIONS, ID, MAX_SOURCE_BYTES, checked_receipt
from runtime import Failure

DOWNLOAD = "https://drive.usercontent.google.com/download"
MEDIA = set(EXTENSIONS.values()) | {"jpeg", "m4v", "oga"}
MAX_PAGE = 4 * 1024**2


def source_reader(guard):
    try:
        return Drive.from_config(guard)
    except Failure as exc:
        if exc.code != "drive_not_connected":
            raise
        return PublicDrive(guard)


class Listing(HTMLParser):
    """Parse direct file and folder links in the Google embedded folder view."""
    def __init__(self):
        super().__init__()
        self.files = {}
        self.folders = {}
        self.directory = None
        self.link = None
        self.title = False

    def handle_starttag(self, tag, attrs):
        if tag == "title":
            self.title = True
        if tag == "a":
            self.link = re.fullmatch(r"https://drive\.google\.com/file/d/([\w-]{1,160})/view(?:\?.*)?",
                                     dict(attrs).get("href") or "", re.ASCII)
            self.directory = re.fullmatch(r"https://drive\.google\.com/(?:drive/(?:u/\d+/)?)?folders/([\w-]{1,160})/?(?:\?.*)?",
                                          dict(attrs).get("href") or "", re.ASCII)
            self.label = []

    def handle_data(self, data):
        if self.link or self.directory:
            self.label.append(data)

    def handle_endtag(self, tag):
        if tag == "a" and self.directory:
            self.folders[self.directory[1]] = "".join(self.label).strip()
            self.directory = None
        if tag == "a" and self.link:
            name = "".join(self.label).strip()
            fid = self.link[1]
            self.link = None
            if name.rpartition(".")[2].lower() in MEDIA:
                self.files[fid] = {"id": fid, "name": name[:200]}
                if len(self.files) > 32:
                    raise Failure("drive_folder_limit")


class DownloadForm(HTMLParser):
    """Large files can require a second GET to the same endpoint."""
    def __init__(self):
        super().__init__()
        self.active = False
        self.fields = {}

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "form":
            self.active = attrs.get("id") == "download-form" and attrs.get("action") == DOWNLOAD
        if self.active and tag == "input" and attrs.get("name") in ("id", "confirm", "uuid", "at"):
            self.fields[attrs["name"]] = attrs.get("value")

    def handle_endtag(self, tag):
        if tag == "form":
            self.active = False


class PublicDrive:
    def __init__(self, guard):
        self.guard = guard
        self.http = build_opener(DirectGoogleAPI())

    @contextmanager
    def _read(self, url):
        self.guard()
        try:
            with self.http.open(url, timeout=45) as response:
                if response.status != 200:
                    raise Failure("drive_unavailable")
                yield response
        except HTTPError as exc:
            exc.close()
            if exc.code == 429 or exc.code >= 500:
                raise Failure("drive_unavailable") from None
            raise Failure("drive_public_access") from None
        except (OSError, HTTPException):
            raise Failure("drive_unavailable") from None

    @staticmethod
    def _parse(response, parser):
        page = response.read(MAX_PAGE + 1)
        if len(page) > MAX_PAGE:
            raise Failure("drive_folder_limit")
        parser.feed(page.decode("utf-8", "replace"))
        parser.close()
        return parser

    def _listing(self, fid):
        if not isinstance(fid, str) or not ID.fullmatch(fid):
            raise Failure("invalid_job")
        with self._read("https://drive.google.com/embeddedfolderview?id=" + fid) as response:
            view = self._parse(response, Listing())
        if not view.title:
            raise Failure("drive_public_access")
        return view

    def find_source_folder(self, name, *, under):
        if not under:
            raise Failure("drive_not_connected")
        def norm(value):
            return " ".join(unicodedata.normalize("NFC", value).casefold().split())
        if not isinstance(name,str) or not 1 <= len(name) <= 200 or not norm(name):
            raise Failure("invalid_job")
        folders = self._listing(under).folders
        matches = [fid for fid,title in folders.items() if norm(title) == norm(name)]
        if not matches:
            raise Failure("drive_folder_missing")
        if len(matches) > 1:
            raise Failure("drive_folder_ambiguous")
        return matches[0]

    def list_source_folder(self, fid):
        view = self._listing(fid)
        if not view.files:
            raise Failure("drive_folder_empty")
        return list(view.files.values())

    def import_source(self, fid, dest):
        if not isinstance(fid, str) or not ID.fullmatch(fid):
            raise Failure("invalid_job")
        params = {"id": fid, "export": "download", "confirm": "t"}
        for attempt in range(2):
            with self._read(DOWNLOAD + "?" + urlencode(params)) as response:
                if response.headers.get_content_type() != "text/html":
                    return self._copy(response, dest, fid)
                fields = self._parse(response, DownloadForm()).fields
                if attempt or fields.get("id") != fid or fields.get("confirm") != "t" or not fields.get("uuid"):
                    raise Failure("drive_public_access")
                params.update(fields)

    def _copy(self, response, dest, fid):
        mime = response.headers.get_content_type()
        name = response.headers.get_filename() or fid
        if mime not in EXTENSIONS and mime != "application/octet-stream":
            raise Failure("drive_source_invalid")
        length = response.headers.get("Content-Length")
        if length is not None and (not length.isdecimal() or len(length) > 12 or not 0 < int(length) <= MAX_SOURCE_BYTES):
            raise Failure("drive_source_invalid")
        reserve = int(os.environ.get("STUDIO_RESERVE_MIB", "768")) * 1024**2
        digest, md5 = hashlib.sha256(), hashlib.md5(usedforsecurity=False)
        size = 0
        with dest.open("xb") as output:
            while chunk := response.read(1024**2):
                self.guard()
                if shutil.disk_usage(dest.parent).free < reserve + (int(length) - size if length else len(chunk)):
                    raise Failure("disk_space")
                size += len(chunk)
                if size > MAX_SOURCE_BYTES:
                    raise Failure("drive_source_invalid")
                output.write(chunk)
                digest.update(chunk)
                md5.update(chunk)
        checksum = re.search(r"md5=([^, ]+)", response.headers.get("X-Goog-Hash", ""))
        if (not size or (length and size != int(length))
                or (checksum and checksum[1] != base64.b64encode(md5.digest()).decode())):
            raise Failure("drive_unavailable")
        return {"name": name[:200], "mime": mime, "size": size, "sha256": digest.hexdigest()}

    @staticmethod
    def receipt(fid, asset, target):
        return checked_receipt({"driveId": fid, "driveUrl": f"https://drive.google.com/file/d/{fid}/view",
                                "publicSource": True, "downloadVerified": True, "fileName": target,
                                "sha256": asset["sha256"], "bytes": asset["size"]}, asset["sha256"], target)

    def get(self, receipt, expected, target, dest):
        receipt = checked_receipt(receipt, expected, target)
        current = self.import_source(receipt["driveId"], dest)
        if current["sha256"] != expected or current["size"] != receipt["bytes"]:
            dest.unlink()
            raise Failure("drive_public_changed")
