"""Validate and rank public evidence independently of a model's requested verdict."""
from decimal import Decimal, InvalidOperation
import re
from datetime import datetime, timedelta, timezone
from statistics import median
from urllib.parse import urlsplit

from intelligence_web import clean_text, host_is, public_url, source_type

WEIGHTS = {"virality":25, "shareability":25, "simplicity":20, "audience":15, "freshness":10, "hook":5}
METRICS = ("views", "likes", "comments", "shares")
METHODS = ("partial_video", "full_video", "transcript", "third_party_description", "metadata_only")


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
    cases = (("instagram","instagram.com",r"/reels?/([\w-]{3,64})/?","https://www.instagram.com/reel/{}/"),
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
                or len(set(re.findall(r"[ա-ֆև]{2,}", body))) >= 3)


def normalize(candidate, settings, trace, ts, tags):
    require(isinstance(candidate, dict), "Некорректная карточка")
    c = candidate
    parsed = video_url(c.get("original_url"))
    require(parsed and parsed[0] in settings["platforms"], "Не подтверждён допустимый адрес оригинала")
    platform, code, url = parsed
    traced = set(trace["urls"])
    def supported(u):
        u=public_url(u)
        return u and u in traced and source_type(u) in settings["sources"]
    publisher = trace.get("publisher_entries", {}).get(url, {})
    def quoted(u, excerpt):
        return (supported(u) and text(excerpt,750) and len(excerpt.strip())>=3
                and clean_text(excerpt) in publisher.get(u, trace.get("page_text",{}).get(public_url(u),"")))
    evidence = c.get("evidence", [])
    require(isinstance(evidence,list) and len(evidence) <= 40, "Некорректные доказательства")
    evidence = [dict(fact=e["fact"],source_url=e["source_url"],excerpt=e["excerpt"])
                for e in evidence if isinstance(e,dict) and quoted(e.get("source_url"),e.get("excerpt"))
                and text(e.get("excerpt"),750) and text(e.get("fact"),40)]
    # An excerpt about an unrelated video on the same platform cannot substantiate this candidate.
    def about_original(u):
        if u in publisher:
            return True
        direct=video_url(u)
        if direct:
            return direct[:2]==parsed[:2]
        page=trace.get("page_text",{}).get(public_url(u),"")
        return clean_text(code) in page and clean_text(c.get("author") or "").lstrip("@") in page
    evidence=[e for e in evidence if about_original(e["source_url"])]
    facts = {e["fact"] for e in evidence}
    original_seen = any((v := video_url(u)) and v[:2] == parsed[:2] for u in traced)
    embedded = any(e["fact"] == "original_url" and url in e["excerpt"] for e in evidence)
    require(original_seen or embedded, "Нет прослеживаемой ссылки на конкретный оригинал")
    require({"published_at","original_joke_mechanism","author"} <= facts, "Нет источника даты или механизма юмора")
    original_facts = {e["fact"]:e["excerpt"] for e in evidence
                      if (video_url(e["source_url"]) or ())[:2] == parsed[:2] or e["source_url"] in publisher}
    topic = original_facts.get("armenian_context", "")
    require(topic and armenian_context(topic), "Армянская тема не подтверждена цитатой из оригинала")
    description = original_facts.get("original_joke_mechanism")
    require(description, "Описание шутки не подтверждено самим оригиналом")
    require(text(c.get("author"),120) and c["author"].lower().lstrip("@")!="mosarmclub", "Нет автора или свой ролик")
    require(any(e["fact"]=="author" and clean_text(c["author"]).lstrip("@") in clean_text(e["excerpt"]) for e in evidence),
            "Имя автора отсутствует в подтверждённом источнике")
    pub = dated(c.get("published_at"),c.get("published_at_precision"),ts)
    require(pub and any(e["fact"]=="published_at" and confirms_time(e["excerpt"],c["published_at"]) for e in evidence), "Не подтверждена дата публикации")
    age = (ts-pub[0])/86400
    windows = sorted(settings["freshness_windows_days"])
    window = next((d for d in windows if age <= d),None)
    require(window, "Оригинал старше выбранного периода")
    method = c.get("video_analysis_method")
    require(method in METHODS and text(c.get("original_joke_mechanism")), "Не известен механизм шутки")
    # The hosted search tool reads pages, text and transcripts; it does not provide a video player.
    require(method not in ("full_video","partial_video"), "Исполнитель не наблюдал воспроизведение видео")
    fields = ["adaptation_title","adaptation_description","hook","share_reason","difficulty_reason","location_type","humor_mechanism"]
    require(all(text(c.get(k)) for k in fields), "Не заполнена адаптация")
    require(string_list(c.get("shooting_steps"),4) and len(c["shooting_steps"])>=2, "Нужны 2–4 шага съёмки")
    require(string_list(c.get("tags")) and string_list(c.get("props")), "Неверный список тегов или реквизита")
    constraints = {"adaptation_actor_count":"max_actors","total_crew_count":"max_total_crew",
                   "shooting_minutes":"max_shooting_minutes","duration_seconds":"max_duration_seconds",
                   "cuts_count":"max_cuts","difficulty":"max_difficulty"}
    require(all(integer(c.get(k),settings[cap]) for k,cap in constraints.items()), "Превышены ограничения производства")
    actors = c["adaptation_actor_count"]
    crew = c["total_crew_count"]
    operator = c.get("camera_operator_required")
    require(type(operator) is bool and max(1,actors+int(operator))<=crew and actors>=settings["min_actors"]
            and c["difficulty"]>=1 and c["shooting_minutes"]>=1 and c["duration_seconds"]>=1, "Неверные параметры съёмки")
    require(integer(c.get("meme_insert_count"),2), "Не указано число мем-вставок")
    meme = c["meme_insert_count"]>0
    require(settings["meme_insert_required"] in (None,meme), "Не соответствует фильтру мем-вставок")
    require(type(c.get("audio_required")) is bool and (c.get("original_actor_count") is None or integer(c["original_actor_count"],100)), "Неверные сведения об оригинале")
    if c["audio_required"]:
        require(supported(c.get("audio_source_url")) and text(c.get("rights_notes")), "Нет источника звука и отметки о правах")
    if meme:
        require(text(c.get("meme_description")) and text(c.get("meme_position")) and type(c.get("meme_duration_seconds")) in (float,int)
                and 0<c["meme_duration_seconds"]<=c["duration_seconds"], "Не указаны место и длина мем-вставки")
        require(text(c.get("meme_alternative")) and text(c.get("rights_notes")), "Не указаны права и альтернатива мем-вставке")
    profile_ids = c.get("search_profile_ids")
    require(string_list(profile_ids), "Не указаны поисковые профили")
    eligible = [p for p in settings["profiles"] if p["id"] in profile_ids and p["id"] in settings["profile_ids"]
                and p["min_actors"]<=actors<=p["max_actors"] and p["min_cuts"]<=c["cuts_count"]<=p["max_cuts"]
                and c["difficulty"]<=p["max_difficulty"] and p["meme_insert_required"] in (None,meme)]
    require(eligible, "Не подходит ни под один выбранный профиль")
    # Profile labels are issued only after their constraints have passed.
    profile_names={p["label"].casefold() for p in settings["profiles"]}
    labels = list(dict.fromkeys([p["label"] for p in eligible]+[t for t in c["tags"] if t.casefold() not in profile_names]))
    wanted = {t.casefold() for t in [*tags,*settings["humor_tags"]]}
    labelset = {t.casefold() for t in labels}
    # Selected production formats are alternatives; independent thematic constraints all apply.
    cast_names = {p["label"].casefold() for p in settings["profiles"] if p["id"] in {f"R{i:02}" for i in range(1,8)}}
    require((wanted-cast_names)<=labelset and (not wanted&cast_names or wanted&cast_names&labelset),
            "Не подходит под выбранные теги")
    if settings["countries"]:
        require(str(c.get("country","")).casefold() in {k.casefold() for k in settings["countries"]}, "Не подтверждена страна")
    if settings["languages"]:
        require(c.get("language") in [*settings["languages"],"nonverbal"], "Язык не соответствует настройкам")
    snapshots, metrics = [], {}
    raw_metrics = c.get("metric_snapshots")
    require(isinstance(raw_metrics,list) and len(raw_metrics)<=24, "Некорректные замеры")
    for row in raw_metrics:
        if not isinstance(row,dict) or row.get("metric") not in METRICS or not supported(row.get("source_url")):
            continue
        value, excerpt, u = row.get("value"), text(row.get("evidence_excerpt"),750), row["source_url"]
        if not integer(value,2**53-1) or not quoted(u,excerpt) or not confirms_count(excerpt,row["metric"],value):
            continue
        proof_video = video_url(u)
        if not about_original(u):
            continue
        measured = instant(row.get("measured_at"))
        # A visit time supplied by the model is never evidence of an external measurement.
        if measured is not None and (not pub[0]<=measured<=ts or not any(
                e["fact"]=="measured_at" and e["source_url"]==u and confirms_time(e["excerpt"],row["measured_at"])
                for e in evidence)):
            measured=None
        item = {"metric":row["metric"],"value":value,"source_url":u,"evidence_excerpt":excerpt,
                "checked_at":iso(ts),"measured_at":iso(measured) if measured is not None else None,
                "source_type":"original_platform" if proof_video or u in publisher else "third_party"}
        snapshots.append(item)
        prev = metrics.get(item["metric"])
        if prev is None or (item["measured_at"] or "") > (prev["measured_at"] or ""):
            metrics[item["metric"]] = item
    views = metrics.get("views")
    scores = c.get("score_breakdown")
    require(isinstance(scores,dict) and set(scores)==set(WEIGHTS) and all(
        isinstance(scores[k],dict) and integer(scores[k].get("score"),v) and text(scores[k].get("reason"),500)
        for k,v in WEIGHTS.items()), "Не подтверждены компоненты редакционной оценки")
    baseline, multiplier = None, None
    viral = False
    if views:
        measure=instant(views["measured_at"])
        age_hours=(measure-pub[0])/3600 if measure is not None else None
        if age_hours is not None:
            viral=any(age_hours<=h and views["value"]>=settings[k] for h,k in ((24,"views_24h"),(72,"views_72h"),(168,"views_7d")))
            peers={}
            for p in (c.get("baseline_samples") or [])[:30]:
                if not isinstance(p,dict) or not supported(p.get("source_url")) or not integer(p.get("views"),2**53-1):
                    continue
                peer=video_url(p.get("original_url"))
                ptime,mtime=instant(p.get("published_at")),instant(p.get("measured_at"))
                if (peer and peer[:2]!=parsed[:2] and peer[0]==platform and p.get("author")==c["author"]
                        and (video_url(p["source_url"]) or (None,None))[:2]==peer[:2]
                        and clean_text(c["author"]).lstrip("@") in trace.get("page_text",{}).get(p["source_url"],"")
                        and quoted(p["source_url"],p.get("evidence_excerpt")) and confirms_count(p["evidence_excerpt"],"views",p["views"])
                        and confirms_time(p["evidence_excerpt"],p.get("published_at")) and confirms_time(p["evidence_excerpt"],p.get("measured_at"))
                        and ptime and mtime and ptime<pub[0] and ptime<=mtime<=ts and
                        abs((mtime-ptime)/3600-age_hours)<=max(1,age_hours*.2)):
                    peers[peer[1]]=p["views"]
            if len(peers)>=5 and median(peers.values())>0:
                baseline=median(peers.values());multiplier=views["value"]/baseline
                viral=viral or (views["value"]>=settings["relative_min_views"] and multiplier>=settings["relative_multiplier"])
    status = "confirmed_viral" if viral else "confirmed_popular" if views and views["value"]>=settings["min_views_for_popularity"] else "hypothesis"
    trend={}
    for row in (c.get("trend_samples") or [])[:15]:
        if not isinstance(row,dict):
            continue
        peer=video_url(row.get("original_url"))
        t=instant(row.get("published_at"))
        if (peer and peer[:2]!=parsed[:2] and supported(row["original_url"]) and quoted(row.get("source_url"),row.get("excerpt"))
                and confirms_time(row["excerpt"],row.get("published_at")) and t and 0<=ts-t<=14*86400 and row.get("mechanism")==c["humor_mechanism"]):
            trend[peer[:2]]={k:row[k] for k in ("original_url","source_url","excerpt","published_at")}
    if status=="hypothesis" and len(trend)>=2:
        status="growing_trend"
    if status=="hypothesis" and method!="metadata_only":
        status="verified_topic"
    if method=="metadata_only":
        status="hypothesis"
    if not views:
        scores={**scores,"virality":{"score":0,"reason":"Подтверждённого замера просмотров нет."}}
    known = {k:v for k,v in c.items() if k in fields+list(constraints)+["props","rights_notes","meme_alternative","meme_insert_count",
             "meme_description","meme_duration_seconds","meme_position","audio_source_url","shooting_steps","original_joke_mechanism","original_actor_count","original_title","country","language","audio_required","camera_operator_required","video_analysis_method","published_at","published_at_precision"]}
    known.update(original_excerpt=description,armenian_context_excerpt=topic,trend_samples=list(trend.values()),platform=platform,platform_video_id=code,original_url=url,author=c["author"],evidence=evidence,
                 source_urls=list(dict.fromkeys(e["source_url"] for e in evidence)), metric_snapshots=snapshots,
                 search_profile_ids=[p["id"] for p in eligible],tags=labels,virality_status=status,
                 verification_status="original_opened" if any(video_url(u)==parsed for u in trace.get("opened",[])) else "source_link",
                 baseline_views=baseline,outlier_multiplier=multiplier,score_breakdown=scores,
                 total_score=sum(v["score"] for v in scores.values()),freshness_window_days=window,
                 last_checked_at=iso(ts),draft_script=text(c.get("draft_script"),3500),is_daily_favorite=False,
                 metrics_source_url=views["source_url"] if views else None,metrics_measured_at=views["measured_at"] if views else None)
    known.update({k:metrics[k]["value"] if k in metrics else None for k in METRICS})
    # Discovery requests a draft for each candidate so the server can select its favorite after applying constraints.
    if status in ("confirmed_viral","confirmed_popular"):
        script=known["draft_script"] or ""
        times=[60*int(m)+int(s) for m,s in re.findall(r"(?<!\d)(\d{1,2}):([0-5]\d)(?!\d)",script)]
        require(len(times)>=2 and min(times)==0 and 0<max(times)<=c["duration_seconds"] and times==sorted(times),
                "Нужен короткий последовательный сценарий с таймкодами в пределах длительности")
    known["age_days"]=round(age,2)
    title = text(c.get("original_title"),150)
    if not title or clean_text(title) not in clean_text(original_facts.get("original_title", "")):
        title = "Рилс @" + c["author"].lstrip("@")
    return {"url":url,"title":title,"caption":description,"author":c["author"],
            "tags":labels,"publishedAt":c["published_at"],"discoveredAt":iso(ts),"metricsObservedAt":known["metrics_measured_at"],
            "metricSource":"live_web","metricSourceUrl":known["metrics_source_url"], **{k:known[k] for k in METRICS},"intelligence":known}
