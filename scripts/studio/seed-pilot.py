"""Initialize only the owner's requested private brief. This never queues a production job."""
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

csrf = None
try:
    api("session","POST",{"secret":token})
    csrf = api("session")["csrfToken"]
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
    assert status in {"waiting", "running", "ready", "empty", "auth_required", "quota", "unavailable"}
    print(f"STUDIO_OWNER_PROTOTYPES_OK items={len(library['items'])} retention={library['retentionDays']} scout={status}")
finally:
    if csrf: api("session","DELETE",{},csrf)
