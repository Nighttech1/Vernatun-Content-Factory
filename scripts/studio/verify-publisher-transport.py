"""Check only fixed, public publisher feeds under the installed worker identity."""
from http.client import HTTPException
from pathlib import Path
import re
import sys
from urllib.error import HTTPError, URLError
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener
import xml.etree.ElementTree as ET

sys.path.insert(0, "/opt/vernatun-media/worker/current/shared/studio-worker")
from runtime import subscription_env

# Use the same loopback validation as the installed worker. Never emit its environment.
proxy = subscription_env(Path("/var/lib/vernatun-worker-private/codex")).get("HTTPS_PROXY")
channels = ("UC3qPoe2cTtBqWfe3G5i_zfA", "UC_yoNMPdmbZFK-ctvNJ_2Kg")
atom = "{http://www.w3.org/2005/Atom}"
yt = "{http://www.youtube.com/xml/schemas/2015}"


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def check(channel, route, proxies):
    url = "https://www.youtube.com/feeds/videos.xml?channel_id=" + channel
    opener = build_opener(NoRedirect(), ProxyHandler(proxies))
    report = {"route": route, "channel": channel, "entries": 0, "shorts": 0}
    try:
        with opener.open(Request(url, headers={"User-Agent": "Vernatun-Reference-Reader/1.0"}), timeout=8) as response:
            data = response.read(512001)
            report["http"] = response.status
        if len(data) <= 512000 and b"<!DOCTYPE" not in data.upper():
            feed = ET.fromstring(data)
            if feed.findtext(atom + "author/" + atom + "uri") == "https://www.youtube.com/channel/" + channel:
                for entry in feed.findall(atom + "entry"):
                    report["entries"] += 1
                    video = entry.findtext(yt + "videoId") or ""
                    if not re.fullmatch(r"[\w-]{11}", video) or entry.findtext(yt + "channelId") != channel:
                        continue
                    link = entry.find(atom + "link[@rel='alternate']")
                    if link is None or link.get("href") != "https://www.youtube.com/shorts/" + video:
                        continue
                    if entry.findtext(atom + "title") and entry.findtext("{http://search.yahoo.com/mrss/}group/{http://search.yahoo.com/mrss/}description"):
                        report["shorts"] += 1
                        if "video" not in report or video == "BOHPnCKf2kU":
                            report["video"] = video
    except HTTPError as error:
        report["http"] = error.code
    except (OSError, URLError, HTTPException, ET.ParseError) as error:
        report["error"] = type(error).__name__
    print("STUDIO_PUBLIC_FEED", report, flush=True)
    return report["shorts"]


found = 0
for route, proxies in [("direct", {}), ("configured", {"https": proxy})] if proxy else [("direct", {})]:
    for channel in channels:
        found += check(channel, route, proxies)
if not found:
    raise SystemExit("STUDIO_PUBLIC_FEED_UNAVAILABLE")
