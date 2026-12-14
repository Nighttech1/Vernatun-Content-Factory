"""Private aggregate store used by the Node routes. The protocol is JSON over stdin."""
import calendar
import datetime as dt
import json
import hashlib
import hmac
import os
import sqlite3
import sys
from pathlib import Path

STAGES = ("awareness", "desire", "registration", "attendance", "return", "membership")
SOURCES = ("site", "instagram", "bot", "youtube", "telegram")
METRIC_FIELDS = ("views", "likes", "shares", "saves", "comments", "watchSeconds", "watchedViews")


def initialize(db):
    db.execute("PRAGMA journal_mode = WAL")
    db.execute("""CREATE TABLE IF NOT EXISTS events (
        source TEXT NOT NULL, event_id TEXT NOT NULL, digest TEXT NOT NULL,
        kind TEXT NOT NULL, at TEXT NOT NULL, received TEXT NOT NULL,
        month TEXT NOT NULL, week TEXT NOT NULL, person TEXT, card TEXT,
        ordinal INTEGER, period TEXT, period_key TEXT, value INTEGER,
        PRIMARY KEY(source,event_id)
    )""")
    db.execute("""CREATE TABLE IF NOT EXISTS media_observations (
        source TEXT NOT NULL, event_id TEXT NOT NULL, name TEXT NOT NULL, value INTEGER NOT NULL,
        card TEXT NOT NULL, at TEXT NOT NULL, month TEXT NOT NULL, week TEXT NOT NULL,
        grain TEXT, bucket TEXT, published_day TEXT,
        PRIMARY KEY(source,event_id,name)
    )""")
    db.execute("""CREATE TABLE IF NOT EXISTS closed_funnel_months (
        month TEXT PRIMARY KEY, counts_json TEXT NOT NULL, reach_json TEXT NOT NULL,
        archived_at TEXT NOT NULL
    )""")
    db.execute("""CREATE TABLE IF NOT EXISTS monthly_funnel_facts (
        month TEXT PRIMARY KEY, counts_json TEXT NOT NULL, revision INTEGER NOT NULL,
        recorded_at TEXT NOT NULL
    )""")
    db.execute("CREATE TABLE IF NOT EXISTS observed_formats (card TEXT PRIMARY KEY, format TEXT NOT NULL)")
    db.execute("CREATE INDEX IF NOT EXISTS media_history ON media_observations(card,source,name,at) WHERE grain IS NULL")
    db.execute("CREATE INDEX IF NOT EXISTS media_period ON media_observations(grain,bucket)")
    db.execute("CREATE TABLE IF NOT EXISTS private_key (id INTEGER PRIMARY KEY CHECK(id=1), salt BLOB NOT NULL)")
    db.execute("INSERT OR IGNORE INTO private_key (id,salt) VALUES (1,randomblob(32))")
    db.commit()
    db.execute("CREATE INDEX IF NOT EXISTS attendance_history ON events(kind,person,at)")
    db.execute("CREATE INDEX IF NOT EXISTS by_touch ON events(person,at) WHERE card IS NOT NULL")
    db.execute("CREATE INDEX IF NOT EXISTS by_day ON events(date(at, '+3 hours'))")
    db.execute("CREATE INDEX IF NOT EXISTS by_month ON events(month)")
    db.execute("CREATE INDEX IF NOT EXISTS by_week ON events(week)")
    db.execute("CREATE INDEX IF NOT EXISTS reach_period ON events(kind,period,period_key,at)")
    db.execute("CREATE INDEX IF NOT EXISTS by_source ON events(source,received)")


def ingest(db, request):
    inserted = 0
    affected_months = set()
    salt = db.execute("SELECT salt FROM private_key WHERE id=1").fetchone()[0]

    def private_id(value):
        return hmac.new(salt, value.encode(), hashlib.sha256).hexdigest()

    for event in request["events"]:
        params = (request["source"], private_id(event["id"]), private_id(event["digest"]), event["kind"],
                  event["at"], request["received"], event["month"], event["week"],
                  private_id(event["person"]) if "person" in event else None, event.get("contentId"), event.get("visitNumber"),
                  event.get("period"), event.get("key"), event.get("value"))
        changed = db.execute("INSERT INTO events VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?) "
                             "ON CONFLICT(source,event_id) DO NOTHING", params)
        if changed.rowcount:
            if event["kind"] in ("mediaPeriod", "mediaSnapshot"):
                if event.get("observedFormat"):
                    db.execute("INSERT OR IGNORE INTO observed_formats VALUES(?,?)", (event["contentId"], event["observedFormat"]))
                db.executemany("INSERT INTO media_observations VALUES(?,?,?,?,?,?,?,?,?,?,?)", (
                    (request["source"], params[1], name, value, event["contentId"], event["at"],
                     event["month"], event["week"], event.get("period"), event.get("key"), event.get("publishedDay"))
                    for name, value in event["metrics"].items()))
            if event["kind"] in ("visit", "inquiry", "attendance", "registration"):
                affected_months.add(event["month"])
            elif event["kind"] == "reach" and event["period"] == "month":
                affected_months.add(event["key"])
            inserted += 1
            continue
        digest = db.execute("SELECT digest FROM events WHERE source=? AND event_id=?", params[:2]).fetchone()[0]
        if digest != params[2]:
            raise ValueError("idempotency_conflict")
    if affected_months:
        # Late attendance can change the visit ordinal in later months too.
        archive_closed_months(db, request["received"], min(affected_months))
    return {"accepted": inserted, "replayed": len(request["events"]) - inserted}


def save_monthly_fact(db, request):
    month = request["month"]
    counts = json.dumps(request["counts"], sort_keys=True, separators=(",", ":"))
    row = db.execute("SELECT counts_json,revision,recorded_at FROM monthly_funnel_facts WHERE month=?", (month,)).fetchone()
    revision = row[1] if row else 0
    if row and row[0] == counts:
        return {"revision": revision, "recordedAt": row[2]}
    if revision != request["expectedRevision"]:
        raise ValueError("monthly_revision_conflict")
    db.execute("""INSERT INTO monthly_funnel_facts VALUES(?,?,?,?)
        ON CONFLICT(month) DO UPDATE SET counts_json=excluded.counts_json,
          revision=excluded.revision, recorded_at=excluded.recorded_at""",
        (month, counts, revision + 1, request["received"]))
    return {"revision": revision + 1, "recordedAt": request["received"]}


def empty_counts():
    return dict.fromkeys(STAGES)


def scaffold(keys):
    return {k: {"key": k, "counts": empty_counts(), "reach": {"site": None, "instagram": None}} for k in keys}


def months_ending_at(month):
    year, number = map(int, month.split("-"))
    start = year * 12 + number - 1
    return [f"{index // 12:04}-{index % 12 + 1:02}" for index in range(start - 11, start + 1)]


def days_in_month(month):
    first = dt.date.fromisoformat(month + "-01")
    return [first.replace(day=day).isoformat()
            for day in range(1, calendar.monthrange(first.year, first.month)[1] + 1)]


def bucket_expression(grain, table=""):
    prefix = table + "." if table else ""
    if grain == "day":
        return f"date({prefix}at, '+3 hours')"
    return prefix + {"week": "week", "month": "month"}[grain]


def weeks_intersecting(month):
    first = dt.date.fromisoformat(month + "-01")
    last = first.replace(day=calendar.monthrange(first.year, first.month)[1])
    monday = first - dt.timedelta(days=first.weekday())
    while monday <= last:
        yield monday.isoformat()
        monday += dt.timedelta(days=7)


# One confirmed meeting per person and start time. Number against all known history
# before filtering by period. A supplied lifetime ordinal anchors partial backfills.
HISTORY = """
WITH meetings AS (
    SELECT person,at,MAX(ordinal) AS hint FROM events WHERE kind='attendance' GROUP BY person,at
), ranked AS (
    SELECT *,ROW_NUMBER() OVER (PARTITION BY person ORDER BY at) AS seq FROM meetings
), attendance AS (
    SELECT person,at,seq+MAX(MAX(COALESCE(hint-seq,0),0)) OVER (
        PARTITION BY person ORDER BY at ROWS UNBOUNDED PRECEDING
    ) AS ordinal FROM ranked
),
"""
# A registration is also an expression of interest. Attendance ordinals come from the
# meeting ledger and stay valid when older meetings arrive after newer ones.
STAGE_ROWS = """
    SELECT bucket, scoped.person, card, CASE kind
      WHEN 'visit' THEN 'awareness' WHEN 'inquiry' THEN 'desire'
      WHEN 'registration' THEN 'registration'
      WHEN 'attendance' THEN CASE WHEN attendance.ordinal=1 THEN 'attendance'
                                  WHEN attendance.ordinal=2 THEN 'return' ELSE 'membership' END
    END AS stage FROM scoped LEFT JOIN attendance ON scoped.kind='attendance' AND attendance.person=scoped.person AND attendance.at=scoped.at WHERE kind IN ('visit','inquiry','registration','attendance')
    UNION ALL SELECT bucket, person, card, 'desire' FROM scoped WHERE kind='registration'
"""


def periods(db, grain, keys):
    rows = scaffold(keys)
    column = bucket_expression(grain)
    cte = HISTORY + f"scoped AS (SELECT *, {column} AS bucket FROM events WHERE {column} BETWEEN ? AND ?), "
    for key, stage, count in db.execute(
            cte + "stages AS (" + STAGE_ROWS + ") SELECT bucket,stage,COUNT(DISTINCT person) "
            "FROM stages GROUP BY bucket,stage", (keys[0], keys[-1])):
        rows[key]["counts"][stage] = count
        if stage == "awareness":
            rows[key]["reach"]["site"] = count

    # Native reach is a unique audience over the whole bucket, never a sum of daily reach.
    sql = """SELECT period_key,value FROM (
        SELECT period_key,value,ROW_NUMBER() OVER (
          PARTITION BY period_key ORDER BY at DESC,received DESC,event_id DESC
        ) AS newest FROM events WHERE kind='reach' AND period=? AND period_key BETWEEN ? AND ?
    ) WHERE newest=1"""
    for key, reach in db.execute(sql, (grain, keys[0], keys[-1])):
        rows[key]["reach"]["instagram"] = reach
        # Sources cannot be joined at the identity level for aggregated Instagram reach.
        rows[key]["counts"]["awareness"] = (rows[key]["reach"]["site"] or 0) + reach
    return list(rows.values())


def archive_closed_months(db, timestamp, since="2000-01"):
    moscow = dt.timezone(dt.timedelta(hours=3))
    current_month = dt.datetime.fromisoformat(timestamp.replace("Z", "+00:00")).astimezone(moscow).strftime("%Y-%m")
    if since >= current_month:
        return 0
    keys = [row[0] for row in db.execute("""
        SELECT month FROM events WHERE kind IN ('visit','inquiry','registration','attendance')
            AND month >= ? AND month < ?
        UNION
        SELECT period_key FROM events WHERE kind='reach' AND period='month'
            AND period_key >= ? AND period_key < ?
        ORDER BY 1""", (since, current_month, since, current_month))]
    if not keys:
        return 0
    changes = db.total_changes
    for row in periods(db, "month", keys):
        db.execute("""INSERT INTO closed_funnel_months VALUES(?,?,?,?) ON CONFLICT(month) DO UPDATE
            SET counts_json=excluded.counts_json, reach_json=excluded.reach_json, archived_at=excluded.archived_at
            WHERE counts_json <> excluded.counts_json OR reach_json <> excluded.reach_json""",
            (row["key"], json.dumps(row["counts"], sort_keys=True), json.dumps(row["reach"], sort_keys=True), timestamp))
    return db.total_changes - changes


def format_stages(grain):
    column = bucket_expression(grain, "e")
    # A tagged touch always wins. A subsequent event inherits the most recent
    # tagged touch of the same verified identity within the attribution window.
    return HISTORY + f"""
      scoped AS (
        SELECT {column} AS bucket, e.person, e.at, e.kind,
               COALESCE(e.card, (
                 SELECT t.card FROM events t WHERE t.person=e.person AND t.card IS NOT NULL
                   AND t.at<=e.at AND t.at>=strftime('%Y-%m-%dT%H:%M:%fZ',e.at,'-7 days')
                   AND t.kind IN ('referral','visit','registration','inquiry')
                 ORDER BY t.at DESC,t.event_id DESC LIMIT 1
               )) AS card
        FROM events e WHERE {column} BETWEEN ? AND ? AND e.person IS NOT NULL
      ), stages AS (""" + STAGE_ROWS + ") "


def scoped_periods(db, grain, keys, module):
    rows = scaffold(keys)
    query = format_stages(grain) + """
       SELECT bucket,stage,COUNT(DISTINCT person) FROM stages
       JOIN card_formats USING(card) WHERE format=? GROUP BY bucket,stage"""
    for key, stage, count in db.execute(query, (keys[0], keys[-1], module)):
        rows[key]["counts"][stage] = count
        if stage == "awareness":
            rows[key]["reach"]["site"] = count
    return list(rows.values())


def media_periods(db, grain, rows, module, impact_month=None):
    """Native period totals supersede sampled counter changes for the same publication."""
    column = bucket_expression(grain)
    first, last = rows[0]["key"], rows[-1]["key"]
    values = {}
    # Native platform data is routed only to a matching channel. A mislabelled link,
    # a competitor or an unmapped publication must never inflate a module's funnel.
    eligible = """JOIN card_formats f USING(card) WHERE (? = 'all' OR f.format = ?) AND (
       (source='youtube' AND f.format IN ('youtube','youtube-shorts'))
       OR (source='telegram' AND f.format='tg-articles')
       OR (source='instagram' AND f.format IN ('custom-reels','carousel-engine','aesthetic-graphics',
           'cartoon-reels','heygen-reels','custom-info-video')))"""
    params = (module, module)
    # The first lifetime count establishes a baseline. If publication and measurement
    # are in the same bucket, its starting count is known (zero). Subsequent counter
    # differences belong to the bucket where they were first observed.
    query = f"""WITH history AS (
       SELECT f.owner AS card, name, {column} bucket, value, published_day,
         LAG(value) OVER (PARTITION BY f.owner,source,name ORDER BY at,event_id) baseline
       FROM media_observations {eligible} AND grain IS NULL AND {column}<=?
    ) SELECT bucket,card,name,SUM(CASE WHEN baseline IS NOT NULL THEN value-baseline
             WHEN published_day >= """ + (
                 "bucket || '-01'" if grain == "month" else "bucket"
             ) + """ THEN value END)
       FROM history WHERE bucket BETWEEN ? AND ? GROUP BY bucket,card,name"""
    for bucket, card, name, value in db.execute(query, (*params, last, first, last)):
        if value is not None:
            values[bucket, card, name] = max(value, 0)
    # Native daily counts can feed longer intervals when no same-period counter exists.
    # Average watch time is computed from additive seconds and their own denominator.
    if grain != "day":
        group_key = "substr(bucket,1,7)" if grain == "month" else "date(bucket, '-6 days', 'weekday 1')"
        daily = f"""WITH latest AS (
          SELECT bucket, f.owner AS card, name, value, ROW_NUMBER() OVER (
            PARTITION BY bucket,f.owner,name ORDER BY at DESC,event_id DESC
          ) n FROM media_observations {eligible} AND grain='day'
            AND {group_key} BETWEEN ? AND ?
        ) SELECT {group_key},card,name,SUM(value) FROM latest WHERE n=1 GROUP BY 1,2,3"""
        for bucket, card, name, value in db.execute(daily, (*params, first, last)):
            values.setdefault((bucket, card, name), value)
    query = f"""WITH ranked AS (
      SELECT bucket,f.owner AS card,name,value,ROW_NUMBER() OVER (
        PARTITION BY bucket,f.owner,name ORDER BY at DESC,event_id DESC
      ) AS n FROM media_observations {eligible} AND grain=? AND bucket BETWEEN ? AND ?
    ) SELECT bucket,card,name,value FROM ranked WHERE n=1"""
    for bucket, card, name, value in db.execute(query, (*params, grain, first, last)):
        values[bucket, card, name] = value

    # A website visit carries a page-view event id. Retries have already been removed.
    # A linked visit to an Instagram post is a referral, not a play of that post.
    if module in ("all", "site-articles"):
        for bucket, card, count in db.execute(f"""SELECT {column},card,COUNT(*) FROM events
            JOIN card_formats USING(card) WHERE source='site' AND kind='visit' AND format='site-articles'
            AND {column} BETWEEN ? AND ? GROUP BY {column},card""", (first,last)):
            values[bucket, card, "views"] = count

    def present(totals):
        result = {field: totals.get(field) for field in METRIC_FIELDS[:5]}
        watched = totals.get("watchedViews")
        result["averageWatchSeconds"] = round(totals["watchSeconds"] / watched, 2) if watched else None
        return result

    totals_by_period = {}
    impact = {}
    for (bucket, card, name), value in values.items():
        acc = totals_by_period.setdefault(bucket, {})
        acc[name] = acc.get(name, 0) + value
        if bucket == impact_month:
            impact.setdefault(card, {})[name] = value
    for row in rows:
        row["metrics"] = present(totals_by_period.get(row["key"], {}))
    return {card: present(totals) for card, totals in impact.items()}


def report(db, month, module, formats, aliases):
    db.execute("CREATE TEMP TABLE card_formats(card TEXT PRIMARY KEY, format TEXT NOT NULL, owner TEXT NOT NULL)")
    db.executemany("INSERT INTO card_formats VALUES(?,?,?)", (
        (card, "custom-reels" if fmt == "custom-clips-to-reels" else fmt, aliases.get(card, card))
        for card, fmt in formats.items() if fmt not in ("posters", "word-cards")))
    db.execute("INSERT OR IGNORE INTO card_formats SELECT card,format,card FROM observed_formats")
    def measured_periods(grain, keys):
        if module == "all":
            return periods(db, grain, keys)
        return scoped_periods(db, grain, keys, module)

    months = measured_periods("month", months_ending_at(month))
    previous_available = None
    if module == "all":
        previous_available = db.execute("""SELECT MAX(month) FROM (
            SELECT MAX(month) AS month FROM monthly_funnel_facts WHERE month < ?
            UNION ALL SELECT MAX(month) FROM closed_funnel_months WHERE month < ?
        )""", (month, month)).fetchone()[0]
        by_month = {bucket["key"]: bucket for bucket in months}
        for key, counts_json, reach_json in db.execute(
                "SELECT month,counts_json,reach_json FROM closed_funnel_months WHERE month BETWEEN ? AND ?",
                (months[0]["key"], month)):
            by_month[key]["counts"] = json.loads(counts_json)
            by_month[key]["reach"] = json.loads(reach_json)
        for key, counts_json, revision, recorded_at in db.execute(
                "SELECT month,counts_json,revision,recorded_at FROM monthly_funnel_facts WHERE month BETWEEN ? AND ?",
                (months[0]["key"], month)):
            by_month[key]["counts"] = json.loads(counts_json)
            by_month[key]["reportedFact"] = {"revision": revision, "recordedAt": recorded_at}
    weeks = measured_periods("week", list(weeks_intersecting(month)))
    days = measured_periods("day", days_in_month(month))
    media_periods(db, "day", days, module)
    media_periods(db, "week", weeks, module)
    impact_metrics = media_periods(db, "month", months, module, month)
    published_days = dict(db.execute("""
        SELECT f.owner, MIN(m.published_day) FROM media_observations m
        JOIN card_formats f USING(card)
        WHERE m.published_day IS NOT NULL AND (?='all' OR f.format=?)
        GROUP BY f.owner""", (module, module)))
    comparison = {}
    monthly = format_stages("month")
    for fmt, stage, count in db.execute(monthly + """
           SELECT format,stage,COUNT(DISTINCT person) FROM stages JOIN card_formats USING(card)
           GROUP BY format,stage""", (month, month)):
        comparison.setdefault(fmt, empty_counts())[stage] = count
    impact = {}
    for card, stage, count in db.execute(monthly + """
           SELECT card,stage,COUNT(DISTINCT person) FROM stages LEFT JOIN card_formats USING(card)
           WHERE card IS NOT NULL AND (?='all' OR format=?) GROUP BY card,stage""",
           (month, month, module, module)):
        impact.setdefault(card, empty_counts())[stage] = count
    sources = dict.fromkeys(SOURCES)
    for source, received in db.execute("SELECT source,MAX(received) FROM events GROUP BY source"):
        sources[source] = received
    latest_updates = [value for value in sources.values() if value]
    reported_fact = months[-1].get("reportedFact")
    if reported_fact:
        latest_updates.append(reported_fact["recordedAt"])
    return {"publishedDays": published_days, "previousAvailableMonth": previous_available, "reportedFact": reported_fact, "module": module, "metrics": months[-1]["metrics"], "impactMetrics": impact_metrics, "comparison": comparison, "month": month, "counts": months[-1]["counts"], "reach": months[-1]["reach"],
            "months": months, "weeks": weeks, "days": days, "impact": impact, "sources": sources,
            "updatedAt": max(latest_updates, default=None)}


def week_old_reels(db, publications):
    result = {}
    for card, published in publications.items():
        day = dt.date.fromisoformat(published) + dt.timedelta(days=7)
        start = dt.datetime.combine(day, dt.time(), tzinfo=dt.timezone(dt.timedelta(hours=3))).astimezone(dt.timezone.utc)
        bounds = [t.isoformat(timespec="milliseconds").replace("+00:00","Z") for t in (start,start+dt.timedelta(days=1))]
        # A later isolated public like must not displace the complete insights
        # snapshot used for rates per 1,000 people reached on day seven.
        rows = db.execute("""SELECT at,name,value,event_id FROM media_observations
            WHERE source='instagram' AND card=? AND grain IS NULL AND at>=? AND at<?
            AND (published_day IS NULL OR published_day=?)
            ORDER BY MAX(name='reach') OVER (PARTITION BY event_id) DESC,at DESC,event_id,name""", (card,*bounds,published))
        event = None
        for at,name,n,eid in rows:
            if event and (at,eid) != event:
                break
            event = (at,eid)
            result.setdefault(card, {"measuredAt":at})[name] = n
    return result


def confirmed_reels(db, publications):
    result = {}
    for card, day in publications.items():
        rows = db.execute("""SELECT name,value,at FROM media_observations
            WHERE card=? AND source='instagram' AND grain IS NULL AND published_day=?
              AND name IN ('views','shares','likes','comments','saves','reposts','sends','reach','publicViews')
            ORDER BY at DESC,event_id DESC""", (card, day))
        for name, value, at in rows:
            record = result.setdefault(card, {"measuredAt": at, "measuredAtByField": {}})
            record.setdefault(name, value)
            record["measuredAtByField"].setdefault(name, at)
    return result


def main():
    os.umask(0o077)
    request = json.load(sys.stdin)
    path = Path(sys.argv[1])
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with sqlite3.connect(path, timeout=10) as db:
        initialize(db)
        if request["op"] == "write":
            db.execute("BEGIN IMMEDIATE")
            result = ingest(db, request)
        elif request["op"] == "archiveClosedMonths":
            db.execute("BEGIN IMMEDIATE")
            result = {"changed": archive_closed_months(db, request["received"])}
        elif request["op"] == "monthlyFact":
            db.execute("BEGIN IMMEDIATE")
            result = save_monthly_fact(db, request)
        elif request["op"] == "confirmedReels":
            db.execute("BEGIN")
            result = confirmed_reels(db, request["publications"])
        elif request["op"] == "weekOldReels":
            db.execute("BEGIN")
            result = week_old_reels(db, request["publications"])
        else:
            db.execute("BEGIN")
            result = report(db, request["month"], request.get("module", "all"), request.get("formats", {}), request.get("aliases", {}))
    return result


if __name__ == "__main__":
    try:
        print(json.dumps(main(), separators=(",", ":")))
    except ValueError as exc:
        if str(exc) not in ("idempotency_conflict", "monthly_revision_conflict"):
            raise
        print(json.dumps({"error": str(exc)}))
