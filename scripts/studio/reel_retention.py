"""Operator-only Studio maintenance. No HTTP entry point or filesystem paths from clients."""
import argparse
import contextlib
import datetime as dt
import fcntl
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import sqlite3
import stat
import sys

REPO = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("studio_store", REPO / "веб/scripts/studio-production-store.py")
store = importlib.util.module_from_spec(spec)
spec.loader.exec_module(store)
ROOT = store.ROOT
SCRATCH = Path(os.getenv("STUDIO_SCRATCH", "/var/lib/vernatun-worker-private/attempts"))
REGISTER = REPO / "веб/data/growth/instagram-published.json"
CARD = re.compile(r"[a-zA-Z0-9_-]{1,120}")
UID = re.compile(r"[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}")
MEDIA = re.compile(r"[a-zA-Z0-9_.-]{1,110}\.(?:mp4|mov|m4v|webm|mkv|avi|mp3|wav|aac|ogg|m4a|flac|jpg|jpeg|png|webp)", re.I)
MOSCOW = dt.timezone(dt.timedelta(hours=3))


class Hold(Exception):
    pass


def check(condition, reason):
    if not condition:
        raise Hold(reason)


def digest(plan):
    return hashlib.sha256(json.dumps(plan, sort_keys=True).encode()).hexdigest()


def published(card):
    posts = [p for p in json.loads(REGISTER.read_bytes())["posts"] if p.get("analyticsId") == card]
    if not posts:
        return None
    check(len(posts) == 1, "ambiguous_publication")
    p = posts[0]
    code = p.get("code")
    check(p.get("status") == "published" and p.get("format") == "REL"
          and "mosarmclub.vibe" in p.get("accounts", []) and re.fullmatch(r"[\w-]{1,64}", code or "", re.ASCII)
          and re.fullmatch(r"https://(?:www\.)?instagram\.com/(?:mosarmclub\.vibe/)?(?:p|reel)/"
                           + re.escape(code) + r"/?", p.get("url") or ""), "unverified_publication")
    day = dt.date.fromisoformat(p["date"])
    check(day <= dt.datetime.now(MOSCOW).date(), "future_publication")
    return f"https://www.instagram.com/reel/{code}/", day


def finished(db, card, rows, assets):
    for queue in ("queue","running","cancel","results","failed"):
        folder = ROOT / queue
        check(folder.resolve(strict=True) == folder and folder.is_dir() and os.access(folder, os.X_OK), "unavailable_queue")
    views = []
    for row in rows:
        uid = row["id"]
        check(UID.fullmatch(uid), "invalid_job_id")
        check(row["state"] is not None and not any(os.path.lexists(ROOT / name / (uid + ".json"))
              for name in ("queue", "running", "cancel")) and not os.path.lexists(SCRATCH / ("transfer-" + uid)),
              "pending_job")
        state = json.loads(row["state"])
        check(not state.get("awaitingDrive") and not state.get("importStatus"), "import_pending")
        if row["type"] == "drive_folder_scan":
            check(state.get("folder"), "folder_pending")
        if row["type"] == "reel_edit_chat":
            check(state.get("insertChecked"), "insert_pending")
        view = store.with_signoff(db, store.status(row))
        check(view["status"] in ("succeeded", "cancelled", "failed"), "pending_job")
        views.append(view)
    check(all(a["digest"] and a["uploaded"] == a["size"] for a in assets), "unfinished_upload")
    check(not db.execute("""SELECT 1 FROM drive_transfers t JOIN assets a ON a.id=t.asset
                          WHERE a.card=? AND (t.receipt IS NULL OR t.cleaned!=1)""", (card,)).fetchone(),
          "transfer_unresolved")
    post = published(card)
    if post and not (views and views[-1]["type"] == "reel_delivery" and views[-1]["status"] == "succeeded"):
        url, day = post
        # Date-only evidence never licenses removal of files added on the same day.
        cutoff = dt.datetime.combine(day, dt.time(), MOSCOW)
        for view in views:
            for field in ("createdAt", "finishedAt"):
                if view.get(field):
                    check(dt.datetime.fromisoformat(view[field].replace("Z","+00:00")) < cutoff, "newer_work")
        check(all(a["touched"] < cutoff.timestamp() for a in assets), "newer_upload")
        return url, cutoff.timestamp(), None
    check(views and views[-1]["type"] == "reel_delivery" and views[-1]["status"] == "succeeded", "in_development")
    review = next((v for v in reversed(views) if v["type"] == "reel_art_review"), None)
    check(review and review["approved"] and review["status"] == "succeeded", "approval_missing")
    master = store.master_for(views, review)
    receipt = store.review_data(views[-1])["delivery"]
    sha = store.review_data(master)["masterSha256"]
    ctx = json.loads(rows[-1]["payload"])["context"]
    check(receipt["cardId"] == card and receipt["versionId"] == master["id"] == ctx["approvedRenderJobId"]
          and receipt["sha256"] == sha == ctx["approvedMasterSha256"] == store.review_data(views[-1])["masterSha256"]
          and receipt["downloadVerified"] is True and store.DRIVE_ID.fullmatch(receipt["driveId"])
          and receipt["driveUrl"] in ("https://drive.google.com/open?id="+receipt["driveId"],
                                      "https://drive.google.com/file/d/"+receipt["driveId"]+"/view")
          and type(receipt["bytes"]) is int and receipt["bytes"] > 0, "wrong_delivery")
    started = dt.datetime.fromisoformat(rows[-1]["created"].replace("Z","+00:00")).timestamp()
    check(all(a["touched"] <= started for a in assets), "newer_upload")
    bound_assets = set(json.loads(rows[-1]["payload"])["assetIds"])
    check(bound_assets == {a["id"] for a in assets}, "delivery_inputs_changed")
    return "https://drive.google.com/file/d/"+receipt["driveId"]+"/view", started, receipt


def inspect_file(path):
    check(path.resolve(strict=True) == path and path.stat().st_dev == ROOT.stat().st_dev, "unsafe_path")
    with os.fdopen(os.open(path, os.O_NOFOLLOW | os.O_NONBLOCK | os.O_RDONLY), "rb") as file:
        st = os.fstat(file.fileno())
        check(stat.S_ISREG(st.st_mode) and st.st_nlink == 1, "unsafe_file")
        sha = store.file_hash(file)
        check(store.same_version(path.lstat(), st), "changed_file")
        return dict(inode=st.st_ino, device=st.st_dev, owner=st.st_uid, size=st.st_size,
                    modified=st.st_mtime_ns, allocated=st.st_blocks * 512, sha256=sha)


def context(db, card):
    check(CARD.fullmatch(card) and store.card_row(db, card)["format"] == "custom-reels", "wrong_card")
    check(SCRATCH.is_dir() and SCRATCH.resolve() == SCRATCH and os.access(SCRATCH, os.R_OK | os.X_OK), "scratch_unavailable")
    rows = db.execute("SELECT * FROM jobs WHERE card=? ORDER BY created,id", (card,)).fetchall()
    assets = db.execute("SELECT * FROM assets WHERE card=? ORDER BY id", (card,)).fetchall()
    url, cutoff, receipt = finished(db, card, rows, assets)
    job_ids = {r["id"] for r in rows}
    ids = job_ids | {a["id"] for a in assets}
    for other in db.execute("SELECT payload FROM jobs WHERE card<>?", (card,)):
        if ids.intersection(re.findall(UID.pattern, other["payload"])):
            raise Hold("shared_job_or_asset")
    for other in db.execute("SELECT info FROM assets WHERE card<>?", (card,)):
        check(json.loads(other["info"]).get("insertJobId") not in job_ids, "shared_insert")
    # Include all terminal records and card inputs, not just the final delivery.
    state = digest([[dict(r),store.status(r)] for r in rows] + [dict(a) for a in assets])
    return rows, assets, job_ids, url, cutoff, receipt, state


def inventory(db, card):
    rows, assets, job_ids, url, cutoff, receipt, state = context(db,card)
    files = {}
    for a in assets:
        check(UID.fullmatch(a["id"]), "invalid_asset")
        info = json.loads(a["info"])
        folder = store.asset_dir(card, a["id"])
        check(not os.path.lexists(folder / "partial"), "partial")
        if "insertJobId" in info:
            check(info["insertJobId"] in job_ids, "foreign_insert")
            path = ROOT / "jobs" / info["insertJobId"] / "output/insert.mp4"
        else:
            path = folder / "original"
        if not os.path.lexists(path) and store.valid_drive(info.get("driveVideo"), a["digest"], a["size"]):
            continue
        data = inspect_file(path)
        check(data["sha256"] == a["digest"] and data["size"] == a["size"], "changed_source")
        files[str(path.relative_to(ROOT))] = data
    for row in rows:
        output = ROOT / "jobs" / row["id"] / "output"
        if not os.path.lexists(output):
            continue
        check(output.is_dir() and output.resolve() == output, "unsafe_output")
        view = store.status(row)
        allowed = {item["name"] for item in view.get("artifacts", [])}
        for path in sorted(output.iterdir()):
            check(not path.is_symlink() and path.is_file(), "unknown_output")
            if path.suffix.lower() in (".json", ".txt", ".md", ".srt", ".vtt"):
                continue
            check(MEDIA.fullmatch(path.name) and path.name in allowed and view["status"] == "succeeded",
                  "unknown_artifact")
            entry = inspect_file(path)
            if path.name == "master.mp4":
                check(store.review_data(view)["masterSha256"] == entry["sha256"], "changed_master")
            files[str(path.relative_to(ROOT))] = entry
    if not receipt:
        check(all(x["modified"] < cutoff * 1e9 for x in files.values()), "newer_file")
    else:
        end = dt.datetime.fromisoformat(store.status(rows[-1])["finishedAt"].replace("Z","+00:00"))
        check(all(x["modified"] <= end.timestamp() * 1e9 for x in files.values()), "newer_file")
    check(files, "no_local_media")
    for name, entry in files.items():
        owner = (ROOT/"jobs" if name.startswith("jobs/") else ROOT/"web/studio.sqlite3").stat().st_uid
        check(entry["owner"] == owner, "unknown_owner")
    return {"card":card, "url":url, "version":1, "files":files, "cutoff":cutoff,
            "state":state, "receipt":receipt}


def location(card, rel, fingerprint):
    parts = Path(rel).parts
    source = (len(parts) == 5 and parts[:3] == ("cards",card,"assets") and UID.fullmatch(parts[3])
              and parts[4] == "original")
    output = (len(parts) == 4 and parts[0] == "jobs" and UID.fullmatch(parts[1]) and parts[2] == "output"
              and MEDIA.fullmatch(parts[3]))
    check(CARD.fullmatch(card) and store.HASH.fullmatch(fingerprint) and (source or output), "unsafe_manifest")
    return ROOT / rel, ROOT / "web" / "reel-quarantine" / fingerprint / hashlib.sha256(rel.encode()).hexdigest()


def check_open(files):
    # Operator must have host-wide visibility of open files.
    keys = {(i["device"],i["inode"]) for i in files.values()}
    for process in Path("/proc").iterdir():
        if process.name.isdecimal():
            try:
                for fd in (process/"fd").iterdir():
                    try:
                        st = fd.stat()
                        check((st.st_dev,st.st_ino) not in keys, "open_file")
                    except FileNotFoundError:
                        pass
            except (FileNotFoundError, ProcessLookupError):
                pass


def sync(path):
    fd = os.open(path, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def move(plan, restore=False):
    fingerprint = digest(plan)
    for rel, expected in plan["files"].items():
        src, dst = location(plan["card"], rel, fingerprint)
        check(dst.parent.resolve() == dst.parent and src.parent.resolve() == src.parent, "changed_path")
        if restore:
            src, dst = dst, src
        if not os.path.lexists(src):
            check(inspect_file(dst) == expected, "missing_file")
            continue
        check(inspect_file(src) == expected and not os.path.lexists(dst), "changed_file")
        os.rename(src, dst)
        sync(src.parent)
        sync(dst.parent)
        check(inspect_file(dst) == expected, "changed_after_move")


def revalidate(db, plan):
    card = plan["card"]
    rows, assets, _, url, cutoff, receipt, state = context(db, card)
    check((state, url, cutoff, receipt) == (plan["state"],plan["url"],plan["cutoff"],plan["receipt"]), "plan_changed")
    for folder in [ROOT/"jobs"/row["id"]/"output" for row in rows]:
        if not os.path.lexists(folder):
            continue
        check(folder.resolve() == folder and folder.is_dir(), "unsafe_output")
        for path in folder.iterdir():
            check(path.is_file() and not path.is_symlink(), "unsafe_file")
            if path.suffix.lower() not in (".json", ".txt", ".md", ".srt", ".vtt"):
                check(str(path.relative_to(ROOT)) in plan["files"], "new_output")
    base = ROOT/"cards"/card/"assets"
    if os.path.lexists(base):
        check(base.resolve() == base and base.is_dir(), "unsafe_assets")
        known = {a["id"] for a in assets}
        for folder in base.iterdir():
            check(folder.is_dir() and not folder.is_symlink(), "unsafe_asset")
            for child in folder.iterdir():
                if child.name == ".upload.lock" and not child.is_symlink():
                    continue
                check(folder.name in known and str(child.relative_to(ROOT)) in plan["files"], "new_input")
    check_open(plan["files"])


def verify_link(plan, checked_url):
    if plan["receipt"]:
        # Only the existing trusted Drive adapter contacts the provider. No user URL is fetched.
        sys.path.insert(0, str(REPO/"shared/studio-worker"))
        from drive_files import Drive
        receipt = plan["receipt"]
        from runtime import Failure
        try:
            Drive.from_config(lambda: None).verify_delivered(receipt, receipt["sha256"])
        except Failure as exc:
            raise Hold("drive_verification_failed") from exc
    else:
        post = published(plan["card"])
        check(post and checked_url == plan["url"] == post[0], "confirm_playable_post")


def process(db, card, action, approved, checked_url=None):
    check(CARD.fullmatch(card) and store.card_row(db,card)["format"] == "custom-reels", "wrong_card")
    old = db.execute("SELECT * FROM reel_archives WHERE card=?", (card,)).fetchone()
    if old and old["phase"] == "done":
        check(approved == old["fingerprint"] and action == "purge", "already_purged")
        return "done"
    plan = json.loads(old["manifest"]) if old else inventory(db, card)
    check(plan["card"] == card and approved == digest(plan), "plan_changed")
    if old:
        check(approved == old["fingerprint"] and plan["url"] == old["url"], "wrong_receipt")
    if action != "restore":
        verify_link(plan, checked_url)
    directory = ROOT / "web" / "reel-quarantine" / approved
    check(directory.resolve() == directory, "unsafe_quarantine")
    with db:
        db.execute("BEGIN IMMEDIATE")
        if action != "restore":
            revalidate(db,plan)
        if not old:
            check(action == "stage", "stage_first")
            directory.mkdir(mode=0o700, parents=True, exist_ok=True)
            check(not any(directory.iterdir()), "quarantine_busy")
            db.execute("INSERT INTO reel_archives VALUES(?,?,?,?,?)",
                       (card, plan["url"], "moving", approved, json.dumps(plan)))
    if action == "stage":
        check(not old or old["phase"] in ("moving","staged"), "wrong_phase")
        move(plan)
        phase = "staged"
    elif action == "restore":
        check(old and old["phase"] in ("moving","staged","restoring"), "cannot_restore")
        with db:
            db.execute("UPDATE reel_archives SET phase='restoring' WHERE card=?", (card,))
        move(plan, restore=True)
        with db:
            db.execute("DELETE FROM reel_archives WHERE card=?", (card,))
        return "restored"
    else:
        check(action == "purge" and old and old["phase"] in ("staged","purging"), "stage_first")
        pending = []
        for rel, expected in plan["files"].items():
            src, path = location(card, rel, approved)
            check(not os.path.lexists(src), "source_reappeared")
            if old["phase"] == "purging" and not os.path.lexists(path):
                continue
            before = path.lstat()
            check(inspect_file(path) == expected and store.same_version(path.lstat(), before), "changed_quarantine")
            pending.append((path, before))
        with db:
            db.execute("BEGIN IMMEDIATE")
            revalidate(db, plan)
            db.execute("UPDATE reel_archives SET phase='purging' WHERE card=?", (card,))
        with db:
            db.execute("BEGIN IMMEDIATE")
            revalidate(db,plan)
            # Do not stream entire movies while holding the SQLite write lock.
            # ctime also catches edits that preserve size and restore mtime.
            for path, before in pending:
                check(path.resolve(strict=True) == path and store.same_version(path.lstat(), before), "changed_quarantine")
            for path, before in pending:
                check(path.resolve(strict=True) == path and store.same_version(path.lstat(), before), "changed_quarantine")
                path.unlink()
                sync(directory)
        phase = "done"
    with db:
        db.execute("UPDATE reel_archives SET phase=?,manifest=? WHERE card=?",
                   (phase, "{}" if phase == "done" else json.dumps(plan), card))
    return phase


def footprint(db,card):
    """Count even unfinished cards, without reading their video contents."""
    check(CARD.fullmatch(card) and store.card_row(db,card)["format"] == "custom-reels", "wrong_card")
    totals = {}
    def count(group, path):
        if not os.path.lexists(path):
            return
        info = path.lstat()
        check(path.resolve() == path and stat.S_ISREG(info.st_mode), "unsafe_file")
        total = totals.setdefault(group, {"count":0, "bytes":0})
        total["count"] += 1
        total["bytes"] += info.st_size
    for row in db.execute("SELECT id FROM assets WHERE card=?", (card,)):
        check(UID.fullmatch(row[0]), "invalid_asset")
        folder = store.asset_dir(card, row[0])
        count("originals",folder/"original")
        count("uploads",folder/"partial")
    for row in db.execute("SELECT id FROM jobs WHERE card=?", (card,)):
        check(UID.fullmatch(row[0]), "invalid_job")
        folder = ROOT/"jobs"/row[0]/"output"
        if os.path.lexists(folder):
            check(folder.resolve() == folder and folder.is_dir(), "unsafe_output")
            for path in folder.iterdir():
                if MEDIA.fullmatch(path.name):
                    count("masters" if path.name == "master.mp4" else "other_media",path)
    return totals


def preview(db, card):
    if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='reel_archives'").fetchone():
        old = db.execute("SELECT phase,fingerprint FROM reel_archives WHERE card=?", (card,)).fetchone()
        if old:
            return dict(old)
    plan = inventory(db, card)
    return {"phase":"preview", "fingerprint":digest(plan), "url":plan["url"],
            "allocated":sum(x["allocated"] for x in plan["files"].values()), "files":plan["files"]}


@contextlib.contextmanager
def locked_jobs():
    folder = ROOT / "jobs"
    check(folder.resolve(strict=True) == folder, "unsafe_jobs")
    fd = os.open(folder, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield
    finally:
        os.close(fd)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("preview","stage","restore","purge","maintain"), default="preview", nargs="?")
    parser.add_argument("--card")
    parser.add_argument("--approve", help="Exact fingerprint from an approved inventory")
    parser.add_argument("--checked-url", help="Operator-confirmed playable Instagram permalink")
    parser.add_argument("--since", help="Approved UTC cutover for new verified Drive deliveries")
    args = parser.parse_args()
    file = ROOT / "web/studio.sqlite3"
    check(file.resolve(strict=True) == file and file.is_file(), "invalid_database")
    writing = args.action != "preview"
    since = None
    if writing:
        check(ROOT == Path("/var/lib/vernatun-content") and SCRATCH == Path("/var/lib/vernatun-worker-private/attempts"),
              "unapproved_runtime")
    if args.action == "maintain":
        check(args.since and not args.checked_url and not args.approve, "cutover_required")
        start = dt.datetime.fromisoformat(args.since.replace("Z","+00:00"))
        check(start.tzinfo is not None, "timezone_required")
        since = start.timestamp()
    elif writing:
        check(args.card and args.approve, "exact_plan_required")
    uri = file.as_uri() + ("?mode=rw" if writing else "?mode=ro")
    with contextlib.closing(sqlite3.connect(uri, uri=True, timeout=2)) as db:
        db.row_factory = sqlite3.Row
        cards = [args.card] if args.card else [r[0] for r in db.execute(
            "SELECT id FROM cards WHERE format='custom-reels' ORDER BY id")]
        errors = 0
        for card in cards:
            try:
                if not writing:
                    totals = footprint(db,card)
                    try:
                        report = preview(db,card)
                    except (Hold,store.Problem,OSError,ValueError,TypeError,KeyError,sqlite3.Error) as err:
                        report = {"phase":"hold","reason":str(err) if isinstance(err,Hold) else type(err).__name__}
                    report["local"] = totals
                else:
                    with locked_jobs():
                        if since is None:
                            report = {"phase":process(db,card,args.action,args.approve,args.checked_url)}
                        else:
                            # The first historical batch always needs individual approval.
                            old = db.execute("SELECT * FROM reel_archives WHERE card=?", (card,)).fetchone()
                            if old:
                                check(old["phase"] == "done", "resume_required_" + old["phase"])
                                continue
                            plan = inventory(db,card)
                            check(plan["receipt"] and plan["cutoff"] >= since, "manual_review")
                            key = digest(plan)
                            process(db,card,"stage",key)
                            report = {"phase":process(db,card,"purge",key), "fingerprint":key}
                print(json.dumps({"card":card, **report}), flush=True)
            except (Hold, store.Problem, OSError, ValueError, TypeError, KeyError, sqlite3.Error, AttributeError) as err:
                reason = str(err) if isinstance(err, Hold) else type(err).__name__
                print(json.dumps({"card":card,"phase":"hold","reason":reason}), flush=True)
                if writing and (since is None or reason not in ("in_development","no_local_media")):
                    errors += 1
        return int(bool(errors))


if __name__ == "__main__":
    sys.exit(main())
