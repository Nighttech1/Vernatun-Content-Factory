"""Enroll a Drive profile as the private Studio worker. Input comes from secure stdin."""
import base64
import configparser
import getpass
import warnings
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


def resolve_folders(get_json, media, output, sources):
    if media and sources is not None:
        return media, sources
    parent = get_json("/" + output, fields="parents").get("parents", [])
    if len(parent) != 1 or not re.fullmatch(r"[a-zA-Z0-9_-]{8,200}", parent[0]):
        raise ValueError("Cannot identify the reels folder")
    def sibling(name):
        result = get_json("", q=f"'{parent[0]}' in parents and name='{name}' and trashed=false and mimeType='{FOLDER}'",
                          fields="nextPageToken,files(id)", pageSize="2", includeItemsFromAllDrives="true")
        matches = result.get("files", [])
        if len(matches) != 1 or result.get("nextPageToken"):
            raise ValueError("Expected a single " + name + " folder alongside output")
        value = matches[0]["id"]
        if not re.fullmatch(r"[a-zA-Z0-9_-]{8,200}", value):
            raise ValueError("Invalid sibling ID")
        return value
    return media or sibling("studio-media"), sources if sources is not None else [sibling("incoming")]


def enroll(request, directory=PRIVATE):
    fields = ("mediaFolderId", "outputFolderId")
    supplied_sources = request.get("sourceFolderIds")
    sources = [] if supplied_sources is None else supplied_sources
    if not isinstance(sources, list) or len(sources) > 100:
        raise ValueError("Invalid source folder list")
    media = request.get("mediaFolderId")
    output = request["outputFolderId"]
    ids = ([media] if media else []) + [output] + sources
    if not all(isinstance(v, str) and re.fullmatch(r"[a-zA-Z0-9_-]{8,200}", v) for v in ids):
        raise ValueError("Supply Drive folder IDs")
    if media and (media == output or media in sources):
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
        subprocess.run(["rclone", "--config", path, "--drive-root-folder-id", media or output, "lsjson",
                        "--stat", "studio:"], timeout=60, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        parsed = configparser.ConfigParser(interpolation=None)
        parsed.read(path)
        current = json.loads(parsed["studio"]["token"])["access_token"]
        opener = urllib.request.build_opener(NoRedirect())
        def get_json(path, **params):
            query = urllib.parse.urlencode({"supportsAllDrives": "true", **params})
            url = "https://www.googleapis.com/drive/v3/files" + path + "?" + query
            req = urllib.request.Request(url, headers={"Authorization": "Bearer " + current})
            with opener.open(req, timeout=20) as response:
                return json.load(response)

        media, sources = resolve_folders(get_json, media, output, supplied_sources)
        if media == output or media in sources:
            raise ValueError("Use a separate private working folder")
        ids = [media, output] + sources
        for folder_id in dict.fromkeys(ids):
            details = get_json("/" + folder_id, fields="id,mimeType,trashed,permissions(type),capabilities(canAddChildren)")
            validate_folder(details, folder_id, private=folder_id == media, writable=folder_id in ids[:2])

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


def authorize_with_tunnel():
    # Only the loopback URL is displayed. rclone writes its renewable token to stdout.
    link_pattern = re.compile(r"http://(?:127\.0\.0\.1|localhost):53682/auth\?state=[A-Za-z0-9_~%.-]+")
    process = subprocess.Popen(["rclone", "authorize", "drive", "--auth-no-open-browser", "--config", "/dev/null"],
                               stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    token = None
    try:
        for line in process.stdout:
            link = link_pattern.search(line)
            if link:
                print("Откройте в браузере компьютера, с которого запущен SSH: " + link[0], flush=True)
                continue
            try:
                parsed = token_data(line.strip())
            except (ValueError, KeyError, TypeError):
                continue
            token = json.dumps(parsed)
        if process.wait() != 0 or not token:
            raise ValueError("Google authorization was not completed")
        return token
    finally:
        if process.poll() is None:
            process.terminate()
            process.wait()


def console_request(tunnel=False):
    if not sys.stdin.isatty():
        raise ValueError("Open an interactive Ubuntu terminal")
    if tunnel:
        return {"authorization": authorize_with_tunnel(), "outputFolderId": "1c11_x2x6OgU2x0Vjm0cMhA3MsKf9P0-9"}
    print('На компьютере с браузером выполните rclone authorize "drive" и подтвердите вход в Google.')
    print("Скопируйте только результат между маркерами rclone и вставьте его в эту консоль.")
    with warnings.catch_warnings():
        warnings.simplefilter("error", getpass.GetPassWarning)
        auth = getpass.getpass("Результат авторизации (ввод скрыт): ")
    return {"authorization": auth, "outputFolderId": "1c11_x2x6OgU2x0Vjm0cMhA3MsKf9P0-9"}


if __name__ == "__main__":
    try:
        if pwd.getpwuid(os.getuid()).pw_name != "vernatun-worker":
            raise ValueError("Run under the Studio service account")
        if sys.argv[1:] in (["--console"], ["--tunnel"]):
            request = console_request(tunnel=sys.argv[1] == "--tunnel")
        elif not sys.argv[1:]:
            request = json.load(sys.stdin)
        else:
            sys.exit("Usage: connect-drive.py [--console | --tunnel]")
        enroll(request)
    except (KeyboardInterrupt, EOFError):
        sys.exit("Подключение отменено.")
    except Exception:
        sys.exit("Drive enrollment failed. Check OAuth, folder IDs and sharing. Existing configuration was retained.")
    print("STUDIO_DRIVE_FOLDERS_VERIFIED")
