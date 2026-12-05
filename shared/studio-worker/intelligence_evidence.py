"""Validate and rank public evidence independently of a model's requested verdict."""
from decimal import Decimal, InvalidOperation
import re
from datetime import datetime, timedelta, timezone
from urllib.parse import urlsplit

from intelligence_web import clean_text, instagram_codes, host_is, public_url, source_type

METRICS = ("views", "likes", "comments", "shares")


def iso(ts):
    return datetime.fromtimestamp(ts, timezone.utc).isoformat()


def instant(value):
    if not isinstance(value, str):
        return None
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return dt.timestamp() if dt.tzinfo else None
    except (OverflowError, ValueError, OSError):
        return None


def video_url(value):
    url = public_url(value)
    if not url:
        return None
    p = urlsplit(url)
    cases = (("instagram","instagram.com",r"/(?:[\w.-]{1,30}/)?reels?/([\w-]{3,64})/?","https://www.instagram.com/reel/{}/"),
             ("tiktok","tiktok.com",r"/@[\w.-]{1,32}/video/(\d{9,22})/?",None),
             ("youtube","youtube.com",r"/shorts/([\w-]{11})/?","https://www.youtube.com/shorts/{}"))
    for platform, host, pattern, template in cases:
        match = re.fullmatch(pattern, p.path, re.ASCII)
        if host_is(p.hostname, host) and match:
            code = match[1]
            return platform, code, template.format(code) if template else "https://www.tiktok.com"+p.path.rstrip("/")
    return None


def integer(v, limit):
    return type(v) is int and 0 <= v <= limit


def text(v, maximum=1500):
    return v.strip() if isinstance(v,str) and 0 < len(v.strip()) <= maximum else None


def string_list(v, maximum=20):
    return isinstance(v,list) and len(v)<=maximum and all(text(x,500) for x in v)


class Rejected(ValueError):
    pass


def require(v, reason):
    if not v:
        raise Rejected(reason)


def dated(value, precision, now):
    if precision == "date":
        try:
            date = datetime.strptime(value,"%Y-%m-%d").replace(tzinfo=timezone.utc)
        except (ValueError, TypeError):
            return None
        start = date.timestamp()
        return (start, min(now, (date + timedelta(days=1)).timestamp())) if start <= now else None
    t = instant(value)
    return (t,t) if precision == "datetime" and t is not None and 0 < t <= now else None


METRIC_LABELS = {"views":r"views?|plays?|просмотр[а-я]*|վերարտադրություններ|դիտում[ա-և]*",
                 "likes":r"likes?|лайк[а-я]*|отмет[а-я]* «нравится»|հավանում[ա-և]*",
                 "comments":r"comments?|комментар[а-я]*|մեկնաբան[ա-և]*",
                 "shares":r"shares?|sends?|репост[а-я]*|пересыл[а-я]*|отправ[а-я]*|կիսվ[ա-և]*"}
COUNT = r"(?:\d{1,3}(?:[ ,.]\d{3})+|\d+)(?:[.,]\d+)?(?:\s*(?:тыс\.?|млн\.?|[kmb]))?"


def confirms_count(excerpt, metric, value):
    """Require the cited number to actually label this counter, including common abbreviated displays."""
    body=clean_text(excerpt)
    label=METRIC_LABELS[metric]
    for pattern in (rf"(?<![\d.])({COUNT})\s*(?:{label})(?!\w)",rf"(?<!\w)(?:{label})\s*[:·=]?\s*({COUNT})(?![\w.])"):
        for match in re.finditer(pattern,body):
            token=match[1].replace(" ","").rstrip(".")
            unit=re.search(r"тыс|млн|[kmb]$",token)
            factor=1
            if unit:
                factor={"тыс":1000,"k":1000,"млн":1000000,"m":1000000,"b":1000000000}[unit[0]]
                token=token[:unit.start()].replace(",",".")
            elif re.fullmatch(r"\d{1,3}(?:[,.]\d{3})+",token):
                token=re.sub("[,.]","",token)
            try:
                if Decimal(token)*factor==value:
                    return True
            except InvalidOperation:
                pass
    return False


def confirms_time(excerpt, value):
    """Dates may be written in ISO or public English/Russian display format; timestamps need explicit clock evidence."""
    if not isinstance(value,str):
        return False
    body=clean_text(excerpt)
    if clean_text(value) in body:
        return True
    try:
        d=datetime.fromisoformat(value.replace("Z","+00:00"))
    except ValueError:
        return False
    forms=[d.strftime("%B %d, %Y"),d.strftime("%b %d, %Y"),d.strftime("%d %B %Y"),
           d.strftime("%d.%m.%Y"),d.strftime("%Y-%m-%d"),
           f"{d.day} {('января','февраля','марта','апреля','мая','июня','июля','августа','сентября','октября','ноября','декабря')[d.month-1]} {d.year}"]
    date_ok=any(clean_text(f).replace(" 0"," ") in body.replace(" 0"," ") for f in forms)
    if "T" in value:
        # The timezone must also be in the source.
        return date_ok and d.strftime("%H:%M") in body and any(z in body for z in ("utc","gmt",value[-6:].lower()))
    return date_ok


def armenian_context(excerpt):
    # Ignore channel handles, hashtags and links. A creator's tags alone do not describe a joke.
    body = re.sub(r"https?://\S+|[#@]\w+", "", clean_text(excerpt))
    return bool(re.search(r"\b(?:armenian\w*|armenia|yerevan|армян\w*|армени[яиюей]|ереван\w*|հայ(?:աստան|երեն|կական|եր|ոց)\w*|երևան\w*)\b", body)
                or re.search(r"\b(?:арцах\w*|гюмри|дудук\w*|хачкар\w*|комитас\w*|մատենադարան|գյումրի|artsakh|gyumri|khachkar|komitas)\b",body)
                or len(set(re.findall(r"[ա-ֆև]{2,}", body))) >= 3)


def normalize(candidate, settings, trace, ts, tags):
    require(isinstance(candidate, dict), "Некорректная карточка")
    parsed = video_url(candidate.get("original_url"))
    require(parsed and parsed[0] == "instagram", "Требуется прямая ссылка на Instagram Reel")
    _, code, url = parsed
    original=trace.get("instagram_originals",{}).get(code)
    require(original,"Instagram не подтвердил открытый оригинал по этому адресу")
    pages = trace.get("page_text", {})
    traced = set(trace["urls"])

    def proven(source, excerpt):
        source = public_url(source)
        if not source or source not in traced or not text(excerpt, 750):
            return False
        raw_page = pages.get(source, "")
        page = clean_text(raw_page)
        if len(excerpt.strip()) < 3 or clean_text(excerpt) not in page:
            return False
        direct = video_url(source)
        if direct:
            return direct[:2] == parsed[:2]
        if source_type(source) != "open_web" or "open_web" not in settings["sources"]:
            return False
        # An article excerpt can only serve as evidence for its single embedded Instagram original.
        return instagram_codes(raw_page) == {code}

    evidence = [row for row in candidate.get("evidence", [])[:40] if isinstance(row,dict)
                and text(row.get("fact"),40) and proven(row.get("source_url"),row.get("excerpt"))]
    topic = next((row["excerpt"] for row in evidence if row["fact"]=="armenian_context"
                  and armenian_context(row["excerpt"])), None)
    require(topic, "Нет подтверждения армянской темы у этого оригинала")
    author = text(candidate.get("author"),100)
    if author and not any(e["fact"]=="author" and clean_text(author).lstrip("@") in clean_text(e["excerpt"]) for e in evidence):
        author = None
    require(not author or author.lstrip("@").casefold()!="mosarmclub","Собственный ролик клуба")
    published = candidate.get("published_at")
    precision = "date" if isinstance(published,str) and len(published)==10 else "datetime"
    date = dated(published,precision,ts)
    if not date or not any(e["fact"]=="published_at" and confirms_time(e["excerpt"],published) for e in evidence):
        published = None
        date = None

    metrics = {}
    snapshots = []
    for row in candidate.get("metric_snapshots",[])[:40]:
        if not isinstance(row,dict):
            continue
        metric,value = row.get("metric"),row.get("value")
        if (metric not in METRICS or not integer(value,2**53-1)
                or not proven(row.get("source_url"),row.get("evidence_excerpt"))
                or not confirms_count(row["evidence_excerpt"],metric,value)):
            continue
        sample = {**row,"checked_at":iso(ts),"measured_at":None,
                  "source_type":"original_platform" if video_url(row["source_url"]) else "third_party"}
        snapshots.append(sample)
        metrics.setdefault(metric,sample)
    counters = {k: metrics[k]["value"] if k in metrics else None for k in METRICS}
    metric_url = next((metrics[m]["source_url"] for m in METRICS if m in metrics),None)
    intel = {**counters,"platform":"instagram","platform_video_id":code,"original_url":url,
             "author":author,"published_at":published,"published_at_precision":precision if date else None,
             "armenian_context_excerpt":topic,"original_excerpt":original["caption"],"evidence":evidence,
             "source_urls":list(dict.fromkeys(row["source_url"] for row in evidence)),
             "virality_status":"ranked","video_analysis_method":"third_party_description",
             "verification_status":"original_opened",
             "metric_snapshots":snapshots,"metrics_source_url":metric_url,"metrics_measured_at":None,
             "last_checked_at":iso(ts),"age_days":round((ts-date[0])/86400,2) if date else None,
             "tags":[],"is_daily_favorite":False}
    return {"url":url,"title":original["caption"][:150],"caption":original["caption"],"coverUrl":original.get("cover"),"visualObservedAt":iso(ts),"author":author,"publishedAt":published,
            "tags":[],"discoveredAt":iso(ts),"metricSource":"live_web","metricSourceUrl":metric_url,
            "metricsObservedAt":None,**counters,"intelligence":intel}


# Applied after the VPS ranks and selects originals. These labels never affect discovery.
TOPIC_TAGS = {
    "Язык": r"язык|армянск[а-я]* слов|language|learn|հայերեն|լեզու",
    "Музыка": r"музык|песн|концерт|music|song|concert|երգ|երաժշտ",
    "Танцы": r"танц|dance|պար",
    "Кухня": r"кухн|рецепт|готовим|food|cook|recipe|cuisine|խոհանոց|ուտեստ",
    "Семья": r"семь|семе|родител|family|parents|ընտանիք|ծնող",
    "Диаспора": r"диаспор|diaspora|սփյուռք",
    "Юмор": r"юмор|шутк|скетч|comedy|joke|sketch|humou?r|հումոր|կատակ",
    "Спорт": r"спорт|футбол|sport|football|սպորտ|ֆուտբոլ",
    "Традиции": r"традиц|свадьб|tradition|wedding|ավանդույթ|հարսանիք",
    "Путешествия": r"путешеств|турис|travel|touris|ճանապարհորդ",
    "Ереван": r"ереван|yerevan|երևան",
}


def classify(row, manual_tags):
    body = clean_text(row["caption"])
    labels = [label for label, pattern in TOPIC_TAGS.items() if re.search(pattern,body)]
    row["tags"] = list(dict.fromkeys(["Армянская тематика", *labels, *manual_tags]))[:16]
    row["intelligence"]["tags"] = row["tags"]
