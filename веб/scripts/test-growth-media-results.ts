import { strict as assert } from "node:assert";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { combinePublications } from "../lib/growth-center/publication-register";
import { instagramPostKey } from "../lib/growth-center/media-results";
import { collectMediaResults, mediaReader, readMediaResults, saveInsightsInterval } from "../lib/growth-center/media-results-server";

async function main() {
  assert.equal(instagramPostKey("https://www.instagram.com/mosarmclub/reel/Real-ID/?igsh=foo"), "Real-ID");
  assert.equal(instagramPostKey("https://instagram.com.evil.example/p/fake/"), null);
  assert.equal(instagramPostKey("https://someone@instagram.com/p/fake/"), null);
  const requests: (string | undefined)[] = [];
  const stamp = "2026-11-30T12:00:00.000Z";
  const planned = {code:"One",date:"2026-11-01",status:"published",format:"REL",title:"Pilot",accounts:["mosarmclub"]};
  const baseline = {measuredAt:stamp,postCount:2,followers:null,posts:[
    {...planned,moduleId:"custom-reels",likes:0,comments:null,views:1186,viewsAt:"2026-11-28T12:00:00Z"},
    {...planned,code:"Two",moduleId:"aesthetic-graphics",likes:12,comments:1,views:null},
  ]};
  const merged = combinePublications([planned,{...planned,accounts:["mosarmclub.vibe"],analyticsId:"test",
    snapshot:{videoPlayCount:1949,at:"2026-11-27T12:00:00Z",likesCount:9,commentsCount:2}}],baseline);
  assert.equal(merged.length,2);
  assert.equal(merged[1].format,"PHOTO");
  assert.deepEqual(merged[0].accounts,["mosarmclub","mosarmclub.vibe"]);
  assert.equal(merged[0].analyticsId,"test");
  assert.equal(merged[0].snapshot?.videoPlayCount,1949);
  assert.equal(merged[0].snapshot?.publicViews,1186);
  assert.equal(merged[0].snapshot?.likesCount,0);
  assert.equal(merged[0].snapshot?.commentsCount,2);
  assert.equal(merged[0].snapshot?.measuredAtByField?.videoPlayCount,"2026-11-27T12:00:00Z");
  assert.equal(merged[0].snapshot?.measuredAtByField?.publicViews,"2026-11-28T12:00:00Z");
  const graph = {intervalMinutes:60,status:"ready",attemptedAt:stamp,username:"mosarmclub",
    records:{Three:{publishedDay:"2026-11-02",observedFormat:"carousel-engine",measuredAt:stamp,
      views:8,likes:2,reposts:null,saves:null}}} as const;
  assert.equal(combinePublications([],baseline,graph).length,2);
  assert.equal(combinePublications([],baseline,{...graph,username:"mosarmclub.vibe"})[2].format,"CAR");
  const records = await collectMediaResults(new Set(["Real-ID", "unmatched"]), async after => {
    requests.push(after);
    if (!after) return { data: [{ permalink: "https://www.instagram.com/p/Other/", like_count: 55 }], paging: { next: "https://other.example/ignore", cursors: { after:"page2" } } };
    return { data: [{ permalink: "https://instagram.com/p/Real-ID/", like_count: 0, total_views_count: 88, saved_count: 1 }] };
  }, stamp);
  assert.deepEqual(requests, [undefined, "page2"]);
  assert.deepEqual(Object.keys(records), ["Real-ID"]);
  assert.deepEqual(records["Real-ID"], { likes: 0, views: 88, saves: 1, reposts: null, measuredAt: stamp });
  const feed = await collectMediaResults(new Set(["Tracked"]), async cursor => cursor
    ? {data:[{permalink:"https://instagram.com/p/Tracked/", like_count:3}]}
    : {data:[
        {permalink:"https://instagram.com/reel/Autofound/", media_type:"VIDEO", media_product_type:"REELS",timestamp:"2026-11-29T21:01:00Z"},
        {permalink:"https://instagram.com/p/Album/", media_type:"CAROUSEL_ALBUM"},
        {permalink:"https://instagram.com/p/Unclassified/", media_type:"IMAGE"}],
        paging:{next:"present",cursors:{after:"next"}}},stamp,undefined,true);
  assert.deepEqual(Object.keys(feed),["Autofound","Album","Tracked"]);
  assert.equal(feed.Autofound.publishedDay,"2026-11-30");
  assert.equal(feed.Autofound.observedFormat,"custom-reels");
  assert.equal(feed.Album.observedFormat,"carousel-engine");
  await assert.rejects(() => collectMediaResults(new Set(["missing"]), async () => ({ data: [], paging: { next: "same", cursors: {after:"cycle"} } }), stamp));
  for (const host of ["graph.instagram.com", "graph.facebook.com"] as const) {
    const calls: string[] = [];
    const reader = mediaReader(host, "120", "v27.0", "fixture", async input => {
      const url = new URL(String(input));
      assert.equal(url.host, host);
      if (url.pathname.endsWith("/media")) {
        assert.equal(url.searchParams.get("fields"), "id,permalink,like_count,media_type,media_product_type,timestamp,comments_count,caption");
        return Response.json({ data: [{ id: "43", permalink: "https://instagram.com/p/Photo/", like_count: 12 },
          { id: "44", permalink: "https://instagram.com/p/Album/", like_count: 17 }] });
      }
      if (!url.pathname.endsWith("/insights")) {
        assert.equal(host, "graph.facebook.com");
        return Response.json({ error: { code: 100 } }, { status: 400 });
      }
      const metric = url.searchParams.get("metric");
      calls.push(String(metric));
      if (url.pathname.includes("/43/") && metric === "views,saved,shares,reach") {
        return Response.json({ data: [{ name: "views", values: [{ value: 110 }] }, { name:"saved", values: [{value:2}] }, { name:"shares", values: [{value:7}] }, {name:"reach",values:[{value:65}] }] });
      }
      if (metric === "saved") return Response.json({ data: [{ name: "saved", values: [{ value: 0 }] }] });
      return Response.json({ error: { code: 100 } }, { status: 400 });
    });
    const observed = await collectMediaResults(new Set(["Photo", "Album"]), reader.page, stamp, reader.enrich);
    assert.deepEqual(observed.Photo, { measuredAt:stamp, likes:12, views:110, saves:2, reposts:null, shares:7, reach:65 });
    assert.deepEqual(observed.Album, { measuredAt:stamp, likes:17, views:null, saves:0, reposts:null });
    assert.deepEqual(calls, ["views,saved,shares,reach", "views,saved,shares,reach", "views", "saved", "shares", "reach"]);
  }
  const dir = await mkdtemp(path.join(tmpdir(), "verna-ig-settings-"));
  process.env.GROWTH_WORKSPACE_DATA_DIR = dir;
  try {
    assert.equal((await readMediaResults()).intervalMinutes, 60);
    await saveInsightsInterval(360);
    assert.equal((await readMediaResults()).intervalMinutes, 360);
    console.log("Growth media: URL matching, pagination, absent vs zero metrics, cursor cycle and settings persistence passed.");
  } finally { await rm(dir, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
