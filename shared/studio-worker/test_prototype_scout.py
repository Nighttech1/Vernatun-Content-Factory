"""Regression coverage for real-search receipts, evidence policy, durable scheduling and ranking."""
import json
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

from intelligence_evidence import Rejected, confirms_count, iso, normalize
from intelligence_search import search
from intelligence_web import WebReceipt, clean_text, html_evidence, public_url, verify_sources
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
            "tags":["Дружба"],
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
    originals={c["original_url"].rstrip("/").split("/")[-1]:{"caption":"Saying goodbye to my Armenian family takes another hour."} for c in rows}
    return {"queries":["test fixture search"],"urls":list(pages),"opened":list(pages),"page_text":pages,"instagram_originals":originals}


class Evidence(unittest.TestCase):
    def setUp(self):
        self.settings=load_defaults(REPO)

    def check(self,c,tr=None):
        return normalize(c,self.settings,tr or trace([c]),TS,[])["intelligence"]

    def test_metrics_are_evidence_not_admission_thresholds(self):
        c=candidate(views=2)
        intel=self.check(c)
        self.assertEqual(intel["views"],2)
        self.assertIsNone(intel["shares"])
        self.assertEqual(self.check(candidate(views=None))["virality_status"],"ranked")
        c["metric_snapshots"][0]["value"]=300000
        self.assertIsNone(self.check(c)["views"])
        self.assertTrue(confirms_count("1.2M views","views",1200000))
        self.assertFalse(confirms_count("120K likes","views",120000))

    def test_only_instagram_reels(self):
        for url in ("https://www.youtube.com/shorts/ShortsTest1","https://www.tiktok.com/@foo/video/123456789",
                    "https://www.instagram.com/p/NotAReel/"):
            with self.subTest(url=url),self.assertRaises(Rejected):
                self.check({**candidate(),"original_url":url})

    def test_public_article_with_single_embedded_reel(self):
        c=candidate()
        u="https://example.com/arts/armenia"
        c["evidence"]=[{"fact":"armenian_context","source_url":u,"excerpt":"Armenian family"}]
        tr=trace([c])
        tr["page_text"][u]+=" "+c["original_url"]
        self.assertEqual(self.check(c,tr)["original_url"],c["original_url"])
        tr["page_text"][u]=tr["page_text"][u].replace("Abc123","abc123")
        with self.assertRaises(Rejected): self.check(c,tr)
        tr["page_text"][u]+=" "+c["original_url"]
        with self.assertRaises(Rejected): self.check(c,tr)

    def test_article_snippet_needs_exact_reel_even_if_quote_matches(self):
        c=candidate()
        source="https://example.com/editorial"
        c["evidence"]=[{"fact":"armenian_context","source_url":source,"excerpt":"Armenian family"}]
        c["metric_snapshots"]=[]
        tr={"urls":[source],"snippets":{source:["Armenian family"]},"opened":[]}
        with patch("intelligence_web.public_page",return_value=(c["original_url"],set())) as fetch:
            verify_sources([c],tr,lambda:None)
        fetch.assert_called_once()
        tr["instagram_originals"]=trace([c])["instagram_originals"]
        self.assertEqual(self.check(c,tr)["original_url"],c["original_url"])
        with patch("intelligence_web.public_page",side_effect=TimeoutError):
            verify_sources([c],tr,lambda:None)
        with self.assertRaises(Rejected): self.check(c,tr)

    def test_resolve_unknown_permalink_only_from_unique_verified_article_embed(self):
        source="https://example.com/editorial"
        quote="Armenian family in Yerevan"
        link="https://www.instagram.com/reel/Short_ABC-1/"
        embed='<blockquote data-instgrm-permalink="'+link+'?tracking=1"></blockquote>'
        unrelated='<iframe src="https://www.instagram.com/reel/Different_ID/embed/"></iframe>'
        cases=[
            (f"<p>{quote}</p>{embed}",True),
            (f"<p>{quote}</p>{embed}{embed}",True),
            (f"<p>{quote}</p>{embed}{unrelated}",False),
            (f"<p>{quote}</p>",False),
            ("<p>unrelated text</p>"+embed,False),
            (f'<p>{quote}</p><a href="https://example.org/?q={link}">site</a>',False),
            (f'<p>{quote}</p><iframe src="https://www.youtube.com/shorts/Short_ABC-1"></iframe>',False),
        ]
        for html,accepted in cases:
            with self.subTest(html=html):
                c={"original_url":None,"evidence":[{"fact":"armenian_context","excerpt":quote,"source_url":source}]}
                tr={"urls":[source],"snippets":{source:[quote+" "+link]},"opened":[]}
                with patch("intelligence_web.public_page",return_value=html_evidence(html)) as fetch:
                    verify_sources([c],tr,lambda:None)
                fetch.assert_called_once()
                if accepted:
                    tr["instagram_originals"]=trace([c])["instagram_originals"]
                    self.assertEqual(self.check(c,tr)["original_url"],link)
                else:
                    self.assertIsNone(c["original_url"])
                    with self.assertRaises(Rejected): self.check(c,tr)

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
        with patch("intelligence_search.model_json",side_effect=model) as call, patch("instagram_original.read_original",return_value=None):
            result,tr=search(Path("."),lambda:None,TS,settings,[],[])
        self.assertEqual(call.call_count,2)
        self.assertEqual((result["candidates"],tr["queries"]),([],["query 1"]))

    def test_instagram_shell_is_not_a_public_reel(self):
        from instagram_original import original_metadata
        code="DViXxJUidaq"
        html='<meta property="og:url" content="https://www.instagram.com/inter/reel/'+code+'/">' \
             '<meta property="al:ios:url" content="instagram://media?id=3846741564060194474">' \
             '<meta property="og:description" content="55K likes, 2,324 comments - inter on March 6, 2026: &quot;Armenian song&quot;.">'
        result=original_metadata(code,html)
        self.assertEqual((result["author"],result["published"],result["caption"]),("inter","2026-03-06","Armenian song"))
        self.assertEqual([(m["metric"],m["value"]) for m in result["counts"]],[("likes",55000),("comments",2324)])
        for body in ("<html>Log in</html>",html.replace(code,code.lower()),html.replace("4474","4473")):
            self.assertIsNone(original_metadata(code,body))
        c=candidate()
        tr=trace([c]); tr["instagram_originals"]={}
        with self.assertRaisesRegex(Rejected,"Instagram"): self.check(c,tr)

    def test_broad_format_and_optional_publication_date(self):
        c=candidate()
        c.update(adaptation_actor_count=50,duration_seconds=120,published_at=None)
        self.assertIsNone(self.check(c)["published_at"])

    def test_only_the_original_can_prove_the_topic_and_describe_the_video(self):
        c = candidate()
        result = normalize(c,self.settings,trace([c]),TS,[])
        self.assertEqual(result["caption"],"Saying goodbye to my Armenian family takes another hour.")
        proof = next(e for e in c["evidence"] if e["fact"]=="armenian_context")
        for excerpt in ("Funny skit #Armenian @ArmenianComedy", "General family comedy"):
            proof["excerpt"] = excerpt
            with self.assertRaises(Rejected):
                self.check(c)
        proof.update(excerpt="My Armenian family",source_url="https://www.instagram.com/reel/Another/")
        with self.assertRaises(Rejected):
            self.check(c)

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
        with patch("intelligence_web.public_page",return_value=("",set())) as verify:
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
        def find(*_, **kwargs):
            self.calls+=1
            if error: raise Failure(error)
            return {"candidates":rows,"source_checks":[],"shortfall_reason":None},trace(rows)
        run_scout(self.scout,self.root,lambda:None,find=find,now=ts)
        return read(self.scout/"status.json",{})

    def test_manual_order_single_favorite_no_duplicate(self):
        self.request()
        r=candidate()
        state=self.tick([r,r,candidate("Absent",views=None),candidate("Older",age=16*86400)])
        self.assertEqual((state["deliveredCount"],state["reserveCount"],state["hypothesisCount"],state["status"]),(3,0,0,"partial"))
        self.assertIn("Семья",read(self.scout/"reel-prototypes.json",[])[0]["tags"])
        self.tick();self.assertEqual(self.calls,1)
        self.request()
        state=self.tick([r,candidate("Newest")],ts=TS+600)
        self.assertEqual((state["updatedCount"],state["deliveredCount"]),(1,1))
        items=read(self.scout/"reel-prototypes.json",[])
        self.assertEqual([i["intelligence"]["platform_video_id"] for i in items],["Newest","Abc123","Older","Absent"])
        self.assertEqual(items[1]["discoveredAt"],iso(TS))
        self.assertEqual(len(items[1]["intelligence"]["metric_snapshots"]),2)

    def test_idle_recheck_updates_existing_card_even_when_the_gallery_excludes_its_code(self):
        from instagram_original import original_metadata
        code="DViXxJUidaq"
        self.request(); self.tick([candidate(code)])
        feed=self.scout/"reel-prototypes.json"
        rows=read(feed,[])
        rows[0]["intelligence"]["verification_status"]="source_link"
        other={"url":"https://www.youtube.com/shorts/"+code,"title":"Archived"}
        rows.append(other)
        atomic_json(feed,rows)
        atomic_json(self.cards/".prototype-exclusions.json",[code])
        html='<meta property="og:url" content="https://www.instagram.com/inter/reel/'+code+'/">' \
             '<meta property="al:ios:url" content="instagram://media?id=3846741564060194474">' \
             '<meta property="og:description" content="55K likes, 2,324 comments - inter on March 6, 2026: &quot;Armenian song&quot;.">'
        with patch("instagram_original.read_original",return_value=original_metadata(code,html)) as load:
            self.tick(ts=TS+10); self.tick(ts=TS+20)
        load.assert_called_once_with(code)
        updated=read(feed,[])
        self.assertEqual(len(updated),2)
        self.assertEqual(updated[1],other)
        self.assertEqual(updated[0]["intelligence"]["reference_id"],rows[0]["intelligence"]["reference_id"])
        self.assertEqual((updated[0]["author"],updated[0]["likes"],updated[0]["caption"]),("inter",55000,"Armenian song"))
        self.assertEqual(self.calls,1)

    def test_manual_and_scheduled_have_independent_targets(self):
        self.settings.update(target_count=2,schedule_days=[4,6])
        atomic_json(self.cards/".reels-intelligence-settings.json",self.settings)
        self.request();first=self.tick([candidate("One"),candidate("Two")])
        self.assertEqual(first["status"],"ready")
        scheduled=self.tick([candidate("Three")])
        self.assertEqual(scheduled["availableToday"],2)
        self.assertEqual((scheduled["deliveredCount"],scheduled["reserveCount"]),(1,0))
        self.assertEqual(len(read(self.scout/"reel-prototypes.json",[])),3)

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
