"""Read exact public counters from Reel cards on a bounded set of Armenian culture profiles."""
import argparse
from datetime import datetime, timezone
from html.parser import HTMLParser
import json
from pathlib import Path
import sys
import re
import time
from urllib.error import URLError
from urllib.parse import urlencode
from http.client import HTTPException
from urllib.request import HTTPRedirectHandler, Request, build_opener

PROFILES = ("mos.petikyan", "maga_vladmaga", "voskey_yerevan", "arm_comedy_", "animorkur", "armenia_tut", "armpublictv")
ROOT = "https://picmany.com/"
MAX_BYTES = 1024 * 1024
CODE = re.compile(r"/reel/([A-Za-z0-9_-]{3,64})/?")
NUMBER = re.compile(r"(?:\d{1,3}(?:,\d{3})+|\d{1,16})", re.ASCII)
CATEGORIES = {
    "Юмор": r"комед|юмор|шутк|стендап|սիթքոմ|կատակ|հումոր|comedy|humou?r|#funny|🤣|😂",
    "Танцы": r"танц|кочари|dance|kochari|պար[աեիո]|պար\b",
    "Язык": r"язык|перевод|словар|фраз|language|phrase|բառ|լեզ[վո]",
    "Диаспора": r"диаспор|армян.{0,14}(?:росси|москв|семь)|diaspora|glendale|սփյուռք",
    "Традиции": r"традиц|легенд|культур|кухн|концерт|праздни|наследи|heritage|tradition|wedding|harissa|concert|ավանդ|համերգ|մշակույթ|տոնական|երգ[ըեոա]",
}
ARMENIAN_CONTEXT = re.compile(r"armenian?|yerevan|армян|армени|ереван|հայ|[Ա-Ֆա-և]|🇦🇲", re.I)
PROMOTION = re.compile(r"промокод|скидк|брониров|бронь|розыгрыш|бесплатных билетов|промо[- ]?код|\bpromo\b|распродаж|будет акция|акция длится|discount code|#ad\b|sponsored by", re.I)
ICONS = {"ico-heart": "like_count", "ico-play": "view_count", "ico-comment": "comment_count",
         "ico-comments": "comment_count"}


def topics(caption):
    if PROMOTION.search(caption) or not ARMENIAN_CONTEXT.search(caption):
        return []
    return [tag for tag, pattern in CATEGORIES.items() if re.search(pattern, caption, re.I)]


class ProfileCards(HTMLParser):
    def __init__(self, profile):
        super().__init__()
        self.profile = profile
        self.reels = []
        self.cursor = None
        self.card = None
        self.stack = []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        cursor = attrs.get("data-next-cursor") if attrs.get("id") == "profile-client" else attrs.get("data-next") if "data-cards" in attrs else None
        if cursor and re.fullmatch(r"[A-Za-z0-9_=-]{1,512}", cursor):
            self.cursor = cursor
        classes = (attrs.get("class") or "").split()
        if tag == "article" and "media-card" in classes:
            self.card = {"caption": [], "by": [], "metrics": {}}
            self.stack = []
        if self.card is not None and tag == "img" and self.stack and self.stack[-1][1] == "frame":
            src = attrs.get("src") or ""
            if src.startswith("/i/") and len(src) <= 4080:
                self.card["thumbnail"] = ROOT.rstrip("/") + src
        if self.card is None or tag in ("img", "br", "input", "meta", "link", "hr", "source", "wbr"):
            return
        field = self.stack[-1][1] if self.stack else ""
        if tag == "a" and (m := CODE.fullmatch(attrs.get("href", ""))) and not field:
            self.card["code"] = m[1]
        if tag == "span" and "frame" in classes and self.card.get("code"):
            field = "frame"
        if "by" in classes:
            field = "by"
        elif tag == "p":
            field = "caption"
        elif "media-meta" in classes:
            field = "metrics"
        if field == "metrics":
            if tag == "time":
                self.card["date"] = attrs.get("datetime", "")
            if tag == "i" and self.stack:
                title = self.stack[-1][2]
                metric = next((ICONS[c] for c in classes if c in ICONS), None)
                if metric and NUMBER.fullmatch(title):
                    self.card["metrics"][metric] = int(title.replace(",", ""))
        self.stack.append((tag, field, attrs.get("title", "")))

    def handle_data(self, data):
        if self.card is not None and self.stack and self.stack[-1][1] in ("by", "caption"):
            self.card[self.stack[-1][1]].append(data)

    def handle_endtag(self, tag):
        if self.card is None:
            return
        if tag == "article":
            self.finish_card()
            self.card = None
            self.stack.clear()
        elif self.stack and self.stack[-1][0] == tag:
            self.stack.pop()

    def finish_card(self):
        card = self.card
        author = "".join(card["by"]).strip().lower()
        if author != "@" + self.profile or not card.get("code") or not card["metrics"]:
            return
        try:
            date = datetime.fromisoformat(card.get("date", "").replace("Z", "+00:00"))
            if date.tzinfo is None:
                return
        except ValueError:
            return
        caption = " ".join("".join(card["caption"]).split())
        tags = topics(caption)
        url = f"https://www.instagram.com/reel/{card['code']}/"
        self.reels.append(({"url": url, "tags": tags}, {
            "webpage_url": url, "uploader_id": self.profile, "description": caption,
            "timestamp": date.timestamp(), **card["metrics"],
            **({"thumbnail": card["thumbnail"]} if card.get("thumbnail") else {}),
        }))


    @property
    def items(self):
        peers = peer_rows(self.reels)
        return [(row, {**info, "peerReels": peers}) for row, info in self.reels if row["tags"]]


def peer_rows(reels):
    return [{"code": row["url"].split("/")[-2], "author": info["uploader_id"],
             "published": info["timestamp"], "views": info.get("view_count"),
             "likes": info.get("like_count")} for row, info in reels]


def author_peers(owner, guard, deadline):
    if not isinstance(owner, str) or not re.fullmatch(r"[A-Za-z0-9_.]{1,30}", owner):
        return []
    owner = owner.lower()
    try:
        return peer_rows(profile_reels(build_opener(NoRedirect()), owner, guard, deadline).reels)
    except (OSError, URLError, HTTPException, UnicodeError, ValueError):
        pass
    return []


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


class ReelCaption(HTMLParser):
    """Keep the full description only when the structured post and author match."""
    def __init__(self, code, profile):
        super().__init__()
        self.url = ROOT + "reel/" + code
        self.author = ROOT + profile
        self.structured = False
        self.caption = None
        self.cover = None

    def handle_starttag(self, tag, attrs):
        if tag == "script":
            self.structured = dict(attrs).get("type") == "application/ld+json"

    def handle_endtag(self, tag):
        if tag == "script":
            self.structured = False

    def handle_data(self, data):
        if not self.structured:
            return
        try:
            post = json.loads(data)
        except ValueError:
            return
        if not isinstance(post, dict) or post.get("@type") != "VideoObject" or post.get("url") != self.url:
            return
        author = post.get("author")
        caption = post.get("description")
        if isinstance(author, dict) and author.get("url") == self.author and isinstance(caption, str):
            self.caption = " ".join(caption.split())[:2200]
            thumbnail = post.get("thumbnailUrl")
            if isinstance(thumbnail, list):
                thumbnail = next((item for item in thumbnail if isinstance(item, str)), None)
            if isinstance(thumbnail, str) and thumbnail.startswith(ROOT + "i/") and len(thumbnail) <= 4096:
                self.cover = thumbnail


def read_public_html(opener, url, guard, deadline):
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        return None
    req = Request(url, headers={"Accept": "text/html", "User-Agent": "Vernatun-Studio/1.0"})
    with opener.open(req, timeout=min(6, remaining)) as response:
        if response.geturl() != url or response.headers.get_content_type() != "text/html":
            return None
        data = bytearray()
        while len(data) <= MAX_BYTES and time.monotonic() < deadline:
            guard()
            piece = response.read(65536)
            if not piece:
                return data.decode("utf-8")
            data.extend(piece)
    return None


def profile_reels(opener, profile, guard, deadline):
    # Follow the public profile's chronological “Load more posts” control. Include
    # off-topic reels in the baseline; the candidate filter runs after collection.
    page = ROOT + profile
    parser = ProfileCards(profile)
    seen = set()
    for _ in range(3):
        guard()
        try:
            html = read_public_html(opener, page, guard, deadline)
        except (OSError, URLError, HTTPException, UnicodeError, ValueError):
            break
        if not html:
            break
        parser.cursor = None
        parser.feed(html)
        cursor = parser.cursor
        if not cursor or cursor in seen:
            break
        seen.add(cursor)
        page = ROOT + "api/profile/" + profile + "/cards/posts?" + urlencode({"cursor": cursor})
    parser.close()
    return parser


def public_cards(guard):
    opener = build_opener(NoRedirect())
    deadline = time.monotonic() + 75
    for profile in PROFILES:
        guard()
        if time.monotonic() >= deadline:
            break
        parser = profile_reels(opener, profile, guard, deadline)
        emitted = set()
        for row, info in parser.items:
            if row["url"] not in emitted:
                emitted.add(row["url"])
                yield row, info, ROOT + profile



def detail_for(code, author, opener, guard, deadline):
    detail = ReelCaption(code, author)
    try:
        page = read_public_html(opener, detail.url, guard, deadline)
        if page:
            detail.feed(page)
            detail.close()
    except (OSError, URLError, HTTPException, UnicodeError, ValueError):
        pass
    return detail


def public_caption_details(records, guard):
    # Collect all profiles first so a slow detail page cannot displace a source.
    rows = list(records)
    opener = build_opener(NoRedirect())
    deadline = time.monotonic() + 45
    descriptions_left = 12
    for row, info, source in rows:
        # Profile cards truncate captions around 220 characters.
        if len(info["description"]) >= 210 and descriptions_left and time.monotonic() < deadline:
            descriptions_left -= 1
            code = row["url"].split("/")[-2]
            detail = detail_for(code, info["uploader_id"], opener, guard, deadline)
            if detail.caption and detail.caption.startswith(info["description"].rstrip("…")):
                info["description"] = detail.caption
        yield row, info, source


COUNTERS = {"views": "view_count", "likes": "like_count", "comments": "comment_count"}
BUNDLED = Path(__file__).resolve().parents[2] / "projects/vernatun/departments/reel/scout/public-metrics.json"


def newest_peers(code, info):
    profile = info["uploader_id"]
    peers = {r["code"]:r for r in info.get("peerReels", []) if r["code"] != code and r["author"] == profile
             and 0 < info["timestamp"] - r["published"] <= 90 * 86400
             and all(type(r.get(k)) is int and 0 <= r[k] < 2**53 for k in ("views","likes"))}
    return sorted(peers.values(), key=lambda r:(-r["published"],r["code"]))[:12]


def public_snapshot(records, now):
    rows = []
    for row, info, source in records:
        rows.append({"code": row["url"].split("/")[-2], "author": info["uploader_id"],
                     "caption": info["description"], "publishedAt": datetime.fromtimestamp(
                         info["timestamp"], timezone.utc).isoformat(), "sourceUrl": source,
                     "peerReels": newest_peers(row["url"].split("/")[-2], info),
                     **({"coverUrl": info["thumbnail"]} if info.get("thumbnail") else {}),
                     **{key: info[field] for key, field in COUNTERS.items() if field in info}})
    return {"version": 2, "observedAt": datetime.fromtimestamp(now, timezone.utc).isoformat(), "cards": rows}


def timestamp(value):
    if not isinstance(value, str):
        return None
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return dt.timestamp() if dt.tzinfo else None
    except (ValueError, OverflowError, OSError):
        return None


def cached_cards(folder, now, bundled=BUNDLED, *, require_topics=True):
    snapshots = []
    for path in dict.fromkeys((folder / "public-metrics.json", bundled)):
        try:
            if path.is_symlink() or not path.is_file() or path.stat().st_size > MAX_BYTES:
                continue
            data = json.loads(path.read_bytes())
        except (OSError, ValueError):
            continue
        if not isinstance(data, dict) or data.get("version") not in (1, 2) or not isinstance(data.get("cards"), list):
            continue
        observed = timestamp(data.get("observedAt"))
        if observed is not None and 0 <= now - observed <= 7 * 86400:
            snapshots.append((observed, data["cards"]))
    for observed, cards in sorted(snapshots, key=lambda s: -s[0]):
        for card in cards[:200]:
            if not isinstance(card, dict):
                continue
            author, code = card.get("author"), card.get("code")
            if author not in PROFILES or card.get("sourceUrl") != ROOT + author:
                continue
            if not isinstance(code, str) or not re.fullmatch(r"[A-Za-z0-9_-]{3,64}", code):
                continue
            caption = card.get("caption")
            published = timestamp(card.get("publishedAt"))
            if not isinstance(caption, str) or len(caption) > 12000 or published is None or published > observed:
                continue
            if not 0 <= now - published < 30 * 86400:
                continue
            tags = topics(caption)
            if require_topics and not tags:
                continue
            url = f"https://www.instagram.com/reel/{code}/"
            metrics = {field: card[key] for key, field in COUNTERS.items() if key in card}
            yield ({"url": url, "tags": tags}, {"webpage_url": url, "uploader_id": author,
                   "description": caption, "timestamp": published, "peerReels": card.get("peerReels", []), **metrics,
                   **({"thumbnail": card["coverUrl"]} if card.get("coverUrl") else {})}, ROOT + author, observed)


def selected_pairs(file, now):
    if file and file.is_file() and file.stat().st_size <= MAX_BYTES:
        try:
            items = json.loads(file.read_bytes())
        except (OSError, ValueError):
            items = []
        if isinstance(items, list):
            for item in items[:200]:
                if not isinstance(item, dict) or item.get("metricSource") != "picmany":
                    continue
                code = re.fullmatch(r"https://www\.instagram\.com/reel/([A-Za-z0-9_-]{3,64})/", str(item.get("url", "")))
                author = item.get("author")
                if code and author in PROFILES:
                    yield code[1], author
    # Backfill the first edition on installations without a scout history.
    for row, info, _, _ in cached_cards(BUNDLED.parent, now, require_topics=False):
        yield row["url"].split("/")[-2], info["uploader_id"]


def prior_visuals(snapshot, now, selected_file=None):
    # Refresh exact source pages of recent selections missing from profile grids,
    # without re-dating old counters or inserting an unselected recommendation.
    seen = {row["code"] for row in snapshot["cards"] if row.get("coverUrl")}
    cached = {(row["url"].split("/")[-2], info["uploader_id"]): info
              for row, info, _, _ in cached_cards(BUNDLED.parent, now, require_topics=False)
              if info.get("thumbnail")}
    visuals = []
    deadline = time.monotonic() + 45
    opener = build_opener(NoRedirect())
    attempted = 0
    for code, author in selected_pairs(selected_file, now):
        if code in seen:
            continue
        if attempted >= 12 or time.monotonic() >= deadline:
            break
        seen.add(code)
        attempted += 1
        detail = detail_for(code, author, opener, lambda: None, deadline)
        if not detail.cover and (code, author) in cached:
            info = cached[code, author]
            detail.cover, detail.caption = info["thumbnail"], info["description"]
        if detail.cover:
            visuals.append({"code": code, "author": author, "sourceUrl": ROOT + author,
                            "caption": detail.caption, "coverUrl": detail.cover})
    return visuals


if __name__ == "__main__":
    cli = argparse.ArgumentParser()
    cli.add_argument("--selected-file", type=Path)
    args = cli.parse_args()
    records = public_caption_details(public_cards(lambda: None), lambda: None)
    snapshot = public_snapshot(records, time.time())
    snapshot["visuals"] = prior_visuals(snapshot, time.time(), args.selected_file)
    if not snapshot["cards"]:
        sys.exit("No verifiable public Reel cards fetched")
    print(json.dumps(snapshot, ensure_ascii=False, allow_nan=False))
