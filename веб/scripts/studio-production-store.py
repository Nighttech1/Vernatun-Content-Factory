"""Authenticated Node routes invoke this local store using JSON on stdin."""
import base64
import contextlib
import datetime as dt
import fcntl
import hashlib
import json
import math
import mimetypes
import os
from pathlib import Path
import re
import resource
import shutil
import sqlite3
import stat
import subprocess
import sys
import tempfile
import time
from urllib.parse import quote
from uuid import NAMESPACE_URL, uuid4, uuid5

if str(Path(__file__).resolve().parent) not in sys.path:
    sys.path.insert(0, str(Path(__file__).resolve().parent))
import studio_reel_story as story
import studio_chat_folder


ROOT = Path(os.environ.get("STUDIO_PRODUCTION_ROOT", "/var/lib/vernatun-content")).resolve()
REPO = Path(os.environ.get("STUDIO_REPO_ROOT", Path.cwd().parent))
CHUNK = 768 * 1024
QUOTA = int(os.getenv("STUDIO_QUOTA_BYTES") or 100 * 1024 ** 3)
RESERVE = int(os.getenv("STUDIO_MIN_FREE_BYTES") or 1024 ** 3)
# Voice admission leaves room for the worker's bounded PCM workspace as well as the system floor.
DICTATION_ADMISSION_BYTES = 160 * 1024**2
TERMINAL = {"failed", "cancelled", "waiting_material", "succeeded"}
SAFE_NAME = re.compile(r"^[\w .()-]{1,120}$", re.ASCII)
DRIVE_ID = re.compile(r"^[A-Za-z0-9_-]{1,160}$")
HASH = re.compile(r"^[0-9a-f]{64}$")


class Problem(Exception):
    def __init__(self, code, status):
        self.code, self.status = code, status


def require(value, code="job_not_ready", status=409):
    if not value:
        raise Problem(code, status)


def stamp():
    return dt.datetime.now(dt.timezone.utc).isoformat().replace("+00:00", "Z")


def encoded(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


REEL_EDITOR_FORMATS = {"custom-reels", "youtube-shorts"}


def catalog():
    with (REPO / "shared/studio-production/catalog.json").open() as file:
        data = json.load(file)
    indexed = {entry["id"]: entry for entry in data["formats"]}
    data["formats"] = [{**indexed[entry["workflow"]], **entry} if "workflow" in entry else entry for entry in data["formats"]]
    return data


def format_spec(value, *, historical=False):
    data = catalog()
    for entry in data["formats"] + (data.get("archivedFormats", []) if historical else []):
        if value == entry["id"] or value in entry.get("moduleIds", []):
            return entry
    raise Problem("invalid_format", 422)


def db_open():
    private = ROOT / "web"
    private.mkdir(mode=0o700, parents=True, exist_ok=True)
    db = sqlite3.connect(private / "studio.sqlite3", timeout=20)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA journal_mode=WAL")
    db.executescript("""
    CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, token TEXT NOT NULL, expires TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS playback(review TEXT PRIMARY KEY, render TEXT NOT NULL, sha TEXT NOT NULL, recorded TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS cards(id TEXT PRIMARY KEY, format TEXT NOT NULL, title TEXT NOT NULL, brief TEXT NOT NULL, links TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS reel_archives(
        card TEXT PRIMARY KEY REFERENCES cards(id), url TEXT NOT NULL, phase TEXT NOT NULL,
        fingerprint TEXT NOT NULL, manifest TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS assets(id TEXT PRIMARY KEY, card TEXT NOT NULL, info TEXT NOT NULL, size INTEGER NOT NULL, uploaded INTEGER NOT NULL DEFAULT 0, digest TEXT, metadata TEXT, touched REAL NOT NULL);
    CREATE TABLE IF NOT EXISTS reel_input_folder(singleton INTEGER PRIMARY KEY CHECK(singleton=1), folder TEXT, revision INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS drive_transfers(asset TEXT PRIMARY KEY, receipt TEXT, cleaned INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS upload_chunks(asset TEXT, offset INTEGER, size INTEGER, sha TEXT NOT NULL, PRIMARY KEY(asset,offset));
    CREATE TABLE IF NOT EXISTS card_design(card TEXT PRIMARY KEY REFERENCES cards(id) ON DELETE CASCADE, styles TEXT NOT NULL, guide TEXT);
    CREATE TABLE IF NOT EXISTS reel_post_tags(id TEXT PRIMARY KEY,tags TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS reel_card_tags(card TEXT PRIMARY KEY REFERENCES cards(id) ON DELETE CASCADE,tags TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS reel_gallery_removed(kind TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY(kind,id));
    CREATE TABLE IF NOT EXISTS reel_publication_reviews(card TEXT PRIMARY KEY REFERENCES cards(id) ON DELETE CASCADE, payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS reel_draft_sources(card TEXT PRIMARY KEY,ref TEXT NOT NULL,title TEXT NOT NULL,url TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS reel_shoot_plans(card TEXT PRIMARY KEY, revision INTEGER NOT NULL, script TEXT NOT NULL, shots TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS reel_draft_chat_archive(card TEXT NOT NULL,id TEXT NOT NULL,turn TEXT NOT NULL,PRIMARY KEY(card,id));
    CREATE INDEX IF NOT EXISTS assets_card ON assets(card);
    CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,card TEXT NOT NULL,type TEXT NOT NULL, notes TEXT NOT NULL, created TEXT NOT NULL, payload TEXT NOT NULL, approved INTEGER NOT NULL DEFAULT 0, parent TEXT, state TEXT);
    CREATE INDEX IF NOT EXISTS jobs_card ON jobs(card,created);
    CREATE TABLE IF NOT EXISTS requests(card TEXT NOT NULL,id TEXT NOT NULL,signature TEXT NOT NULL,result TEXT NOT NULL,PRIMARY KEY(card,id));
    """)
    story.schema(db)
    return db


def store_directory_mode(root, shared_mode):
    """A single-owner Studio fixture needs no shared-group inheritance."""
    if root.parent == Path("/scratch/tmp-build") and root.name.startswith("vernatun-studio-"):
        info = root.lstat()
        if info.st_uid == os.geteuid() and info.st_mode == 0o40700:
            return 0o700
    return shared_mode


def directory(path):
    if path == ROOT:
        return
    directory(path.parent)
    shared_mode = 0o2750 if path.is_relative_to(ROOT / "cards") else 0o2770
    path.mkdir(mode=store_directory_mode(ROOT, shared_mode), exist_ok=True)
    require(not path.is_symlink() and path.is_dir(), "studio_unavailable", 503)


def atomic_json(path, obj):
    directory(path.parent)
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix=".tmp-", delete=False) as f:
        try:
            os.fchmod(f.fileno(), 0o640)
            f.write(encoded(obj).encode())
            f.flush()
            os.fsync(f.fileno())
        except BaseException:
            Path(f.name).unlink(missing_ok=True)
            raise
    try:
        os.replace(f.name, path)
        fd = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    finally:
        Path(f.name).unlink(missing_ok=True)


def regular_json(path):
    if not path.exists():
        return None
    require(path.resolve() == path, "invalid_worker_result", 503)
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as file:
        s = os.fstat(fd)
        require(stat.S_ISREG(s.st_mode) and s.st_size <= 256 * 1024, "invalid_worker_result", 503)
        data = json.load(file)
        require(isinstance(data, dict), "invalid_worker_result", 503)
        return data


def card_row(db, id):
    row = db.execute("SELECT * FROM cards WHERE id=?", (id,)).fetchone()
    require(row, "not_found", 404)
    return row


def row_by_id(db, table, card_id, id):
    row = db.execute(f"SELECT * FROM {table} WHERE card=? AND id=?", (card_id, id)).fetchone()
    require(row, "not_found", 404)
    return row


def asset_dir(card, id):
    return ROOT / "cards" / card / "assets" / id


def valid_drive(receipt, digest=None, size=None):
    if not isinstance(receipt, dict):
        return False
    id = receipt.get("driveId")
    return (isinstance(id, str) and DRIVE_ID.fullmatch(id) and receipt.get("driveUrl") == f"https://drive.google.com/file/d/{id}/view"
            and receipt.get("storage") == "google-drive" and receipt.get("downloadVerified") is True
            and type(receipt.get("bytes")) is int and receipt["bytes"] > 0 and HASH.fullmatch(str(receipt.get("sha256")))
            and (digest is None or receipt["sha256"] == digest) and (size is None or receipt["bytes"] == size))


def asset_view(row):
    info = json.loads(row["info"])
    view = {**info, "id": row["id"], "size": row["size"], "sha256": row["digest"], "metadata": json.loads(row["metadata"] or "{}")}
    if not info.get("driveVideo"):
        view["url"] = f'/api/studio-production/cards/{row["card"]}/assets/{row["id"]}'
    return view


def upload_view(row):
    info = json.loads(row["info"])
    return {**info, "id": row["id"], "size": row["size"], "offset": row["uploaded"], "complete": bool(row["digest"]),
            "chunkSize": CHUNK, **({"asset": asset_view(row)} if row["digest"] else {})}


def probe_limits():
    resource.setrlimit(resource.RLIMIT_CPU, (35, 35))
    resource.setrlimit(resource.RLIMIT_AS, (768 * 1024 ** 2, 768 * 1024 ** 2))
    resource.setrlimit(resource.RLIMIT_NOFILE, (64, 64))


def probe(file, role):
    # No manifests or network protocols. MOV external data references stay disabled.
    formats = "png_pipe" if role == "background" else "mov,matroska,webm,avi,wav,mp3,ogg,flac,aac,jpeg_pipe,png_pipe,webp_pipe"
    args = ["ffprobe", "-v", "error", "-max_streams", "64", "-format_whitelist", formats, "-protocol_whitelist", "file",
            "-show_entries", "format=format_name,duration:stream=codec_type,codec_name,width,height,avg_frame_rate", "-of", "json", str(file)]
    try:
        proc = subprocess.run(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=40, preexec_fn=probe_limits)
    except FileNotFoundError:
        raise Problem("probe_unavailable", 503)
    except subprocess.TimeoutExpired:
        raise Problem("invalid_media", 422)
    require(proc.returncode == 0 and len(proc.stdout) <= 512 * 1024, "invalid_media", 422)
    doc = json.loads(proc.stdout)
    formats = set(doc.get("format", {}).get("format_name", "").split(","))
    streams = doc.get("streams", [])
    video = next((s for s in streams if s.get("codec_type") == "video"), {})
    audio = next((s for s in streams if s.get("codec_type") == "audio"), {})
    require(video or audio, "invalid_media", 422)
    metadata = {}
    try:
        duration = float(doc["format"]["duration"])
        if math.isfinite(duration) and duration >= 0:
            metadata["duration"] = duration
    except (ValueError, KeyError, TypeError):
        pass
    if role == "background":
        # PNG-only, with a bounded pixel count for subsequent composition.
        require("png_pipe" in formats and video.get("codec_name") == "png" and
                0 < video.get("width",0) * video.get("height",0) <= 50_000_000, "invalid_media", 422)
        return {"width":video["width"],"height":video["height"]}, "image/png"
    for name,codec,mime in (("jpeg_pipe","mjpeg","image/jpeg"),("png_pipe","png","image/png"),("webp_pipe","webp","image/webp")):
        if name in formats:
            require(role in ("footage","reference") and len(streams)==1 and video.get("codec_name")==codec
                    and 0<video.get("width",0)*video.get("height",0)<=50_000_000,"invalid_media",422)
            return {"width":video["width"],"height":video["height"],"hasAudio":False},mime
    if video:
        metadata.update(videoCodec=video["codec_name"], width=video["width"], height=video["height"])
        num, _, den = video.get("avg_frame_rate", "0/0").partition("/")
        if den.isdigit() and num.isdigit() and int(den):
            metadata["fps"] = round(int(num) / int(den), 4)
    if audio:
        metadata["audioCodec"] = audio["codec_name"]
    mime = ("video/mp4" if video else "audio/mp4") if "mov" in formats else {
        "wav": "audio/wav", "mp3": "audio/mpeg", "ogg": "audio/ogg", "flac": "audio/flac", "aac": "audio/aac",
        "avi": "video/x-msvideo", "matroska": "video/webm" if video else "audio/webm"
    }.get(next((name for name in ("wav","mp3","ogg","flac","aac","avi","matroska") if name in formats), ""), "application/octet-stream")
    return metadata, mime


def create_upload(db, c, p):
    size = p["size"]
    require(not p["name"].lower().endswith(".zip") and p["mime"] not in {"application/zip", "application/x-zip-compressed"}, "source_archive_unsupported", 415)
    require(0 < size <= 8 * 1024 ** 3, "invalid_parameters", 422)
    abandoned = db.execute("SELECT * FROM assets WHERE digest IS NULL AND json_extract(info,'$.sourceDriveId') IS NULL AND touched<?", (time.time() - 7 * 86400,)).fetchall()
    for row in abandoned:
        # A live append holds a file lock. Never erase an original or a complete validated upload.
        lock = asset_dir(row["card"], row["id"]) / ".upload.lock"
        if lock.exists():
            with lock.open("a") as f:
                try:
                    fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError:
                    continue
                (lock.parent / "partial").unlink(missing_ok=True)
                if (lock.parent / "original").exists():
                    continue
        db.execute("DELETE FROM upload_chunks WHERE asset=?", (row["id"],))
        db.execute("DELETE FROM assets WHERE id=? AND digest IS NULL", (row["id"],))
    total, pending = db.execute("SELECT COALESCE(SUM(size),0),COALESCE(SUM(size-uploaded),0) FROM assets WHERE json_extract(info,'$.driveVideo') IS NULL AND card NOT IN (SELECT card FROM reel_archives)").fetchone()
    require(total + size <= QUOTA, "limit_reached", 507)
    require(shutil.disk_usage(ROOT).free >= pending + size + RESERVE, "disk_space", 507)
    require(db.execute("SELECT COUNT(*) FROM assets WHERE card=?", (c["id"],)).fetchone()[0] < 256, "limit_reached", 409)
    id = str(uuid4())
    info = {k: p[k] for k in ("name", "mime", "role", "comment", "rights") if k in p}
    if info["role"] == "background":
        require(info["mime"] in {"image/png","application/octet-stream"} and size <= 128*1024**2, "invalid_media", 422)
    require(info["role"] != "music" or str(info.get("rights", "")).strip(), "music_rights_required", 422)
    directory(asset_dir(c["id"], id))
    db.execute("INSERT INTO assets(id,card,info,size,touched) VALUES(?,?,?,?,?)", (id, c["id"], encoded(info), size, time.time()))
    return upload_view(row_by_id(db, "assets", c["id"], id))


def update_file(db, card, id, p):
    row = row_by_id(db, "assets", card, id)
    if json.loads(row["info"]).get("sourceDriveId"):
        require(p["op"] == "uploadStatus", "offset_conflict",409)
        return upload_view(row)
    folder = asset_dir(card, id)
    require(folder.resolve() == folder, "not_found", 404)
    with (folder / ".upload.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        row = row_by_id(db, "assets", card, id)
        size = row["size"]
        original, partial = folder / "original", folder / "partial"
        if row["digest"]:
            if p["op"] == "append":
                data = base64.b64decode(p["bytes"], validate=True)
                require(0 < len(data) <= CHUNK and 0 <= p["offset"] <= size - len(data), "offset_conflict", 409)
                if original.exists():
                    with original.open("rb") as f:
                        f.seek(p["offset"])
                        require(f.read(len(data)) == data, "offset_conflict", 409)
                else:
                    replay = db.execute("SELECT size,sha FROM upload_chunks WHERE asset=? AND offset=?", (id,p["offset"])).fetchone()
                    require(replay and replay["size"] == len(data) and replay["sha"] == hashlib.sha256(data).hexdigest(), "offset_conflict",409)
            return upload_view(row)
        if p["op"] == "append":
            data = base64.b64decode(p["bytes"], validate=True)
            offset = p["offset"]
            require(0 < len(data) <= CHUNK and offset >= 0 and offset + len(data) <= size, "invalid_parameters", 422)
            if offset != row["uploaded"]:
                # An ACK may be lost: replay only identical already-committed bytes.
                require(offset + len(data) <= row["uploaded"], "offset_conflict", 409)
                with (original if original.exists() else partial).open("rb") as f:
                    f.seek(offset)
                    require(f.read(len(data)) == data, "offset_conflict", 409)
            else:
                with os.fdopen(os.open(partial, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o640), "r+b") as f:
                    f.seek(offset)
                    f.write(data)
                    f.truncate()
                    f.flush()
                    os.fsync(f.fileno())
                with db:
                    db.execute("INSERT OR REPLACE INTO upload_chunks VALUES(?,?,?,?)", (id,offset,len(data),hashlib.sha256(data).hexdigest()))
                    db.execute("UPDATE assets SET uploaded=?,touched=? WHERE id=?", (offset + len(data), time.time(), id))
        row = row_by_id(db, "assets", card, id)
        if row["uploaded"] == size:
            source = original if original.exists() else partial
            try:
                metadata, mime = probe(source, json.loads(row["info"])["role"])
            except Problem as e:
                if e.code == "invalid_media":
                    with db:
                        db.execute("DELETE FROM upload_chunks WHERE asset=?", (id,))
                        db.execute("DELETE FROM assets WHERE id=? AND digest IS NULL", (id,))
                    partial.unlink(missing_ok=True)
                    (folder / ".upload.lock").unlink(missing_ok=True)
                    with contextlib.suppress(OSError):
                        folder.rmdir()
                raise
            with source.open("rb") as f:
                digest = hashlib.file_digest(f, "sha256").hexdigest() if hasattr(hashlib, "file_digest") else file_hash(f)
            if source == partial:
                os.replace(partial, original)
                original.chmod(0o440)
            info = json.loads(row["info"])
            info["mime"] = mime
            with db:
                db.execute("UPDATE assets SET info=?,digest=?,metadata=?,touched=? WHERE id=?", (encoded(info), digest, encoded(metadata), time.time(), id))
        return upload_view(row_by_id(db, "assets", card, id))


def file_hash(source):
    digest = hashlib.sha256()
    for chunk in iter(lambda: source.read(1024*1024), b""):
        digest.update(chunk)
    return digest.hexdigest()


def filename_allowed(name):
    return isinstance(name, str) and SAFE_NAME.fullmatch(name) and name not in {".", ".."} and not name.startswith(".")


def status(job):
    base = {"id": job["id"], "type": job["type"], "notes": job["notes"], "createdAt": job["created"],
            "approved": bool(job["approved"]), "status": "queued"}
    if job["parent"]:
        base["parentJobId"] = job["parent"]
    if job["type"] == "full":
        return {**base, **json.loads(job["state"])}
    if job["type"] in ("reel_rough_cut","reel_edit_chat") and job["state"]:
        waiting = json.loads(job["state"]).get("importStatus")
        if waiting:
            return {**base, **waiting}
    for folder in ("results", "failed", "running"):
        packet = regular_json(ROOT / folder / (job["id"] + ".json"))
        if packet is None:
            continue
        require(packet.get("jobId") == job["id"] and packet.get("cardId") == job["card"] and packet.get("type") == job["type"], "invalid_worker_result", 503)
        base["status"] = packet.get("status", "running")
        for key in ("stage", "progress", "attempt", "finishedAt", "result", "retryAfter"):
            if key in packet:
                base[key] = packet[key]
        if isinstance(packet.get("error"), dict):
            base["message"] = str(packet["error"].get("message", ""))[:1600]
            base["errorCode"] = str(packet["error"].get("code", ""))[:80]
        out = []
        descriptors = list(packet.get("artifacts", []))
        if folder == "results" and any(isinstance(d,dict) and d.get("name") == "master.mp4" and "driveVideo" not in d for d in descriptors):
            # Older results stay immutable. Only the worker can publish this
            # sidecar after preserving the version on the private Drive.
            try:
                saved = regular_json(ROOT / "jobs" / job["id"] / "drive-master.json") or {}
            except (Problem,ValueError,OSError):
                saved = {}
            receipt = saved.get("driveVideo")
            digest = review_data(base).get("masterSha256")
            if (HASH.fullmatch(str(digest)) and saved.get("jobId") == job["id"] and saved.get("cardId") == job["card"]
                    and saved.get("sha256") == digest and type(saved.get("bytes")) is int
                    and saved.get("coverName") == "drive-cover.jpg" and valid_drive(receipt,digest,saved["bytes"])):
                descriptors = [{**d,"driveVideo":receipt,"coverName":"drive-cover.jpg"} if isinstance(d,dict) and d.get("name") == "master.mp4" else d for d in descriptors]
                descriptors.append({"name":"drive-cover.jpg","mimeType":"image/jpeg"})
        for desc in descriptors:
            if not isinstance(desc, dict) or not filename_allowed(desc.get("name")):
                continue
            name = desc["name"]
            url = f'/api/studio-production/cards/{job["card"]}/jobs/{job["id"]}/artifacts/{quote(name)}'
            mime = (mimetypes.guess_type(name)[0] or "application/octet-stream")
            if "driveVideo" in desc:
                receipt = desc["driveVideo"]
                expected = review_data(base).get("masterSha256") if name == "master.mp4" else None
                if (mime.startswith("video/") and valid_drive(receipt, expected) and
                        (name != "master.mp4" or HASH.fullmatch(str(expected)))):
                    item = {"name":name, "mimeType":mime, "driveVideo":receipt}
                    cover = desc.get("coverName")
                    if filename_allowed(cover) and cover.endswith(".jpg") and any(isinstance(x,dict) and x.get("name") == cover for x in descriptors):
                        item["coverUrl"] = url.rsplit("/",1)[0] + "/" + quote(cover)
                    out.append(item)
            else:
                out.append({"name":name, "mimeType":mime, "url":url, "downloadUrl":url+"?download=1"})
        base["artifacts"] = out
        movie = next((a for a in out if a["name"] == "master.mp4"), None)
        if movie and movie.get("driveVideo"):
            base.update(driveVideo=movie["driveVideo"], coverUrl=movie.get("coverUrl"))
        elif movie:
            base.update(playbackUrl=movie["url"], downloadUrl=movie["downloadUrl"])
        return base
    return base


def jobs_for(db, card):
    return db.execute("SELECT * FROM jobs WHERE card=? AND type NOT IN ('drive_asset_archive','drive_asset_import','drive_folder_scan','reel_edit_chat','reel_dictation','intel_script','intel_director') ORDER BY created,id", (card,)).fetchall()


def stage_spec(c, type):
    f = format_spec(c["format"], historical=True)
    entry = next((s for s in f["stages"] if s["id"] == type), None)
    require(entry, "invalid_job_type", 422)
    return entry


def review_data(review):
    result = review.get("result")
    return (result or {}).get("data", {})


def master_for(jobs, review, allow_playback=False):
    d = review_data(review)
    master = next((j for j in reversed(jobs) if j["type"] in {"reel_render", "reel_revision"}), None)
    require(master and master["status"] == "succeeded" and d.get("renderJobId") == master["id"] and
            HASH.fullmatch(str(d.get("masterSha256"))) and review_data(master).get("masterSha256") == d["masterSha256"] and
            (master.get("playbackUrl") or valid_drive(master.get("driveVideo"), d["masterSha256"])) and d.get("findings") == [])
    model_pass = (d.get("requiresPlayback") is True and d.get("modelArtVerdict") == "ACCEPT" and d.get("modelEditorVerdict") == "ACCEPT"
                  and d.get("artVerdict") in {"ACCEPT", "BLOCKED"} and d.get("editorVerdict") in {"ACCEPT", "BLOCKED"})
    require((not d.get("requiresPlayback") and d.get("artVerdict") == "ACCEPT" and d.get("editorVerdict") == "ACCEPT") or
            (model_pass and (allow_playback or review.get("playbackConfirmed"))))
    return master


def with_signoff(db, view):
    signoff = db.execute("SELECT * FROM playback WHERE review=?", (view["id"],)).fetchone()
    data = review_data(view)
    view["playbackConfirmed"] = bool(signoff and signoff["render"] == data.get("renderJobId") and signoff["sha"] == data.get("masterSha256"))
    return view


def complete_stage(c, kind, jobs):
    previous = next((j for j in reversed(jobs) if j["type"] == kind), None)
    require(previous and previous["status"] == "succeeded")
    if stage_spec(c, kind)["approval"]:
        require(previous["approved"])
    return previous


def card_design(db, card_id):
    row = db.execute("SELECT styles FROM card_design WHERE card=?", (card_id,)).fetchone()
    styles = {
        role: {"font": font, "animation": "none", "size": size, "color": "#FFFFFF"}
        for role, font, size in (("title", "mv-weekend", 73), ("heading", "aa-logotyper", 57), ("body", "glanz", 46))
    }
    styles["hook"] = {"intro": True, "animation": "inherit", "duration": 0.3}
    if row:
        # Cards saved before size, color and hook controls contain only font and animation.
        saved = json.loads(row["styles"])
        for key, defaults in styles.items():
            defaults.update(saved.get(key, {}))
    return {"design": styles}



def drive_dependencies(db, card, roles):
    slots = ",".join("?" for _ in roles)
    params = (card, *roles)
    pending = db.execute(f"""SELECT j.* FROM assets a JOIN jobs j ON j.id=a.id WHERE a.card=? AND a.digest IS NULL
            AND json_extract(a.info,'$.role') IN ({slots}) AND json_extract(a.info,'$.sourceDriveId') IS NOT NULL
            AND COALESCE(json_extract(a.info,'$.driveStatus'),'queued') IN ('queued','retrying','running')""", params).fetchall()
    folders = db.execute(f"""SELECT * FROM jobs WHERE card=? AND type='drive_folder_scan'
            AND json_extract(payload,'$.context.role') IN ({slots}) AND json_extract(state,'$.folder') IS NULL""", params).fetchall()
    return pending, folders


def has_picture(assets):
    return any(a["role"] == "footage" and a["mime"].startswith(("video/","image/")) for a in assets)


def scan_view(db, card, scan):
    views = folder_views(db, card, scan)
    return views[0] if views else {"status":"failed","message":"Привязка папки не найдена."}


def scan_members(db, card, scan):
    row = db.execute("SELECT state FROM jobs WHERE id=? AND card=? AND type='drive_folder_scan'",(scan,card)).fetchone()
    return set(json.loads(row["state"] or "{}").get("folder",{}).get("assetIds",[])) if row else set()


def resume_folder_chats(db, card):
    # Only the existing outbox writes to the queue. Do not replay the user turn or overwrite the plan snapshot.
    sql = """SELECT * FROM jobs WHERE type='reel_edit_chat' AND json_extract(state,'$.awaitingSources')=1"""
    for row in db.execute(sql + (" AND card=?" if card else ""), (card,) if card else ()).fetchall():
        payload = json.loads(row["payload"])
        ctx = payload["context"]
        view = scan_view(db,row["card"],ctx["sourceScan"])
        if view["status"] in ("queued","running","importing"):
            continue
        ctx["sourceScanStatus"] = view["status"]
        members = scan_members(db,row["card"],ctx["sourceScan"]) if view["status"] == "succeeded" else set()
        assets = [a for a in ctx["assets"] if a["role"] != "footage" and a["id"] not in members]
        if ctx.get("assetId") not in {a["id"] for a in assets}:
            ctx["assetId"] = None
            if not ctx["links"]:
                ctx["sourceName"] = None
        if members:
            selected = [asset_view(item) for item in db.execute("SELECT * FROM assets WHERE card=? AND digest IS NOT NULL ORDER BY rowid",(row["card"],)) if item["id"] in members]
            assets = [{k:v for k,v in item.items() if k != "url"} for item in selected] + assets
            if selected and not ctx["links"] and not ctx.get("assetId"):
                ctx.update(assetId=assets[0]["id"],sourceName=assets[0]["name"])
        ctx["assets"] = assets
        payload["assetIds"] = [a["id"] for a in assets]
        body = encoded(payload)
        if len(body.encode()) > 1_800_000:
            state = {"importStatus":{"status":"failed","message":"Слишком много данных исходников для одного сообщения."}}
            db.execute("UPDATE jobs SET state=? WHERE id=?",(encoded(state),row["id"]))
        else:
            db.execute("UPDATE jobs SET payload=?,state=NULL WHERE id=?",(body,row["id"]))


def resume_montages(db, card):
    # A durable job exists from the moment the message is accepted. Only the
    # ready snapshot is released to the normal outbox, under the same job ID.
    sql = """SELECT * FROM jobs WHERE type='reel_rough_cut' AND json_extract(state,'$.awaitingDrive')=1"""
    for row in db.execute(sql + (" AND card=?" if card else ""), (card,) if card else ()).fetchall():
        cid, jid = row["card"], row["id"]
        if (ROOT/"cancel"/(jid+".json")).exists():
            state = {"status":"cancelled"}
        else:
            scan = json.loads(row["payload"])["context"].get("sourceScan")
            if scan:
                view = scan_view(db,cid,scan)
                if view["status"] in ("queued","running","importing"):
                    continue
                if view["status"] != "succeeded":
                    state = {"status":"waiting_material","message":view["message"]}
                    db.execute("UPDATE jobs SET state=? WHERE id=?",(encoded({"importStatus":state}),jid))
                    continue
            pending, folders = drive_dependencies(db,cid,["voice","music"] if scan else ["footage","voice","music"])
            assets = [asset_view(r) for r in db.execute("SELECT * FROM assets WHERE card=? AND digest IS NOT NULL ORDER BY rowid",(cid,))]
            if scan:
                members = scan_members(db,cid,scan)
                assets = [a for a in assets if a["role"]!="footage" or a["id"] in members]
            local = any(a["role"]=="footage" and not a.get("driveVideo") and not a.get("sourceDriveId") for a in assets)
            if any(not local or status(j).get("errorCode") != "drive_not_connected" for j in [*pending,*folders]):
                continue
            if not has_picture(assets):
                failed = next((f for f in folder_views(db,cid) if f["status"] in TERMINAL - {"succeeded"}),{})
                state = {"status":"waiting_material","message":failed.get("message") or
                         "Нет доступного видео или фото. Добавьте исходники и повторите монтаж."}
            else:
                payload = json.loads(row["payload"])
                payload["assetIds"] = [a["id"] for a in assets]
                payload["context"]["assets"] = [{k:v for k,v in a.items() if k != "url"} for a in assets]
                body = encoded(payload)
                if len(body.encode()) <= 1_800_000:
                    db.execute("UPDATE jobs SET payload=?,state=NULL WHERE id=?",(body,jid))
                    continue
                state = {"status":"failed","message":"Слишком много данных для монтажа. Сократите набор исходников."}
        db.execute("UPDATE jobs SET state=? WHERE id=?",(encoded({"importStatus":state}),jid))


def create_job(db, c, kind, notes, parent=None, snapshot=None, base_job=None, chat_build=None, source_scan=None):
    managed = story.source(db,c["id"])
    if managed and chat_build is None:
        signing = story.approved_version(db,c["id"])
        require(signing and story.version(db,c["id"],signing)["director"],"job_not_ready",409)
    spec = stage_spec(c, kind)
    require(spec.get("availability") != "planning-only", "engine_unavailable", 409)
    old = jobs_for(db, c["id"])
    if managed and chat_build is None:
        require(not any(status(row)["status"] not in TERMINAL and row["type"] != "full" for row in old),"job_already_active",409)
        old = [row for row in old if json.loads(row["payload"])["context"].get("storyRevision") == signing]
    all_jobs = [with_signoff(db,status(row)) for row in old]
    # An earlier mutable gate cannot be invalidated while another stage is working.
    require(not any(j["type"] != "full" and j["status"] not in TERMINAL for j in all_jobs), "job_already_active", 409)
    require(len(old) < 500, "limit_reached", 409)
    for prereq in (spec["requires"] if chat_build is None else []):
        complete_stage(c, prereq, all_jobs)
    if kind == "reel_delivery":
        review = complete_stage(c, "reel_art_review", all_jobs)
        master = master_for(all_jobs, review)
    assets = [asset_view(r) for r in db.execute("SELECT * FROM assets WHERE card=? AND digest IS NOT NULL ORDER BY rowid", (c["id"],))]
    id = str(uuid4())
    waiting = False
    if snapshot is not None:
        payload = json.loads(snapshot)
        ctx = payload["context"]
        ctx["notes"] = notes
    else:
        if kind in {"reel_reference_analysis","reel_transcription","reel_rough_cut","reel_motion","reel_render","reel_revision"}:
            roles = ["reference"] if kind == "reel_reference_analysis" else ["footage","voice"]
            if kind not in {"reel_reference_analysis","reel_transcription"}:
                roles.append("music")
            pending, folders = drive_dependencies(db,c["id"],roles)
            expected_role = "reference" if kind == "reel_reference_analysis" else "footage"
            can_use_local = any(a["role"] == expected_role and not a.get("driveVideo") and not a.get("sourceDriveId") for a in assets)
            waiting = any(not can_use_local or status(job).get("errorCode") != "drive_not_connected"
                          for job in [*pending, *folders])
            waiting = waiting or bool(source_scan)
            require(not waiting or chat_build is not None, "drive_import_pending",409)
            if chat_build is not None and not waiting and not has_picture(assets) and c["format"] == "custom-reels":
                waiting = bool(import_default_reel_folder(db,c["id"]))
        ctx = {"formatId": c["format"], "title": c["title"], "brief": c["brief"], "links": json.loads(c["links"]),
               "notes": notes, "assets": [{k:v for k,v in a.items() if k != "url"} for a in assets],
               "previousJobIds": [j["id"] for j in all_jobs if j["type"] != "full" and j["status"] == "succeeded"],
               "approvedJobIds": [j["id"] for j in all_jobs if j["approved"]]}
        ctx.update(card_design(db,c["id"]))
        if parent and kind != "reel_revision":
            full = db.execute("SELECT payload FROM jobs WHERE id=? AND card=? AND type='full'", (parent,c["id"])).fetchone()
            if full:
                ctx.update(json.loads(full["payload"]).get("context",{}))
        if kind == "reel_revision":
            versions = [v for v in all_jobs if v["type"] in {"reel_render","reel_revision"} and v["status"] == "succeeded"
                        and (v.get("playbackUrl") or v.get("driveVideo")) and HASH.fullmatch(str(review_data(v).get("masterSha256")))
                        and (not base_job or v["id"] == base_job)]
            require(versions, "job_not_ready",409)
            ctx["revisionBase"] = versions[-1]["id"]
        if c["format"] in REEL_EDITOR_FORMATS and kind.startswith("reel_"):
            ctx["shootingPlan"] = get_shoot_plan(db,c["id"])
        payload = {"assetIds": [a["id"] for a in assets], "context": ctx}
    if TEAM:
        ctx["instagramTeam"] = TEAM
    if chat_build is not None:
        require(kind == "reel_rough_cut" and (waiting or has_picture(assets)), "waiting_material",409)
        ctx["chatBuild"] = chat_build
        if source_scan:
            ctx["sourceScan"] = source_scan
    if managed and chat_build is None:
        require(ctx.get("storyRevision",signing) == signing,"job_not_ready",409)
        ctx["storyRevision"] = signing
        ctx["storyDirector"] = json.loads(story.version(db,c["id"],signing)["director"])
        ctx["intelReference"] = json.loads(managed["context"])
    if kind == "reel_delivery":
        if review["playbackConfirmed"]:
            ctx["playbackApproval"] = {"reviewJobId":review["id"],"renderJobId":master["id"],"masterSha256":review_data(master)["masterSha256"],"confirmed":True}
        ctx.update(approvedMasterSha256=review_data(master)["masterSha256"], approvedRenderJobId=master["id"])
    at = stamp()
    payload.update(jobId=id, cardId=c["id"], type=kind, createdAt=at)
    require(len(encoded(payload).encode()) <= 1_800_000, "limit_reached", 413)
    db.execute("INSERT INTO jobs(id,card,type,notes,created,payload,parent) VALUES(?,?,?,?,?,?,?)",
               (id,c["id"],kind,notes,at,encoded(payload),parent))
    if waiting:
        db.execute("UPDATE jobs SET state=? WHERE id=?", (encoded({"awaitingDrive":True,
            "importStatus":{"message":"Загружаю исходники. Монтаж начнётся автоматически."}}),id))
    return id


def pump_full(db, row, c):
    s = json.loads(row["state"])
    if s["status"] in TERMINAL:
        return
    revision = json.loads(row["payload"])["context"].get("storyRevision")
    if revision and revision != story.approved_version(db,c["id"]):
        s.update(status="cancelled", message="Сценарий изменился. Запустите сборку после нового согласования.")
        db.execute("UPDATE jobs SET state=? WHERE id=?", (encoded(s),row["id"]))
        return
    steps, i = s["steps"], s["cursor"]
    while i < len(steps):
        child = db.execute("SELECT * FROM jobs WHERE card=? AND parent=? AND type=? ORDER BY created DESC LIMIT 1", (c["id"],row["id"],steps[i])).fetchone()
        if steps[i] == "reel_art_review" and child:
            revision = db.execute("SELECT * FROM jobs WHERE parent=? AND type='reel_revision' AND created>? ORDER BY created DESC LIMIT 1",
                                  (row["id"],child["created"])).fetchone()
            if revision:
                revision_status = status(revision)["status"]
                if revision_status == "succeeded":
                    child = None  # changed master needs a fresh, hash-bound review
                else:
                    s["status"] = revision_status if revision_status in TERMINAL else "running"
                    break
        if child is None:
            try:
                create_job(db, c, steps[i], row["notes"], row["id"])
            except Problem as e:
                if e.code not in {"job_already_active","job_not_ready","drive_import_pending"}:
                    raise
                s["status"] = "waiting_approval" if e.code == "job_not_ready" else "running"
            else:
                s["status"] = "running"
            break
        view = status(child)
        if view["status"] == "succeeded":
            if stage_spec(c, steps[i])["approval"] and not view["approved"]:
                s["status"] = "waiting_approval"
                break
            i += 1
            continue
        s["status"] = view["status"] if view["status"] in TERMINAL else "running"
        if view.get("message"):
            s["message"] = view["message"]
        break
    else:
        s["status"] = "succeeded"
    s.update(cursor=i, stage=steps[min(i,len(steps)-1)], progress=round(100*i/len(steps)))
    db.execute("UPDATE jobs SET state=? WHERE id=?", (encoded(s),row["id"]))


def enqueue_transfer(db, row):
    info = json.loads(row["info"])
    imported = bool(info.get("sourceDriveId"))
    kind = "drive_asset_import" if imported else "drive_asset_archive"
    asset = {"id":row["id"], "role":info["role"], "name":info["name"]}
    if info.get("insertJobId"):
        asset["insertJobId"] = info["insertJobId"]
    if imported:
        asset["sourceDriveId"] = info["sourceDriveId"]
    else:
        asset.update(mimeType=info["mime"], bytes=row["size"], sha256=row["digest"], metadata=json.loads(row["metadata"] or "{}"))
    at = stamp()
    payload = {"jobId":row["id"], "cardId":row["card"], "type":kind, "createdAt":at, "assetIds":[row["id"]], "context":{"assets":[asset]}}
    db.execute("INSERT INTO drive_transfers(asset) VALUES(?)", (row["id"],))
    db.execute("INSERT INTO jobs(id,card,type,notes,created,payload) VALUES(?,?,?,'',?,?)", (row["id"],row["card"],kind,at,encoded(payload)))


def import_video(db, card_id, p):
    id = p["requestId"]
    existing = db.execute("SELECT * FROM assets WHERE id=?", (id,)).fetchone()
    info = {"sourceDriveId":p["sourceDriveId"], "role":p["role"], "comment":p["comment"], "sourceRole":p["role"], "name":p.get("name") or "Файл с Google Диска", "mime":"application/octet-stream"}
    if p["role"] == "music":
        require(bool(p.get("rights","").strip()), "music_rights_required",422)
        info["rights"] = info["sourceRights"] = p["rights"].strip()
    if existing:
        old = json.loads(existing["info"])
        require(existing["card"] == card_id and old.get("sourceRole",old.get("role")) == p["role"]
                and old.get("sourceRights") == info.get("sourceRights") and all(old.get(k) == info[k] for k in ("sourceDriveId","comment")), "id_conflict",409)
        return id
    match = db.execute("""SELECT id FROM assets WHERE card=? AND json_extract(info,'$.sourceDriveId')=?
        AND COALESCE(json_extract(info,'$.sourceRole'),json_extract(info,'$.role'))=? AND COALESCE(json_extract(info,'$.driveStatus'),'queued')
        NOT IN ('failed','cancelled','verification_failed') LIMIT 1""",(card_id,p["sourceDriveId"],p["role"])).fetchone()
    if match:
        return match["id"]
    require(not db.execute("SELECT 1 FROM jobs WHERE id=?",(id,)).fetchone(), "id_conflict",409)
    require(db.execute("SELECT COUNT(*) FROM assets WHERE card=?", (card_id,)).fetchone()[0] < 256, "limit_reached",409)
    db.execute("INSERT INTO assets(id,card,info,size,touched) VALUES(?,?,?,0,?)", (id,card_id,encoded(info),time.time()))
    enqueue_transfer(db,row_by_id(db,"assets",card_id,id))
    return id


def set_audio_role(db, card, p):
    row = row_by_id(db,"assets",card,p["id"])
    info = json.loads(row["info"])
    require(row["digest"] and info["mime"].startswith("audio/") and info["role"] in {"footage","voice","music"}, "invalid_media",422)
    require(p["role"] in {"music","voice"},"invalid_parameters",422)
    if info.get("sourceDriveId"):
        info.setdefault("sourceRole",info["role"])
    if p["role"] == "music":
        rights = (p.get("rights") or "").strip()
        require(0 < len(rights) <= 2000,"music_rights_required",422)
        info["rights"] = rights
    info["role"] = p["role"]
    db.execute("UPDATE assets SET info=? WHERE card=? AND id=?",(encoded(info),card,p["id"]))


def reel_folder_setting(db):
    row = db.execute("SELECT folder,revision FROM reel_input_folder WHERE singleton=1").fetchone()
    return {"folder":row["folder"],"revision":row["revision"]} if row else {"folder":None,"revision":0}


def import_default_reel_folder(db, card_id, request_id=None):
    folder = reel_folder_setting(db)["folder"]
    if not folder:
        return None
    return import_folder(db, card_id, {"sourceDriveId":folder, "role":"footage", "comment":"",
                                       "requestId":request_id or str(uuid4())})


def import_folder(db, card, p):
    uid = p["requestId"]
    context = {"role":p["role"], "comment":p["comment"]}
    if p.get("fromChat"):
        context["fromChat"] = True
        context["projectTitle"] = card_row(db,card)["title"]
    if p.get("folderName"):
        context["folderName"] = p["folderName"]
        root = reel_folder_setting(db)["folder"]
        if root:
            context["publicRoot"] = root
    else:
        context["folderId"] = p["sourceDriveId"]
    if p["role"] == "music":
        require(bool(p.get("rights","").strip()), "music_rights_required",422)
        context["rights"] = p["rights"].strip()
    existing = db.execute("SELECT * FROM jobs WHERE id=?", (uid,)).fetchone()
    if existing:
        require(existing["card"] == card and existing["type"] == "drive_folder_scan"
                and json.loads(existing["payload"]).get("context") == context, "id_conflict",409)
        return uid
    for row in db.execute("SELECT id,payload FROM jobs WHERE card=? AND type='drive_folder_scan' AND json_extract(state,'$.folder') IS NULL",(card,)):
        if json.loads(row["payload"])["context"] == context:
            return row["id"]
    require(not db.execute("SELECT 1 FROM assets WHERE id=?",(uid,)).fetchone(), "id_conflict",409)
    require(db.execute("SELECT count(*) FROM jobs WHERE card=? AND type='drive_folder_scan'", (card,)).fetchone()[0] < 256,
            "limit_reached",409)
    at = stamp()
    payload = {"jobId":uid,"cardId":card,"type":"drive_folder_scan","createdAt":at,"assetIds":[],"context":context}
    db.execute("INSERT INTO jobs(id,card,type,notes,created,payload) VALUES(?,?,?,'',?,?)",
               (uid,card,"drive_folder_scan",at,encoded(payload)))
    return uid


def sync_drive_folders(db, card):
    sql = """SELECT * FROM jobs WHERE type='drive_folder_scan' AND json_extract(state,'$.folder') IS NULL"""
    rows = db.execute(sql + (" AND card=?" if card else ""), (card,) if card else ()).fetchall()
    for row in rows:
        view = status(row)
        if view["status"] not in TERMINAL:
            continue
        summary = {"status":view["status"], "message":view.get("message") or "Не удалось импортировать папку."}
        if view["status"] == "succeeded":
            files = review_data(view).get("files")
            valid = isinstance(files,list) and 0 < len(files) <= 32 and all(
                isinstance(f,dict) and isinstance(f.get("id"),str) and DRIVE_ID.fullmatch(f["id"])
                and isinstance(f.get("name"),str) and len(f["name"]) <= 200 for f in files)
            summary = {"status":"failed", "message":"Не удалось проверить список файлов."}
            if valid:
                context = json.loads(row["payload"])["context"]
                db.execute("SAVEPOINT folder_files")
                try:
                    imported = set()
                    for f in files:
                        request = str(uuid5(NAMESPACE_URL,row["id"] + "/" + f["id"]))
                        imported.add(import_video(db,row["card"],{"requestId":request,"sourceDriveId":f["id"],
                            "role":context["role"],"comment":context["comment"],"rights":context.get("rights"),"name":f["name"]}))
                    summary = {"status":"succeeded","assetIds":sorted(imported),"count":len(imported)}
                    resolved = review_data(view).get("folderId")
                    if isinstance(resolved,str) and DRIVE_ID.fullmatch(resolved):
                        summary["folderId"] = resolved
                except Problem as exc:
                    db.execute("ROLLBACK TO folder_files")
                    if exc.code == "limit_reached":
                        summary["message"] = "Достигнут предел в 256 исходников на один рилс."
                finally:
                    db.execute("RELEASE folder_files")
        db.execute("UPDATE jobs SET state=? WHERE id=?", (encoded({"folder":summary}),row["id"]))


def folder_views(db, card, scan=None):
    rows = db.execute("SELECT * FROM jobs WHERE type='drive_folder_scan' AND card=? AND (? IS NULL OR id=?) ORDER BY created DESC,rowid DESC LIMIT 8",(card,scan,scan))
    views = []
    for row in rows:
        summary = json.loads(row["state"] or "{}").get("folder")
        context = json.loads(row["payload"])["context"]
        fid = (summary or {}).get("folderId") or context.get("folderId")
        if not summary:
            view = status(row)
            summary = {"status":view["status"], "errorCode":view.get("errorCode"), "message":view.get("message") or ("Импорт папки в очереди." if view["status"]=="queued" else "Получаем список файлов с Google Диска…"), "retryAfter":view.get("retryAfter")}
        elif summary["status"] == "succeeded":
            ids = summary.get("assetIds")
            if ids is None:
                # Earlier scans persisted only the count. Recover membership from their signed result.
                originals = {f["id"] for f in review_data(status(row)).get("files",[]) if isinstance(f,dict) and "id" in f}
                ids = [a["id"] for a in db.execute("SELECT id,info FROM assets WHERE card=?",(card,))
                       if (i:=json.loads(a["info"])).get("sourceDriveId") in originals and i.get("sourceRole",i["role"])==context["role"]]
            if ids:
                slots = ",".join("?" for _ in ids)
                items = [json.loads(a[0]) for a in db.execute(f"SELECT info FROM assets WHERE card=? AND id IN ({slots})",(card,*ids))]
                total = summary["count"]
                ready = sum(bool(a.get("driveVideo")) for a in items)
                failed = sum(a.get("driveStatus") in ("failed","cancelled","verification_failed") for a in items)
                blocked = next((a for a in items if a.get("driveMessage")),{})
                message = f"Импортировано файлов: {ready} из {total}."
                if failed:
                    message += f" С ошибкой: {failed}."
                summary = {"count":total,"ready":ready,"status":"succeeded" if ready==total else "failed" if ready+failed==total else "importing",
                           "message":message + (" " + blocked["driveMessage"] if blocked else ""),"retryAfter":blocked.get("driveRetryAfter")}
            else:
                summary = {"status":"failed","count":summary["count"],"message":"Список исходников папки недоступен. Проверьте импортированные материалы карточки."}
        if context.get("folderName"):
            summary["message"] = "«" + context["folderName"] + "». " + summary["message"]
        views.append({"id":row["id"], "role":context["role"],
                      **({"url":"https://drive.google.com/drive/folders/" + fid} if fid else {}), **summary})
    return views


def sync_video_transfers(db, card_id):
    where, params = (" AND a.card=?", (card_id,)) if card_id else ("", ())
    # Direct uploads are already verified local sources. Only an explicit
    # Drive import needs a new transfer in the Reels workspace.
    for row in db.execute("""SELECT a.* FROM assets a JOIN cards c ON c.id=a.card LEFT JOIN drive_transfers t ON t.asset=a.id
            WHERE c.format NOT IN ('custom-reels','youtube-shorts') AND t.asset IS NULL AND a.digest IS NOT NULL
            AND (json_extract(a.info,'$.mime') LIKE 'video/%' OR (json_extract(a.info,'$.role') IN ('footage','reference')
            AND json_extract(a.info,'$.mime') IN ('image/jpeg','image/png','image/webp')))""" + where, params).fetchall():
        enqueue_transfer(db,row)
    pending = db.execute("""SELECT a.*,c.format FROM assets a LEFT JOIN cards c ON c.id=a.card JOIN drive_transfers t ON t.asset=a.id
                             WHERE t.receipt IS NULL""" + where, params).fetchall()
    for row in pending:
        info = json.loads(row["info"])
        info.pop("driveMessage",None)
        info.pop("driveRetryAfter",None)
        # Retain originals if the result is missing, malformed, or belongs to a different card or asset.
        try:
            job = status(row_by_id(db,"jobs",row["card"],row["id"]))
            if row["format"] in REEL_EDITOR_FORMATS and not info.get("sourceDriveId") and job["status"] != "succeeded":
                # Stop old automatic backups while leaving uploaded bytes and history intact.
                if job["status"] not in TERMINAL:
                    cancel = ROOT / "cancel" / (row["id"] + ".json")
                    if not cancel.exists():
                        atomic_json(cancel, {"jobId":row["id"],"cardId":row["card"],"at":stamp()})
                info.pop("driveStatus", None)
                if encoded(info) != row["info"]:
                    db.execute("UPDATE assets SET info=? WHERE id=?",(encoded(info),row["id"]))
                continue
            data = review_data(job)
            receipt = data.get("driveVideo")
            valid = job["status"] == "succeeded" and valid_drive(receipt, row["digest"], row["size"] or None)
            metadata = json.loads(row["metadata"] or "{}")
            if valid and info.get("sourceDriveId"):
                asset = data.get("asset") or {}
                valid = (isinstance(asset,dict) and asset.get("size") == receipt["bytes"] and asset.get("sha256") == receipt["sha256"]
                         and isinstance(asset.get("mime"),str) and (asset["mime"].startswith(("video/","audio/")) or asset["mime"] in ("image/jpeg","image/png","image/webp"))
                         and isinstance(asset.get("metadata"),dict) and isinstance(asset.get("name"),str) and bool(asset["name"].strip()))
                if valid:
                    info.update(name=Path(asset["name"]).name[:200], mime=asset["mime"])
                    metadata = asset["metadata"]
                    if info["role"] == "footage" and asset["mime"].startswith("audio/"):
                        info.setdefault("sourceRole","footage")
                        info["role"] = "voice"
            if valid:
                info.update(driveVideo=receipt,driveStatus="succeeded")
                cover = next((x for x in job.get("artifacts",[]) if x["name"] == "cover.jpg" and x.get("url")),None)
                if cover:
                    info["coverUrl"] = cover["url"]
                db.execute("UPDATE drive_transfers SET receipt=? WHERE asset=?",(encoded(receipt),row["id"]))
                db.execute("UPDATE assets SET size=?,uploaded=?,digest=?,metadata=? WHERE id=?",
                           (receipt["bytes"],receipt["bytes"],receipt["sha256"],encoded(metadata),row["id"]))
            else:
                info["driveStatus"] = "verification_failed" if job["status"] == "succeeded" else job["status"]
                if job.get("message"):
                    info["driveMessage"] = job["message"]
                if job.get("retryAfter"):
                    info["driveRetryAfter"] = job["retryAfter"]
        except (Problem,ValueError,OSError):
            info["driveStatus"] = "verification_failed"
        if encoded(info) != row["info"]:
            db.execute("UPDATE assets SET info=? WHERE id=?",(encoded(info),row["id"]))


def same_version(actual, before):
    return (actual.st_dev, actual.st_ino, actual.st_mtime_ns, actual.st_ctime_ns) == (before.st_dev, before.st_ino, before.st_mtime_ns, before.st_ctime_ns)


def clear_verified_staging(db, card_id):
    # SQLite receipt is already durable; retry cleanup after restart if interrupted.
    clause, params = (" AND a.card=?", (card_id,)) if card_id else ("", ())
    rows = db.execute("""SELECT a.*,t.receipt FROM assets a JOIN drive_transfers t ON a.id=t.asset
                         WHERE t.receipt IS NOT NULL AND t.cleaned=0""" + clause, params).fetchall()
    for row in rows:
        receipt = json.loads(row["receipt"])
        info = json.loads(row["info"])
        if not valid_drive(receipt,row["digest"],row["size"]) or info.get("driveVideo") != receipt:
            continue
        source = asset_dir(row["card"],row["id"]) / "original"
        if source.resolve() != source:
            continue
        if source.exists():
            # Check the actual current bytes. A restore or an operator can replace
            # the file between the worker's verified upload and this cleanup.
            try:
                with (source.parent / ".upload.lock").open("a") as lock:
                    fcntl.flock(lock,fcntl.LOCK_EX | fcntl.LOCK_NB)
                    fd = os.open(source,os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
                    with os.fdopen(fd,"rb") as stream:
                        st = os.fstat(stream.fileno())
                        if (not stat.S_ISREG(st.st_mode) or st.st_nlink != 1 or st.st_size != row["size"]
                                or file_hash(stream) != receipt["sha256"] or not same_version(source.lstat(),st)):
                            info["driveStatus"] = "local_copy_changed"
                            db.execute("UPDATE assets SET info=? WHERE id=?",(encoded(info),row["id"]))
                            db.execute("UPDATE drive_transfers SET cleaned=-1 WHERE asset=?",(row["id"],))
                            db.commit()
                            continue
                        source.unlink()
            except BlockingIOError:
                continue
            except FileNotFoundError:
                pass
        db.execute("UPDATE drive_transfers SET cleaned=1 WHERE asset=?", (row["id"],))
        db.commit()


def sync_chat_inserts(db, card_id):
    clause, params = (" AND card=?", (card_id,)) if card_id else ("", ())
    rows = db.execute("""SELECT * FROM jobs WHERE type='reel_edit_chat' AND state IS NOT NULL
                         AND json_extract(state,'$.insertChecked') IS NULL""" + clause, params).fetchall()
    for row in rows:
        job = status(row)
        if job["status"] not in TERMINAL:
            continue
        material = (review_data(job) or {}).get("insertMaterial")
        if job["status"] == "succeeded" and isinstance(material,dict):
            if (material.get("provider") not in {"Wikimedia Commons","Студия"} or not isinstance(material.get("title"),str)
                    or not isinstance(material.get("license"),str) or not isinstance(material.get("metadata"),dict)
                    or not HASH.fullmatch(str(material.get("sha256"))) or type(material.get("bytes")) is not int
                    or not 0 < material["bytes"] <= 5 * 1024**2):
                raise Problem("invalid_worker_result",503)
            if material["provider"] == "Wikimedia Commons" and not re.fullmatch(r"https://commons\.wikimedia\.org/\?curid=\d+", str(material.get("sourceUrl"))):
                raise Problem("invalid_worker_result",503)
            source = ROOT/"jobs"/row["id"]/"output"/"insert.mp4"
            require(source.resolve() == source and source.is_file() and source.stat().st_size == material["bytes"]
                    and any(a.get("name") == "insert.mp4" for a in job.get("artifacts",[])),
                    "invalid_worker_result",503)
            with source.open("rb") as stream:
                require(file_hash(stream) == material["sha256"], "invalid_worker_result",503)
            asset_id = str(uuid5(NAMESPACE_URL, "vernatun:insert:" + row["id"]))
            info = {"role":"footage","name":material["title"][:96] + ".mp4","mime":"video/mp4","insertJobId":row["id"],
                    "insertMaterial":{k:material[k] for k in ("provider","license","sourceUrl") if k in material}}
            db.execute("""INSERT INTO assets(id,card,info,size,uploaded,digest,metadata,touched)
                          VALUES(?,?,?,?,?,?,?,?)""", (asset_id,row["card"],encoded(info), material["bytes"],material["bytes"],
                                                     material["sha256"],encoded(material["metadata"]),time.time()))
        db.execute("UPDATE jobs SET state=json_set(state,'$.insertChecked',1) WHERE id=?",(row["id"],))


def pump(db, card_id=None):
    sync_chat_inserts(db,card_id)
    sync_chat_plans(db,card_id)
    sync_drive_folders(db,card_id)
    sync_video_transfers(db,card_id)
    resume_folder_chats(db,card_id)
    resume_montages(db,card_id)
    # Reconcile after process restart: committed job payload is the outbox. Never recreate an acknowledged job.
    query = "SELECT * FROM jobs WHERE type='full' AND json_extract(state,'$.status') IN ('running','waiting_approval')"
    where, args = (" AND card=?", (card_id,)) if card_id else ("", ())
    for row in db.execute(query + where, args).fetchall():
        pump_full(db, row, card_row(db,row["card"]))
    db.commit()  # publish intent to durable SQLite before making it visible to the worker
    clear_verified_staging(db,card_id)
    for row in db.execute("SELECT * FROM jobs WHERE type!='full' AND state IS NULL" + where, args).fetchall():
        name = row["id"] + ".json"
        if not any((ROOT / d / name).exists() for d in ("queue","running","results","failed")):
            packet = json.loads(row["payload"])
            if TEAM and isinstance(packet.get("context"), dict) and not row["type"].startswith(("drive","reel_dictation")):
                packet["context"]["instagramTeam"] = TEAM
            atomic_json(ROOT / "queue" / name, packet)
        db.execute("""UPDATE jobs SET state='{}',payload=CASE WHEN type='reel_dictation' THEN json_remove(payload,'$.context.audio')
                      ELSE payload END WHERE id=?""", (row["id"],))
        db.commit()


def full_job(db, c, notes):
    spec = format_spec(c["format"], historical=True)
    ctx = card_design(db,c["id"])
    managed = story.source(db,c["id"])
    if managed:
        signing = story.approved_version(db,c["id"])
        require(signing and story.version(db,c["id"],signing)["director"],"job_not_ready",409)
        ctx["storyRevision"] = signing
    steps = list(spec["fullStages"])
    require(spec["fullMode"] and steps)
    rows = jobs_for(db, c["id"])
    require(len(rows) < 500, "limit_reached", 409)
    require(all(status(j)["status"] in TERMINAL for j in rows), "job_already_active", 409)
    if c["format"] in REEL_EDITOR_FORMATS:
        refs = db.execute("SELECT 1 FROM assets WHERE card=? AND digest IS NOT NULL AND json_extract(info,'$.role')='reference'",(c["id"],)).fetchone()
        if refs or (not managed and json.loads(c["links"])):
            steps.insert(0, "reel_reference_analysis")
    id = str(uuid4())
    state = {"status":"running", "steps":steps, "cursor":0, "progress":0, "stage":steps[0]}
    db.execute("INSERT INTO jobs(id,card,type,notes,created,payload,state) VALUES(?,?,?,?,?,?,?)",
               (id,c["id"],"full",notes,stamp(),encoded({"context":ctx}),encoded(state)))
    return id


def command(db, c, p):
    fingerprint = hashlib.sha256(encoded({k:v for k,v in sorted(p.items()) if k != "requestId"}).encode()).hexdigest()
    previous = db.execute("SELECT * FROM requests WHERE card=? AND id=?", (c["id"],p["requestId"])).fetchone()
    if previous:
        require(previous["signature"] == fingerprint, "id_conflict", 409)
        return {"id":previous["result"]}
    if p["op"] == "job":
        if p["type"] == "full":
            id = full_job(db,c,p["notes"])
        else:
            active = db.execute("SELECT * FROM jobs WHERE type='full' AND card=? AND json_extract(state,'$.status') IN ('running','waiting_approval') ORDER BY created DESC LIMIT 1",
                                (c["id"],)).fetchone()
            if active:
                full = json.loads(active["state"])
                current = full["steps"][full["cursor"]]
                allowed = p["type"] == current or (current == "reel_art_review" and p["type"] == "reel_revision")
                require(full["status"] == "waiting_approval" and allowed, "job_already_active", 409)
            id = create_job(db,c,p["type"],p["notes"],active["id"] if active else None,base_job=p.get("baseJobId"))
    else:
        row = row_by_id(db, "jobs", c["id"],p["id"])
        require(row["type"] not in {"drive_asset_import","drive_asset_archive","drive_folder_scan","reel_edit_chat","reel_dictation","intel_script","intel_director"}, "not_found",404)
        view = with_signoff(db,status(row))
        action, id = p["action"], row["id"]
        if action != "cancel" and story.source(db,c["id"]):
            signing = story.approved_version(db,c["id"])
            require(signing and json.loads(row["payload"])["context"].get("storyRevision") == signing,"job_not_ready",409)
        if action == "cancel":
            require(view["status"] not in TERMINAL)
            targets = [row]
            if row["type"] == "full":
                active = [j for j in jobs_for(db,c["id"]) if j["parent"] == id and status(j)["status"] not in TERMINAL]
                targets = active
                updated = json.loads(row["state"]); updated["status"] = "cancelled"
                db.execute("UPDATE jobs SET state=? WHERE id=?",(encoded(updated),id))
            for target in targets:
                atomic_json(ROOT/"cancel"/(target["id"]+".json"), {"jobId":target["id"],"cardId":c["id"],"at":stamp()})
        elif action == "retry":
            require(view["status"] in TERMINAL - {"succeeded"})
            notes = p["notes"] or row["notes"]
            if row["type"] == "full":
                id = full_job(db,c,notes)
            else:
                # Material may arrive after a waiting_material status; refresh its asset snapshot.
                retry_snapshot = None if view["status"] == "waiting_material" else row["payload"]
                id = create_job(db,c,row["type"],notes,row["parent"],retry_snapshot)
                if row["parent"]:
                    parent = row_by_id(db,"jobs",c["id"],row["parent"])
                    ps = json.loads(parent["state"])
                    if ps["status"] in {"waiting_material","failed"}:
                        ps["status"] = "running"
                        db.execute("UPDATE jobs SET state=? WHERE id=?", (encoded(ps),row["parent"]))
        elif action == "confirmPlayback":
            require(row["type"] == "reel_art_review" and view["status"] == "succeeded")
            jobs = [with_signoff(db,status(j)) for j in jobs_for(db,c["id"])]
            require(next(j for j in reversed(jobs) if j["type"] == row["type"])["id"] == id)
            master = master_for(jobs, view, allow_playback=True)
            require(review_data(view).get("requiresPlayback") is True and p["renderJobId"] == master["id"] and
                    p["masterSha256"] == review_data(master)["masterSha256"] and p["artAccepted"] is True and p["editorAccepted"] is True)
            db.execute("INSERT OR IGNORE INTO playback VALUES(?,?,?,?)",(id,master["id"],p["masterSha256"],stamp()))
        else:
            require(view["status"] == "succeeded" and stage_spec(c,row["type"])["approval"])
            all_jobs = [with_signoff(db,status(j)) for j in jobs_for(db,c["id"])]
            require(next(j for j in reversed(all_jobs) if j["type"] == row["type"])["id"] == id)
            require(("review" in row["type"]) == (action == "approveFinal"))
            if row["type"] == "reel_art_review":
                master_for(all_jobs,view)
            else:
                verdict_keys = [o["key"] for o in stage_spec(c,row["type"])["outputs"] if o.get("kind") == "verdict"]
                if action == "approveFinal":
                    require(verdict_keys)
                require(all(review_data(view).get(key) == "ACCEPT" for key in verdict_keys))
            db.execute("UPDATE jobs SET approved=1 WHERE id=?", (id,))
    db.execute("INSERT INTO requests VALUES(?,?,?,?)",(c["id"],p["requestId"],fingerprint,id))
    return {"id":id}


def linked_prototype(db, c):
    if c["format"] not in REEL_EDITOR_FORMATS:
        return None
    saved = db.execute("SELECT ref AS id,title,url FROM reel_draft_sources WHERE card=?", (c["id"],)).fetchone()
    exists = db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='reel_prototypes'").fetchone()
    if exists:
        if saved or c["id"].startswith("prototype-"):
            ref_id = saved["id"] if saved else c["id"][len("prototype-"):]
            ref = db.execute("SELECT id,title,url FROM reel_prototypes WHERE id=?", (ref_id,)).fetchone()
            if ref:
                return dict(ref)
        if not saved:
            from studio_prototypes import canonical
            for link in json.loads(c["links"]):
                parsed = canonical(link.get("url"), allow_drive=True)
                if parsed:
                    ref = db.execute("SELECT id,title,url FROM reel_prototypes WHERE code=?", (parsed[0],)).fetchone()
                    if ref:
                        return dict(ref)
    return dict(saved) if saved else None


def archived_link(db, card):
    row = db.execute("SELECT url FROM reel_archives WHERE card=?", (card,)).fetchone()
    return row["url"] if row else None


def card_view(db,c):
    url = archived_link(db, c["id"])
    if url:
        return {"id":c["id"], "title":c["title"], "format":c["format"], "archiveUrl":url,
                "brief":"", "links":[], "jobs":[], "assets":[], "uploads":[],
                "approvedScriptJobId":None, "approvedFinalJobId":None}

    rows = jobs_for(db,c["id"])
    jobs = [with_signoff(db,status(row)) for row in rows]
    for j in jobs:
        if j["type"] == "reel_art_review" and j["status"] == "succeeded":
            # Preview the reviewed master even if REWORK; never imply approval.
            data = review_data(j)
            master = next((m for m in jobs if m["id"] == data.get("renderJobId") and
                           m["type"] in {"reel_render","reel_revision"} and review_data(m).get("masterSha256") == data.get("masterSha256")),None)
            if master and master.get("driveVideo"):
                j.update(driveVideo=master["driveVideo"],coverUrl=master.get("coverUrl"))
            elif master and master.get("playbackUrl"):
                j.update(playbackUrl=master["playbackUrl"],downloadUrl=master["downloadUrl"])
    if c["format"] in REEL_EDITOR_FORMATS:
        approved_masters = {review_data(j).get("renderJobId") for j in jobs if j["type"] == "reel_art_review" and j["approved"]}
        for j in jobs:
            if j["type"] in {"reel_render","reel_revision","reel_art_review"} and j["id"] not in approved_masters and review_data(j).get("renderJobId") not in approved_masters:
                j.pop("downloadUrl",None)
                for a in j.get("artifacts",[]):
                    if a["name"] == "master.mp4":
                        a.pop("downloadUrl",None)
    uploads = db.execute("SELECT * FROM assets WHERE card=? ORDER BY rowid",(c["id"],)).fetchall()
    approved_final = None
    last_review = next((j for j in reversed(jobs) if "review" in j["type"]),None)
    if last_review and last_review["approved"]:
        if last_review["type"] == "reel_art_review":
            with contextlib.suppress(Problem):
                master_for(jobs,last_review)
                approved_final = last_review["id"]
        else:
            approved_final = last_review["id"]
    tags = db.execute("SELECT tags FROM reel_card_tags WHERE card=?", (c["id"],)).fetchone()
    return {**card_design(db,c["id"]), "id":c["id"],"title":c["title"],"tags":json.loads(tags[0]) if tags else [],"format":c["format"],"brief":c["brief"],"links":json.loads(c["links"]),
            "prototype":linked_prototype(db,c), "driveFolders":folder_views(db,c["id"]),
            "approvedScriptJobId":next((j["id"] for j in reversed(jobs) if j["approved"] and j["type"].endswith("_script")),None),
            "approvedFinalJobId":approved_final, "jobs":jobs,
            "uploads":[upload_view(row) for row in uploads if not row["digest"]],"assets":[asset_view(row) for row in uploads if row["digest"]]}


def chat_turns(rows):
    result = []
    for row in rows:
        view = status(row)
        answer = review_data(view)
        result.append({"id":row["id"], "message":row["notes"], "createdAt":row["created"],
                       "status":view["status"], "error":view.get("message"), "errorCode":view.get("errorCode"),
                       "reply":answer.get("reply"), "evidence":answer.get("evidence"),
                       "model":answer.get("model"), "reasoning":answer.get("reasoning")})
        if row["type"] in ("reel_rough_cut","reel_edit_chat"):
            scan = json.loads(row["payload"]).get("context",{}).get("sourceScan")
            if scan:
                result[-1]["sourceScan"] = scan
        if row["type"] == "reel_rough_cut":
            result[-1]["montage"] = True
            if view["status"] == "succeeded" and (view.get("playbackUrl") or view.get("driveVideo")):
                result[-1]["reply"] = "Первая версия готова. Открой вкладку «Результат» для просмотра."
                if isinstance(answer.get("sceneNote"), str) and answer["sceneNote"]:
                    result[-1]["reply"] += "\n\n" + answer["sceneNote"][:1000]
        if row["type"] == "reel_edit_chat":
            ctx = json.loads(row["payload"])["context"]
            result[-1].update({key:ctx.get(key) for key in ("assetId","referenceId","jobId","sourceName","resultName","activeSource","time")})
            if ctx.get("jobId") and "resultName" not in ctx:
                result[-1].update(resultName=ctx.get("sourceName"), sourceName=None, activeSource="result")
            result[-1]["contextEvidence"] = answer.get("contextEvidence")
            result[-1]["shootingPlan"] = answer.get("shootingPlan")
            result[-1]["planStatus"] = json.loads(row["state"] or "{}").get("planResult")
    return result


def chat_user_message(turn):
    message = {"role":"user", "text":turn["message"]}
    if turn.get("sourceName") is not None:
        message.update(source=turn["sourceName"], time=turn.get("time"))
    if turn.get("resultName") is not None:
        message.update(result=turn["resultName"], time=turn.get("time"), activeSource=turn.get("activeSource"))
    return message


def chat_history(history):
    context = []
    budget = 48_000
    for t in reversed(history):
        if t["status"] != "succeeded" or not isinstance(t["reply"], str):
            continue
        exchange = [chat_user_message(t), {"role":"assistant","text":t["reply"]}]
        size = sum(len(entry["text"]) for entry in exchange)
        if size > budget or len(context) >= 40:
            break
        context[0:0] = exchange
        budget -= size
    return context


def dictation(db, c, p):
    require(c["format"] in REEL_EDITOR_FORMATS,"not_found",404)
    jid, card = p["id"], c["id"]
    cancel_id = None
    previous = db.execute("SELECT * FROM jobs WHERE id=?", (jid,)).fetchone()
    if p["op"] == "sendDictation":
        audio = base64.b64decode(p["bytes"],validate=True)
        require(0 < len(audio) <= 3 * 1024**2,"invalid_media",422)
        digest = hashlib.sha256(audio).hexdigest()
        if previous:
            require(previous["card"] == card and previous["type"] == "reel_dictation"
                    and json.loads(previous["payload"])["context"]["sha256"] == digest,"id_conflict",409)
        else:
            rows = db.execute("SELECT * FROM jobs WHERE card=? AND type='reel_dictation' ORDER BY rowid DESC LIMIT 1",(card,)).fetchone()
            if rows and status(rows)["status"] not in TERMINAL:
                # Only replace the caller's own unfinished preview on this same card.
                require(not p.get("preview") and p.get("supersedes") == rows["id"] and
                        json.loads(rows["payload"])["context"].get("preview") is True, "dictation_busy",409)
                cancel_id = rows["id"]
            # The durable SQLite outbox, its journal and the atomic queue file temporarily carry base64.
            require(shutil.disk_usage(ROOT).free >= DICTATION_ADMISSION_BYTES + 6*len(audio),"dictation_space",507)
            payload = {"jobId":jid,"cardId":card,"type":"reel_dictation","assetIds":[],
                       "context":{"audio":p["bytes"], "mime":p["mime"],"sha256":digest,"preview":bool(p.get("preview"))}}
            db.execute("INSERT INTO jobs(id,card,type,notes,created,payload) VALUES(?,?,?,?,?,?)",
                       (jid,card,payload["type"],"",stamp(),encoded(payload)))
        pump(db,card)
        if cancel_id:
            atomic_json(ROOT/"cancel"/(cancel_id+".json"), {"jobId":cancel_id,"cardId":card,"at":stamp()})
    target = row_by_id(db,"jobs",card,jid)
    require(target["type"] == "reel_dictation","not_found",404)
    current = status(target)
    return {"id":jid,"status":current["status"], "text":review_data(current).get("text"),
            "error":current.get("message"), "errorCode":current.get("errorCode")}


def generated_shoot_plan(db, card_id):
    script_job = None
    script = ""
    shots = []
    for kind in ("reel_script", "reel_storyboard"):
        rows = db.execute("SELECT * FROM jobs WHERE card=? AND type=? ORDER BY created DESC,rowid DESC", (card_id,kind))
        for row in rows:
            view = status(row)
            if view["status"] != "succeeded":
                continue
            data = review_data(view)
            if kind == "reel_script":
                script = str(data.get("script", ""))[:12000]
                script_job = row["id"]
            else:
                ancestors = json.loads(row["payload"]).get("context", {}).get("previousJobIds")
                if script_job and ancestors is not None and script_job not in ancestors:
                    continue
                for i, scene in enumerate(data.get("storyboard",[])[:100]):
                    if not isinstance(scene,dict):
                        continue
                    action=str(scene.get("action") or "")
                    dialogue=str(scene.get("dialogue") or "")
                    text=action
                    if dialogue and (not action or (dialogue!="Без реплики" and not all(line in action for line in dialogue.splitlines()))):
                        text=(action+"\n"+dialogue).strip()
                    shots.append({"id":str(uuid5(NAMESPACE_URL,f"vernatun:{row['id']}:{i}")),
                                 "scene":str(scene.get("shot",""))[:300],"timing":str(scene.get("time",""))[:100],
                                 "text":text[:1000],"done":False})
            break
    return {"revision":0,"script":script,"shots":shots}


def get_shoot_plan(db, card_id, generated=False):
    saved = db.execute("SELECT revision,script,shots FROM reel_shoot_plans WHERE card=?",(card_id,)).fetchone()
    if story.source(db,card_id):
        generated = False
        if not saved:
            return {"revision":0,"script":"","shots":[]}
    if generated or not saved:
        plan = generated_shoot_plan(db,card_id)
        if saved:
            plan["revision"] = saved["revision"]
        return plan
    return {"revision":saved["revision"],"script":saved["script"],"shots":json.loads(saved["shots"])}


def write_shoot_plan(db, card_id, plan):
    if story.source(db,card_id):
        existing = get_shoot_plan(db,card_id)
        if existing["script"] != plan["script"]:
            require(bool(plan["script"].strip()),"invalid_parameters",422)
            story.save_script(db,card_id,plan["script"].strip())
            return
        marks = {s["id"]:s["done"] for s in plan["shots"]}
        plan = {**existing,"revision":plan["revision"],
                "shots":[{**s,"done":marks.get(s["id"],s["done"])} for s in existing["shots"]]}
    db.execute("""INSERT INTO reel_shoot_plans(card,revision,script,shots) VALUES(?,?,?,?)
                  ON CONFLICT(card) DO UPDATE SET revision=excluded.revision,script=excluded.script,shots=excluded.shots""",
               (card_id,plan["revision"],plan["script"],encoded(plan["shots"])))


def plan_content(plan):
    # Checkmarks are user-owned observations and can change while the model is working.
    return (plan["script"], [{k:v for k,v in shot.items() if k != "done"} for shot in plan["shots"]])


def apply_chat_plan(db, job, proposal):
    context = json.loads(job["payload"])["context"]
    current = get_shoot_plan(db,job["card"])
    if plan_content(context["shootingPlan"]) != plan_content(current):
        return "conflict"
    if (not isinstance(proposal,dict) or not isinstance(proposal.get("script"),str) or len(proposal["script"]) > 12000
            or not isinstance(proposal.get("shots"),list) or len(proposal["shots"]) > 100):
        return "invalid"
    if story.source(db,job["card"]):
        if not proposal["script"].strip():
            return "invalid"
        story.save_script(db,job["card"],proposal["script"].strip())
        return "applied"
    previous = {shot["id"]:shot for shot in current["shots"]}
    shots = []
    for i, shot in enumerate(proposal["shots"]):
        if not isinstance(shot,dict) or any(not isinstance(shot.get(k),str) or len(shot[k]) > n
                   for k,n in (("scene",300),("timing",100),("text",1000))):
            return "invalid"
        fields = {k:shot[k] for k in ("scene","timing","text")}
        shot_id = shot.get("id")
        if shot_id is not None and (not isinstance(shot_id,str) or shot_id not in previous):
            return "invalid"
        if shot_id is None:
            shot_id = next((key for key,old in previous.items() if all(old[k]==v for k,v in fields.items())),None)
        old = previous.pop(shot_id,None)
        shots.append({**fields,"id":old["id"] if old else str(uuid5(NAMESPACE_URL,f"vernatun:{job['id']}:{i}")),
                      "done":old["done"] if old else False})
    if proposal["script"] != current["script"] or shots != current["shots"]:
        write_shoot_plan(db,job["card"],{"script":proposal["script"],"shots":shots,"revision":current["revision"]+1})
    return "applied"


def sync_chat_plans(db, card_id):
    # The outbox and worker completion are durable. Record the projection on that
    # same job in the transaction writing the document, so reads/retries are safe.
    where, args = (" AND card=?", (card_id,)) if card_id else ("", ())
    for row in db.execute("""SELECT * FROM jobs WHERE type='reel_edit_chat'
           AND json_extract(payload,'$.context.applyShootingPlan')=1
           AND json_extract(state,'$.planResult') IS NULL""" + where + " ORDER BY created,rowid",args).fetchall():
        view = status(row)
        if view["status"] not in TERMINAL:
            continue
        proposal = review_data(view).get("shootingPlan")
        result = apply_chat_plan(db,row,proposal) if view["status"] == "succeeded" and proposal is not None else "unchanged"
        db.execute("UPDATE jobs SET state=json_set(COALESCE(state,'{}'),'$.planResult',?) WHERE id=?",(result,row["id"]))


def plan_markdown(title, plan):
    sections = ["# " + title, plan["script"]]
    if plan["shots"]:
        lines = ["## План съёмки"]
        for index,shot in enumerate(plan["shots"],1):
            mark = "x" if shot["done"] else " "
            heading = " · ".join(v for v in (f"Кадр {index}",shot["timing"],shot["scene"]) if v)
            lines.append(f"- [{mark}] {heading}" + ("\n  " + shot["text"].replace("\n","\n  ") if shot["text"] else ""))
        sections.append("\n".join(lines))
    return "\n\n".join(section for section in sections if section) + "\n"


def shoot_plan(db, c, p):
    require(c["format"] in REEL_EDITOR_FORMATS,"not_found",404)
    current = get_shoot_plan(db,c["id"],p.get("generated",False))
    if p["op"] == "readShootPlanMarkdown":
        return {"markdown":plan_markdown(c["title"],current)}
    if p["op"] == "readShootPlan":
        return current
    if p["op"] == "saveShootPlan":
        # Retrying a lost acknowledgement must not create a second version.
        if current["revision"] and current["script"] == p["script"] and current["shots"] == p["shots"]:
            return current
        require(p["revision"] == current["revision"], "plan_conflict", 409)
        current.update(script=p["script"], shots=p["shots"])
    else:
        shot = next((s for s in current["shots"] if s["id"] == p["shotId"]),None)
        require(shot, "plan_conflict",409)
        if shot["done"] == p["done"]:
            return current
        shot["done"] = p["done"]
    current["revision"] += 1
    write_shoot_plan(db,c["id"],current)
    db.commit()
    return get_shoot_plan(db,c["id"])


def montage_history(history):
    # Keep the owner's timeline even if the corresponding chat or render failed.
    # Spend the remaining context budget on replies for requests such as "собери по этому плану".
    budget = 48_000
    entries = []
    for turn in reversed(history):
        message = chat_user_message(turn)
        if len(message["text"]) > budget:
            break
        entries.append([message])
        budget -= len(message["text"])
    for exchange, turn in zip(entries, reversed(history)):
        reply = turn.get("reply")
        if turn["status"] == "succeeded" and reply and len(reply) <= budget:
            exchange.append({"role":"assistant", "text":reply})
            budget -= len(reply)
    return [message for exchange in reversed(entries) for message in exchange]


def requests_rough_cut(message):
    text = " ".join(message.casefold().replace("ё", "е").split())
    text = re.sub(r'«[^»]*»|“[^”]*”|"[^"]*"', " ", text)
    visual = r"(?:видео|ролик|рилс|риелс|рилз|черновик|первую версию|черновой монтаж|монтаж|итогов(?:ый ролик|ое видео)|финальн(?:ую версию|ый ролик))"
    assembly = rf"(?:с?монтировать|склеить|собрать\s+{visual}|нарезать[\s,]+(?:и\s+)?склеить)"
    # Dictation sometimes transcribes «смонтируй» as «смонтирую». Only accept
    # that first-person form when the speaker addresses the editor directly.
    action = (
        r"с?монтируй(?:те)?|склей(?:те)?|пере(?:собери|монтируй)(?:те)?|"
        r"(?:начинай|приступай|приступи|запускай|запусти|начни)\s+(?:уже\s+)?(?:к\s+)?(?:черново(?:й|му)\s+)?монтаж[ау]?|"
        rf"(?:собери(?:те)?|сделай(?:те)?|собирай)\s+(?:(?:мне|уже|наш|этот|нам|пожалуйста)\s+)*{visual}|"
        r"собери(?:те)?\s+(?:уже\s+)?по\s+(?:(?:моим|этим|моей|этой)\s+)?(?:тайм-?кодам|раскадровке)|"
        r"смонтирую\s+(?:ты|вы)\b|"
        rf"(?:можешь|можете|прошу|хочу|(?:я )?(?:уже )?просил[аи]?|пора|давай(?:те)?|нужно|надо|тебе осталось|вам осталось)\s+"
        rf"(?:(?:уже|просто|мне|нам|все|только)\s+)*{assembly}"
    )
    decision = False
    for match in re.finditer(rf"\b(?:{action})\b", text):
        # Ignore a quoted example, planning advice or an explicitly negated action.
        before = re.split(r"[.!?;\n]", text[:match.start()])[-1].rstrip()
        if re.search(r'\b(?:как|слово|фраз[ау]|команд[ау]|если (?:скажу|напишу)|когда (?:скажу|напишу))$', before):
            continue
        if re.search(r"\b(?:как|почему|зачем|когда|разве|если|кто)\s*(?:я|ты|вы)?$", before):
            continue
        decision = not re.search(r"\b(?:не|не надо|не нужно|не стоит|не просил|не прошу|не хочу|рано)(?:\s+пока)?$", before)
    return decision


def edit_chat(db, c, p):
    require(c["format"] in REEL_EDITOR_FORMATS, "not_found", 404)
    linked = linked_prototype(db, c)
    review = p.get("publication")
    if not review and db.execute("SELECT 1 FROM sqlite_master WHERE name='reel_publication_reviews'").fetchone():
        saved = db.execute("SELECT payload FROM reel_publication_reviews WHERE card=?", (c["id"],)).fetchone()
        if saved:
            review = json.loads(saved[0])
    if not review and linked and db.execute("SELECT 1 FROM sqlite_master WHERE name='reel_prototype_metrics'").fetchone():
        from studio_prototypes import READ_PROTOTYPES, metric_view
        row = db.execute(READ_PROTOTYPES + " WHERE p.id=?", (linked["id"],)).fetchone()
        if row:
            review = {"kind":"reference", "url":row["url"], "author":row["author"], **metric_view(row)}
    def turns():
        ref_card = "ref-" + linked["id"] if linked and c["id"] == "prototype-" + linked["id"] else None
        live = chat_turns(db.execute("""SELECT * FROM jobs WHERE (card=? AND (type='reel_edit_chat' OR (type='reel_rough_cut' AND json_type(payload,'$.context.chatBuild')='array')))
                          OR (card=? AND type='reel_prototype_chat') ORDER BY created,rowid""", (c["id"],ref_card)))
        archived = [json.loads(row[0]) for row in db.execute("SELECT turn FROM reel_draft_chat_archive WHERE card=?",(c["id"],))]
        return sorted(live + archived, key=lambda t: (t["createdAt"],t["id"]))
    def page(history):
        end = len(history)
        if p.get("before"):
            end = next((index for index,t in enumerate(history) if t["id"] == p["before"]),None)
            require(end is not None,"not_found",404)
        start, size = end, 0
        while start > 0:
            next_size = len(encoded(history[start-1]).encode())
            if size + next_size > 1_000_000 and start < end:
                break
            size += next_size
            start -= 1
        visible = history[start:end]
        scans = {}
        for turn in visible:
            scan = turn.get("sourceScan")
            if scan:
                if scan not in scans:
                    scans[scan] = scan_view(db,c["id"],scan)
                turn["sourceImport"] = scans[scan]
        return {"turns":visible,"hasOlder":start > 0,"review":review}

    history = turns()
    if p["op"] == "readEditChat":
        return page(history)

    signature = hashlib.sha256(encoded({k:v for k,v in sorted(p.items()) if k not in ("requestId","publication")}).encode()).hexdigest()
    replay = db.execute("SELECT signature FROM requests WHERE card=? AND id=?", (c["id"], p["requestId"])).fetchone()
    if replay:
        require(replay["signature"] == signature, "id_conflict", 409)
    else:
        require(all(t["status"] in TERMINAL for t in history), "chat_busy", 409)
        require(db.execute("SELECT COUNT(*) FROM jobs WHERE card=? AND type='reel_edit_chat'", (c["id"],)).fetchone()[0] < 180, "chat_limit", 409)
        ref = studio_chat_folder.requested(p["message"],history,c["title"]) if c["format"]=="custom-reels" else None
        scan = None
        if ref and ref.get("folderName"):
            # A verified owner link for this project remains usable even if its parent is private.
            name = " ".join(ref["folderName"].casefold().split())
            if name == " ".join(c["title"].casefold().split()):
                previous = db.execute("""SELECT state,payload FROM jobs WHERE card=? AND type='drive_folder_scan'
                    AND json_extract(payload,'$.context.fromChat')=1 ORDER BY rowid DESC LIMIT 1""",(c["id"],)).fetchone()
                saved = json.loads(previous["state"] or "{}").get("folder",{}) if previous else {}
                previous_ctx = json.loads(previous["payload"])["context"] if previous else {}
                previous_name = previous_ctx.get("folderName") or previous_ctx.get("projectTitle")
                if not previous_name and previous_ctx.get("folderId"):
                    # First-generation links did not snapshot the title. Require an owner-specified name.
                    for turn in reversed(history):
                        named = studio_chat_folder.explicit(turn["message"])
                        if named and named.get("folderName"):
                            previous_name = named["folderName"]
                            break
                if (saved.get("status")=="succeeded" and saved.get("folderId")
                        and " ".join((previous_name or "").casefold().split()) == name):
                    ref = {"folderId":saved["folderId"],"only":ref["only"]}
        if ref and not ref.get("ambiguous"):
            scan = import_folder(db,c["id"],{"requestId":str(uuid4()),"sourceDriveId":ref.get("folderId"),
                "folderName":ref.get("folderName"),"fromChat":True,"role":"footage","comment":""})
        if ref and (ref.get("ambiguous") or (ref.get("only") and p.get("intent") != "render")):
            # A folder instruction is not a generation request. Report its live status on the same turn.
            jid = str(uuid4())
            reply = ("Папка указана для этой карточки. Статус импорта показан ниже." if scan else
                     "Укажите одну папку с исходниками. Пришлите точное название или ссылку на Google Диск.")
            payload = {"jobId":jid,"type":"reel_edit_chat","cardId":c["id"],"assetIds":[],
                       "context":{"message":p["message"],"sourceScan":scan}}
            state = {"importStatus":{"status":"succeeded","result":{"data":{"reply":reply}}}}
            db.execute("INSERT INTO jobs(id,card,type,notes,created,payload,state) VALUES(?,?,?,?,?,?,?)",
                       (jid,c["id"],"reel_edit_chat",p["message"],stamp(),encoded(payload),encoded(state)))
            db.execute("INSERT INTO requests VALUES(?,?,?,?)",(c["id"],p["requestId"],signature,jid))
            pump(db,c["id"])
            return page(turns())
        if p.get("intent") == "render" or requests_rough_cut(p["message"]):
            jid = create_job(db,c,"reel_rough_cut",p["message"],chat_build=montage_history(history),source_scan=scan)
            db.execute("INSERT INTO requests VALUES(?,?,?,?)", (c["id"],p["requestId"],signature,jid))
            pump(db,c["id"])
            return page(turns())
        source_id, ref_id = p.get("assetId"), p.get("referenceId")
        links, assets, source_name = [], [], None
        if not source_id and not ref_id:
            if linked:
                ref_id = linked["id"]
            else:
                latest = db.execute("""SELECT id FROM assets WHERE card=? AND digest IS NOT NULL
                                    AND (json_extract(info,'$.mime') LIKE 'video/%' OR json_extract(info,'$.mime') LIKE 'audio/%' OR json_extract(info,'$.mime') LIKE 'image/%') ORDER BY rowid DESC LIMIT 1""", (c["id"],)).fetchone()
                source_id = latest["id"] if latest else None
        if source_id:
            asset = row_by_id(db, "assets", c["id"], source_id)
            require(asset["digest"], "waiting_material", 409)
            source = asset_view(asset)
            require(source["mime"].startswith(("video/","audio/")) or source["mime"] in ("image/jpeg","image/png","image/webp"), "invalid_media", 422)
            assets = [{k:v for k,v in source.items() if k != "url"}]
            source_name = source["name"]
        elif ref_id:
            ref = linked if linked and linked["id"] == ref_id else None
            if not ref and db.execute("SELECT 1 FROM sqlite_master WHERE name='reel_prototypes' AND type='table'").fetchone():
                ref = db.execute("SELECT title,url FROM reel_prototypes WHERE id=?", (ref_id,)).fetchone()
            require(ref, "not_found", 404)
            links, source_name = [{"url":ref["url"]}], ref["title"]

        if not links and not assets:
            from studio_prototypes import canonical
            for link in json.loads(c["links"]):
                parsed = canonical(link.get("url"), allow_drive=True)
                if parsed:
                    links, source_name = [{"url":parsed[1]}], "Референс карточки"
                    break

        outputs = {"reel_render","reel_revision","reel_rough_cut","reel_motion"}
        output_id, output_name = None, None
        candidates = ([row_by_id(db, "jobs", c["id"], p["jobId"])] if p.get("jobId") else
                      db.execute("""SELECT * FROM jobs WHERE card=? AND type IN ('reel_render','reel_revision','reel_rough_cut','reel_motion')
                                 ORDER BY created DESC,rowid DESC""",(c["id"],)))
        for candidate in candidates:
            result = status(candidate)
            if (result["type"] in outputs and result["status"] == "succeeded"
                    and (result.get("driveVideo") or result.get("playbackUrl"))
                    and HASH.fullmatch(str(review_data(result).get("masterSha256")))):
                output_id, output_name = result["id"], stage_spec(c, result["type"])["label"]
                break
        if p.get("jobId"):
            require(output_id, "waiting_material", 409)
        for row in db.execute("SELECT * FROM assets WHERE card=? AND digest IS NOT NULL ORDER BY rowid",(c["id"],)):
            candidate = asset_view(row)
            if candidate["id"] != source_id and candidate["mime"].startswith(("video/","image/","audio/")):
                assets.append({k:v for k,v in candidate.items() if k != "url"})
        jid = str(uuid4())
        ctx = {"title":c["title"], "brief":c["brief"], "sourceName":source_name, "resultName":output_name,
               "message":p["message"], "history":chat_history(history), "assets":assets, "links":links,
               "time":p.get("time"), "activeSource":p.get("activeSource") or ("result" if p.get("jobId") else "source"),
               "assetId":source_id, "referenceId":ref_id, "jobId":output_id, "previousJobIds":[output_id] if output_id else []}
        sync_chat_plans(db,c["id"])
        ctx.update(card_design(db,c["id"]))
        reference = story.source(db,c["id"])
        if reference:
            ctx["intelReference"] = json.loads(reference["context"])
            ctx["approvedStoryRevision"] = story.approved_version(db,c["id"])
        if review:
            ctx["metrics"] = review
        if scan:
            ctx["sourceScan"] = scan
        ctx["applyShootingPlan"] = True
        ctx["shootingPlan"] = get_shoot_plan(db,c["id"])
        payload = {"jobId":jid, "type":"reel_edit_chat", "cardId":c["id"],
                   "assetIds":[a["id"] for a in assets], "context":ctx}
        waiting = {"awaitingSources":True,"importStatus":{"status":"queued"}} if scan else None
        db.execute("INSERT INTO jobs(id,card,type,notes,created,payload,state) VALUES(?,?,?,?,?,?,?)",
                   (jid,c["id"],payload["type"],p["message"],stamp(),encoded(payload),encoded(waiting) if waiting else None))
        db.execute("INSERT INTO requests VALUES(?,?,?,?)", (c["id"],p["requestId"],signature,jid))
    pump(db, c["id"])
    return page(turns())


def cancel_reference_chat(db, ref_id):
    # Deleting the parent removes its turn rows and outbox. Stop any already-published work.
    if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='reel_chat_turns'").fetchone():
        return
    draft = "prototype-" + ref_id
    preserve = db.execute("SELECT 1 FROM cards WHERE id=? AND format='custom-reels'",(draft,)).fetchone()
    for job in db.execute("SELECT j.* FROM jobs j JOIN reel_chat_turns t ON t.job=j.id WHERE t.ref=?", (ref_id,)):
        if preserve:
            turn, = chat_turns([job])
            if turn["status"] not in TERMINAL:
                turn.update(status="cancelled",error="Референс удалён во время разбора.")
            db.execute("INSERT OR IGNORE INTO reel_draft_chat_archive VALUES(?,?,?)",(draft,job["id"],encoded(turn)))
        if job["state"] is not None and status(job)["status"] not in TERMINAL:
            atomic_json(ROOT / "cancel" / (job["id"]+".json"), {"jobId":job["id"], "cardId":job["card"], "at":stamp()})


def reference_chat(db, p):
    ref_id = p["refId"]
    require(db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='reel_prototypes'").fetchone(),
            "not_found", 404)
    from studio_prototypes import READ_PROTOTYPES, metric_view, schema as prototype_schema
    prototype_schema(db)
    db.execute("""CREATE TABLE IF NOT EXISTS reel_chat_turns(
        ref TEXT NOT NULL REFERENCES reel_prototypes(id) ON DELETE CASCADE,
        request TEXT NOT NULL, job TEXT NOT NULL UNIQUE, analyze INTEGER NOT NULL,
        PRIMARY KEY(ref,request))""")
    db.execute("""CREATE TRIGGER IF NOT EXISTS reel_chat_cleanup AFTER DELETE ON reel_chat_turns
                  BEGIN DELETE FROM jobs WHERE id=OLD.job AND type='reel_prototype_chat'; END""")
    db.execute("BEGIN IMMEDIATE")
    ref = db.execute(READ_PROTOTYPES + " WHERE p.id=?", (ref_id,)).fetchone()
    require(ref, "not_found", 404)
    ref_card = "ref-" + ref_id
    def turns():
        rows = db.execute("""SELECT j.* FROM jobs j JOIN reel_chat_turns t ON j.id=t.job
                             WHERE t.ref=? ORDER BY j.created, j.rowid""", (ref_id,))
        return chat_turns(rows)
    history = turns()
    if p["op"] == "sendReferenceChat":
        msg = p["message"]
        replay = db.execute("""SELECT j.notes,t.analyze FROM reel_chat_turns t JOIN jobs j ON j.id=t.job
                               WHERE ref=? AND request=?""", (ref_id, p["requestId"])).fetchone()
        if replay:
            require(replay["notes"] == msg and bool(replay["analyze"]) == p["analyze"], "id_conflict", 409)
        else:
            require(all(t["status"] in TERMINAL for t in history), "chat_busy", 409)
            require(len(history) < 180, "chat_limit", 409)
            context = chat_history(history)
            jid = str(uuid4())
            at = stamp()
            payload = {"jobId":jid, "type":"reel_prototype_chat", "cardId":ref_card, "assetIds":[],
                       "context":{"title":ref["title"], "links":[{"url":ref["url"]}], "tags":json.loads(ref["tags"]),
                                  "message":msg, "history":context, "metrics":metric_view(ref), "observe":p["analyze"] or not context}}
            db.execute("INSERT INTO jobs(id,card,type,notes,created,payload) VALUES(?,?,?,?,?,?)",
                       (jid,ref_card,payload["type"],msg,at,encoded(payload)))
            db.execute("INSERT INTO reel_chat_turns VALUES(?,?,?,?)", (ref_id,p["requestId"],jid,int(p["analyze"])))
            db.execute("UPDATE reel_prototypes SET pinned=1 WHERE id=?", (ref_id,))
    # Use the standard SQLite outbox, including after a restart between commit and queue publish.
    pump(db, ref_card)
    return {"turns":turns()} if p["op"] == "sendReferenceChat" else {"turns":history}


def gallery_summary(db, row):
    summary = {**dict(row), "tags":json.loads(row["tags"] or "[]")}
    del summary["links"]
    if row["format"] not in REEL_EDITOR_FORMATS:
        return summary
    url = archived_link(db, row["id"])
    if url:
        summary.pop("coverUrl", None)
        return {**summary, "archiveUrl":url}
    # Resolve only the latest successful render, not every job or chat transcript.
    renders = db.execute("""SELECT id, card, type, created, approved, parent, state, '' AS notes FROM jobs
        WHERE card=? AND type IN ('reel_rough_cut','reel_motion','reel_revision','reel_render')
        ORDER BY created DESC, id DESC""", (row["id"],))
    for render in renders:
        with contextlib.suppress(Problem, OSError, ValueError):
            if not (ROOT/"results"/(render["id"]+".json")).is_file():
                continue
            view = status(render)
            if view["status"] != "succeeded":
                continue
            if view.get("coverUrl"):
                return {**summary,"coverUrl":view["coverUrl"]}
            if view.get("playbackUrl") and (ROOT/"jobs"/render["id"]/"output"/"master.mp4").is_file():
                return {**summary, "previewUrl":view["playbackUrl"], "coverUrl":view["playbackUrl"]+"?poster=1"}
    if summary.get("coverUrl"):
        return summary
    source = db.execute("""SELECT id, json_extract(info,'$.mime') AS mime FROM assets
        WHERE card=? AND digest IS NOT NULL AND json_extract(info,'$.driveVideo') IS NULL
        AND json_extract(info,'$.role') IN ('footage','reference')
        AND (json_extract(info,'$.mime') LIKE 'video/%' OR json_extract(info,'$.mime') LIKE 'image/%')
        ORDER BY json_extract(info,'$.role')='footage' DESC, touched ASC LIMIT 1""", (row["id"],)).fetchone()
    if source:
        url = f'/api/studio-production/cards/{row["id"]}/assets/{source["id"]}'
        summary["coverUrl"] = url + "?poster=1"
        if source["mime"].startswith("video/"):
            summary["previewUrl"] = url
    else:
        reference = linked_prototype(db,row)
        if reference:
            summary["previewPermalink"] = reference["url"]
        elif row["id"].startswith("pub-") and json.loads(row["links"]):
            summary["previewPermalink"] = json.loads(row["links"])[0].get("url")
    return summary


def gallery_poster(info):
    # Reuse the normal per-card file lookup. No generated images remain on disk.
    source = ROOT/info["relative"]
    require(info["mime"].startswith(("image/","video/")) and ROOT in source.parents
            and source.resolve() == source and source.is_file() and source.stat().st_nlink == 1, "not_found",404)
    args = ["ffmpeg","-nostdin","-v","error","-max_streams","64",
            "-format_whitelist","mov,matroska,webm,avi,jpeg_pipe,png_pipe,webp_pipe",
            "-protocol_whitelist","file","-threads","1","-i",str(source),
            "-an","-sn","-dn","-map","0:v:0","-frames:v","1","-filter_threads","1",
            "-vf","scale=480:854:force_original_aspect_ratio=decrease","-threads","1",
            "-c:v","mjpeg","-q:v","4","-f","image2pipe","pipe:1"]
    try:
        proc = subprocess.run(args,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,
                              timeout=8,preexec_fn=probe_limits)
    except (OSError, subprocess.TimeoutExpired):
        raise Problem("not_found",404)
    require(proc.returncode == 0 and 0 < len(proc.stdout) <= 1024**2,"not_found",404)
    return {"jpeg":base64.b64encode(proc.stdout).decode("ascii")}


TEAM = None  # One request per process. Keep observations outside request identity.
def run(p):
    global TEAM
    TEAM = p.pop("instagramTeam", None)
    op = p["op"]
    if op == "galleryPoster":
        return gallery_poster(run({**p, "op":"file","download":False}))
    if op in {"intelligenceReadSettings", "intelligenceSaveSettings", "intelligenceReadRuns", "intelligenceReadEdition", "intelligenceStart"}:
        sys.path.insert(0, str(REPO / "shared/studio-production"))
        from intelligence_config import config_operation, ConfigError
        try:
            if op == "intelligenceStart":
                from studio_prototypes import resolve_filter_tags
                with contextlib.closing(db_open()) as tag_db:
                    return config_operation(p, ROOT, REPO, lambda tags: resolve_filter_tags(tag_db, tags))
            return config_operation(p, ROOT, REPO)
        except ConfigError as exc:
            raise Problem(exc.code, exc.status) from exc
    if op == "catalog":
        data = catalog()
        return {"schemaVersion":data["schemaVersion"],"formats":data["formats"]}
    db = db_open()
    try:
        if op in {"publishedStories", "linkPublishedStory"}:
            return story.published_stories(db, p, require)
        if op in {"readReferenceChat","sendReferenceChat"}:
            return reference_chat(db, p)
        if op in {"addSession","findSession","revokeSession"}:
            if op == "findSession":
                row = db.execute("SELECT id,token csrfToken,expires expiresAt FROM sessions WHERE id=? AND expires>?",(p["id"],stamp())).fetchone()
                return {"session": dict(row) if row else None}
            with db:
                db.execute("BEGIN IMMEDIATE")
                if op == "addSession":
                    v = p["session"]
                    db.execute("DELETE FROM sessions WHERE expires<=?",(stamp(),))
                    require(db.execute("SELECT COUNT(*) FROM sessions").fetchone()[0] < 50,"session_limit",429)
                    db.execute("INSERT INTO sessions VALUES(?,?,?)",(v["id"],v["csrfToken"],v["expiresAt"]))
                else:
                    db.execute("DELETE FROM sessions WHERE id=?",(p["id"],))
            return {"ok":True}
        if op.startswith("prototype"):
            from studio_prototypes import run as run_prototypes
            result = run_prototypes(db, p, require, cancel_chat=cancel_reference_chat, job_status=status)
            if op in {"prototypeDetail", "prototypeSettings", "prototypeTags", "prototypeCreateTag", "prototypeRenameTag", "prototypeDeleteTag", "prototypeResolveTags", "prototypeOpenDraft"}:
                return result
            # Serialize the projection of committed data with other exports. The worker reads
            # only public Instagram shortcodes and has no access to the Studio database.
            with db:
                db.execute("BEGIN IMMEDIATE")
                path = ROOT / "cards" / ".prototype-exclusions.json"
                codes = [row[0] for row in db.execute("""
                    SELECT p.code FROM reel_prototypes p LEFT JOIN reel_prototype_metrics m ON m.ref=p.id
                    LEFT JOIN reel_reference_intel i ON i.ref=p.id
                    WHERE p.code NOT LIKE 'drive:%' AND (p.source='manual' OR p.pinned=1 OR i.ref IS NOT NULL OR json_extract(m.payload,'$.comparison.version')=1)
                    UNION SELECT code FROM reel_prototype_hidden WHERE code NOT LIKE 'drive:%'
                    ORDER BY code""")]
                payload = encoded(codes).encode()
                if not path.is_file() or path.read_bytes() != payload:
                    atomic_json(path, codes)
            return result
        if op == "pump":
            db.execute("BEGIN IMMEDIATE")
            pump(db)
            return {"ok":True}
        if op == "formatAnalytics":
            spec = format_spec(p["format"])
            with db:
                db.execute("BEGIN")
                cards = db.execute("SELECT COUNT(*) FROM cards WHERE format=?", (spec["id"],)).fetchone()[0]
                assets = db.execute("""SELECT COUNT(*) FROM assets JOIN cards ON cards.id=assets.card
                                       WHERE format=? AND digest IS NOT NULL""", (spec["id"],)).fetchone()[0]
                stages = dict(db.execute("""SELECT jobs.type, COUNT(DISTINCT jobs.card) FROM jobs
                                            JOIN cards ON cards.id=jobs.card WHERE cards.format=?
                                            GROUP BY jobs.type""", (spec["id"],)))
            return {"cards": cards, "assets": assets, "stages": [
                {"id": stage["id"], "label": stage["label"], "count": stages.get(stage["id"], 0)}
                for stage in spec["stages"]]}
        if op == "readReelFolder":
            return reel_folder_setting(db)
        if op == "saveReelFolder":
            with db:
                db.execute("BEGIN IMMEDIATE")
                saved = reel_folder_setting(db)
                folder = p["folder"]
                require(folder is None or DRIVE_ID.fullmatch(folder), "invalid_reel_folder",422)
                if saved["folder"] != folder:
                    require(saved["revision"] == p["revision"], "reel_folder_conflict",409)
                    db.execute("INSERT OR REPLACE INTO reel_input_folder VALUES(1,?,?)", (folder,saved["revision"]+1))
                return reel_folder_setting(db)
        if op == "galleryTags":
            from studio_prototypes import ensure_tag_catalog
            with db:
                db.execute("BEGIN IMMEDIATE")
                ensure_tag_catalog(db)
                return {"posts": {r[0]: json.loads(r[1]) for r in db.execute("SELECT id,tags FROM reel_post_tags")},
                        "catalog": [r[0] for r in db.execute("SELECT name FROM reel_tags ORDER BY name")],
                        "hidden": [r[0] for r in db.execute("SELECT id FROM reel_gallery_removed WHERE kind='published'")]}
        if op == "tagOwnReel":
            from studio_prototypes import ensure_tag_catalog, clean_tags, catalog_tags
            tags = clean_tags(p["tags"])
            require(tags is not None, "invalid_parameters", 422)
            with db:
                db.execute("BEGIN IMMEDIATE")
                ensure_tag_catalog(db)
                tags = catalog_tags(db, tags)
                if p["kind"] == "draft":
                    require(card_row(db, p["id"])["format"] in REEL_EDITOR_FORMATS, "not_found", 404)
                    db.execute("INSERT OR REPLACE INTO reel_card_tags(card,tags) VALUES(?,?)", (p["id"], encoded(tags)))
                else:
                    db.execute("INSERT OR REPLACE INTO reel_post_tags(id,tags) VALUES(?,?)", (p["id"], encoded(tags)))
            return {"tags": tags}
        if op == "removeOwnReel":
            kind, item_id = p["kind"], p["id"]
            with db:
                db.execute("BEGIN IMMEDIATE")
                if kind == "draft":
                    require(card_row(db, item_id)["format"] == "custom-reels", "not_found", 404)
                else:
                    require(kind == "published" and re.fullmatch(r"ig-ours-[A-Za-z0-9_-]{1,160}", item_id), "invalid_parameters", 422)
                db.execute("INSERT OR IGNORE INTO reel_gallery_removed VALUES(?,?)", (kind, item_id))
            return {"deleted": True}
        if op == "publishedReelExclusions":
            return {"ids": [r[0] for r in db.execute("SELECT id FROM reel_gallery_removed WHERE kind='published'")]}
        if op == "planCards":
            rows = db.execute("""SELECT c.id, c.title, c.format, t.tags FROM cards c
                                 LEFT JOIN reel_card_tags t ON t.card=c.id
                                 WHERE NOT EXISTS (SELECT 1 FROM reel_gallery_removed h WHERE h.kind='draft' AND h.id=c.id)
                                 ORDER BY c.rowid""")
            return {"cards": [{**dict(row), "tags": json.loads(row["tags"] or "[]")} for row in rows]}
        if op == "cards":
            f = format_spec(p["format"])["id"] if p.get("format") else None
            return {"cards": [gallery_summary(db,row) for row in db.execute("""
                SELECT c.id, c.title, c.format, c.links, t.tags, substr(c.brief, 1, 600) AS brief,
                  (SELECT json_extract(a.info, '$.coverUrl') FROM assets a
                   WHERE a.card = c.id AND a.digest IS NOT NULL
                     AND json_extract(a.info, '$.role') = 'footage'
                     AND json_extract(a.info, '$.coverUrl') IS NOT NULL
                   ORDER BY a.touched DESC LIMIT 1) AS coverUrl
                FROM cards c LEFT JOIN reel_card_tags t ON t.card=c.id WHERE (? IS NULL OR c.format = ?)
                AND NOT EXISTS (SELECT 1 FROM reel_gallery_removed h WHERE h.kind='draft' AND h.id=c.id)
                ORDER BY c.rowid DESC
            """, (f, f))]}
        if op == "openReelPublication":
            id = p["id"]
            with db:
                db.execute("BEGIN IMMEDIATE")
                if p.get("preferredId") and db.execute("SELECT 1 FROM cards WHERE id=? AND format='custom-reels'",(p["preferredId"],)).fetchone():
                    id = p["preferredId"]
                existing = db.execute("SELECT format FROM cards WHERE id=?", (id,)).fetchone()
                if not existing:
                    require(re.fullmatch(r"pub-[a-f0-9]{32}",id), "not_found",404)
                    require(db.execute("SELECT COUNT(*) FROM cards").fetchone()[0] < 2000,"limit_reached",409)
                    url = p["publication"].get("url")
                    links = [{"url":url,"comment":"Наша публикация в Instagram"}] if url else []
                    db.execute("INSERT INTO cards VALUES(?,?,?,?,?)", (id,"custom-reels",p["title"],"",encoded(links)))
                    db.execute("INSERT OR IGNORE INTO reel_gallery_removed VALUES('draft',?)", (id,))
                else:
                    require(existing["format"] == "custom-reels", "id_conflict",409)
                db.execute("INSERT OR REPLACE INTO reel_publication_reviews VALUES(?,?)", (id, encoded(p["publication"])))
            return card_view(db,card_row(db,id))
        if op == "create":
            id = p.get("id") or str(uuid4())
            with db:
                db.execute("BEGIN IMMEDIATE")
                require(db.execute("SELECT COUNT(*) FROM cards").fetchone()[0] < 2000,"limit_reached",409)
                existing = db.execute("SELECT * FROM cards WHERE id=?",(id,)).fetchone()
                fmt = format_spec(p["format"])["id"]
                if existing:
                    require(existing["format"] == fmt and existing["title"] == p["title"] and existing["brief"] == p["brief"]
                            and json.loads(existing["links"]) == p["links"], "id_conflict",409)
                else:
                    db.execute("INSERT INTO cards VALUES(?,?,?,?,?)",(id,fmt,p["title"],p["brief"],encoded(p["links"])))
            return card_view(db,card_row(db,id))
        c = card_row(db,p["cardId"])
        if archived_link(db, c["id"]):
            require(op == "card", "reel_archived", 409)
            return card_view(db,c)
        if op in {"append","uploadStatus"}:
            return update_file(db,c["id"],p["id"],p)
        if op == "file":
            id = p["id"]
            if p["name"] is None:
                a = row_by_id(db,"assets",c["id"],id)
                require(a["digest"], "not_found",404)
                info = json.loads(a["info"])
                require(not info.get("driveVideo"), "not_found",404)
                original = (ROOT/"jobs"/info["insertJobId"]/"output"/"insert.mp4" if info.get("insertJobId")
                            else asset_dir(c["id"],id)/"original")
                return {"relative":str(original.relative_to(ROOT)), "name":info["name"], "mime":info["mime"]}
            job = status(row_by_id(db,"jobs",c["id"],id))
            art = next((a for a in job.get("artifacts",[]) if a["name"] == p["name"]),None)
            require(art and not art.get("driveVideo") and job["status"] == "succeeded","not_found",404)
            if p.get("download") and c["format"] in REEL_EDITOR_FORMATS and p["name"] == "master.mp4":
                reviews = [status(r) for r in jobs_for(db,c["id"]) if r["approved"] and r["type"] == "reel_art_review"]
                require(any(review_data(r).get("renderJobId") == id and review_data(r).get("masterSha256") == review_data(job).get("masterSha256") for r in reviews),
                        "master_not_approved",403)
            return {"relative":str(Path("jobs")/id/"output"/art["name"]), "name":art["name"],"mime":art["mimeType"]}
        db.execute("BEGIN IMMEDIATE")
        # A maintenance run could have committed between the first lookup and BEGIN.
        if archived_link(db, c["id"]):
            require(op == "card", "reel_archived", 409)
            return card_view(db,c)
        if op in {"readStory","changeStory","readShootPlan","readShootPlanMarkdown","saveShootPlan","checkShot","readEditChat","sendEditChat","job","action"} and c["format"] in REEL_EDITOR_FORMATS:
            sync_chat_plans(db,c["id"])
            if story.source(db,c["id"]):
                story.reconcile(db,c["id"],status)
        if op in {"readStory","changeStory"}:
            result = story.command(db,c,p,ROOT,REPO,status,require,card_design(db,c["id"])["design"])
            if op == "changeStory":
                pump(db,c["id"])
            db.commit()
            return result
        if op in {"readShootPlan","readShootPlanMarkdown","saveShootPlan","checkShot"}:
            result = shoot_plan(db,c,p)
            db.commit()
            return result
        if op in {"readDictation","sendDictation"}:
            return dictation(db,c,p)
        if op in {"readEditChat","sendEditChat"}:
            if db.execute("SELECT 1 FROM jobs WHERE card=? AND type='drive_folder_scan' AND json_extract(payload,'$.context.fromChat')=1 LIMIT 1",(c["id"],)).fetchone():
                pump(db,c["id"])
                db.execute("BEGIN IMMEDIATE")
            result = edit_chat(db, card_row(db, p["cardId"]), p)
            db.commit()
            return result
        if op == "update":
            c = card_row(db, p["cardId"])  # Read untouched fields under the write lock, including appended chat answers.
            fields = p["fields"]
            if "design" in fields:
                styles = card_design(db, c["id"])["design"]
                for section, values in fields["design"].items():
                    styles[section].update(values)
                db.execute("""INSERT INTO card_design(card,styles) VALUES(?,?)
                              ON CONFLICT(card) DO UPDATE SET styles=excluded.styles""",
                           (c["id"], encoded(styles)))
            if "tags" in fields:
                from studio_prototypes import clean_tags, ensure_tag_catalog, catalog_tags
                tags = clean_tags(fields["tags"])
                require(c["format"] in REEL_EDITOR_FORMATS and tags is not None, "invalid_parameters", 422)
                ensure_tag_catalog(db)
                db.execute("INSERT OR REPLACE INTO reel_card_tags(card,tags) VALUES(?,?)",
                           (c["id"], encoded(catalog_tags(db,tags))))
            db.execute("UPDATE cards SET title=?,brief=?,links=? WHERE id=?", (
                fields.get("title",c["title"]), fields.get("brief",c["brief"]), encoded(fields.get("links",json.loads(c["links"]))),c["id"]))
            c = card_row(db,c["id"])
        elif op == "importDefaultReelFolder":
            require(c["format"] == "custom-reels", "invalid_format",422)
            id = import_default_reel_folder(db,c["id"],p["requestId"])
            require(id, "reel_folder_missing",422)
            pump(db,c["id"])
            return {"id":id}
        elif op in {"importDrive","importDriveFolder"}:
            id = import_folder(db,c["id"],p) if op == "importDriveFolder" else import_video(db,c["id"],p)
            pump(db,c["id"])
            return {"id":id}
        elif op == "setAudioRole":
            set_audio_role(db,c["id"],p)
        elif op == "upload":
            result = create_upload(db,c,p)
            db.commit()
            return result
        elif op in {"action","job"}:
            sync_drive_folders(db,c["id"])
            sync_video_transfers(db,c["id"])
            result = command(db,c,p)
            db.commit()
            db.execute("BEGIN IMMEDIATE")
            pump(db,c["id"])
            return result
        elif op != "card":
            raise Problem("not_found",404)
        pump(db,c["id"])
        return card_view(db,c)
    finally:
        db.close()


if __name__ == "__main__":
    os.umask(0o007)
    try:
        print(encoded(run(json.load(sys.stdin))))
    except Problem as exc:
        print(encoded({"error":exc.code,"status":exc.status}))
