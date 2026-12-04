"""Read bounded public publisher Atom feeds. Each excerpt belongs to one canonical Shorts ID."""
from http.client import HTTPException
from urllib.error import URLError
from urllib.request import HTTPRedirectHandler, Request, build_opener
import xml.etree.ElementTree as ET

from intelligence_evidence import instant, video_url
from intelligence_web import clean_text

# Starter sources, alongside the live cross-platform search, not an allowlist of creators.
CHANNELS = ("UC_yoNMPdmbZFK-ctvNJ_2Kg", "UCNJjNA--uEw9Kw0BMr_XF_A", "UCtjDe2iZp5WB2NxPAN6wB1A")
ATOM = "{http://www.w3.org/2005/Atom}"
YT = "{http://www.youtube.com/xml/schemas/2015}"
MEDIA = "{http://search.yahoo.com/mrss/}"


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def publisher_shorts(settings, ts, excluded, guard):
    if "youtube" not in settings["platforms"] or "youtube" not in settings["sources"]:
        return []
    results = []
    opener = build_opener(NoRedirect())
    for channel in CHANNELS:
        guard()
        url = "https://www.youtube.com/feeds/videos.xml?channel_id=" + channel
        try:
            with opener.open(Request(url, headers={"User-Agent":"Vernatun-Reference-Reader/1.0"}), timeout=6) as response:
                raw = response.read(512001)
            if len(raw)>512000 or b"<!DOCTYPE" in raw.upper():
                continue
            feed = ET.fromstring(raw)
        except (OSError, URLError, HTTPException, ET.ParseError):
            continue
        if feed.findtext(ATOM+"author/"+ATOM+"uri") != "https://www.youtube.com/channel/"+channel:
            continue
        for entry in feed.findall(ATOM+"entry"):
            link = entry.find(ATOM+"link[@rel='alternate']")
            parsed = video_url(link.get("href")) if link is not None else None
            if not parsed or parsed[0]!="youtube" or parsed[1]!=entry.findtext(YT+"videoId") or entry.findtext(YT+"channelId")!=channel:
                continue
            published = entry.findtext(ATOM+"published")
            timestamp = instant(published)
            if not timestamp or not 0 <= ts-timestamp <= max(settings["freshness_windows_days"])*86400:
                continue
            if parsed[1] in excluded or ":".join(parsed[:2]) in excluded:
                continue
            author=entry.findtext(ATOM+"author/"+ATOM+"name")
            title=entry.findtext(ATOM+"title")
            if not author or not title:
                continue
            group=entry.find(MEDIA+"group")
            desc=group.findtext(MEDIA+"description","")[:850] if group is not None else ""
            stats=group.find(MEDIA+"community/"+MEDIA+"statistics") if group is not None else None
            views=stats.get("views","") if stats is not None else ""
            # Do not assign a historical measurement time: the feed supplies only the current count.
            lines=[parsed[2],title,desc,author,published]
            if views.isascii() and views.isdigit():
                lines.append(views+" views")
            results.append({"url":parsed[2],"source_url":url,"text":"\n".join(lines)})
    return results


def add_publisher_evidence(trace, entries):
    # Bind the evidence to exactly one entry of a multi-video public document.
    # General page snippets must never substitute for this per-video excerpt.
    records=trace.setdefault("publisher_entries",{})
    urls=set(trace["urls"])
    for row in entries:
        records.setdefault(row["url"],{})[row["source_url"]]=clean_text(row["text"])
        urls.update([row["url"],row["source_url"]])
    trace["urls"]=sorted(urls)
