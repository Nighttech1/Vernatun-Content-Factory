"""Initialize only the owner's requested private brief. This never queues a production job."""
import argparse
import http.cookiejar
import json
from pathlib import Path
import urllib.error
import urllib.request

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args): return None

origin = "https://content.vernatunspeakclub.com"
base = origin + "/api/studio-production/"
client = urllib.request.build_opener(NoRedirect(), urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
config = dict(line.split("=",1) for line in Path("/etc/content-factory/app.env").read_text().splitlines() if "=" in line)
token = config["STUDIO_ADMIN_SECRET"].strip("'\042")
def api(endpoint, method="GET", data=None, csrf=None):
    headers = {"Origin":origin, "Content-Type":"application/json"}
    if csrf: headers["X-Growth-CSRF"]=csrf
    request=urllib.request.Request(base+endpoint, json.dumps(data).encode() if data is not None else None, headers, method=method)
    with client.open(request,timeout=20) as response:
        return json.load(response)

cli = argparse.ArgumentParser(description=__doc__)
cli.add_argument("--library-only", action="store_true", help="Initialize the owner's prototype exclusions before the worker starts.")
cli.add_argument("--delivery", action="store_true", help="Read the scheduled items from the owner API, including recorded public counters.")
args = cli.parse_args()

csrf = None
try:
    api("session","POST",{"secret":token})
    csrf = api("session")["csrfToken"]
    if not (args.library_only or args.delivery):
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
    status = library["scout"]["status"]
    assert status in {"waiting", "running", "ready", "empty", "auth_required", "quota", "unavailable", "partial"}
    print(f"STUDIO_OWNER_PROTOTYPES_OK items={len(library['items'])} retention={library['retentionDays']} scout={status}")
    if args.delivery:
        import re
        import time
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
        items = [r for r in library["items"] if r.get("source") == "scout" and r.get("url") in urls]
        assert len(items) <= 3
        for row in items:
            assert re.fullmatch(r"https://www\.instagram\.com/reel/[A-Za-z0-9_-]{1,64}/", row["url"])
            metrics = {key: row[key] for key in ("views", "likes", "comments", "shares", "saves")
                       if type(row.get(key)) is int and row[key] >= 0}
            assert metrics, "Missing public counters in the owner API"
            chat = api("references-chat/" + row["id"])
            assert isinstance(chat.get("turns"), list)
            print("STUDIO_SCOUT_REEL", row["url"], json.dumps(metrics, sort_keys=True), "chat=accessible")
        print(f"STUDIO_SCOUT_DELIVERY_VISIBLE count={len(items)}")
finally:
    if csrf: api("session","DELETE",{},csrf)
