"""Durable daily editions and manual reference discovery; called under the existing worker lock."""
from collections import Counter
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo
import re
import sys
import tempfile
import time
from uuid import NAMESPACE_URL, uuid5

from intelligence_evidence import Rejected, instant, iso, normalize, video_url
from intelligence_search import search
from intelligence_web import public_url, source_type
from runtime import Failure, MESSAGES, atomic_json, read_json, sync_dir

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0,str(REPO/"shared/studio-production"))
from intelligence_config import ConfigError, load_defaults, load_settings, validate, REQUEST

MOSCOW = ZoneInfo("Europe/Moscow")
SAFE_ID = re.compile(r"scheduled-\d{4}-\d{2}-\d{2}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}")
MAX_BYTES = 64 * 1024**2


def read(path, default, limit=MAX_BYTES):
    return read_json(path,limit) if path.exists() else default


def schedule(ts, settings):
    local = datetime.fromtimestamp(ts,MOSCOW)
    hour,minute=map(int,settings["schedule_time"].split(":"))
    today=local.replace(hour=hour,minute=minute,second=0,microsecond=0)
    slots=[today+timedelta(days=i) for i in range(8) if (today+timedelta(days=i)).isoweekday() in settings["schedule_days"]]
    due=today if today in slots and today<=local else None
    following=next((d for d in slots if d>local),None)
    return due, iso(following.timestamp()) if following else None


def key(row):
    parsed=video_url(row.get("url")) if isinstance(row,dict) else None
    return parsed[:2] if parsed else None


def merge_history(existing, new):
    original = existing.get("intelligence",{})
    intel = new["intelligence"].copy()
    samples = {}
    for sample in original.get("metric_snapshots",[])+intel["metric_snapshots"]:
        # checked_at differentiates observations whose source supplied no measurement date.
        ident=tuple(sample.get(k) for k in ("metric","value","source_url","measured_at","checked_at"))
        samples[ident]=sample
    intel["metric_snapshots"]=list(samples.values())[-300:]
    intel["tags"]=list(dict.fromkeys([*original.get("tags",[]),*intel["tags"]]))
    for field in ("discovered_at","is_daily_favorite","reference_id","run_id","prompt_version","settings_revision","draft_script",
                  "production_status","approved_script","shooting_sheet","veo_prompt"):
        if field in original:
            intel[field]=original[field]
    merged={**existing,**new,"tags":intel["tags"],"discoveredAt":existing.get("discoveredAt",new["discoveredAt"]),
            "slotAt":existing.get("slotAt"),"intelligence":intel}
    return merged


def rank(rows, target, settings, *, favorite=True):
    def order(row):
        i=row["intelligence"]
        return (i["freshness_window_days"], -i["total_score"], i["difficulty"], i["shooting_minutes"],
                -float(i.get("outlier_multiplier") or 0),i["platform"]!=settings["priority_platform"],row["url"])
    pending=sorted(rows,key=order)
    selected=[]
    used=set()
    while pending and len(selected)<target:
        best=pending[0]["intelligence"]
        choices=[r for r in pending if r["intelligence"]["freshness_window_days"]==best["freshness_window_days"]
                 and r["intelligence"]["total_score"]>=best["total_score"]-3]
        item=next((r for r in choices if r["intelligence"]["humor_mechanism"].casefold() not in used),pending[0])
        pending.remove(item)
        used.add(item["intelligence"]["humor_mechanism"].casefold())
        selected.append(item)
    if selected and favorite:
        selected[0]["intelligence"]["is_daily_favorite"]=True
    return selected,pending


def source_checks(result, trace, settings):
    checked={}
    for item in result.get("source_checks",[])[:100]:
        if not isinstance(item,dict) or item.get("source") not in settings["sources"]:
            continue
        url=public_url(item.get("url"))
        visible=url and url in trace["urls"] and source_type(url)==item["source"]
        status=item.get("status")
        checked[item["source"]]={"source":item["source"],"url":url if visible else None,
            "status":"checked" if visible and trace.get("page_text",{}).get(url) and status in ("checked","available","ok") else "unavailable",
            "reason":str(item.get("reason") or "")[:350]}
    for url in trace["urls"]:
        source=source_type(url)
        checked.setdefault(source,{"source":source,"url":url,"status":"found","reason":""})
    return [checked.get(s,{"source":s,"url":None,"status":"not_checked","reason":""}) for s in settings["sources"]]


def edition(result, trace, settings, tags, ts, state, previous, excluded):
    seen=set()
    main,updates,reserve,hypotheses,topical=[],[],[],[],[]
    rejected=Counter()
    old={key(r):r for r in previous if key(r)}
    def fingerprint(item):
        i=item.get("intelligence",{})
        parts=[i.get(k) for k in ("author","original_title","original_joke_mechanism")]
        return tuple(str(v).strip().casefold().lstrip("@") for v in parts) if all(parts) else None
    originals={fingerprint(r):r for r in previous if key(r) and fingerprint(r)}
    for candidate in result["candidates"]:
        try:
            item=normalize(candidate,settings,trace,ts,tags)
        except Rejected as e:
            rejected[str(e)]+=1
            continue
        ident=key(item)
        if ident in seen:
            rejected["Дубликат оригинала внутри запуска"]+=1
            continue
        seen.add(ident)
        intel=item["intelligence"]
        intel["reference_id"]=str(uuid5(NAMESPACE_URL,item["url"]))
        intel["discovered_at"]=item["discoveredAt"]
        intel.update(run_id=state["runId"],prompt_version=settings["prompt_version"],settings_revision=settings["revision"],production_status="found",approved_script=None,shooting_sheet=None,veo_prompt=None)
        item["slotAt"]=state["slotAt"]
        signature=fingerprint(item)
        crosspost=originals.get(signature)
        if crosspost and key(crosspost)[0]!=ident[0]:
            intel["possible_crosspost_of"]=crosspost.get("url")
            reserve.append(item)
            continue
        if signature:
            originals[signature]=item
        if ident in old:
            updates.append(merge_history(old[ident],item))
        elif ident[1] in excluded or ":".join(ident) in excluded:
            rejected["Оригинал уже есть в библиотеке или был удалён"]+=1
        elif intel["virality_status"]=="hypothesis":
            hypotheses.append(item)
        elif intel["freshness_window_days"]>14 or intel["virality_status"]=="growing_trend":
            reserve.append(item)
        elif intel["virality_status"]=="verified_topic":
            topical.append(item)
        else:
            main.append(item)
    primary, overflow = rank(main,state["availableToday"],settings)
    popular_count=len(primary)
    extra,extra_overflow=rank(topical,state["availableToday"]-popular_count,settings,favorite=False)
    primary.extend(extra)
    reserve.extend(overflow+extra_overflow)
    shortfall=len(primary)<settings["target_count"]
    reason=(str(result.get("shortfall_reason") or "")[:650] or "Недостаточно новых оригиналов с подтверждёнными датой, механизмом шутки и метриками.") if shortfall else None
    if extra:
        reason=f"Подтверждённый порог популярности: {popular_count}. Отдельно добавлены тематические оригиналы без подтверждения порога: {len(extra)}."
    if (overflow or extra_overflow) and state["availableToday"]<settings["target_count"]:
        reason=f"За московские сутки уже добавлено {state['previouslyDeliveredToday']}. Дополнительные проверенные оригиналы сохранены в резерве."
    status=("partial" if primary else "empty") if shortfall else "ready"
    checked=source_checks(result,trace,settings)
    complete_failure = not seen and any(row["status"]=="unavailable" for row in checked) and not any(
        row["status"] in ("checked","found") for row in checked)
    if complete_failure:
        status="unavailable"
        reason=str(result.get("shortfall_reason") or "Проверка публичных источников недоступна.")[:650]
    completed=state["completedAt"]
    state.update(status=status,reason=reason,deliveredCount=len(primary),popularCount=popular_count,thematicCount=len(extra),updatedCount=len(updates),
                 reserveCount=len(reserve),hypothesisCount=len(hypotheses),sourceChecks=checked,
                 queries=trace["queries"],rejections=dict(rejected),foundCount=len(result["candidates"]),
                 verifiedCount=len(seen),rejectedCount=sum(rejected.values()),lastSuccessAt=state["lastSuccessAt"] if complete_failure else completed)
    return {"run_id":state["runId"],"started_at":state["startedAt"],"completed_at":completed,
        "prompt_version":settings["prompt_version"],"status":status,"source_checks":checked,"search_queries":trace["queries"],
        "publisher_checks":trace.get("publisher_checks",[]),
        "freshness_windows_used":sorted({r["intelligence"]["freshness_window_days"] for r in primary+reserve+hypotheses+updates}),
        "references":primary,"existing_reference_updates":updates,"reserve_candidates":reserve,"hypotheses":hypotheses,
        "rejections":dict(rejected),"favorite_reference_id":primary[0]["intelligence"]["reference_id"] if popular_count else None,
        "shortfall_reason":reason}


def materialize(folder, payload):
    state=payload["state"]
    run_id=state["runId"]
    if not SAFE_ID.fullmatch(run_id):
        raise Failure("invalid_job")
    data=payload["edition"]
    if data is not None and state["status"]!="unavailable":
        new=data["references"]
        updates={key(r):r for r in data["existing_reference_updates"]}
        keys={key(r) for r in new}
        feed=read(folder/"reel-prototypes.json",[])
        atomic_json(folder/"reel-prototypes.json",new+[updates.get(key(r),r) for r in feed if key(r) not in keys])
        day_path=folder/(".intelligence-count-"+state["moscowDay"]+".json")
        counts=read(day_path,{})
        if new:
            counts[run_id]=len(new)
            atomic_json(day_path,counts)
        atomic_json(folder/"intelligence-candidates.json",{"runId":run_id,"reserve":data["reserve_candidates"],"hypotheses":data["hypotheses"]})
    editions=folder/"intelligence-editions"
    editions.mkdir(mode=0o2750,exist_ok=True)
    atomic_json(editions/(run_id+".json"),{"summary":state,**(data or {})})
    runs=read(folder/"intelligence-runs.json",[])
    # Detailed receipts remain in the individual edition. Keep the hot history within the web reader's size limit.
    summary={k:v for k,v in state.items() if k!="attemptHistory"}
    atomic_json(folder/"intelligence-runs.json",[summary,*[r for r in runs if r["runId"]!=run_id][:99]])
    atomic_json(folder/"status.json",state)
    (folder/".intelligence-active.json").unlink(missing_ok=True)
    (folder/".intelligence-commit.json").unlink(missing_ok=True)
    sync_dir(folder)


def run_scout(folder, scratch, guard, *, now=None, find=search, logged_in=None):
    ts=time.time() if now is None else now
    if folder.is_symlink() or not folder.is_dir():
        return
    root=folder.parent
    checkpoint=folder/".intelligence-commit.json"
    if checkpoint.exists():
        materialize(folder,read_json(checkpoint,MAX_BYTES))
    current=load_settings(root,REPO)
    due,following=schedule(ts,current)
    status_file=folder/"status.json"
    state=read(status_file,{})
    req=read(root/"cards"/REQUEST,{})
    def completed(key):
        return bool(key and SAFE_ID.fullmatch(key) and (folder/"intelligence-editions"/(key+".json")).exists())
    active_path=folder/".intelligence-active.json"
    active=read(active_path,{})
    request_id=req.get("requestId")
    if active and not completed(active["requestId"]):
        request_id=active["requestId"]
        settings,slot,tags,manual=(active[k] for k in ("settings","slot","tags","manual"))
    elif isinstance(request_id,str) and SAFE_ID.fullmatch(request_id) and not completed(request_id):
        settings=req["settings"]
        slot=req["requestedAt"]
        tags=req["tags"]
        manual=True
    elif due and not completed("scheduled-"+due.date().isoformat()):
        request_id="scheduled-"+due.date().isoformat()
        settings=current
        slot=iso(due.timestamp())
        tags=[]
        manual=False
    else:
        if state.get("nextRunAt")!=following or not state.get("sourceVersion")==4:
            atomic_json(status_file,{**({"status":"waiting","lastSuccessAt":state.get("lastSuccessAt")} if state.get("sourceVersion")!=4 else state),
                                       "sourceVersion":4,"nextRunAt":following})
        return
    same=state.get("requestId")==request_id
    attempts=state.get("attemptHistory",[]) if same else []
    if same and (instant(state.get("retryAt")) or 0)>ts:
        return
    try:
        validate(settings,load_defaults(REPO))
    except ConfigError:
        raise Failure("invalid_job")
    if not active:
        if not manual:
            from intelligence_config import remember_worker_settings
            remember_worker_settings(root,current)
        atomic_json(active_path,{"requestId":request_id,"settings":settings,"slot":slot,"tags":tags,"manual":manual})
    attempt=(state.get("attempt",0) if same else 0)+1
    state={"sourceVersion":4,"requestId":request_id,"runId":request_id,"manual":manual,"slotAt":slot,"nextRunAt":following,
           "lastAttemptAt":iso(ts),"startedAt":state["startedAt"] if same else iso(ts),"lastSuccessAt":state.get("lastSuccessAt"),
           "status":"running","attempt":attempt,"targetCount":settings["target_count"],"deliveredCount":0,"updatedCount":0,
           "profile_ids":settings["profile_ids"],"tags":tags,"settings_revision":settings["revision"],"prompt_version":settings["prompt_version"]}
    state["attemptHistory"]=attempts
    state["overrides"]=req.get("overrides",{}) if manual else {}
    atomic_json(status_file,state)
    data=None
    try:
        previous=read(folder/"reel-prototypes.json",[])
        excluded=read(root/"cards"/".prototype-exclusions.json",[])
        if not isinstance(previous,list) or not isinstance(excluded,list):
            raise Failure("invalid_result")
        if logged_in is False:
            raise Failure("auth_required")
        with tempfile.TemporaryDirectory(dir=scratch,prefix="attempt-intelligence-") as tmp:
            result,trace=find(Path(tmp),guard,ts,settings,tags,[":".join(k) for r in previous if (k:=key(r))]+excluded)
        if not trace.get("queries"):
            raise Failure("live_search_unavailable")
        finish=ts if now is not None else time.time()
        state["completedAt"]=iso(finish)
        day=datetime.fromtimestamp(finish,MOSCOW).date().isoformat()
        counts=read(folder/(".intelligence-count-"+day+".json"),{})
        delivered=sum(counts.values())
        state.update(moscowDay=day,previouslyDeliveredToday=delivered,
                     availableToday=min(settings["target_count"],max(0,current["target_count"]-delivered)))
        data=edition(result,trace,settings,tags,finish,state,previous,set(excluded))
    except (Failure,OSError,ValueError,TypeError,KeyError) as exc:
        code=exc.code if isinstance(exc,Failure) else "invalid_result"
        receipt=getattr(exc,"receipt",{})
        attempts.append({"attempt":attempt,"attemptedAt":iso(ts),"error":code,
                         "queries":receipt.get("queries",[]),"sources":receipt.get("urls",[])[:60]})
        if (code in ("model_unavailable","quota","invalid_result","timeout","interrupted") and attempt<=settings["max_retries"]):
            state.update(status="retrying",reason=MESSAGES.get(code,MESSAGES["worker_error"]),retryAt=iso(ts+min(3600,(900 if code=="quota" else 90)*attempt)))
            atomic_json(status_file,state)
            return
        state.update(status=code if code in ("auth_required","quota","live_search_unavailable") else "unavailable",
                     reason=MESSAGES.get(code,MESSAGES["worker_error"]),completedAt=iso(ts if now is not None else time.time()))
    payload={"state":state,"edition":data}
    atomic_json(checkpoint,payload)
    materialize(folder,payload)
