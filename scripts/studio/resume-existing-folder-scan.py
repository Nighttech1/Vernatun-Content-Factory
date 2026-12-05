"""Resume the known card's historical disk-space failure using the original web outbox."""
from contextlib import closing
import importlib.util
import json
import os
from pathlib import Path
import pwd
import re
import socket
import sqlite3
import subprocess
import sys
from uuid import UUID


ROOT = Path("/var/lib/vernatun-content")
WEB = Path("/opt/content-factory/current/scripts/studio-production-store.py")


def require(condition):
    if not condition:
        raise ValueError("precondition")


def load_packet(file):
    if not file.exists():
        return None
    require(not file.is_symlink() and file.is_file() and file.stat().st_size <= 8192)
    return json.loads(file.read_bytes())


def old_failure(packet, uid, card):
    return (packet and packet.get("jobId") == uid and packet.get("cardId") == card
            and packet.get("type") == "drive_folder_scan" and packet.get("status") == "failed"
            and (packet.get("error") or {}).get("code") == "disk_space")


def markers(root, uid):
    require(str(UUID(uid)) == uid)
    return root/"failed"/(uid+".json"), root/"failed"/(uid+".disk-space-recovery")


def archive_failure(root, uid, card):
    failed, archive = markers(root, uid)
    original, saved = load_packet(failed), load_packet(archive)
    require(old_failure(original or saved, uid, card))
    if original:
        require(saved is None)
        failed.rename(archive)
    fd = os.open(archive.parent,os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def resume(store, root, archive):
    # read/write opens the existing web DB as its owner. EXCLUSIVE mode retains the
    # SQLite writer lock across the first COMMIT so no poll consumes the outbox early.
    with closing(sqlite3.connect((root/"web/studio.sqlite3").as_uri()+"?mode=rw",uri=True,timeout=12)) as db:
        db.row_factory = sqlite3.Row
        require(db.execute("PRAGMA locking_mode=EXCLUSIVE").fetchone()[0] == "exclusive")
        db.execute("PRAGMA synchronous=FULL")
        db.execute("BEGIN EXCLUSIVE")
        title = "как понять что нравишься армянину"
        cards = [r["id"] for r in db.execute("SELECT id,title FROM cards")
                 if " ".join(re.findall(r"\w+",r["title"].casefold())) in (title,title.replace("что ","что ты "))]
        require(len(cards) == 1)
        card, = cards
        jobs = db.execute("SELECT id,type,payload,state FROM jobs WHERE card=? AND type IN ('drive_folder_scan','drive_asset_import')",(card,)).fetchall()
        scans = [r for r in jobs if r["type"]=="drive_folder_scan"]
        require(len(scans) == 1)
        scan, = scans
        uid = scan["id"]
        failed, saved = markers(root, uid)
        packet = json.loads(scan["payload"])
        require(packet.get("jobId")==uid and packet.get("cardId")==card and packet.get("type")=="drive_folder_scan"
                and packet.get("assetIds")==[] and re.fullmatch(r"[a-zA-Z0-9_-]{1,160}",packet["context"]["folderId"]))
        for location in ("results","running","queue"):
            path = root/location/(uid+".json")
            if path.exists():
                active = store.regular_json(path)
                require(active.get("jobId")==uid and active.get("cardId")==card and active.get("type")=="drive_folder_scan")
                require(not failed.exists())
                state = active.get("status","queued")
                require(state in ("queued","running","retrying","succeeded"))
                return {"changed":False,"status":state,"sameJob":True}
        require(len(jobs)==1 and not db.execute("SELECT 1 FROM assets WHERE card=? LIMIT 1",(card,)).fetchone())
        require(old_failure(load_packet(failed) or load_packet(saved),uid,card))
        require(not (root/"cancel"/(uid+".json")).exists())
        # Once the old failure is moved, the ordinary pump can recover even if this
        # process dies before publishing the file. Before the move the old failure is intact.
        db.execute("UPDATE jobs SET state=NULL WHERE id=? AND card=?",(uid,card))
        db.commit()
        archive(uid,card)
        store.atomic_json(root/"queue"/(uid+".json"),packet)
        db.execute("UPDATE jobs SET state='{}' WHERE id=? AND card=?",(uid,card))
        db.commit()
        return {"changed":True,"status":"queued","sameJob":True}


def main():
    require(os.getuid()==0)
    subprocess.run(["systemctl","is-active","--quiet","vernatun-content-worker.service"],check=True)
    account = pwd.getpwnam("content-factory")
    left,right = socket.socketpair(socket.AF_UNIX,socket.SOCK_SEQPACKET)
    child = os.fork()
    if child == 0:
        left.close()
        try:
            # The privileged task can only retire one validated historical terminal packet.
            message = right.recv(512)
            if message:
                uid,card = json.loads(message)
                archive_failure(ROOT,uid,card)
                right.sendall(b"ok")
            os._exit(0)
        except Exception:
            os._exit(1)
    right.close()
    try:
        os.initgroups(account.pw_name,account.pw_gid)
        os.setgid(account.pw_gid)
        os.setuid(account.pw_uid)
        spec = importlib.util.spec_from_file_location("installed_store",WEB)
        store = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(store)
        store.ROOT = ROOT
        def retire(uid,card):
            left.sendall(json.dumps([uid,card]).encode())
            require(left.recv(16)==b"ok")
        result = resume(store,ROOT,retire)
    finally:
        left.close()
        _,status = os.waitpid(child,0)
        require(status==0)
    print("STUDIO_FOLDER_RESTORED",json.dumps(result,separators=(",",":")),flush=True)


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        # Fail closed without leaking owner data or material names in Actions logs.
        print("STUDIO_FOLDER_RESTORE_FAILED",type(exc).__name__,flush=True)
        raise SystemExit(1)
