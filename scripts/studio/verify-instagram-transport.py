"""Check public metadata for a real and an absent reel without printing the page."""
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import sys
from urllib.error import HTTPError, URLError
from urllib.request import ProxyHandler, Request, build_opener, HTTPRedirectHandler
from urllib.parse import urlsplit
sys.path.insert(0, "/opt/vernatun-media/worker/current/shared/studio-worker")
from runtime import configured_loopback_proxy


class Page(HTMLParser):
    def __init__(self):
        super().__init__()
        self.meta = {}
    def handle_starttag(self, tag, attrs):
        if tag == "meta":
            attr = dict(attrs)
            self.meta[attr.get("property", "")] = attr.get("content", "")


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


proxy = configured_loopback_proxy()
opener = build_opener(NoRedirect(), ProxyHandler({"https": proxy} if proxy else {}))
for code in ("DViXxJUidaq", "ZZZfake404Z"):
    record = {"shortcode": code, "exact_url": False, "media_id": False, "bytes": 0}
    try:
        with opener.open(Request("https://www.instagram.com/reel/" + code + "/", headers={"User-Agent": "Mozilla/5.0"}), timeout=15) as response:
            data = response.read(4 * 1024 * 1024)
            record.update(http=response.status, bytes=len(data))
        p = Page()
        p.feed(data.decode("utf-8", errors="replace"))
        url = urlsplit(p.meta.get("og:url", ""))
        record["exact_url"] = url.hostname in ("www.instagram.com","instagram.com") and bool(re.fullmatch(r"/(?:[\w.]+/)?reel/" + code + "/?", url.path))
        record["media_id"] = bool(re.fullmatch(r"[0-9]+", p.meta.get("instapp:share_id","") or p.meta.get("al:ios:url","").partition("id=")[2]))
    except HTTPError as exc:
        record["http"] = exc.code
    except (OSError, URLError) as exc:
        record["error"] = type(exc).__name__
    print("STUDIO_INSTAGRAM_PAGE", json.dumps(record), flush=True)
