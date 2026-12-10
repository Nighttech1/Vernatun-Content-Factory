"""Scoped import of one owner-supplied Instagram Insights file via the live API.

Run by the existing VPS SSH operator. No deploy, no service restart, no public metrics.
A one-time receiver decrypts only the approved package; the application user writes facts.
"""
import hashlib
import json
import pathlib
import re
import subprocess
import sys

APP = r'''
import datetime as dt
import hashlib
import json
import os
import re
import sqlite3
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request
import unicodedata
from pathlib import Path

BASE = "https://content.vernatunspeakclub.com"
class Stop(Exception): pass
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs): return None
http = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())

def get_json(route, data=None, token=None, cookie=None):
    headers = {"Accept":"application/json"}
    if data is not None: headers["Content-Type"]="application/json"
    if token: headers["Authorization"]="Bearer "+token
    if cookie: headers["Cookie"]=cookie
    if data is not None: headers["Origin"]=BASE
    req=urllib.request.Request(BASE+route, data=json.dumps(data).encode() if data is not None else None,headers=headers)
    try:
        with http.open(req,timeout=20) as r:
            payload=json.loads(r.read(8*1024*1024))
            return payload, r.headers.get("Set-Cookie","").split(";",1)[0]
    except urllib.error.HTTPError as e:
        raise Stop("HTTP_"+str(e.code)+"_"+("IMPORT" if route.endswith("/events") else "LOOKUP")) from None

def norm(s):
    return " ".join(re.findall(r"[а-яё0-9]+",unicodedata.normalize("NFKC",s or "").casefold()))

def title_ok(s):
    return norm(s) in {"армянский флирт","как понять что нравишься армянину"}

def shortcode(pub):
    if not pub or not pub.get("url"): return None
    u=urllib.parse.urlsplit(pub["url"])
    if u.scheme!="https" or u.hostname not in ("www.instagram.com","instagram.com","m.instagram.com") or u.username or u.password or u.port: return None
    m=re.fullmatch(r"/(?:[A-Za-z0-9._]{1,30}/)?(?:p|reels?|tv)/([A-Za-z0-9_-]{1,64})/?",u.path)
    return m.group(1) if m else None

def iso(s): return dt.datetime.fromisoformat(s).astimezone(dt.timezone.utc).isoformat(timespec="milliseconds").replace("+00:00","Z")

def main():
    raw=sys.stdin.buffer.read(65537)
    if not raw or len(raw)>65536: raise Stop("PACKAGE_SIZE")
    d=json.loads(raw)
    if (d.get("schema")!="vernatun.owner-insights-handoff.v1" or d.get("account")!="mosarmclub.vibe"
            or d.get("format")!="custom-reels" or not title_ok(d.get("title"))): raise Stop("PACKAGE_SCOPE")
    metrics=d["metrics"]
    fields={"views","likes","shares","reposts","saves","comments"}
    if set(d["api_metrics_supported_confirmed"])!=fields or any(type(metrics[k]) is not int or not 0<=metrics[k]<10**10 or metrics[k]!=d["api_metrics_supported_confirmed"][k] for k in fields):
        raise Stop("PACKAGE_METRICS")
    observations=d["metric_observations"]
    times=[observations["views_viewers_average_watch_seconds_attributed_follows_skip_rate_percent"],observations["likes"],observations["shares_reposts_saves_comments"]]
    if any(not s.startswith("2026-12-10T") or not s.endswith("+03:00") or dt.datetime.fromisoformat(s)>dt.datetime.now(dt.timezone.utc)+dt.timedelta(minutes=5) for s in times):
        raise Stop("PACKAGE_TIMESTAMP")
    configured=os.environ.get("GROWTH_WORKSPACE_DATA_DIR","")
    if configured:
        root=Path(configured)
    else:
        found=list(Path("/var/lib/content-factory/data").rglob("analytics/events.sqlite3"))
        if len(found)!=1: raise Stop("WORKSPACE_LOCATION_UNCONFIRMED")
        root=found[0].parent.parent
    if not root.is_absolute() or not root.resolve().is_relative_to(Path("/var/lib/content-factory/data")) or not root.is_dir(): raise Stop("WORKSPACE_LOCATION")
    dbpath=root/"analytics/events.sqlite3"
    if not dbpath.is_file(): raise Stop("LIVE_DB_MISSING")
    print("INSIGHTS_PRIVATE_PACKAGE_VALIDATED",flush=True)

    workspace,_=get_json("/api/growth-workspace")
    rows=workspace.get("cards",[])
    candidates=[c for c in rows if title_ok(c.get("title"))]
    published=[c for c in candidates if shortcode(c.get("publication"))]
    if len(published)==1: row=published[0]
    elif len(candidates)==1: row=candidates[0]
    elif not candidates:
        # The existing pilot is documented by scripts/studio/seed-pilot.py.
        # Confirm its identity on the running Studio, never invent a card.
        login,_=get_json("/api/studio-production/session")
        credentials={"publicDevelopment":True} if login.get("publicDevelopment") is True else {"secret":os.environ.get("STUDIO_ADMIN_SECRET","")}
        if not credentials.get("publicDevelopment") and not credentials.get("secret"): raise Stop("STUDIO_AUTH_MISSING")
        _,cookie=get_json("/api/studio-production/session",credentials)
        row,_=get_json("/api/studio-production/cards/vernatun-flirt-pilot",cookie=cookie)
        if row.get("id")!="vernatun-flirt-pilot" or not title_ok(row.get("title")) or row.get("format")!="custom-reels":
            raise Stop("PILOT_IDENTITY_MISMATCH")
    else: raise Stop("AMBIGUOUS_CARD")
    cid=row.get("id")
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,119}",cid or ""): raise Stop("CARD_ID")
    fmt=(row.get("studioDraft") or {}).get("moduleId") or row.get("format")
    if fmt not in ("custom-reels","custom-clips-to-reels") and cid!="vernatun-flirt-pilot":
        raise Stop("CARD_FORMAT_UNCONFIRMED")
    publication=row.get("publication") or {}
    post=shortcode(publication)
    if publication.get("url") and not post: raise Stop("PUBLICATION_PLATFORM_MISMATCH")
    # 12h age at 13:47 MSK on Dec 10 establishes calendar date, not exact publish time.
    # Prefer the live card's explicit publication day.
    day=publication.get("publishedAt") or "2026-12-10"
    if day!="2026-12-10": raise Stop("PUBLICATION_DATE_CONFLICT")
    source_id=post or cid
    events=[]
    for label,t,keys in [("overview",times[0],("views",)),("likes",times[1],("likes",)),("engagement",times[2],("shares","reposts","saves","comments"))]:
        events.append({"id":"owner-insights:20261210:flirt:"+label,"at":iso(t),"kind":"mediaSnapshot","contentId":source_id,"observedFormat":"custom-reels","publishedDay":day,"metrics":{k:metrics[k] for k in keys}})
    token=os.environ.get("GROWTH_INSTAGRAM_EVENT_SECRET","")
    if len(token)>=32:
        receipt,_=get_json("/api/growth-workspace/analytics/events",{"source":"instagram","events":events},token=token)
    else:
        # This is a separately authorized, local administrative import under the
        # application's Unix user. Use its own transactional storage entrypoint.
        # Never weaken the HTTP API or mint an Instagram credential.
        import subprocess
        store=Path("/opt/content-factory/current/scripts/growth-analytics-store.py")
        if not store.is_file() or not store.resolve().is_relative_to(Path("/opt/content-factory/releases")):
            raise Stop("DEPLOYED_STORE_UNAVAILABLE")
        order=("reach","sends","reposts","views","likes","shares","saves","comments","watchSeconds","watchedViews")
        records=[]
        for event in events:
            # Same normalization/order and digest as recordAnalyticsEvents' Zod schema.
            canonical={**event,"metrics":{k:event["metrics"][k] for k in order if k in event["metrics"]}}
            day_msk=dt.datetime.fromisoformat(event["at"].replace("Z","+00:00")).astimezone(dt.timezone(dt.timedelta(hours=3))).date()
            if day_msk.isoformat()<day or day_msk.isoformat()!="2026-12-10":
                raise Stop("LOCAL_EVENT_DATE")
            digest=hashlib.sha256(json.dumps(canonical,ensure_ascii=False,separators=(",",":")).encode()).hexdigest()
            records.append({**canonical,"digest":digest,"month":day_msk.strftime("%Y-%m"),"week":(day_msk-dt.timedelta(days=day_msk.weekday())).isoformat()})
        payload={"op":"write","source":"instagram","received":iso(dt.datetime.now(dt.timezone.utc).isoformat()),"events":records}
        proc=subprocess.run([sys.executable,"-I","-B",str(store),str(dbpath)],input=json.dumps(payload).encode(),capture_output=True,timeout=35)
        if proc.returncode: raise Stop("LOCAL_STORE_WRITE_FAILED")
        receipt=json.loads(proc.stdout)
        if receipt.get("error"): raise Stop("LOCAL_STORE_CONFLICT")
        print("INSIGHTS_LOCAL_STORE_USED",flush=True)
    if not all(type(receipt.get(k)) is int for k in ("accepted","replayed")) or receipt["accepted"]+receipt["replayed"]!=3:
        raise Stop("IMPORT_RECEIPT_INVALID")
    print("INSIGHTS_IMPORT_RECEIPT accepted="+str(receipt["accepted"])+" replayed="+str(receipt["replayed"]),flush=True)
    # Keep the unrounded viewer/watch/skip/follow evidence privately; do not synthesize totals.
    archive=root/"analytics"/"owner-insights"
    archive.mkdir(mode=0o700,exist_ok=True)
    if archive.is_symlink(): raise Stop("ARCHIVE_PATH")
    archived={"handoff":d,"resolvedCardId":cid,"resolvedContentId":source_id,"publishedDay":day,"publishedDayEvidence":"workspace" if publication.get("publishedAt") else "screenshot age and observation day","receipt":receipt}
    # Immutable payload identity; repeat uses the same source evidence, not receipt counts.
    digest=hashlib.sha256(raw).hexdigest()
    target=archive/(digest+".json")
    if target.exists():
        old=json.loads(target.read_text())
        if old["handoff"]!=d or old["resolvedCardId"]!=cid or old["resolvedContentId"]!=source_id: raise Stop("ARCHIVE_CONFLICT")
    else:
        fd,tmp=tempfile.mkstemp(prefix=".insights-",dir=archive)
        try:
            with os.fdopen(fd,"w") as f:
                json.dump(archived,f,ensure_ascii=False)
                f.flush();os.fsync(f.fileno())
            os.link(tmp,target)
        finally: os.unlink(tmp)
    with sqlite3.connect(dbpath.as_uri()+"?mode=ro",uri=True,timeout=5) as db:
        for event in events:
            for name,value in event["metrics"].items():
                count=db.execute("SELECT count(*) FROM media_observations WHERE source=? AND card=? AND name=? AND value=? AND at=? AND grain IS NULL AND published_day=?",("instagram",source_id,name,value,event["at"],day)).fetchone()[0]
                if count<1: raise Stop("DB_READBACK_MISMATCH")
    print("INSIGHTS_DB_READBACK_OK fields=6 private_evidence=stored",flush=True)
    import time
    time.sleep(11)
    report,_=get_json("/api/growth-workspace/analytics?month=2026-12&module=custom-reels")
    impact=report.get("impactMetrics") or {}
    if not isinstance(report.get("metrics"),dict) or not (impact.get(cid) or impact.get(source_id)):
        raise Stop("DASHBOARD_CARD_READBACK_UNCONFIRMED")
    print("INSIGHTS_DASHBOARD_READBACK_OK",flush=True)
try: main()
except Stop as e: sys.exit("OWNER_INSIGHTS_BLOCKED "+str(e))
except Exception as e: sys.exit("OWNER_INSIGHTS_FAILED "+type(e).__name__)
'''

def main():
    import base64
    import os
    if len(sys.argv)!=5: raise ValueError("Expected operation, request ID, SHA-256, sealed input")
    op,request_id,digest,sealed=sys.argv[1:]
    if op not in ("prepare-owner-insights","import-owner-insights-sealed") or not re.fullmatch(r"[A-Za-z0-9_-]{1,100}",request_id) or not re.fullmatch(r"[a-f0-9]{64}",digest): raise ValueError("Invalid marker")
    os.umask(0o077)
    base=pathlib.Path("/etc/vernatun-content-provision")
    base.mkdir(mode=0o700,exist_ok=True)
    if base.is_symlink() or base.stat().st_uid!=0 or base.stat().st_mode & 0o077: raise ValueError("Unsafe provisioning directory")
    directory=base/("insights-"+request_id)
    directory.mkdir(mode=0o700,exist_ok=True)
    if directory.is_symlink() or directory.stat().st_uid!=0 or directory.stat().st_mode & 0o077: raise ValueError("Unsafe receiver")
    key=directory/"key.pem"
    cert=directory/"cert.pem"
    if key.is_symlink() or cert.is_symlink(): raise ValueError("Unsafe receiver files")
    if op=="prepare-owner-insights":
        if sealed: raise ValueError("Unexpected payload")
        if not key.exists() and not cert.exists():
            subprocess.run(["openssl","req","-x509","-newkey","rsa:3072","-nodes","-days","2","-subj","/CN=Vernatun-Owner-Insights","-keyout",str(key),"-out",str(cert)],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=25)
        if not key.is_file() or not cert.is_file(): raise ValueError("Receiver incomplete")
        subprocess.run(["openssl","x509","-checkend","60","-noout","-in",str(cert)],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        print("INSIGHTS_PUBLIC_CERT="+base64.b64encode(cert.read_bytes()).decode("ascii"),flush=True)
        return
    if not re.fullmatch(r"[A-Za-z0-9+/=]{1,16000}",sealed) or not key.is_file() or not cert.is_file(): raise ValueError("Receiver or envelope unavailable")
    data=base64.b64decode(sealed,validate=True)
    r=subprocess.run(["openssl","cms","-decrypt","-binary","-inform","DER","-recip",str(cert),"-inkey",str(key)],input=data,capture_output=True,timeout=20)
    if r.returncode or len(r.stdout)>65536 or hashlib.sha256(r.stdout).hexdigest()!=digest: raise ValueError("Private package hash mismatch")
    p=subprocess.run(["systemd-run","--quiet","--wait","--pipe","--collect","--property=User=content-factory","--property=Group=content-factory","--property=UMask=0077","--property=NoNewPrivileges=true","--property=PrivateTmp=true","--property=ProtectHome=true","--property=ProtectSystem=strict","--property=ReadWritePaths=/var/lib/content-factory/data","--property=RuntimeMaxSec=110","--property=EnvironmentFile=/etc/content-factory/app.env","/usr/bin/python3","-I","-B","-c",APP],input=r.stdout,capture_output=True,timeout=125)
    for line in (p.stdout+p.stderr).decode(errors="replace").splitlines():
        if re.fullmatch(r"(?:INSIGHTS_[A-Z_]+(?: [A-Za-z0-9_=]+)*|OWNER_INSIGHTS_(?:BLOCKED|FAILED) [A-Za-z0-9_]+)",line): print(line,flush=True)
    if p.returncode: sys.exit("OWNER_INSIGHTS_IMPORT_NOT_CONFIRMED")
    key.unlink();cert.unlink();directory.rmdir()
    print("INSIGHTS_RECEIVER_REMOVED",flush=True)
if __name__=="__main__":
    try: main()
    except Exception as e: sys.exit("OWNER_INSIGHTS_TRANSPORT_FAILED "+type(e).__name__)
