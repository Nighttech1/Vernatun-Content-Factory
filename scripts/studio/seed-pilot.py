"""Seed the owner brief or verify a scoped Reels operation through the owner API."""
import argparse
import http.cookiejar
import json
import re
import time
from uuid import NAMESPACE_URL, uuid5
from pathlib import Path
import urllib.error
import urllib.request

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args): return None

origin = "https://content.vernatunspeakclub.com"
base = origin + "/api/studio-production/"
client = urllib.request.build_opener(NoRedirect(), urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
def api(endpoint, method="GET", data=None, csrf=None):
    headers = {"Origin":origin, "Content-Type":"application/json"}
    if csrf: headers["X-Growth-CSRF"]=csrf
    request=urllib.request.Request(base+endpoint, json.dumps(data).encode() if data is not None else None, headers, method=method)
    with client.open(request,timeout=20) as response:
        return json.load(response)

def verify_analysis(row, csrf):
    path = "references-chat/" + row["id"]
    turns = api(path)["turns"]
    # A real owner conversation takes precedence. A retry reuses the originally queued job.
    if not turns:
        message = "Разбери хук, идею, титры и монтаж рилса. Предложи похожий сценарий для Вернатуна."
        request_id = str(uuid5(NAMESPACE_URL, origin + "/pilot-analysis/" + row["id"]))
        turns = api(path, "POST", {"requestId":request_id, "message":message, "analyze":True}, csrf)["turns"]
    turn = turns[0]
    deadline = time.monotonic() + 12 * 60
    while turn["status"] in {"queued", "running", "retrying"} and time.monotonic() < deadline:
        time.sleep(5)
        turn = next(t for t in api(path)["turns"] if t["id"] == turn["id"])
    evidence = turn.get("evidence")
    evidence = evidence if evidence in {"frames", "speech", "unavailable", "history"} else "unknown"
    expected_model = turn.get("model") == "gpt-6.2-astra" and turn.get("reasoning") == "high"
    length = len(turn.get("reply") or "")
    status = turn["status"] if re.fullmatch(r"[a-z_]{1,32}", turn["status"]) else "unknown"
    print(f"STUDIO_REEL_ANALYSIS status={status} astra_high={expected_model} evidence={evidence} reply_length={length}", flush=True)
    if evidence == "unavailable":
        print("STUDIO_REEL_VIDEO_UNAVAILABLE description_only=true")
    if status != "succeeded":
        error = turn.get("errorCode") or "none"
        error = error if re.fullmatch(r"[a-z_]{1,40}", error) else "unknown"
        raise SystemExit("STUDIO_REEL_ANALYSIS_INCOMPLETE code=" + error)
    assert expected_model and length > 0, "Missing production model answer"


cli = argparse.ArgumentParser(description=__doc__)
cli.add_argument("--library-only", action="store_true", help="Initialize the owner's prototype exclusions before the worker starts.")
cli.add_argument("--delivery", action="store_true", help="Read the scheduled items from the owner API, including recorded public counters.")
cli.add_argument("--analysis", action="store_true", help="Exercise the first selected Reel's production conversation.")
args = cli.parse_args()

csrf = None
try:
    first_session = api("session")
    assert first_session["authenticated"] is False
    public_development = first_session.get("publicDevelopment") is True
    if public_development:
        api("session", "POST", {"publicDevelopment": True})
    else:
        config = dict(line.split("=",1) for line in Path("/etc/content-factory/app.env").read_text().splitlines() if "=" in line)
        token = config["STUDIO_ADMIN_SECRET"].strip("'\042")
        api("session", "POST", {"secret": token})
    csrf = api("session")["csrfToken"]
    if not (args.library_only or args.delivery or args.analysis):
        pilot = "vernatun-flirt-pilot"
        try: api("cards/"+pilot)
        except urllib.error.HTTPError as exc:
            if exc.code != 404: raise
            api("cards","POST",{"id":pilot,"format":"custom-reels","title":"Как понять, что нравишься армянину",
                "brief":"Белый хук AA Logotyper. Приближение на парня перед внутренним голосом. Сохранить финальный перевод камеры на девушку одним дублем. Использовать оригиналы IMG_4692, 4693, 4696–4701. IMG_4702.MOV исключён. Ожидаются отдельная запись внутреннего голоса и музыка с подтверждёнными правами."},csrf)
        assert api("cards/"+pilot).get("id") == pilot
        print("STUDIO_PRIVATE_PILOT_BRIEF_OK")
    library = api("prototypes")
    assert isinstance(library["items"], list) and library["retentionDays"] in (30, 60, 90)
    if public_development:
        if library["items"]:
            chat = api("references-chat/" + library["items"][0]["id"])
            assert isinstance(chat.get("turns"), list)
        print("STUDIO_PASSWORDLESS_VISITOR_OK items=" + str(len(library["items"])))
    status = library["scout"]["status"]
    assert status in {"waiting", "running", "ready", "empty", "auth_required", "quota", "unavailable", "partial"}
    print(f"STUDIO_OWNER_PROTOTYPES_OK items={len(library['items'])} retention={library['retentionDays']} scout={status}")
    if args.delivery or args.analysis:
        path = Path("/var/lib/vernatun-content/scout/status.json")
        deadline = time.monotonic() + 18 * 60
        state = json.loads(path.read_text())
        while state.get("status") == "running" and time.monotonic() < deadline:
            time.sleep(10)
            state = json.loads(path.read_text())
        library = api("prototypes")
        keys = ("status", "slotAt", "deliveredCount", "nextRunAt", "lastAttemptAt", "lastSuccessAt")
        print("STUDIO_SCOUT_DELIVERY", json.dumps({key: state.get(key) for key in keys}, sort_keys=True))
        raw = Path("/var/lib/vernatun-content/scout/reel-prototypes.json")
        rows = json.loads(raw.read_text()) if raw.is_file() else []
        urls = {r["url"] for r in rows if state.get("slotAt") and r.get("slotAt") == state["slotAt"]}
        items = [r for r in library["items"] if r.get("source") == "scout" and r.get("url") in urls and r.get("comparison")]
        assert len(items) <= 3
        for row in items:
            assert re.fullmatch(r"https://www\.instagram\.com/reel/[A-Za-z0-9_-]{1,64}/", row["url"])
            metrics = {key: row[key] for key in ("views", "likes", "comments", "shares", "saves")
                       if type(row.get(key)) is int and row[key] >= 0}
            comparison = row["comparison"]
            assert 5 <= comparison["sampleSize"] <= 12
            assert comparison["author"] == row["author"].lower()
            assert 0 < 2 * comparison["medianViews"] <= metrics["views"]
            assert 0 < 2 * comparison["medianLikes"] <= metrics["likes"]
            chat = api("references-chat/" + row["id"])
            assert isinstance(chat.get("turns"), list)
            print("STUDIO_SCOUT_REEL", row["url"], json.dumps(metrics, sort_keys=True), json.dumps(comparison, sort_keys=True), "chat=accessible")
        outcome = "complete" if len(items) == 3 else "partial" if items else "empty"
        print(f"STUDIO_SCOUT_DELIVERY_VISIBLE count={len(items)} target=3 result={outcome}", flush=True)
        if args.analysis:
            if items:
                verify_analysis(items[0], csrf)
            else:
                print("STUDIO_REEL_ANALYSIS_SKIPPED no_scheduled_reels")
finally:
    if csrf: api("session","DELETE",{},csrf)
