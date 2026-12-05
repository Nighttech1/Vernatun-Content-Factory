"""Read-only diagnostics for a stalled Drive import and the Dec 5 capacity incident."""
from collections import Counter
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import build_opener, HTTPRedirectHandler, Request


def report(name, **fields):
    print(name, json.dumps(fields, separators=(",", ":")), flush=True)


def public_folder(folder):
    """Use only Google's listing surface; never dereference or download a listed file."""
    class GoogleRedirect(HTTPRedirectHandler):
        def redirect_request(self, req, fp, code, msg, headers, url):
            target = urlsplit(url)
            if target.scheme != "https" or target.hostname not in {"drive.google.com", "accounts.google.com"}:
                raise ValueError("unexpected provider")
            return super().redirect_request(req, fp, code, msg, headers, url)
    try:
        req = Request("https://drive.google.com/embeddedfolderview?id=" + folder,
                      headers={"User-Agent": "Vernatun-Drive-Availability/1.0"})
        with build_opener(GoogleRedirect()).open(req, timeout=10) as response:
            if urlsplit(response.geturl()).hostname == "accounts.google.com":
                return "sign_in_required"
            prefix = response.read(150000).decode(errors="ignore")
            return "anonymous_listing_visible" if re.search(r'class="[^"]*\bflip-entry\b', prefix) else "unverified"
    except HTTPError as exc:
        return "provider_" + str(exc.code)
    except (OSError, URLError, ValueError):
        return "unverified"


def import_summary():
    state = Path("/var/lib/vernatun-content")
    db = sqlite3.connect((state/"web"/"studio.sqlite3").as_uri() + "?mode=ro", uri=True, timeout=4)
    db.row_factory = sqlite3.Row
    title = "как понять что нравишься армянину"
    canonical = lambda text: " ".join(re.findall(r'\w+', text.casefold()))
    cards = [r["id"] for r in db.execute("SELECT id,title FROM cards")
             if canonical(r["title"]) in {title, title.replace("что ", "что ты ")}]
    report("STUDIO_IMPORT_MATCH", count=len(cards))
    for card in cards:
        jobs = db.execute("SELECT id,type,payload,state FROM jobs WHERE card=? AND type IN "
                          "('drive_folder_scan','drive_asset_import') ORDER BY rowid DESC", (card,)).fetchall()
        details = Counter()
        latest = None
        folder = None
        for job in jobs:
            uid = job["id"]
            if not re.fullmatch(r'[0-9a-fA-F-]{36}', uid):
                continue
            packet = {}
            for queue in ("results","failed","running","queue"):
                file = state/queue/(uid+".json")
                if file.is_file() and not file.is_symlink():
                    packet = json.loads(file.read_bytes())
                    break
            def safe(value):
                return value if isinstance(value, str) and re.fullmatch(r'[a-z_]{1,55}', value) else None
            status = safe(packet.get("status")) or ("queued" if packet else "unknown")
            code = safe((packet.get("error") or {}).get("code"))
            details[job["type"]+"."+status] += 1
            if latest is None:
                latest = dict(kind=job["type"], status=status, error=code, stage=safe(packet.get("stage")),
                              attempt=packet.get("attempt"), retryAfter=packet.get("retryAfter"))
            if job["type"]=="drive_folder_scan" and folder is None:
                folder = json.loads(job["payload"]).get("context",{}).get("folderId")
        assets = [json.loads(r[0]) for r in db.execute("SELECT info FROM assets WHERE card=?", (card,))]
        verified = sum(bool((a.get("driveVideo") or {}).get("downloadVerified")) for a in assets)
        probe = public_folder(folder) if folder and re.fullmatch(r'[\w-]{1,160}',folder,re.ASCII) else "unavailable"
        report("STUDIO_IMPORT_SUMMARY", jobs=len(jobs), by_status=details, latest=latest, assets=len(assets),
               verified=verified, source="folder" if folder else "unknown", anonymousAccess=probe)


def recent_allocations():
    # Times bracket the two receipts. Aggregate metadata only, without emitting paths or file contents.
    since = int(datetime(2026,12,5,14,2,10,tzinfo=timezone.utc).timestamp())
    until = int(datetime(2026,12,5,17,42,10,tzinfo=timezone.utc).timestamp())
    groups = ["/var/log/journal","/var/log","/var/lib/systemd","/var/lib/apt","/var/lib/docker","/var/lib/containerd",
              "/var/lib/vernatun-content","/var/lib/vernatun-worker-private","/var/lib/content-factory","/var/cache",
              "/var/lib","/var/tmp","/tmp","/opt/content-factory","/opt/vernatun-media","/opt","/root","/home","/usr"]
    changed = subprocess.run(["find","/","-xdev","-type","f","-newermt","@"+str(since),"!","-newermt","@"+str(until),
                              "-print0"],stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=100).stdout.split(b'\0')
    changed = [os.fsdecode(name) for name in changed if name]
    touched, created, seen = Counter(), Counter(), set()
    opt_created, opt_types = Counter(), Counter()
    log_types = {".log", ".jsonl", ".db", ".sqlite", ".sqlite3", ".gz", ".vcdiff", ".pack", ".md", ".js", ".zip"}
    common_dirs = {"logs", "log", "cache", ".cache", "releases", "backups", ".git", "sessions",
                   "node_modules", ".next", "output", "artifacts", "data", "uploads", "vendor", "storage"}
    for offset in range(0,len(changed),120):
        names = changed[offset:offset+120]
        stats = subprocess.run(["stat","--printf=%d %i %b %W %n\\0","--",*names],stdout=subprocess.PIPE,
                               stderr=subprocess.DEVNULL,timeout=10).stdout.split(b'\0')
        for row in filter(None,stats):
            dev,ino,blocks,birth,raw = row.split(b' ',4)
            key = (dev,ino)
            if key in seen: continue
            seen.add(key)
            path = os.fsdecode(raw)
            group = next((g for g in groups if path.startswith(g+"/")),"other")
            allocation = int(blocks)*512
            touched[group] += allocation
            if since <= int(birth) <= until:
                created[group] += allocation
                if group == "/opt":
                    parts = Path(path).parts
                    service = parts[2] if len(parts)>2 and re.fullmatch(r"[A-Za-z][A-Za-z0-9_-]{1,38}",parts[2]) else "other"
                    category = next((part for part in parts[3:-1] if part in common_dirs),"other")
                    ext = Path(path).suffix.lower()
                    opt_created[service+"/"+category] += allocation
                    opt_types[ext if ext in log_types else "other"] += allocation
    report("STUDIO_STORAGE_OPT", newAllocatedByProgram=dict(opt_created),newAllocatedByType=dict(opt_types))
    report("STUDIO_STORAGE_INTERVAL", modifiedAllocated=dict(touched), createdAllocated=dict(created))


if __name__ == "__main__":
    import_summary()
    recent_allocations()
