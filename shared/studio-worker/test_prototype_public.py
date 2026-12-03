from datetime import datetime, timezone
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from prototype_public import ProfileCards, ReelCaption, cached_cards, profile_reels, public_snapshot
from prototype_scout import recommendation


class PublicTests(unittest.TestCase):
    now = datetime(2026, 12, 1, 7, tzinfo=timezone.utc).timestamp()
    page = """<article class="media-card"><a href="/reel/Some123"><span class="frame"><img src="/i/cover.jpg?u=public"><span>Video</span></span></a>
    <div class="body"><span class="by truncate">@mos.petikyan</span><p dir="auto">Армянский юмор <a href="/other">в Москве</a></p>
    <div class="media-meta"><span title="19,885"><i class="ico ico-play"></i>19.9K<span class="sr-only">plays</span></span>
    <span title="0"><i class="ico ico-heart"></i>0</span><time datetime="2026-11-30T08:52:31.000Z">date</time></div></div></article>"""

    def parse(self, page):
        parser = ProfileCards("mos.petikyan")
        parser.feed(page)
        return parser.items

    def test_uses_labeled_exact_counts_and_ignores_carousels_or_others(self):
        row, info = self.parse(self.page)[0]
        self.assertEqual((info["view_count"], info["like_count"]), (19885, 0))
        self.assertEqual(info["description"], "Армянский юмор в Москве")
        self.assertEqual(info["thumbnail"], "https://picmany.com/i/cover.jpg?u=public")
        self.assertNotIn("comment_count", info)
        self.assertEqual(row["tags"], ["Юмор", "Диаспора"])
        self.assertFalse(self.parse(self.page.replace("/reel/", "/p/")))
        self.assertFalse(self.parse(self.page.replace("@mos.petikyan", "@another")))
        self.assertFalse(self.parse(self.page.replace("Армянский юмор", "Новая скидка на армянский юмор")))
        self.assertNotIn("view_count", self.parse(self.page.replace('title="19,885"', 'title="19.9K"'))[0][1])

    def test_paginated_profile_includes_off_topic_reels_in_account_sample(self):
        first = '<div id="profile-client" data-next-cursor="Next_1"></div>' + self.page
        second = self.page.replace("Some123", "Peer123").replace("Армянский юмор", "Просто").replace("в Москве", "слово")
        with patch("prototype_public.read_public_html", side_effect=[first, second]) as read:
            profile = profile_reels(None, "mos.petikyan", lambda: None, 100)
        self.assertEqual(read.call_args_list[1].args[1], "https://picmany.com/api/profile/mos.petikyan/cards/posts?cursor=Next_1")
        (row, info), = profile.items
        self.assertTrue(row["url"].endswith("/Some123/"))
        self.assertEqual([r["code"] for r in info["peerReels"]], ["Some123","Peer123"])

    def test_full_caption_belongs_to_exact_reel_and_author(self):
        source = {"@type": "VideoObject", "url": "https://picmany.com/reel/Some123",
                  "author": {"url": "https://picmany.com/mos.petikyan"}, "description": "Армянский юмор"}
        def parse(post):
            parser = ReelCaption("Some123", "mos.petikyan")
            parser.feed('<script type="application/ld+json">' + json.dumps(post) + '</script>')
            return parser.caption
        self.assertEqual(parse(source), "Армянский юмор")
        self.assertIsNone(parse({**source, "url": "https://picmany.com/reel/Other"}))
        self.assertIsNone(parse({**source, "author": {"url": "https://picmany.com/other"}}))

    def test_historical_source_timestamp_validation_and_numeric_evidence(self):
        row, info = self.parse(self.page)[0]
        snap = public_snapshot([(row, info, "https://picmany.com/mos.petikyan")], self.now)
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            copy = folder / "public-metrics.json"
            def result(data, now=self.now + 86400):
                copy.write_text(json.dumps(data))
                return list(cached_cards(folder, now, folder / "missing"))
            r, i, url, observed = result(snap)[0]
            self.assertEqual((r, i, observed), (row, {**info, "peerReels":[]}, self.now))
            self.assertIsNone(recommendation(r, i, self.now + 86400))  # no peer history
            self.assertEqual(url, "https://picmany.com/mos.petikyan")
            self.assertFalse(result(snap, self.now + 8 * 86400))
            self.assertFalse(result(snap, self.now - 1))
            for changes in ({"sourceUrl": "https://picmany.com/other"}, {"author": "other"},
                            {"publishedAt": "2026-12-01T08:00:00Z"}, {"publishedAt": "2026-08-01T00:00:00Z"}):
                self.assertFalse(result({**snap, "cards": [{**snap["cards"][0], **changes}]}))
