"""Regression coverage for real-search receipts, evidence policy, durable scheduling and ranking."""
import json
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

from intelligence_evidence import WEIGHTS, Rejected, confirms_count, iso, normalize
from intelligence_publishers import add_publisher_evidence, publisher_shorts
from intelligence_search import search
from intelligence_web import WebReceipt, clean_text, public_url, verify_sources
from prototype_scout import REPO, REQUEST, atomic_json, load_defaults, read, run_scout, schedule
from runtime import Failure, run

TS=datetime.fromisoformat("2026-12-03T08:00:00+00:00").timestamp()


def candidate(code="Abc123", *, views=120000, age=86400, measured=True):
    url="https://www.instagram.com/reel/"+code+"/"
    pub=iso(TS-age)
    measurement=iso(TS-60)
    facts={"published_at":"Published "+pub,"original_joke_mechanism":"Each goodbye sets off another question.",
           "armenian_context":"Saying goodbye to my Armenian family takes another hour.",
           "author":"Posted by clipmaker"}
    if measured:
        facts["measured_at"]="Measured "+measurement
    return {"original_url":url, "author":"clipmaker","published_at":pub,"published_at_precision":"datetime",
            "video_analysis_method":"transcript","original_joke_mechanism":"An endlessly renewed goodbye",
            **{k:k for k in ("adaptation_title","adaptation_description","hook","share_reason","difficulty_reason","location_type","humor_mechanism")},
            "tags":["Дружба"],"props":[],"adaptation_actor_count":1,"original_actor_count":None,"total_crew_count":1,
            "shooting_minutes":7,"duration_seconds":12,"cuts_count":0,"difficulty":1,"meme_insert_count":0,
            "camera_operator_required":False,"audio_required":False,"search_profile_ids":["R01"],
            "language":"en","draft_script":"00:00–00:02. Подними руку. 00:02–00:12. В ответ: «Уже ухожу!»",
            "shooting_steps":["Поставить камеру","Записать сцену"],
            "score_breakdown":{k:{"score":v,"reason":"Каждый жест двигает сюжет"} for k,v in WEIGHTS.items()},
            "metric_snapshots":[{"metric":"views","value":views,"source_url":url,"evidence_excerpt":f"{views:,} views",
                                "measured_at":measurement if measured else None}] if views is not None else [],
            "evidence":[{"fact":k,"source_url":url,"excerpt":v} for k,v in facts.items()]}


def trace(rows):
    pages={}
    for c in rows:
        for field in ("evidence","metric_snapshots","baseline_samples","trend_samples"):
            for row in c.get(field,[]):
                url=row["source_url"]
                pages[url]=pages.get(url,"")+" "+clean_text(row.get("excerpt") or row.get("evidence_excerpt"))
    return {"queries":["test fixture search"],"urls":list(pages),"opened":list(pages),"page_text":pages}


class Evidence(unittest.TestCase):
    def setUp(self):
        self.settings=load_defaults(REPO)

    def check(self,c,tr=None):
        return normalize(c,self.settings,tr or trace([c]),TS,[])["intelligence"]

    def test_verified_metrics_and_unknown_measurement(self):
        for measured,expected in ((True,"confirmed_viral"),(False,"confirmed_popular")):
            c=candidate(measured=measured)
            i=self.check(c)
            self.assertEqual(i["virality_status"],expected)
            self.assertEqual(i["metrics_measured_at"],c["metric_snapshots"][0]["measured_at"])
            self.assertIsNone(i["shares"])
        c=candidate()
        c["evidence"]=[e for e in c["evidence"] if e["fact"]!="measured_at"]
        self.assertEqual(self.check(c)["virality_status"],"confirmed_popular")

    def test_unseen_fact_and_fabricated_counter(self):
        c=candidate();tr=trace([c])
        tr["page_text"]={}
        with self.assertRaises(Rejected):
            self.check(c,tr)
        c["metric_snapshots"][0]["value"]=300000
        self.assertEqual(self.check(c)["virality_status"],"verified_topic")
        self.assertTrue(confirms_count("1.2M views","views",1200000))
        self.assertFalse(confirms_count("120K likes","views",120000))

    def test_publisher_evidence_is_scoped_to_the_exact_shorts_entry(self):
        c=candidate()
        url="https://www.youtube.com/shorts/ShortsTest1"
        feed="https://www.youtube.com/feeds/videos.xml?channel_id=UC_yoNMPdmbZFK-ctvNJ_2Kg"
        c["original_url"]=url
        for proof in [*c["evidence"],*c["metric_snapshots"]]:
            proof["source_url"]=feed
        source="\n".join([url,*[e["excerpt"] for e in c["evidence"]],c["metric_snapshots"][0]["evidence_excerpt"]])
        tr={"queries":["publisher"],"urls":[],"opened":[],"page_text":{}}
        add_publisher_evidence(tr,[{"url":url,"source_url":feed,"text":source}])
        intel=self.check(c,tr)
        self.assertEqual(intel["virality_status"],"confirmed_viral")
        self.assertEqual(intel["metric_snapshots"][0]["source_type"],"original_platform")
        c["original_url"]="https://www.youtube.com/shorts/ShortsTest2"
        add_publisher_evidence(tr,[{"url":c["original_url"],"source_url":feed,"text":"Another story"}])
        with self.assertRaises(Rejected):
            self.check(c,tr)

    def test_native_channel_check_reports_count_even_if_the_web_model_returns_empty(self):
        from io import BytesIO
        feed = b"""<feed xmlns="http://www.w3.org/2005/Atom" xmlns:yt="http://www.youtube.com/xml/schemas/2015">
        <author><uri>https://www.youtube.com/channel/UCexample</uri></author>
        <entry><link rel="alternate" href="https://www.youtube.com/shorts/ShortsTest1"/>
        <yt:videoId>ShortsTest1</yt:videoId><yt:channelId>UCexample</yt:channelId>
        <published>2026-12-01T00:00:00Z</published><title>Armenian original</title>
        <author><name>Creator</name></author></entry></feed>"""
        checks = []
        with patch("intelligence_publishers.CHANNELS", ["UCexample", "UCmissing"]), \
             patch("intelligence_publishers.configured_loopback_proxy", return_value="http://127.0.0.1:8123"), \
             patch("intelligence_publishers.build_opener") as opener:
            opener.return_value.open.side_effect = [BytesIO(feed), OSError("unavailable")]
            rows = publisher_shorts(self.settings, TS, set(), lambda: None, checks)
        self.assertEqual(opener.call_args.args[1].proxies, {"https": "http://127.0.0.1:8123"})
        self.assertEqual([(row["status"], row["eligibleCount"]) for row in checks], [("checked",1),("unavailable",0)])
        self.assertEqual([row["url"] for row in rows], ["https://www.youtube.com/shorts/ShortsTest1"])

    def test_budget_recovery_uses_no_further_web_queries(self):
        settings={**self.settings,"max_queries":1}
        def model(work,prompt,guard,**options):
            receipt=options.get("search_receipt")
            if receipt:
                for n in (1,2):
                    receipt.event(json.dumps({"type":"item.completed","item":{"id":str(n),"type":"web_search",
                        "action":{"type":"search","query":"query "+str(n),"sources":[{"url":"https://www.instagram.com/reel/QATopic/","snippet":"Armenian family"}]}}}))
            self.assertFalse(options.get("public_search"))
            self.assertIn("Armenian family",prompt)
            return {"candidates":[]}
        with patch("intelligence_search.model_json",side_effect=model) as call, patch("intelligence_search.publisher_shorts",return_value=[]):
            result,tr=search(Path("."),lambda:None,TS,settings,[],[])
        self.assertEqual(call.call_count,2)
        self.assertEqual((result["candidates"],tr["queries"]),([],["query 1"]))

    def test_mismatched_profile_and_claimed_video(self):
        for field,value in (("adaptation_actor_count",5),("video_analysis_method","full_video"),
                            ("original_url","https://localhost/test"),("duration_seconds",21)):
            with self.subTest(field=field),self.assertRaises(Rejected):
                self.check({**candidate(),field:value})

    def test_only_the_original_can_prove_the_topic_and_describe_the_video(self):
        c = candidate()
        result = normalize(c,self.settings,trace([c]),TS,[])
        self.assertEqual(result["caption"],"Each goodbye sets off another question.")
        self.assertNotEqual(result["title"],c["adaptation_title"])
        proof = next(e for e in c["evidence"] if e["fact"]=="armenian_context")
        for excerpt in ("Funny skit #Armenian @ArmenianComedy", "General family comedy"):
            proof["excerpt"] = excerpt
            with self.assertRaises(Rejected):
                self.check(c)
        proof.update(excerpt="My Armenian family",source_url="https://www.instagram.com/reel/Another/")
        with self.assertRaises(Rejected):
            self.check(c)

    def test_comparable_author_history(self):
        c=candidate(age=2*86400)
        for j in range(5):
            pub,measured=iso(TS-(10+j)*86400),iso(TS-(8+j)*86400)
            url=f"https://www.instagram.com/reel/Peer{j}/"
            c.setdefault("baseline_samples",[]).append({"original_url":url,"source_url":url,"views":10000,"author":"clipmaker",
                "published_at":pub,"measured_at":measured,"evidence_excerpt":f"clipmaker {pub} measured {measured} 10,000 views"})
        i=self.check(c)
        self.assertEqual((i["virality_status"],i["outlier_multiplier"]),("confirmed_viral",12))
        c["baseline_samples"][0]["measured_at"]=iso(TS-86400)
        i=self.check(c)
        self.assertEqual((i["virality_status"],i["outlier_multiplier"]),("confirmed_popular",None))

    def test_receipt_requires_completed_tool_action_not_assistant_claims(self):
        receipt=WebReceipt(1,["instagram"])
        def event(k,typ="web_search",q="find",id="w"):
            receipt.event(json.dumps({"type":k,"item":{"id":id,"type":typ,"action":{"type":"search","query":q}}}))
        event("item.completed","agent_message")
        event("item.started")
        with self.assertRaises(Failure):receipt.export()
        event("item.completed")
        self.assertEqual(receipt.export()["queries"],["find"])
        with self.assertRaises(Failure):event("item.started",q="another",id="x")
        for bad in ("https://127.0.0.1/me","https://a.apify.com/results","https://u:p@youtube.com/raw","http://example.com/"):
            self.assertIsNone(public_url(bad))

    def test_process_trace_actually_runs(self):
        with tempfile.TemporaryDirectory() as d:
            got=[]
            run(["/usr/bin/printf","one\ntwo\n"],Path(d),lambda:None,events=got.append)
            self.assertEqual(got,[b"one\n",b"two\n"])

    def test_genuine_receipt_without_matching_snippet_rechecks_public_page(self):
        c=candidate()
        tr={"urls":[c["original_url"]],"snippets":{},"opened":[]}
        with patch("intelligence_web.public_page",return_value="") as verify:
            verify_sources([c],tr,lambda:None)
        verify.assert_called_once()
        self.assertFalse(tr["opened"])
        with self.assertRaises(Rejected):self.check(c,tr)


class Runs(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name);self.scout=self.root/"scout";self.scout.mkdir()
        self.cards=self.root/"cards";self.cards.mkdir()
        self.settings=load_defaults(REPO)
        self.settings["schedule_days"]=[]
        atomic_json(self.cards/".reels-intelligence-settings.json",self.settings)
        self.calls=0

    def request(self):
        ident=str(uuid4())
        atomic_json(self.cards/REQUEST,{"requestId":ident,"requestedAt":iso(TS),"settings":self.settings,"tags":[]})
        return ident

    def tick(self, rows=(), *, ts=TS, error=None):
        def find(*_):
            self.calls+=1
            if error: raise Failure(error)
            return {"candidates":rows,"source_checks":[],"shortfall_reason":None},trace(rows)
        run_scout(self.scout,self.root,lambda:None,find=find,now=ts)
        return read(self.scout/"status.json",{})

    def test_manual_order_single_favorite_no_duplicate(self):
        self.request()
        r=candidate()
        state=self.tick([r,r,candidate("Absent",views=None),candidate("Older",age=16*86400)])
        self.assertEqual((state["deliveredCount"],state["reserveCount"],state["hypothesisCount"],state["status"]),(2,1,0,"partial"))
        self.assertEqual((state["popularCount"],state["thematicCount"]),(1,1))
        self.tick();self.assertEqual(self.calls,1)
        self.request()
        state=self.tick([r,candidate("Newest")],ts=TS+600)
        self.assertEqual((state["updatedCount"],state["deliveredCount"]),(1,1))
        items=read(self.scout/"reel-prototypes.json",[])
        self.assertEqual([i["intelligence"]["platform_video_id"] for i in items],["Newest","Abc123","Absent"])
        self.assertEqual(items[1]["discoveredAt"],iso(TS))
        self.assertEqual(len(items[1]["intelligence"]["metric_snapshots"]),2)

    def test_manual_and_scheduled_share_daily_limit(self):
        self.settings.update(target_count=2,schedule_days=[4,6])
        atomic_json(self.cards/".reels-intelligence-settings.json",self.settings)
        self.request();first=self.tick([candidate("One"),candidate("Two")])
        self.assertEqual(first["status"],"ready")
        scheduled=self.tick([candidate("Three")])
        self.assertEqual(scheduled["availableToday"],0)
        self.assertEqual((scheduled["deliveredCount"],scheduled["reserveCount"]),(0,1))
        self.assertIn("сутки",scheduled["reason"])
        self.assertEqual(len(read(self.scout/"reel-prototypes.json",[])),2)

    def test_failure_keeps_last_success_and_feed(self):
        self.request();first=self.tick([candidate()])
        self.request();failed=self.tick(error="auth_required",ts=TS+200)
        self.assertEqual(failed["lastSuccessAt"],first["lastSuccessAt"])
        self.assertEqual(failed["status"],"auth_required")
        self.assertEqual(len(read(self.scout/"reel-prototypes.json",[])),1)

    def test_scheduler_daily_pause_and_retry(self):
        self.settings["schedule_days"]=[4,6]
        atomic_json(self.cards/".reels-intelligence-settings.json",self.settings)
        self.assertIsNone(schedule(TS-2*3600,self.settings)[0])
        s=self.tick(error="quota")
        self.assertEqual(s["status"],"retrying")
        self.tick(ts=TS+100);self.assertEqual(self.calls,1)
        s=self.tick(ts=TS+1000)
        self.assertEqual((s["status"],s["requestId"]),("empty","scheduled-2026-12-03"))
        self.tick(ts=TS+2000);self.assertEqual(self.calls,2)

    def test_journal_replay_after_partial_filesystem_failure(self):
        id=self.request()
        from prototype_scout import atomic_json as write
        def fail(path,data):
            if path.name=="intelligence-runs.json":raise OSError("simulated crash")
            write(path,data)
        with patch("prototype_scout.atomic_json",side_effect=fail),self.assertRaises(OSError):
            self.tick([candidate()])
        self.tick()
        self.assertEqual(self.calls,1)
        self.assertEqual(len(read(self.scout/"reel-prototypes.json",[])),1)
        self.assertEqual(read(self.scout/"intelligence-runs.json",[])[0]["runId"],id)
