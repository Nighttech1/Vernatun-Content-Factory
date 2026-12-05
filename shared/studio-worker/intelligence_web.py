"""Receipts produced by Codex's hosted live web tool, never by the assistant's prose."""
import json
import re
from urllib.parse import urlsplit, urlunsplit

from runtime import Failure

DOMAINS = {"instagram": ("instagram.com",), "tiktok": ("tiktok.com",),
           "youtube": ("youtube.com", "youtu.be"), "shorti": ("shorti.ai",), "later": ("later.com",),
           "trari": ("trari.app", "trari.ai", "trari.com"), "viralhooks": ("viralhooks.co", "viralhooks.ai", "viralhooks.com")}
BLOCKED = ("apify.com", "apify.io", "picmany.com", "rapidapi.com", "scraperapi.com",
           "instaloader.github.io", "brightdata.com", "scrapingbee.com")


def host_is(host, domain):
    return host == domain or host.endswith("." + domain)


def public_url(value):
    if not isinstance(value, str) or len(value) > 1800 or re.search(r'[\s\\\x00-\x1f]', value):
        return None
    try:
        p = urlsplit(value)
        host = p.hostname or ""
        if (p.scheme != "https" or p.username or p.password or p.port is not None
                or not re.fullmatch(r"(?:[a-z0-9-]+\.)+[a-z]{2,63}", host)
                or any(host_is(host, d) for d in BLOCKED + ("localhost", "internal", "local"))):
            return None
        return urlunsplit(("https", host, p.path or "/", p.query, ""))
    except ValueError:
        return None


def source_type(url):
    p = urlsplit(url)
    if p.hostname and host_is(p.hostname, "tiktok.com") and (p.hostname.startswith("ads.") or "creativecenter" in p.path.lower()):
        return "creative_center"
    return next((key for key, hosts in DOMAINS.items() if any(host_is(p.hostname, d) for d in hosts)), "open_web")


class WebReceipt:
    def __init__(self, limit, sources):
        self.limit = limit
        self.sources = set(sources)
        self.urls = set()
        self.queries = []
        self.finished = False
        self.seen = set()
        self.snippets = {}
        self.opened = set()

    def allowed_domains(self):
        if "open_web" in self.sources:
            return None
        domains={d for key in self.sources for d in DOMAINS.get(key,())}
        if "creative_center" in self.sources:
            domains.add("ads.tiktok.com")
        return sorted(domains)

    def _url(self, value):
        url = public_url(value)
        if url and len(self.urls)<1500 and source_type(url) in self.sources:
            self.urls.add(url)
            return url

    def results(self, value):
        if isinstance(value, list):
            for item in value[:100]:
                self.results(item)
        if isinstance(value, dict):
            url = self._url(value.get("url"))
            if url:
                snippets = [value[k][:10000] for k in ("snippet","text","title","content") if isinstance(value.get(k),str)]
                self.snippets[url]=(self.snippets.get(url,[])+snippets)[:10]
            for key in ("sources", "results", "items", "content"):
                if isinstance(value.get(key), (list, dict)):
                    self.results(value[key])

    def event(self, raw):
        try:
            record = json.loads(raw)
        except (ValueError, UnicodeError):
            return
        if not isinstance(record, dict):
            return
        item = record.get("item", {})
        if not isinstance(item, dict) or item.get("type") != "web_search":
            return
        stage, ident = record.get("type"), item.get("id")
        if stage not in ("item.started", "item.completed") or not isinstance(ident, str):
            return
        action = item.get("action") or {}
        if not isinstance(action,dict):
            return
        kind = action.get("type")
        qs = action.get("queries") or [action.get("query") or item.get("query")]
        if kind in (None, "search") and isinstance(qs,list):
            for q in qs:
                if isinstance(q,str) and q.strip() and (ident,q) not in self.seen:
                    included=re.sub(r"-site:[^ ]+", "", q.lower())
                    if any(domain in included for domain in BLOCKED):
                        raise Failure("search_source_denied")
                    self.seen.add((ident,q))
                    if len(self.seen) > self.limit:
                        raise Failure("search_budget")
                    self.queries.append(q[:300])
        if stage == "item.completed":
            if kind in (None,"search") and any(pair[0] == ident for pair in self.seen):
                self.finished = True
            self.results(action.get("sources"))
            self.results(item.get("results"))
            if kind in ("open_page", "find_in_page"):
                raw_url=action.get("url")
                if isinstance(raw_url,str) and raw_url.startswith(("http:","https:")) and not public_url(raw_url):
                    raise Failure("search_source_denied")
                url = self._url(action.get("url"))
                if url:
                    self.opened.add(url)

    def export(self):
        if not self.finished:
            raise Failure("live_search_unavailable")
        return {"queries":self.queries, "urls":sorted(self.urls), "opened":sorted(self.opened), "snippets":self.snippets}


def clean_text(value):
    import html
    import unicodedata
    return " ".join(unicodedata.normalize("NFKC", html.unescape(value)).casefold().split())


def html_evidence(document):
    from html.parser import HTMLParser

    class PageText(HTMLParser):
        def __init__(self):
            super().__init__(convert_charrefs=True)
            self.hidden=False
            self.parts=[]
            self.reel_codes=set()
        def handle_starttag(self, tag, attrs):
            attr=dict(attrs)
            if tag in ("script","style"):
                self.hidden=True
            if tag=="meta" and attr.get("content"):
                self.parts.append(attr["content"])
            if tag in ("a","blockquote","iframe"):
                for key in {"a": ("href",), "blockquote": ("data-instgrm-permalink",),"iframe": ("src",)}[tag]:
                    link = attr.get(key)
                    if link and "instagram.com/" in link:
                        self.parts.append(link)
                        parsed=urlsplit(public_url(link) or "")
                        match=re.fullmatch(r"/(?:[\w.-]{1,30}/)?(?:reels?|p)/([\w-]{3,64})(?:/embed(?:/captioned)?)?/?", parsed.path,re.ASCII)
                        if host_is(parsed.hostname or "", "instagram.com") and match:
                            self.reel_codes.add(match[1])
            if tag=="time" and attr.get("datetime"):
                self.parts.append(attr["datetime"])
        def handle_endtag(self,tag):
            if tag in ("script","style"):
                self.hidden=False
        def handle_data(self,data):
            if not self.hidden:
                self.parts.append(data)

    parsed=PageText()
    parsed.feed(document)
    parsed.close()
    return " ".join(parsed.parts)[:500000],parsed.reel_codes


def public_page(url, timeout):
    """Read one already-discovered public page without credentials, redirects, scripts or third-party extractors."""
    from http.client import HTTPSConnection
    from ipaddress import ip_address
    import socket
    import ssl
    import time

    if not public_url(url):
        return "",set()
    p=urlsplit(url)
    end=time.monotonic()+timeout
    # Resolve once and pin the checked IP while retaining the original SNI/hostname for TLS.
    choices=socket.getaddrinfo(p.hostname,443,type=socket.SOCK_STREAM)
    if not choices or any(not ip_address(a[4][0]).is_global for a in choices):
        return "",set()
    af,kind,proto,_,sockaddr=choices[0]
    with socket.socket(af,kind,proto) as raw:
        raw.settimeout(timeout)
        raw.connect(sockaddr)
        conn=HTTPSConnection(p.hostname,timeout=timeout)
        try:
            conn.sock=ssl.create_default_context().wrap_socket(raw,server_hostname=p.hostname)
            path=p.path or "/"
            conn.request("GET",path+("?"+p.query if p.query else ""),
                         headers={"Accept":"text/html,text/plain","User-Agent":"Vernatun-Reference-Verifier/1.0"})
            resp=conn.getresponse()
            if resp.status!=200 or resp.getheader("Content-Type","").split(";")[0] not in ("text/html","text/plain","application/xhtml+xml"):
                return "",set()
            data=bytearray()
            while len(data)<1_200_000 and time.monotonic()<end:
                chunk=resp.read1(32768)
                if not chunk: break
                data.extend(chunk)
            document=data.decode("utf-8",errors="replace")
            if resp.getheader("Content-Type","").split(";")[0] == "text/plain":
                return document[:500000],set()
            page,codes=html_evidence(document)
            # A partial document could hide another, conflicting embedded Reel.
            if len(data)>=1_200_000 or time.monotonic()>=end:
                codes=set()
            return page,codes
        finally:
            conn.close()


def instagram_codes(document):
    return set(re.findall(r'https?://(?:[\w.-]+\.)?instagram\.com/(?:[\w.-]{1,30}/)?(?:reels?|p)/([\w-]+)', document))


def verify_sources(candidates, trace, guard):
    """Associate excerpts with actual tool results or a successful ordinary page read."""
    from http.client import HTTPException
    import time
    urls=set(trace["urls"])
    wanted={}
    expected_codes={}
    unresolved={}
    for index,c in enumerate(candidates):
        if not isinstance(c,dict):
            continue
        for field in ("evidence","metric_snapshots"):
            for e in c.get(field,[])[:40]:
                if not isinstance(e,dict):
                    continue
                u=public_url(e.get("source_url"))
                if u in urls:
                    quote=e.get("excerpt") or e.get("evidence_excerpt")
                    if isinstance(quote,str) and 3<=len(quote)<=750:
                        wanted.setdefault(u,[]).append(quote)
                        if c.get("original_url") is None and e.get("fact")=="armenian_context" and source_type(u)=="open_web":
                            unresolved.setdefault(u,[]).append((index,quote))
                        expected_codes.setdefault(u,set()).update(instagram_codes(str(c.get("original_url",""))))
    # A result may contain several genuine embeds. Their IDs are discovery leads only;
    # each post still has to substantiate itself on Instagram.
    publisher_urls=[u for u in trace["urls"] if source_type(u)=="open_web" and len(urlsplit(u).path)>3
                    and not urlsplit(u).path.lower().endswith((".pdf",".jpg",".png",".xml"))]
    for u in sorted(publisher_urls,key=lambda u: not (urlsplit(u).hostname.endswith(".am") or "armeni" in u.lower()))[:18]:
        wanted.setdefault(u,[])
    observed_codes=set()
    texts={u:" ".join(trace.get("snippets",{}).get(u,[])) for u in wanted}
    resolved={}
    opened=set()
    deadline=time.monotonic()+75
    for u,quotes in list(wanted.items())[:40]:
        guard()
        snippet = clean_text(texts[u])
        linked = source_type(u) != "open_web" or bool(quotes and instagram_codes(texts[u]) == expected_codes.get(u,set()))
        if u not in unresolved and linked and all(clean_text(q) in snippet for q in quotes):
            continue
        remaining=deadline-time.monotonic()
        if remaining<0.5:
            break
        try:
            page,codes=public_page(u,min(6,remaining))
        except (OSError,HTTPException,ValueError):
            page,codes="",set()
        if page:
            observed_codes.update(codes)
            texts[u]+=" "+page
            opened.add(u)
            if len(codes)==1 and u in unresolved:
                code=next(iter(codes))
                document=clean_text(page)
                for index,quote in unresolved[u]:
                    if clean_text(quote) in document:
                        resolved.setdefault(index,set()).add(code)
    for index,codes in resolved.items():
        if len(codes)==1:
            candidates[index]["original_url"]="https://www.instagram.com/reel/"+next(iter(codes))+"/"
    trace["publisher_reels"]=["https://www.instagram.com/reel/"+code+"/" for code in sorted(observed_codes)]
    trace["page_text"]=texts
    trace["opened"]=sorted(opened)
