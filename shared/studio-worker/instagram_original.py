"""Verify a public Reel via Instagram's own unauthenticated HTML metadata."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from decimal import Decimal
from html.parser import HTMLParser
from http.client import HTTPException
import re
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

from intelligence_evidence import armenian_context, video_url
from intelligence_web import public_url
from runtime import configured_loopback_proxy

ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
COUNT = re.compile(r"\b([0-9]+(?:,[0-9]{3})*(?:\.[0-9]+)?)([KMB]?)\s+(likes?|comments?|views?|plays?|shares?)\b", re.I)


class Metadata(HTMLParser):
    def __init__(self):
        super().__init__()
        self.values = {}

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "meta" and attrs.get("content"):
            self.values.setdefault(attrs.get("property") or attrs.get("name"), attrs["content"])


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def original_metadata(code, document):
    parser = Metadata()
    parser.feed(document)
    meta = parser.values
    canonical = meta.get("og:url")
    parsed = video_url(canonical)
    if not parsed or parsed[:2] != ("instagram", code):
        return None
    media_id = 0
    for char in code:
        media_id = media_id * 64 + ALPHABET.index(char)
    if meta.get("al:ios:url") != "instagram://media?id=" + str(media_id):
        return None
    description = " ".join(meta.get("og:description", "").split())
    byline = re.match(r"(.{0,160}?)\s*[-–—]\s*([a-zA-Z0-9_.]{1,30}) on ([A-Za-z]+ \d{1,2}, \d{4})[\u200e\u200f]*:\s*", description)
    author = None
    date = None
    counts = []
    if byline:
        author = byline[2]
        try:
            date = datetime.strptime(byline[3], "%B %d, %Y").date().isoformat()
        except ValueError:
            pass
        for match in COUNT.finditer(byline[1]):
            metric = {"like":"likes","comment":"comments","play":"views","view":"views","share":"shares"}[match[3].lower().rstrip("s")]
            value = int(Decimal(match[1].replace(",","")) * {"":1,"K":1000,"M":1000000,"B":1000000000}[match[2].upper()])
            counts.append({"metric":metric,"value":value,"evidence_excerpt":match[0],"source_url":parsed[2]})
        caption = description[byline.end():].strip('" .“”')
    else:
        caption = meta.get("og:title", "").partition(":")[2].strip(' "“”')
    caption = " ".join(caption.split())[:700]
    if not caption:
        return None
    cover = public_url(meta.get("og:image"))
    if cover and not urlsplit(cover).hostname.endswith((".cdninstagram.com",".fbcdn.net")):
        cover = None
    return {"url":parsed[2],"caption":caption,"author":author,"published":date,
            "date_excerpt":byline[3] if byline else None,"counts":counts,"description":description,"cover":cover}


def read_original(code):
    # Only this fixed official host uses Studio's preconfigured egress. Do not follow redirects.
    if not re.fullmatch(r"[A-Za-z0-9_-]{3,64}",code):
        return None
    proxy = configured_loopback_proxy()
    handlers = [NoRedirect()]
    if proxy:
        handlers.append(ProxyHandler({"https":proxy}))
    request = Request("https://www.instagram.com/reel/"+code+"/",headers={
        "Accept":"text/html","Accept-Language":"en-US,en;q=0.8","User-Agent":"Vernatun-Reference-Verifier/1.0"})
    try:
        with build_opener(*handlers).open(request,timeout=6) as response:
            if response.status!=200 or response.headers.get_content_type()!="text/html":
                return None
            document = response.read(180000).decode("utf8",errors="replace")
        return original_metadata(code,document)
    except (OSError,HTTPException,ValueError):
        return None


def check_originals(candidates, trace, guard, existing=()):
    by_code = {}
    for candidate in candidates:
        parsed = video_url(candidate.get("original_url")) if isinstance(candidate,dict) else None
        if parsed and parsed[0]=="instagram":
            by_code.setdefault(parsed[1],candidate)
    requested = dict.fromkeys(by_code)
    for url in [*trace["urls"],*trace.get("publisher_reels",[])]:
        parsed=video_url(url)
        if parsed and parsed[0]=="instagram":
            requested.setdefault(parsed[1],None)
    # Keep refreshes independent of the new-original quota and bound public requests per edition.
    codes=list(dict.fromkeys([*list(requested)[:30],*list(existing)[:10]]))
    checked={}
    with ThreadPoolExecutor(max_workers=4) as pool:
        for start in range(0,len(codes),4):
            guard()
            for code, meta in zip(codes[start:start+4],pool.map(read_original,codes[start:start+4])):
                if not meta:
                    continue
                url=meta["url"]
                checked[code]=meta
                row=by_code.get(code)
                if row is None:
                    row={"original_url":url,"evidence":[],"metric_snapshots":[]}
                    candidates.append(row)
                evidence=row.setdefault("evidence",[])
                caption=meta["caption"]
                if armenian_context(caption):
                    evidence.insert(0,{"fact":"armenian_context","source_url":url,"excerpt":caption})
                for field,value in (("author",meta["author"]),("published_at",meta["date_excerpt"])):
                    if value:
                        evidence.insert(0,{"fact":field,"source_url":url,"excerpt":value})
                row.update(author=meta["author"] or row.get("author"),published_at=meta["published"] or row.get("published_at"))
                row["metric_snapshots"]=meta["counts"]+row.get("metric_snapshots",[])
                trace["page_text"][url]=meta["description"]+" "+caption
                trace["urls"].append(url)
                trace["opened"].append(url)
    trace["instagram_originals"]=checked
