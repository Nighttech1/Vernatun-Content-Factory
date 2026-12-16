"""Daily @mosarmclub.vibe backup for the existing publication register.

Usage: python3 refresh-vibe-public.py input.json output.json
Reads fixed public embeds only. No cookies, billing tokens or repository credentials.
"""
import argparse
import json
import re
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.request import HTTPRedirectHandler, Request, build_opener

HANDLE = "mosarmclub.vibe"
MSK = timezone(timedelta(hours=3))
FORMATS = {"GraphVideo": "REL", "GraphImage": "PHOTO", "GraphSidecar": "CAR"}


class FixedOrigin(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def read(route):
    url = "https://www.instagram.com/" + route + "/embed/"
    req = Request(url, headers={"Accept-Language": "en", "User-Agent": "Mozilla/5.0"})
    with build_opener(FixedOrigin()).open(req, timeout=20) as response:
        body = response.read(3_000_001)
    if len(body) > 3_000_000:
        raise ValueError("Unexpected response size")
    source = body.decode("utf8")
    marker = '"contextJSON":'
    value, _ = json.JSONDecoder().raw_decode(source[source.index(marker) + len(marker):])
    return json.loads(value)


def now():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def number(value):
    return type(value) is int and 0 <= value < 2**53


def observe(row, key, value, at):
    if not number(value):
        return
    snap = row.setdefault("snapshot", {}) if row.get("snapshot") else {}
    row["snapshot"] = snap
    # Preserve individual dates even for old snapshots predating per-field times.
    times = snap.setdefault("measuredAtByField", {})
    if snap.get("at"):
        for metric, count in snap.items():
            if number(count):
                times.setdefault(metric, snap["at"])
    if times.get(key, "") > at:
        return
    snap[key] = value
    times[key] = at
    snap["at"] = max(at, snap.get("at") or at)


def refresh(register, fetch=read):
    profile = fetch(HANDLE)["context"]
    entries = profile.get("graphql_media")
    if profile.get("username") != HANDLE or not entries:
        raise ValueError("No verified club profile")
    at = now()
    posts = register["posts"]
    known = {p["code"]: p for p in posts if p.get("code")}
    seen = set()
    for entry in entries[:12]:
        media = entry["shortcode_media"]
        code = media.get("shortcode") or ""
        fmt = FORMATS.get(media.get("__typename"))
        if not fmt or not re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", code) or code in seen:
            continue
        seen.add(code)
        day = datetime.fromtimestamp(media["taken_at_timestamp"], MSK).date().isoformat()
        if code not in known:
            edges = (media.get("edge_media_to_caption") or {}).get("edges") or []
            title = (edges[0]["node"].get("text") or "").strip().split("\n")[0][:160] if edges else ""
            route = "reel" if fmt == "REL" else "p"
            known[code] = {"code": code, "accounts": [HANDLE], "title": title or "Instagram · " + code,
                           "url": f"https://www.instagram.com/{HANDLE}/{route}/{code}/",
                           "format": fmt, "date": day, "status": "published", "source": "Public Instagram embed"}
            posts.insert(0, known[code])
        row = known[code]
        if HANDLE not in (row.get("accounts") or []):
            row["accounts"] = [*(row.get("accounts") or []), HANDLE]
        row.update(date=day, format=fmt, status="published")
        if not media.get("like_and_view_counts_disabled"):
            observe(row, "likesCount", (media.get("edge_liked_by") or {}).get("count"), at)
        observe(row, "commentsCount", (media.get("edge_media_to_comment") or {}).get("count"), at)
    if not seen:
        raise ValueError("No verified publications")
    register["vibeProfile"] = {"measuredAt": at, "account": HANDLE,
                               "followers": profile.get("followers_count"), "postCount": profile.get("posts_count")}
    register["asOf"] = max(register["asOf"], datetime.now(MSK).date().isoformat())
    # A profile embed returns only recent posts. Continue refreshing known club Reels.
    for code, row in known.items():
        if (row.get("format") != "REL" or HANDLE not in (row.get("accounts") or [])
                or row.get("status") != "published" or not re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", code)):
            continue
        try:
            reel = fetch("reel/" + code)["gql_data"]["shortcode_media"]
            if reel["shortcode"] != code or reel.get("like_and_view_counts_disabled"):
                raise ValueError("No public count")
            stamp = now()
            observe(row, "publicViews", reel.get("video_view_count"), stamp)
            if code not in seen:
                observe(row, "likesCount", (reel.get("edge_liked_by") or {}).get("count"), stamp)
                observe(row, "commentsCount", (reel.get("edge_media_to_comment") or {}).get("count"), stamp)
            if not number(reel.get("video_view_count")):
                raise ValueError("Counter not published")
        except (KeyError, TypeError, OSError, ValueError) as exc:
            print(f"Missing public views for {code} ({type(exc).__name__}), retained original timestamp", file=sys.stderr)
    return register


if __name__ == "__main__":
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("source", type=Path)
    args.add_argument("output", type=Path)
    options = args.parse_args()
    register = refresh(json.loads(options.source.read_text(encoding="utf8")))
    options.output.write_text(json.dumps(register, ensure_ascii=False, indent=2) + "\n", encoding="utf8")
    print("Verified public feed:", register["vibeProfile"]["measuredAt"])
