"""Read exact public counters from Reel cards on a bounded set of Armenian culture profiles."""
from datetime import datetime, timezone
from html.parser import HTMLParser
import json
from pathlib import Path
import sys
import re
import time
from urllib.error import URLError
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
        self.items = []
        self.card = None
        self.stack = []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        classes = (attrs.get("class") or "").split()
        if tag == "article" and "media-card" in classes:
            self.card = {"caption": [], "by": [], "metrics": {}}
            self.stack = []
        if self.card is None or tag in ("img", "br", "input", "meta", "link", "hr", "source", "wbr"):
            return
        field = self.stack[-1][1] if self.stack else ""
        if tag == "a" and (m := CODE.fullmatch(attrs.get("href", ""))) and not field:
            self.card["code"] = m[1]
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
        if not tags:
            return
        url = f"https://www.instagram.com/reel/{card['code']}/"
        self.items.append(({"url": url, "tags": tags}, {
            "webpage_url": url, "uploader_id": self.profile, "description": caption,
            "timestamp": date.timestamp(), **card["metrics"],
        }))


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def public_cards(guard):
    # Profiles, URLs, timeout and response size are independent of model/search output.
    opener = build_opener(NoRedirect())
    deadline = time.monotonic() + 45
    for profile in PROFILES:
        guard()
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            break
        url = ROOT + profile
        req = Request(url, headers={"Accept": "text/html", "User-Agent": "Vernatun-Studio/1.0"})
        try:
            with opener.open(req, timeout=min(6, remaining)) as response:
                if response.geturl() != url or response.headers.get_content_type() != "text/html":
                    continue
                data = bytearray()
                while len(data) <= MAX_BYTES and time.monotonic() < deadline:
                    guard()
                    piece = response.read(65536)
                    if not piece:
                        break
                    data.extend(piece)
                else:
                    continue
            parser = ProfileCards(profile)
            parser.feed(data.decode("utf-8"))
            parser.close()
            for row, info in parser.items:
                yield row, info, url
        except (OSError, URLError, HTTPException, UnicodeError, ValueError):
            continue


COUNTERS = {"views": "view_count", "likes": "like_count", "comments": "comment_count"}
BUNDLED = Path(__file__).resolve().parents[2] / "projects/vernatun/departments/reel/scout/public-metrics.json"


def public_snapshot(records, now):
    rows = []
    for row, info, source in records:
        rows.append({"code": row["url"].split("/")[-2], "author": info["uploader_id"],
                     "caption": info["description"], "publishedAt": datetime.fromtimestamp(
                         info["timestamp"], timezone.utc).isoformat(), "sourceUrl": source,
                     **{key: info[field] for key, field in COUNTERS.items() if field in info}})
    return {"version": 1, "observedAt": datetime.fromtimestamp(now, timezone.utc).isoformat(), "cards": rows}


def timestamp(value):
    if not isinstance(value, str):
        return None
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return dt.timestamp() if dt.tzinfo else None
    except (ValueError, OverflowError, OSError):
        return None


def cached_cards(folder, now, bundled=BUNDLED):
    snapshots = []
    for path in (folder / "public-metrics.json", bundled):
        try:
            if path.is_symlink() or not path.is_file() or path.stat().st_size > MAX_BYTES:
                continue
            data = json.loads(path.read_bytes())
        except (OSError, ValueError):
            continue
        if not isinstance(data, dict) or data.get("version") != 1 or not isinstance(data.get("cards"), list):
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
            if not tags:
                continue
            url = f"https://www.instagram.com/reel/{code}/"
            metrics = {field: card[key] for key, field in COUNTERS.items() if key in card}
            yield ({"url": url, "tags": tags}, {"webpage_url": url, "uploader_id": author,
                   "description": caption, "timestamp": published, **metrics}, ROOT + author, observed)


if __name__ == "__main__":
    snapshot = public_snapshot(public_cards(lambda: None), time.time())
    if not snapshot["cards"]:
        sys.exit("No verifiable public Reel cards fetched")
    print(json.dumps(snapshot, ensure_ascii=False, allow_nan=False))
