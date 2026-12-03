"""Vernatun Reel references. Owner changes and scout imports share a single SQLite transaction."""
import datetime as dt
import hashlib
import json
import re
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

CAPACITY = 2000
COUNTERS = ("views", "likes", "comments", "shares", "saves", "sends")
READ_PROTOTYPES = """SELECT p.*, m.payload AS metrics, m.observed_at, v.cover_url, v.caption FROM reel_prototypes p
                     LEFT JOIN reel_prototype_metrics m ON m.ref=p.id
                     LEFT JOIN reel_prototype_visuals v ON v.ref=p.id"""
RETENTION = {30, 60, 90}
CODE = re.compile(r"/(?:reel|reels)/([A-Za-z0-9_-]{1,64})/?")
CONTROL = re.compile(r"[\x00-\x1f\x7f]")


def schema(db):
    db.executescript("""
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS reel_card_tags(card TEXT PRIMARY KEY REFERENCES cards(id) ON DELETE CASCADE,tags TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS reel_prototypes(
        id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, url TEXT NOT NULL, title TEXT NOT NULL,
        tags TEXT NOT NULL, source TEXT NOT NULL CHECK(source IN ('manual','scout')),
        pinned INTEGER NOT NULL, created_at TEXT NOT NULL, author TEXT, views INTEGER);
    CREATE TABLE IF NOT EXISTS reel_prototype_metrics(
        ref TEXT PRIMARY KEY REFERENCES reel_prototypes(id) ON DELETE CASCADE,
        payload TEXT NOT NULL, observed_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS reel_prototype_visuals(
        ref TEXT PRIMARY KEY REFERENCES reel_prototypes(id) ON DELETE CASCADE,
        cover_url TEXT, caption TEXT, observed_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS reel_prototypes_expiry ON reel_prototypes(source,pinned,created_at);
    CREATE TABLE IF NOT EXISTS reel_prototype_settings(
        id INTEGER PRIMARY KEY CHECK(id=1), retention_days INTEGER NOT NULL DEFAULT 30);
    INSERT OR IGNORE INTO reel_prototype_settings(id) VALUES(1);
    CREATE TABLE IF NOT EXISTS reel_prototype_hidden(code TEXT PRIMARY KEY);
    """)


def canonical(value, *, allow_drive=False):
    if not isinstance(value, str):
        return None
    raw = value.strip()
    if len(raw) > 2048 or CONTROL.search(raw) or "\\" in raw:
        return None
    try:
        parsed = urlsplit(raw)
    except ValueError:
        return None
    if parsed.scheme != "https":
        return None
    if allow_drive and parsed.netloc.lower() == "drive.google.com":
        file_match = re.fullmatch(r"/file/d/([A-Za-z0-9_-]{1,160})(?:/view|/preview)?/?", parsed.path)
        file_id = file_match.group(1) if file_match else None
        if parsed.path == "/open":
            ids = parse_qs(parsed.query).get("id", [])
            if len(ids) == 1 and re.fullmatch(r"[A-Za-z0-9_-]{1,160}", ids[0]):
                file_id = ids[0]
        return (f"drive:{file_id}", f"https://drive.google.com/file/d/{file_id}/view") if file_id else None
    if parsed.netloc.lower() not in {"www.instagram.com", "instagram.com", "m.instagram.com"}:
        return None
    match = CODE.fullmatch(parsed.path)
    if match:
        code = match.group(1)
        return code, f"https://www.instagram.com/reel/{code}/"
    return None


def clean_tags(values):
    if not isinstance(values, list) or len(values) > 16:
        return None
    tags, seen = [], set()
    for raw in values:
        if not isinstance(raw, str) or CONTROL.search(raw):
            return None
        tag = " ".join(raw.strip().lstrip("#").split())
        if not 1 <= len(tag) <= 40:
            return None
        if tag.casefold() not in seen:
            tags.append(tag)
            seen.add(tag.casefold())
    return tags


def catalog_tags(db, tags):
    names = []
    for tag in tags:
        key = tag.casefold()
        db.execute("INSERT OR IGNORE INTO reel_tags(key,name) VALUES(?,?)", (key,tag))
        names.append(db.execute("SELECT name FROM reel_tags WHERE key=?", (key,)).fetchone()[0])
    return names


def ensure_tag_catalog(db):
    # The caller holds BEGIN IMMEDIATE so first-use migration is atomic with the catalog table.
    if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='reel_tags'").fetchone():
        return
    db.execute("CREATE TABLE reel_tags(key TEXT PRIMARY KEY, name TEXT NOT NULL)")
    if not db.execute("SELECT 1 FROM sqlite_master WHERE name='reel_prototypes' AND type='table'").fetchone():
        return
    for row in db.execute("SELECT id,tags FROM reel_prototypes ORDER BY rowid"):
        saved = json.loads(row["tags"])
        valid = clean_tags(saved)
        if valid is None:
            continue
        normalized = catalog_tags(db, valid)
        if saved != normalized:
            db.execute("UPDATE reel_prototypes SET tags=? WHERE id=?", (json.dumps(normalized),row["id"]))


def all_tags(db):
    return [r[0] for r in db.execute("SELECT name FROM reel_tags ORDER BY key")]


def iso(value):
    return value.astimezone(dt.timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def discovered(raw):
    try:
        value = dt.datetime.fromisoformat(raw.replace("Z", "+00:00"))
        return iso(value) if value.tzinfo else None
    except (ValueError, TypeError, AttributeError, OverflowError):
        return None


def prune(db, cutoff, cancel_chat):
    expired = "SELECT code FROM reel_prototypes WHERE source='scout' AND pinned=0 AND created_at <= ?"
    # Keep only the code, so a repeated scout snapshot cannot resurrect a deletion.
    if cancel_chat:
        for row in db.execute("SELECT id FROM reel_prototypes WHERE source='scout' AND pinned=0 AND created_at <= ?", (cutoff,)):
            cancel_chat(db, row["id"])
    db.execute("INSERT OR IGNORE INTO reel_prototype_hidden(code) " + expired, (cutoff,))
    db.execute("DELETE FROM reel_prototypes WHERE source='scout' AND pinned=0 AND created_at <= ?", (cutoff,))


def metric_source(entry, code, author):
    source = entry.get("metricSource")
    link = entry.get("metricSourceUrl")
    reel = f"https://www.instagram.com/reel/{code}/"
    if source in (None, "instagram") and (link is None or link == reel):
        return {"metricSource": "instagram", "metricSourceUrl": reel}
    if source == "legacy" and link is None:
        return {"metricSource": "legacy", "metricSourceUrl": None}
    if not isinstance(link, str) or len(link) > 250 or link.strip() != link or CONTROL.search(link):
        return None
    normalized = link.removesuffix("/")
    if source == "imginn" and normalized == f"https://imginn.com/p/{code}":
        return {"metricSource": source, "metricSourceUrl": normalized + "/"}
    if source == "picmany" and (normalized == f"https://picmany.com/reel/{code}"
            or (author and normalized.casefold() == f"https://picmany.com/{author.lstrip('@').casefold()}")):
        return {"metricSource": source, "metricSourceUrl": normalized}
    return None


def cover_url(raw):
    if not isinstance(raw, str) or len(raw) > 4096 or not raw.isascii() or re.search(r"[\s\\]", raw) or CONTROL.search(raw):
        return None
    try:
        url = urlsplit(raw)
    except ValueError:
        return None
    if url.scheme != "https" or url.fragment or not re.fullmatch(r"[a-z0-9.-]+", url.netloc):
        return None
    if url.netloc == "picmany.com" and url.path.startswith("/i/"):
        return raw
    if url.netloc.endswith((".cdninstagram.com", ".fbcdn.net")):
        return raw
    return None


def verified_comparison(entry, author, counters):
    proof = entry.get("comparison")
    if not isinstance(proof, dict) or proof.get("version") != 1 or not author or proof.get("author") != author.lower().lstrip("@"):
        return None
    n = proof.get("sampleSize")
    if type(n) is not int or not 5 <= n <= 12:
        return None
    for key, field in (("views", "medianViews"), ("likes", "medianLikes")):
        typical = proof.get(field)
        if type(typical) not in (int, float) or not 0 < typical <= 2**53-1 or counters.get(key, -1) < typical * 2:
            return None
    return {key: proof[key] for key in ("version","author","sampleSize","medianViews","medianLikes")}


def ingest(db, suggestions, cutoff, now):
    count = db.execute("SELECT COUNT(*) FROM reel_prototypes").fetchone()[0]
    for entry in suggestions[:200]:
        if not isinstance(entry, dict):
            continue
        parsed = canonical(entry.get("url"))
        date = discovered(entry.get("discoveredAt"))
        if not parsed or not date or not cutoff < date <= now:
            continue
        code, url = parsed
        tags = clean_tags(entry.get("tags", []))
        title = entry.get("title") or f"Reel {code}"
        if tags is None or not isinstance(title, str) or CONTROL.search(title):
            continue
        author = entry.get("author")
        author = author if isinstance(author, str) and re.fullmatch(r"@?[A-Za-z0-9_.]{1,30}", author) else None
        origin = metric_source(entry, code, author)
        if origin is None:
            continue
        counters = {key: value for key in COUNTERS if type(value := entry.get(key)) is int and 0 <= value <= 2**53-1}
        observed = discovered(entry.get("metricsObservedAt"))
        comparison = verified_comparison(entry, author, counters)
        if not comparison or not observed or observed > now or origin["metricSource"] == "legacy":
            continue
        existing = db.execute("SELECT id,source FROM reel_prototypes WHERE code=?", (code,)).fetchone()
        if existing:
            ref_id = existing["id"]
            if existing["source"] == "scout" and author:
                db.execute("UPDATE reel_prototypes SET author=? WHERE id=?", (author, ref_id))
        else:
            if count >= CAPACITY or db.execute("SELECT 1 FROM reel_prototype_hidden WHERE code=?", (code,)).fetchone():
                continue
            ref_id = str(uuid4())
            db.execute("INSERT INTO reel_prototypes VALUES(?,?,?,?,?,'scout',0,?,?,?)",
                       (ref_id, code, url, title.strip()[:240] or f"Reel {code}", json.dumps(catalog_tags(db, tags)), date, author,
                        counters.get("views")))
            count += 1
        cover = cover_url(entry.get("coverUrl"))
        caption = entry.get("caption")
        caption = " ".join(caption.split())[:2200] if isinstance(caption, str) else None
        if caption and CONTROL.search(caption):
            caption = None
        visual_date = discovered(entry.get("visualObservedAt")) or observed or date
        if visual_date <= now and (cover or caption):
            db.execute("""INSERT INTO reel_prototype_visuals(ref,cover_url,caption,observed_at) VALUES(?,?,?,?)
                          ON CONFLICT(ref) DO UPDATE SET cover_url=COALESCE(excluded.cover_url,cover_url),
                          caption=COALESCE(excluded.caption,caption), observed_at=excluded.observed_at
                          WHERE excluded.observed_at>=observed_at AND
                            (COALESCE(excluded.cover_url,cover_url) IS NOT cover_url OR
                             COALESCE(excluded.caption,caption) IS NOT caption OR excluded.observed_at>observed_at)""",
                       (ref_id, cover, caption, visual_date))
        if observed and observed <= now and counters:
            payload = {**counters, **origin, "comparison": comparison, "publishedAt": discovered(entry.get("publishedAt"))}
            db.execute("""INSERT INTO reel_prototype_metrics(ref,payload,observed_at) VALUES(?,?,?)
                          ON CONFLICT(ref) DO UPDATE SET payload=excluded.payload, observed_at=excluded.observed_at
                          WHERE excluded.observed_at > reel_prototype_metrics.observed_at OR
                          (excluded.observed_at = reel_prototype_metrics.observed_at AND json_extract(reel_prototype_metrics.payload,'$.comparison') IS NULL)""",
                       (ref_id, json.dumps(payload), observed))


def metric_view(row):
    values = json.loads(row["metrics"]) if row["metrics"] else {"views": row["views"]}
    return {**{key: values.get(key) for key in COUNTERS}, "metricsObservedAt": row["observed_at"],
            "publishedAt": values.get("publishedAt"), "metricSource": values.get("metricSource"),
            "metricSourceUrl": values.get("metricSourceUrl"), "comparison": values.get("comparison")}


def view(row, days):
    expires = None
    if row["source"] == "scout" and not row["pinned"]:
        expires = iso(dt.datetime.fromisoformat(row["created_at"].replace("Z", "+00:00")) + dt.timedelta(days=days))
    return {"id": row["id"], "url": row["url"], "title": row["title"], "tags": json.loads(row["tags"]),
            "source": row["source"], "pinned": bool(row["pinned"]), "createdAt": row["created_at"],
            "expiresAt": expires, "author": row["author"], "coverUrl":row["cover_url"], "caption":row["caption"], **metric_view(row)}


def run(db, p, require, now=None, cancel_chat=None):
    """Called only by the authenticated Studio router or its trusted local scheduler."""
    schema(db)
    now = now or dt.datetime.now(dt.timezone.utc)
    action = p["op"]
    with db:
        db.execute("BEGIN IMMEDIATE")
        if action == "prototypeSettings":
            return {"retentionDays":db.execute("SELECT retention_days FROM reel_prototype_settings WHERE id=1").fetchone()[0]}
        ensure_tag_catalog(db)
        if action == "prototypeTags":
            return {"tags":all_tags(db)}
        if action == "prototypeCreateTag":
            tags = clean_tags([p.get("name")])
            require(tags is not None and "," not in tags[0], "invalid_parameters", 422)
            tag, = catalog_tags(db, tags)
            return {"tag":tag, "tags":all_tags(db)}
        if action == "prototypeRetention":
            require(type(p.get("retentionDays")) is int and p["retentionDays"] in RETENTION, "invalid_parameters", 422)
            db.execute("UPDATE reel_prototype_settings SET retention_days=? WHERE id=1", (p["retentionDays"],))
        days = db.execute("SELECT retention_days FROM reel_prototype_settings WHERE id=1").fetchone()[0]
        cutoff = iso(now - dt.timedelta(days=days))
        prune(db, cutoff, cancel_chat)
        if action in {"prototypeList", "prototypeMaintain"}:
            ingest(db, p.get("suggestions", []), cutoff, iso(now))
            if action == "prototypeMaintain":
                return {"ok": True}
            rows = db.execute(READ_PROTOTYPES + """ WHERE p.source='manual' OR p.pinned=1 OR
                json_extract(m.payload,'$.comparison.version')=1 ORDER BY p.created_at DESC,p.id ASC""")
            return {"items": [view(row, days) for row in rows], "retentionDays": days, "tags":all_tags(db)}
        if action == "prototypeRetention":
            return {"retentionDays": days}
        if action == "prototypeCreate":
            parsed = canonical(p.get("url"), allow_drive=True)
            require(parsed, "invalid_prototype_url", 422)
            code, url = parsed
            fallback_title = "Видео Google Диска" if code.startswith("drive:") else f"Reel {code}"
            row = db.execute("SELECT * FROM reel_prototypes WHERE code=?", (code,)).fetchone()
            if row is None:
                require(db.execute("SELECT COUNT(*) FROM reel_prototypes").fetchone()[0] < CAPACITY, "limit_reached", 409)
            tags = clean_tags(p.get("tags", []))
            require(tags is not None, "invalid_parameters", 422)
            tags = catalog_tags(db, tags)
            title = p.get("title", "").strip()
            require(len(title) <= 240 and not CONTROL.search(title), "invalid_parameters", 422)
            db.execute("DELETE FROM reel_prototype_hidden WHERE code=?", (code,))
            if row:
                old_tags = json.loads(row["tags"])
                combined = clean_tags(list(dict.fromkeys(old_tags + tags)))
                require(combined is not None, "invalid_parameters", 422)
                db.execute("UPDATE reel_prototypes SET source='manual',pinned=1,title=?,tags=? WHERE id=?",
                           (title or row["title"], json.dumps(combined), row["id"]))
            else:
                db.execute("INSERT INTO reel_prototypes VALUES(?,?,?,?,?,'manual',1,?,NULL,NULL)",
                           (str(uuid4()), code, url, title or fallback_title, json.dumps(tags), iso(now)))
            row = db.execute(READ_PROTOTYPES + " WHERE p.code=?", (code,)).fetchone()
            return {"item": view(row, days)}
        row = db.execute("SELECT * FROM reel_prototypes WHERE id=?", (p["id"],)).fetchone()
        require(row, "not_found", 404)
        if action == "prototypeOpenDraft":
            card_id = "prototype-" + row["id"]
            card = db.execute("SELECT id,title,format FROM cards WHERE id=?", (card_id,)).fetchone()
            if not card:
                require(db.execute("SELECT COUNT(*) FROM cards").fetchone()[0] < 2000, "limit_reached", 409)
                title = f"По мотивам «{row['title']}»"[:200]
                drive = row["code"].startswith("drive:")
                links = [] if drive else [{"url":row["url"],"comment":"Прототип для разбора и адаптации под Вернатун."}]
                brief = "Видео-прототип в Google Диске: " + row["url"] if drive else ""
                db.execute("INSERT INTO cards VALUES(?,?,?,?,?)", (card_id,"custom-reels",title,brief,json.dumps(links)))
            else:
                require(card["format"] == "custom-reels", "id_conflict", 409)
                title = card["title"]
            db.execute("INSERT OR IGNORE INTO reel_card_tags(card,tags) VALUES(?,?)", (card_id,row["tags"]))
            db.execute("INSERT OR REPLACE INTO reel_draft_sources(card,ref,title,url) VALUES(?,?,?,?)",
                       (card_id,row["id"],row["title"],row["url"]))
            db.execute("UPDATE reel_prototypes SET pinned=1 WHERE id=?", (row["id"],))
            return {"id":card_id,"title":title}
        if action == "prototypeAppendBrief":
            card_id = "prototype-" + row["id"]
            card = db.execute("SELECT format,brief FROM cards WHERE id=?", (card_id,)).fetchone()
            require(card and card["format"] == "custom-reels", "not_found", 404)
            reply = p["reply"].strip()
            require(0 < len(reply) <= 12000, "invalid_parameters", 422)
            digest = hashlib.sha256(reply.encode()).hexdigest()
            request_id = "prototype-brief:" + digest
            previous = db.execute("SELECT 1 FROM requests WHERE card=? AND id=?", (card_id, request_id)).fetchone()
            if previous:
                return {"cardId": card_id, "appended": False}
            current = card["brief"]
            # Account for the first request, which may already have created a card containing this answer.
            present = reply == current or ("\n\n" + reply + "\n\n") in ("\n\n" + current + "\n\n")
            if not present:
                updated = current + ("\n\n" if current else "") + reply
                require(len(updated) <= 12000, "brief_too_long", 422)
                db.execute("UPDATE cards SET brief=? WHERE id=?", (updated, card_id))
            db.execute("INSERT INTO requests VALUES(?,?,?,?)", (card_id, request_id, digest, card_id))
            return {"cardId": card_id, "appended": not present}
        if action == "prototypeDelete":
            if cancel_chat:
                cancel_chat(db, row["id"])
            db.execute("INSERT OR IGNORE INTO reel_prototype_hidden VALUES(?)", (row["code"],))
            db.execute("DELETE FROM reel_prototypes WHERE id=?", (row["id"],))
            return {"deleted": True}
        require(action == "prototypeUpdate", "not_found", 404)
        title = p.get("title", row["title"]).strip()
        tags = clean_tags(p.get("tags", json.loads(row["tags"])))
        pinned = p.get("pinned", bool(row["pinned"]))
        require(0 < len(title) <= 240 and not CONTROL.search(title) and tags is not None and type(pinned) is bool,
                "invalid_parameters", 422)
        db.execute("UPDATE reel_prototypes SET title=?,tags=?,pinned=? WHERE id=?", (title, json.dumps(catalog_tags(db, tags)), int(pinned), row["id"]))
        # A newly unpinned recommendation past its expiry is removed at the next list or scheduled sweep.
        return {"item": view(db.execute(READ_PROTOTYPES + " WHERE p.id=?", (row["id"],)).fetchone(), days)}
