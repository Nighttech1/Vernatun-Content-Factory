"""Real SQLite regression tests for retention, deduplication, and source validation."""
import datetime as dt
import json
import sqlite3
import unittest

import studio_prototypes as prototypes


def require(condition, code, status):
    if not condition:
        raise ValueError(code, status)


class Prototypes(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.db.row_factory = sqlite3.Row
        self.day = dt.datetime(2026, 12, 1, tzinfo=dt.timezone.utc)

    def api(self, op, days=0, **fields):
        return prototypes.run(self.db, {"op": "prototype" + op, **fields}, require,
                              self.day + dt.timedelta(days=days))

    def scout(self, code="Source1"):
        return {"url": "https://instagram.com/reel/" + code + "/", "title": "Лучший хук",
                "discoveredAt": prototypes.iso(self.day), "tags": ["Хук"], "views": 3020, "likes":600, "author":"club",
                "metricsObservedAt":prototypes.iso(self.day),"comparison":{"version":1,"author":"club",
                "sampleSize":5,"medianViews":1200,"medianLikes":210}}

    def test_strict_input(self):
        for url in ("https://www.instagram.com.evil/reel/abc", "https://instagram.com@evil.test/reel/abc",
                    "https://evil.test@instagram.com/reel/abc", "http://instagram.com/reel/abc",
                    "https://www.instagram.com:8443/reel/abc/", "https://instagram.com/explore",
                    "https://instagram.com/reel/abc%2Fother", "https://instagram.com/reel/abc\\foo",
                    "https://instagram.com/reel/ab\ncd"):
            with self.subTest(url=url), self.assertRaises(ValueError):
                self.api("Create", url=url)
        entry = self.api("Create", url="https://m.instagram.com/reels/AA_bb-1/?igsh=secret", tags=[" Хук ", "#хук"])["item"]
        self.assertEqual(entry["url"], "https://www.instagram.com/reel/AA_bb-1/")
        self.assertEqual(entry["tags"], ["Хук"])
        self.assertEqual(entry["source"], "manual")
        self.assertIsNone(entry["expiresAt"])
        with self.assertRaises(ValueError):
            self.api("Update", id=entry["id"], tags=["bad\x00tag"])

    def test_tag_catalog_backfills_reuses_and_survives_deletion(self):
        prototypes.schema(self.db)
        for code, label in (("a","Танцы"),("b","танцы")):
            self.db.execute("INSERT INTO reel_prototypes VALUES(?,?,?,?,?,?,?,?,?,?)",
                            (code,code,"https://www.instagram.com/reel/"+code+"/",code,json.dumps([label]),
                             "manual",1,prototypes.iso(self.day),None,None))
        self.db.commit()
        library = self.api("List")
        self.assertEqual(library["tags"], ["Танцы"])
        self.assertEqual([r["tags"] for r in library["items"]], [["Танцы"],["Танцы"]])
        self.assertEqual(self.api("CreateTag",name=" #ТАНЦЫ ")["tags"], ["Танцы"])
        self.assertEqual(self.api("CreateTag",name="Без рилсов")["tag"], "Без рилсов")
        for row in library["items"]:
            self.api("Delete",id=row["id"])
        self.assertEqual(self.api("List")["tags"], ["Без рилсов","Танцы"])
        scout = self.api("List",suggestions=[{**self.scout(),"tags":["танцы","Монтаж"]}])["items"][0]
        self.assertEqual(scout["tags"],["Танцы","Монтаж"])
        edited = self.api("Update",id=scout["id"],tags=["МОНТАЖ","Тема"])
        self.assertEqual(edited["item"]["tags"],["Монтаж","Тема"])
        self.assertIn("Тема", self.api("List")["tags"])
        with self.assertRaises(ValueError):
            self.api("CreateTag",name="   #  ")

    def test_opening_reference_inherits_tags_once(self):
        self.db.executescript("""
            CREATE TABLE cards(id TEXT PRIMARY KEY,format TEXT,title TEXT,brief TEXT,links TEXT);
            CREATE TABLE reel_draft_sources(card TEXT PRIMARY KEY,ref TEXT,title TEXT,url TEXT);
        """)
        ref = self.api("Create",url=self.scout()["url"],tags=["Хук","Юмор"])["item"]
        draft = self.api("OpenDraft",id=ref["id"])
        def draft_tags():
            return json.loads(self.db.execute("SELECT tags FROM reel_card_tags WHERE card=?", (draft["id"],)).fetchone()[0])
        self.assertEqual(draft_tags(), ["Хук","Юмор"])
        self.assertEqual(self.api("Tags")["tags"], ["Хук","Юмор"])
        self.db.execute("UPDATE reel_card_tags SET tags='[]' WHERE card=?", (draft["id"],))
        self.db.commit()
        self.api("OpenDraft",id=ref["id"])
        self.assertEqual(draft_tags(), [])

    def test_tag_editing_across_library_drafts_and_historical_captions(self):
        self.db.executescript("""
            CREATE TABLE cards(id TEXT PRIMARY KEY,format TEXT,title TEXT,brief TEXT,links TEXT);
            CREATE TABLE reel_draft_sources(card TEXT PRIMARY KEY,ref TEXT,title TEXT,url TEXT);
        """)
        ref = self.api("Create",url="https://instagram.com/reel/TagEdit/", tags=["ЮМОР","Клуб"])["item"]
        draft = self.api("OpenDraft",id=ref["id"])
        def draft_tags():
            return json.loads(self.db.execute("SELECT tags FROM reel_card_tags WHERE card=?", (draft["id"],)).fetchone()[0])
        self.assertEqual(self.api("RenameTag",name=" #юмор ",newName="Юмор")["tags"], ["Клуб","Юмор"])
        self.assertEqual(draft_tags(), ["Юмор","Клуб"])
        with self.assertRaisesRegex(ValueError,"tag_exists"):
            self.api("RenameTag",name="юмор",newName="клуб")
        self.api("RenameTag",name="Юмор",newName="Скетч")
        self.api("RenameTag",name="Скетч",newName="Сцена")
        self.api("RenameTag",name="Скетч",newName="Сцена")  # retry
        self.assertEqual(self.api("ResolveTags",names=["ЮМОР","скетч","Сцена"])["resolved"],
                         {"ЮМОР":"Сцена","скетч":"Сцена","Сцена":"Сцена"})
        self.assertEqual(self.api("Update",id=ref["id"],tags=["Юмор","Клуб","Скетч"])["item"]["tags"],["Сцена","Клуб"])
        self.assertEqual(draft_tags(),["Сцена","Клуб"])
        self.api("DeleteTag",name="Сцена")
        self.api("DeleteTag",name="сцена")
        self.assertEqual(self.api("List")["items"][0]["tags"], ["Клуб"])
        self.assertEqual(draft_tags(), ["Клуб"])
        for operation, fields in [("RenameTag",{"name":"несуществующий","newName":"Бум"}),("DeleteTag",{"name":"x,y"})]:
            with self.assertRaises(ValueError):
                self.api(operation,**fields)
        self.assertEqual(self.api("ResolveTags",names=["Юмор","Скетч","Сцена","Актёр"])["resolved"],
                         {"Юмор":None,"Скетч":None,"Сцена":None,"Актёр":"Актёр"})
        self.assertEqual(prototypes.resolve_filter_tags(self.db,["Юмор","Скетч","КЛУБ","Независимая тема"]),
                         ["Клуб","Независимая тема"])
        self.assertNotIn("Независимая тема", self.api("Tags")["tags"])
        fresh = self.api("Create",url="https://instagram.com/reel/NewTagEdit/",tags=["Юмор","Клуб"])["item"]
        self.assertEqual(fresh["tags"],["Клуб"])
        self.api("CreateTag",name="Юмор")
        self.assertEqual(self.api("ResolveTags",names=["юмор","Скетч"])["resolved"],{"юмор":"Юмор","Скетч":None})
        # Source text, original URL and the draft remain untouched after catalogue changes.
        self.assertEqual(self.api("OpenDraft",id=ref["id"])["id"], draft["id"])

    def test_reel_module_accepts_only_instagram_without_destroying_other_sources(self):
        youtube = "https://www.youtube.com/shorts/ReelTest123"
        drive = "https://drive.google.com/file/d/example_1/view"
        for url in (youtube, "https://www.tiktok.com/@owner/video/1234567890123456789"):
            with self.subTest(url=url), self.assertRaises(ValueError):
                self.api("Create", url=url)
        self.api("Settings")
        self.db.execute("INSERT INTO reel_prototypes VALUES(?,?,?,?,?,'manual',1,?,NULL,NULL)",
                        ("legacy-short","youtube:ReelTest123",youtube,"Old Shorts","[]",prototypes.iso(self.day)))
        self.db.commit()
        self.assertEqual(self.api("List",suggestions=[{**self.scout(),"url":youtube}])["items"], [])
        self.assertEqual(self.db.execute("SELECT count(*) FROM reel_prototypes").fetchone()[0],1)
        self.assertIsNotNone(prototypes.canonical(drive,allow_drive=True))

    def test_drive_file_manual_only(self):
        first = self.api("Create", url="https://drive.google.com/open?id=example_1")["item"]
        self.assertEqual(first["url"], "https://drive.google.com/file/d/example_1/view")
        self.assertEqual(self.api("Create", url=first["url"])["item"]["id"], first["id"])
        for url in ("https://drive.google.com/drive/folders/example_1", "https://drive.google.com/open?id=a&id=b",
                    "https://drive.google.com.evil/file/d/example_1/view"):
            with self.assertRaises(ValueError):
                self.api("Create", url=url)
        self.assertIsNone(prototypes.canonical(first["url"]))

    def test_expiry_and_rediscovery(self):
        found = self.api("List", suggestions=[self.scout(code) for code in ("Save", "Manual", "Expire")])
        by_url = {item["url"].split("/")[-2]: item for item in found["items"]}
        self.api("Update", id=by_url["Save"]["id"], pinned=True, tags=["Отложено"])
        manual = self.api("Create", url=self.scout("Manual")["url"], title="Мой вариант")["item"]
        self.assertEqual(manual["id"], by_url["Manual"]["id"])
        self.assertEqual(manual["tags"], ["Хук"])
        self.assertEqual(len(self.api("List", days=29)["items"]), 3)
        self.api("Maintain", days=30)
        rows = self.api("List", days=31, suggestions=[{**self.scout("Expire"), "discoveredAt": "2026-12-31T00:00:00Z"}])["items"]
        self.assertEqual({item["id"] for item in rows}, {manual["id"], by_url["Save"]["id"]})
        self.assertTrue(all(item["expiresAt"] is None for item in rows))

    def test_deleted_references_and_housekeeping(self):
        row = self.api("List", suggestions=[self.scout()])["items"][0]
        self.api("Delete", id=row["id"])
        self.assertEqual(self.api("List", suggestions=[self.scout()])["items"], [])
        row = self.api("Create", url=row["url"])["item"]
        self.assertEqual(row["source"], "manual")
        self.assertEqual(self.api("List", days=150)["items"][0]["id"], row["id"])
        self.api("Retention", retentionDays=90)
        self.api("List", days=31, suggestions=[self.scout("Another")])
        self.assertEqual(len(self.api("List", days=60)["items"]), 2)
        self.api("Retention", days=60, retentionDays=30)
        self.assertEqual(len(self.api("List", days=60)["items"]), 1)
        with self.assertRaises(ValueError):
            self.api("Retention", retentionDays=0)

    def test_three_reels_and_observed_metrics_survive_refresh(self):
        stamp = prototypes.iso(self.day)
        three = [{**self.scout("Batch" + str(i)), "views": 3020, "likes": 700 + i, "comments": 0,
                  "shares": -1, "saves": True, "metricsObservedAt": stamp,
                  "publishedAt": "2026-11-30T18:00:00+03:00"} for i in range(3)]
        first = self.api("List", suggestions=three)["items"]
        self.assertEqual(len(first), 3)
        self.assertEqual(sorted(r["likes"] for r in first), [700, 701, 702])
        for r in first:
            self.assertEqual(r["metricsObservedAt"], stamp)
            self.assertEqual(r["publishedAt"], "2026-11-30T15:00:00.000Z")
            self.assertEqual(r["comments"], 0)
            for key in ("shares", "saves"):
                self.assertIsNone(r[key])
        self.api("Maintain", suggestions=three)
        stale = {**self.scout("Batch0"), "metricsObservedAt": "2026-11-30T20:00:00Z"}
        latest = self.api("List", days=1, suggestions=[stale, self.scout("Batch0")])["items"]
        self.assertEqual(first, latest)
        newer = {**three[0], "likes": None, "views": 12345,
                 "metricsObservedAt": prototypes.iso(self.day + dt.timedelta(hours=1))}
        row = next(r for r in self.api("List", days=1, suggestions=[newer])["items"] if "Batch0" in r["url"])
        self.assertEqual((row["views"],row["likes"]), (3020,700))

    def test_cover_backfill_preserves_metrics_and_owner_title(self):
        base = {**self.scout(), "metricsObservedAt": prototypes.iso(self.day), "sends": 0}
        row = self.api("List", suggestions=[base])["items"][0]
        self.api("Update", id=row["id"], title="Наш заголовок")
        cover = "https://picmany.com/i/thumb.jpg?u=public"
        update = {**base, "coverUrl": cover, "caption": "Подпись автора", "visualObservedAt": "2026-12-02T00:00:00Z"}
        revised = self.api("List", days=1, suggestions=[update])["items"][0]
        self.assertEqual((revised["coverUrl"], revised["caption"], revised["title"], revised["sends"]),
                         (cover, "Подпись автора", "Наш заголовок", 0))
        stale = {**base, "coverUrl": "https://picmany.com/i/old.jpg", "caption": "Старая подпись"}
        self.assertEqual(self.api("List", days=1, suggestions=[stale])["items"][0], revised)
        for invalid in ("https://picmany.com.evil/i/a", "https://picmany.com/not-image", "data:image/png;base64,demo"):
            self.assertIsNone(prototypes.cover_url(invalid))

    def test_metric_evidence_belongs_to_this_reel_or_author(self):
        sample = {**self.scout(), "author": "club", "metricsObservedAt": prototypes.iso(self.day)}
        for source, link in (("picmany", "https://picmany.com/club"), ("imginn", "https://imginn.com/p/Source1/"),
                             ("picmany", "https://picmany.com/reel/Source1")):
            item = self.api("List", suggestions=[{**sample, "metricSource": source, "metricSourceUrl": link}])["items"][0]
            self.assertEqual(item["metricSource"], source)
            self.assertEqual(item["metricSourceUrl"], link)
            self.db.execute("DELETE FROM reel_prototypes")
            self.db.commit()
        for link in ("https://picmany.com/else", "https://picmany.com.evil/club", "https://evil.test/#https://picmany.com/club",
                     "https://picmany.com/reel/Wrong", "https://picmany.com/club?q=other", "javascript:alert(1)"):
            self.assertEqual(self.api("List", suggestions=[{**sample, "metricSource": "picmany", "metricSourceUrl": link}])["items"], [])
        direct = self.api("List", suggestions=[sample])["items"][0]
        self.assertEqual(direct["metricSource"], "instagram")
        self.assertEqual(direct["metricSourceUrl"], direct["url"])

    def test_unverified_and_legacy_rows_are_not_recommended(self):
        sample = self.scout()
        for change in ({"comparison":None},{"views":1000},{"likes":None},{"likes":0},
                       {"comparison":{**sample["comparison"],"author":"someone.else"}}):
            self.assertEqual(self.api("List", suggestions=[{**sample,**change}])["items"], [])
        row=self.api("List",suggestions=[sample])["items"][0]
        self.db.execute("DELETE FROM reel_prototype_metrics")
        self.db.commit()
        self.assertEqual(self.api("List")["items"], [])
        self.api("Update",id=row["id"],pinned=True)
        self.assertIsNone(self.api("List")["items"][0]["comparison"])

    def test_intelligence_history_archive_and_verified_platforms(self):
        when = prototypes.iso(self.day)
        url = "https://www.instagram.com/reel/ReelTest123/"
        current = dict(original_url=url,platform="instagram",platform_video_id="ReelTest123",source_urls=[url],
                       evidence=[{"source_url":url,"excerpt":"QA"}],last_checked_at=when,author="club",published_at="2026-11-30",
                       metrics_source_url=url,views=234567,metrics_measured_at=None,metric_snapshots=[{"metric":"views","value":234567,"measured_at":None}],
                       virality_status="ranked",video_analysis_method="third_party_description")
        def entry(i):
            return dict(url=url,metricSource="live_web",title="Референс",tags=["Юмор"],discoveredAt=when,intelligence=i)
        self.assertEqual(self.api("List",suggestions=[entry({**current,"virality_status":"hypothesis"})])["items"],[])
        ref, = self.api("List", suggestions=[entry(current)])["items"]
        self.assertEqual(ref["publishedAt"],"2026-11-30")
        self.assertEqual(ref["views"],234567)
        self.assertIsNone(ref["likes"])
        self.assertIsNone(ref["metricsObservedAt"])
        self.assertNotIn("evidence",ref["intelligence"])
        self.assertEqual(ref["intelligence"]["production_status"],"Найден")
        self.assertEqual(self.api("Detail",id=ref["id"],review=True)["item"]["intelligence"]["production_status"],"На рассмотрении")
        self.api("Update",id=ref["id"],decision="deferred",tags=["Наш тег"])
        next_time = prototypes.iso(self.day + dt.timedelta(days=1))
        later = entry({**current,"last_checked_at":next_time,"views":345678,"metrics_measured_at":next_time,
                       "metric_snapshots":[{"metric":"views","value":345678,"measured_at":next_time}]})
        manual = self.api("Create",1,url="https://www.instagram.com/reel/Manual123/")["item"]
        for _ in range(2):
            recent, old = self.api("List",2,suggestions=[later])["items"]
            self.assertEqual(recent["id"],manual["id"])
            self.assertEqual((old["id"],old["decision"],old["tags"],old["views"]),(ref["id"],"deferred",["Наш тег"],345678))
        proof = self.api("Detail",id=ref["id"])["item"]["intelligence"]
        self.assertEqual(len(proof["metric_snapshots"]),2)
        self.assertEqual(proof["evidence"],current["evidence"])
        self.api("Delete",2,id=ref["id"])
        self.assertEqual([r["id"] for r in self.api("List",2,suggestions=[later])["items"]],[manual["id"]])

    def test_old_recommendations_keep_their_records_without_presenting_adaptations_as_originals(self):
        date = prototypes.iso(self.day)
        url = "https://www.instagram.com/reel/Legacy1/"
        intel=dict(original_url=url, platform="instagram", platform_video_id="Legacy1", source_urls=[url], author="fixture",
                   evidence=[{"fact":"original_joke_mechanism","source_url":url,"excerpt":"Each goodbye leads to another question."}],
                   last_checked_at=date, virality_status="confirmed_popular", video_analysis_method="transcript",
                   adaptation_title="Идея клуба",adaptation_description="Сцена в клубе")
        entry=dict(url=url,title="Идея клуба",caption="Сцена в клубе",tags=[],metricSource="live_web",discoveredAt=date,intelligence=intel)
        ref, = self.api("List",suggestions=[entry])["items"]
        self.assertEqual((ref["decision"],ref["title"],ref["caption"]),("unverified","Рилс @fixture","Each goodbye leads to another question."))
        self.api("Update",id=ref["id"],title="Моё название",pinned=True)
        saved, = self.api("List")["items"]
        self.assertEqual((saved["title"],saved["decision"]),("Моё название","active"))

    def test_scout_refresh_preserves_owned_fields(self):
        entry = self.api("List", suggestions=[self.scout()])["items"][0]
        self.api("Update", id=entry["id"], tags=["Субтитры"], title="Наше название")
        updated = self.api("List", days=1, suggestions=[{**self.scout(), "views": 22000, "metricsObservedAt":prototypes.iso(self.day+dt.timedelta(days=1))}])["items"][0]
        self.assertEqual(updated["title"], "Наше название")
        self.assertEqual(updated["tags"], ["Субтитры"])
        self.assertEqual(updated["views"], 22000)
        self.assertEqual(updated["createdAt"], entry["createdAt"])


if __name__ == "__main__":
    unittest.main()
