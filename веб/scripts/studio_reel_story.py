"""Versioned adaptations for references selected from Reels Intelligence."""
import datetime as dt
import json
import os
from pathlib import Path
import re
import sys
from uuid import NAMESPACE_URL, uuid4, uuid5

KINDS = {"generate": "intel_script", "approve": "intel_director"}


def schema(db):
    db.execute("""CREATE TABLE IF NOT EXISTS reel_story_sources(
        card TEXT PRIMARY KEY, ref TEXT NOT NULL, context TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 0)""")
    db.execute("""CREATE TABLE IF NOT EXISTS reel_story_versions(
        card TEXT NOT NULL, version INTEGER NOT NULL, script TEXT NOT NULL, created TEXT NOT NULL,
        prompt_version TEXT, approved TEXT, director TEXT, PRIMARY KEY(card,version))""")
    db.execute("""CREATE TABLE IF NOT EXISTS reel_story_durations(
        card TEXT NOT NULL, version INTEGER NOT NULL, seconds INTEGER NOT NULL, PRIMARY KEY(card,version))""")
    db.execute("""CREATE TABLE IF NOT EXISTS reel_story_publications(
        card TEXT NOT NULL, shortcode TEXT NOT NULL, version INTEGER NOT NULL, confirmed TEXT NOT NULL,
        PRIMARY KEY(card,shortcode))""")
    db.execute("""CREATE TABLE IF NOT EXISTS reel_story_jobs(
        job TEXT PRIMARY KEY, card TEXT NOT NULL, version INTEGER NOT NULL, kind TEXT NOT NULL,
        request TEXT NOT NULL, applied TEXT, UNIQUE(card,request))""")


def now():
    return dt.datetime.now(dt.timezone.utc).isoformat()


def source(db, card):
    return db.execute("SELECT * FROM reel_story_sources WHERE card=?", (card,)).fetchone()


def version(db, card, number):
    return db.execute("SELECT * FROM reel_story_versions WHERE card=? AND version=?", (card,number)).fetchone()


def save_script(db, card, script, prompt_version=None):
    src = source(db,card)
    prior = version(db,card,src["version"])
    if prior and prior["script"] == script:
        return
    n = src["version"] + 1
    db.execute("INSERT INTO reel_story_versions(card,version,script,created,prompt_version) VALUES(?,?,?,?,?)",
               (card,n,script,now(),prompt_version))
    db.execute("UPDATE reel_story_sources SET version=? WHERE card=?", (n,card))
    # Preserve already queued/completed versions for audit. Only this revision is actionable.
    db.execute("""INSERT INTO reel_shoot_plans(card,revision,script,shots) VALUES(?,1,?,'[]')
                  ON CONFLICT(card) DO UPDATE SET script=excluded.script,shots='[]',revision=revision+1""",(card,script))


def attach(db, card, ref, intel):
    if not isinstance(intel,dict) or source(db,card):
        return
    context = {key: intel[key] for key in (
        "platform","original_url","author","original_joke_mechanism","video_analysis_method",
        "search_profile_ids","tags","adaptation_actor_count","camera_operator_required","total_crew_count",
        "shooting_minutes","duration_seconds","cuts_count","meme_insert_count","props","location_type",
        "difficulty","rights_notes","adaptation_title","adaptation_description","shooting_steps","hook","share_reason",
        "humor_mechanism","original_title","original_actor_count","difficulty_reason","language","country",
        "meme_alternative","meme_description","meme_position","meme_duration_seconds","audio_source_url","audio_required",
        "verification_status","virality_status","evidence","source_urls","prompt_version","run_id") if key in intel}
    db.execute("INSERT INTO reel_story_sources(card,ref,context) VALUES(?,?,?)",
               (card,ref,json.dumps(context,ensure_ascii=False)))
    old = db.execute("SELECT script,shots FROM reel_shoot_plans WHERE card=?", (card,)).fetchone()
    if old and (old["script"] or json.loads(old["shots"])):
        # Keep pre-existing owner work intact when a legacy reference is verified again.
        db.execute("DELETE FROM reel_story_sources WHERE card=?", (card,))
        return
    draft = intel.get("draft_script")
    if intel.get("is_daily_favorite") is True and isinstance(draft,str) and 0 < len(draft.strip()) <= 12000:
        save_script(db,card,draft.strip(),context.get("prompt_version"))


def approved_version(db, card):
    src = source(db,card)
    if src:
        v = version(db,card,src["version"])
        return v["version"] if v and v["approved"] else 0
    return None


def reconcile(db,card,status):
    for j in db.execute("""SELECT j.*,s.version script_version FROM reel_story_jobs s JOIN jobs j ON j.id=s.job
                           WHERE s.card=? AND s.applied IS NULL ORDER BY j.rowid""",(card,)).fetchall():
        view = status(j)
        if view["status"] not in ("failed","cancelled","waiting_material","succeeded"):
            continue
        outcome = view["status"]
        src = source(db,card)
        v = version(db,card,j["script_version"])
        data = (view.get("result") or {}).get("data",{})
        if outcome == "succeeded" and not isinstance(data,dict):
            outcome = "invalid_result"
        if outcome == "succeeded":
            ctx = json.loads(j["payload"])["context"]
            if src["version"] != j["script_version"]:
                outcome = "superseded"
            elif j["type"] == "intel_script" and isinstance(data.get("script"),str) and 0 < len(data["script"].strip()) <= 12000:
                save_script(db,card,data["script"].strip(),ctx["promptVersion"])
                duration=data.get("durationSeconds")
                if type(duration) is int and 0<duration<=20:
                    db.execute("INSERT OR REPLACE INTO reel_story_durations VALUES(?,?,?)",
                               (card,source(db,card)["version"],duration))
            elif j["type"] == "intel_director" and v and v["approved"] and valid_director(data):
                doc = {k:data[k] for k in ("shootingSheet","veoPrompt","shots")}
                doc["promptVersion"] = ctx["promptVersion"]
                db.execute("UPDATE reel_story_versions SET director=? WHERE card=? AND version=?",
                           (json.dumps(doc,ensure_ascii=False),card,src["version"]))
                shots = [{**s,"id":str(uuid5(NAMESPACE_URL,f"vernatun-director:{j['id']}:{i}")),"done":False}
                         for i,s in enumerate(doc["shots"])]
                db.execute("UPDATE reel_shoot_plans SET shots=?,revision=revision+1 WHERE card=?",
                           (json.dumps(shots,ensure_ascii=False),card))
            else:
                outcome = "invalid_result"
        db.execute("UPDATE reel_story_jobs SET applied=? WHERE job=?",(outcome,j["id"]))


def valid_director(data):
    shots = data.get("shots")
    return (all(isinstance(data.get(k),str) and 0 < len(data[k].strip()) <= n for k,n in (("shootingSheet",12000),("veoPrompt",8000)))
            and isinstance(shots,list) and 1 <= len(shots) <= 32
            and all(isinstance(s,dict) and set(s) == {"scene","timing","text"}
                    and all(isinstance(s[k],str) and 0 < len(s[k].strip()) <= n for k,n in (("scene",300),("timing",100),("text",1000))) for s in shots))


def command(db, c, p, root, repo, status, require, design):
    card = c["id"]
    src = source(db,card)
    if not src:
        require(p["op"]=="readStory","not_found",404)
        return {"managed":False}
    reconcile(db,card,status)
    src = source(db,card)
    n = src["version"]
    v = version(db,card,n)
    action = p.get("action")
    latest = db.execute("""SELECT j.*,s.applied FROM reel_story_jobs s JOIN jobs j ON j.id=s.job
                           WHERE s.card=? AND s.version=? ORDER BY s.rowid DESC LIMIT 1""",(card,n)).fetchone()
    if action:
        if action == "edit":
            if not v or v["script"] != p["script"]:
                require(n == p["version"],"plan_conflict",409)
                save_script(db,card,p["script"])
        else:
            require(action in KINDS,"invalid_parameters",422)
            if action == "approve":
                require(v and v["script"].strip() and n == p["version"],"plan_conflict",409)
            kind = KINDS[action]
            # Enqueue exactly one live job for the same revision even for concurrent browser requests.
            needs_job = (action=="generate" and (not v or not v["script"].strip())) or (action=="approve" and not v["director"])
            replay = db.execute("SELECT * FROM reel_story_jobs WHERE card=? AND request=?",(card,p["requestId"])).fetchone()
            if replay:
                require(replay["kind"]==kind and (action=="generate" or replay["version"]==n),"id_conflict",409)
            if needs_job and not replay and not (latest and latest["type"]==kind and latest["applied"] is None):
                require(db.execute("SELECT COUNT(*) FROM reel_story_jobs WHERE card=?",(card,)).fetchone()[0] < 500,
                        "limit_reached",409)
                config_dir = str(repo/"shared"/"studio-production")
                if config_dir not in sys.path:
                    sys.path.insert(0,config_dir)
                from intelligence_config import load_settings
                config = load_settings(root,repo)
                jid = str(uuid4())
                ctx = {"reference":json.loads(src["context"]),"version":n,"design":design,
                       "prompt":config["prompts"]["writer" if action=="generate" else "director"],
                       "promptVersion":config["prompt_version"],"script":v["script"] if v else ""}
                chosen = set(ctx["reference"].get("search_profile_ids") or [])
                ctx["profiles"] = [p for p in config["profiles"] if p["id"] in chosen]
                ctx["limits"] = {k:config[k] for k in ("max_duration_seconds","max_total_crew","max_actors",
                                "max_shooting_minutes","max_cuts","max_difficulty","meme_insert_required") if k in config}
                if action=="approve":
                    duration=db.execute("SELECT seconds FROM reel_story_durations WHERE card=? AND version=?",(card,n)).fetchone()
                    if duration:
                        ctx["approvedDurationSeconds"]=duration["seconds"]
                    ctx["approvedAt"] = v["approved"] or now()
                    db.execute("UPDATE reel_story_versions SET approved=? WHERE card=? AND version=?",(ctx["approvedAt"],card,n))
                at = now()
                packet = {"jobId":jid,"cardId":card,"type":kind,"createdAt":at,"context":ctx,"assetIds":[]}
                db.execute("INSERT INTO jobs(id,card,type,notes,created,payload) VALUES(?,?,?,'',?,?)",
                           (jid,card,kind,at,json.dumps(packet,ensure_ascii=False)))
                db.execute("INSERT INTO reel_story_jobs(job,card,version,kind,request) VALUES(?,?,?,?,?)",
                           (jid,card,n,kind,p["requestId"]))
        return command(db,c,{"op":"readStory"},root,repo,status,require,design)
    job = None
    if latest:
        progress = status(latest)
        job = {"id":latest["id"],"status":latest["applied"] or progress["status"],"error":progress.get("message")}
    doc = json.loads(v["director"]) if v and v["approved"] and v["director"] else None
    return {"managed":True,"stage":_stage(db,card,n,v,doc,status),"referenceId":src["ref"],"version":n,"script":v["script"] if v else "",
            "approvedAt":v["approved"] if v else None,"director":doc,"job":job}


def production_stage(db,card,status):
    src = source(db,card)
    if not src:
        return None
    reconcile(db,card,status)
    src = source(db,card)
    v = version(db,card,src["version"])
    return _stage(db,card,src["version"],v,v and v["approved"] and v["director"],status)


def published(card):
    # The content plan records the owner's actual publication URL and date separately from its release date.
    folder = Path(os.environ.get("GROWTH_WORKSPACE_DATA_DIR") or Path.cwd()/"data/local/growth-workspace")
    file = folder/"state.json"
    try:
        if file.is_symlink() or file.stat().st_size > 24*1024*1024:
            return False
        cards = json.loads(file.read_bytes()).get("cards",[])
        publication = next((c.get("publication") for c in cards if isinstance(c,dict) and c.get("id")==card),None)
        if not isinstance(publication,dict):
            return False
        url = publication.get("url")
        return (isinstance(url,str) and bool(re.fullmatch(
            r"https://(?:www\.)?(?:instagram\.com/(?:p|reels?)/[A-Za-z0-9_-]+|youtube\.com/shorts/[A-Za-z0-9_-]{11}|"
            r"tiktok\.com/@[\w.-]+/video/[0-9]+)(?:/)?(?:\?[^#\s]*)?",url))
            and dt.date.fromisoformat(publication["publishedAt"]) <= dt.datetime.now(dt.timezone(dt.timedelta(hours=3))).date())
    except (OSError,ValueError,KeyError,TypeError,AttributeError):
        return False


def _stage(db,card,n,v,doc,status):
    if published(card):
        return "Опубликован"
    stage = "Выбран" if not v else ("Согласован" if v["approved"] else "Сценарий на согласовании")
    if doc:
        stage = "Готов к съёмке"
        plan = db.execute("SELECT shots FROM reel_shoot_plans WHERE card=?", (card,)).fetchone()
        shots = json.loads(plan["shots"]) if plan else []
        if shots and all(s.get("done") for s in shots):
            stage = "Снят"
        builds = db.execute("""SELECT * FROM jobs WHERE card=? AND json_extract(payload,'$.context.storyRevision')=?
                               AND type IN ('reel_rough_cut','reel_motion','reel_render','reel_revision','reel_delivery')
                               ORDER BY rowid DESC""",(card,n)).fetchall()
        for build in builds:
            state = status(build)["status"]
            if state in ("queued","running","succeeded"):
                stage = "Готов" if build["type"]=="reel_delivery" and state=="succeeded" else "Монтаж"
                break
    return stage

def published_stories(db, p, require):
    if p["op"] == "linkPublishedStory":
        with db:
            db.execute("BEGIN IMMEDIATE")
            selected = version(db, p["card"], p["version"])
            require(selected and selected["approved"], "plan_conflict", 409)
            require(dt.datetime.fromisoformat(selected["approved"]) <= dt.datetime.fromisoformat(p["cutoff"].replace("Z","+00:00")), "plan_conflict", 409)
            db.execute("""INSERT INTO reel_story_publications VALUES (?,?,?,?)
                       ON CONFLICT(card,shortcode) DO NOTHING""", (p["card"],p["shortcode"],p["version"],now()))
            linked = db.execute("SELECT version FROM reel_story_publications WHERE card=? AND shortcode=?",
                                (p["card"],p["shortcode"])).fetchone()
            require(linked["version"] == selected["version"], "plan_conflict", 409)
        return {"ok": True}
    with db:
        db.execute("BEGIN")
        versions = {}
        for row in db.execute("SELECT card,version,approved FROM reel_story_versions WHERE approved IS NOT NULL ORDER BY version DESC"):
            versions.setdefault(row["card"], []).append({"number":row["version"], "approved":row["approved"]})
        links = {}
        for row in db.execute("SELECT card,shortcode,version FROM reel_story_publications"):
            links.setdefault(row["card"], {})[row["shortcode"]] = row["version"]
        records = []
        for row in db.execute("SELECT card,ref,context FROM reel_story_sources"):
            ctx = json.loads(row["context"])
            records.append({"card":row["card"], "reference":row["ref"], "original":ctx.get("original_url"),
                            "tags":ctx.get("tags", []), "profiles":ctx.get("search_profile_ids", []),
                            "versions":versions.get(row["card"], []), "links":links.get(row["card"], {})})
    return {"records":records}
