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
cli.add_argument("--delivery", action="store_true", help="Check the current manual or scheduled intelligence edition against visible cards and its metric evidence.")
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
    settings = api("intelligence/settings")
    assert len(settings["profiles"]) == 15 and settings["timezone"] == "Europe/Moscow", "Intelligence settings unavailable"
    print(f"STUDIO_OWNER_PROTOTYPES_OK items={len(library['items'])} retention={library['retentionDays']}")
    if args.delivery or args.analysis:
        index = api("intelligence/runs")
        state = index.get("status") or {}
        run_id = (index.get("pending") or {}).get("requestId") or state.get("runId")
        if not run_id and index["runs"]:
            run_id = index["runs"][0]["runId"]
        if not run_id:
            raise SystemExit("STUDIO_SCOUT_NO_RUN next=" + str(state.get("nextRunAt")))
        # Keep polling this request even if a new edition starts during verification.
        deadline = time.monotonic() + 18 * 60
        while True:
            state = next((r for r in index["runs"] if r["runId"] == run_id), None)
            if state:
                break
            if time.monotonic() >= deadline:
                raise SystemExit("STUDIO_SCOUT_VERIFICATION_TIMEOUT")
            time.sleep(10)
            index = api("intelligence/runs")
        keys = ("runId", "status", "slotAt", "targetCount", "deliveredCount", "updatedCount", "reserveCount", "hypothesisCount")
        print("STUDIO_SCOUT_DELIVERY", json.dumps({key: state.get(key) for key in keys}, sort_keys=True))
        if state["status"] not in {"ready", "partial", "empty"}:
            raise SystemExit("STUDIO_SCOUT_SEARCH_INCOMPLETE status=" + str(state["status"]))
        edition = api("intelligence/runs/" + run_id)
        references, target = edition["references"], state["targetCount"]
        assert edition["search_queries"] and edition["source_checks"], "Missing live search receipt"
        assert 0 <= len(references) == state["deliveredCount"] <= target and target > 0
        assert (len(references) == target) == (state["status"] == "ready")
        assert (len(references) == 0) == (state["status"] == "empty")
        assert len({r["url"] for r in references}) == len(references)
        library_rows = {row["url"]:row for row in api("prototypes")["items"]}
        items = []
        for ref in references:
            row = library_rows.get(ref["url"])
            assert row, "Delivered reference no longer visible: " + ref["url"]
            intelligence = row.get("intelligence") or {}
            original = ref["intelligence"]
            assert intelligence.get("reference_id") == original["reference_id"]
            assert original["platform"] in {"instagram", "youtube", "tiktok"} and original["original_url"] == ref["url"]
            assert original["virality_status"] in {"confirmed_viral", "confirmed_popular"}
            metrics = {k:original[k] for k in ("views", "likes", "comments", "shares") if original.get(k) is not None}
            assert type(metrics.get("views")) is int and all(type(v) is int and v >= 0 for v in metrics.values())
            assert original["metrics_source_url"] and original["metrics_measured_at"] and original["evidence"]
            assert isinstance(api("references-chat/" + row["id"]).get("turns"), list)
            print("STUDIO_SCOUT_REEL", row["url"], json.dumps(metrics, sort_keys=True), "chat=accessible")
            items.append(row)
        print(f"STUDIO_SCOUT_DELIVERY_VISIBLE count={len(items)} target={target} result={state['status']}", flush=True)
        if args.analysis:
            if items:
                verify_analysis(items[0], csrf)
            else:
                print("STUDIO_REEL_ANALYSIS_SKIPPED no_new_references")
finally:
    if csrf: api("session","DELETE",{},csrf)
