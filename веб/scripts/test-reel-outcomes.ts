import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {randomBytes,randomUUID} from "node:crypto";
import {mkdtemp,rm,writeFile} from "node:fs/promises";
import path from "node:path";
import {tmpdir} from "node:os";
import {getWorkspaceStore} from "../lib/growth-center/workspace-store";
import {recordAnalyticsEvents,readWeekOldReelMeasurements} from "../lib/growth-center/analytics-store";
import {handleStudio} from "../lib/studio-production/server";
import {suggestReelProfiles} from "../lib/studio-production/intelligence-outcomes";
import type {Outcomes,Measured} from "../lib/studio-production/intelligence-outcome-model";

async function main() {
  const dir=await mkdtemp(path.join(tmpdir(),"vernatun-outcomes-")), origin="https://localhost:3443";
  const studio=path.join(dir,"studio");
  Object.assign(process.env,{STUDIO_PRODUCTION_ROOT:studio,STUDIO_REPO_ROOT:path.resolve(".."),GROWTH_WORKSPACE_DATA_DIR:dir,
    GROWTH_EDITORIAL_SYNC:"0",STUDIO_ADMIN_SECRET:randomBytes(32).toString("hex"),STUDIO_ALLOWED_ORIGIN:origin,IG_USER_ID:"101"});
  const route=["intelligence","outcomes"],url=origin+"/api/studio-production/intelligence/outcomes";
  try {
    assert.equal((await handleStudio(new Request(url),route)).status,401);
    const session=await handleStudio(new Request(origin+"/api/studio-production/session",{method:"POST",
      headers:{Origin:origin,"Content-Type":"application/json"},body:JSON.stringify({secret:process.env.STUDIO_ADMIN_SECRET})}),["session"]);
    assert.equal(session.status,200);
    const cookie=session.headers.get("set-cookie")!.split(";")[0];
    const {csrfToken}=await session.json();
    const headers={Origin:origin,Cookie:cookie,"X-Growth-CSRF":csrfToken,"Content-Type":"application/json"};
    const read=async()=>{
      const response=await handleStudio(new Request(url,{headers}),route);
      assert.equal(response.status,200);
      return await response.json() as Outcomes;
    };
    const store=getWorkspaceStore();
    const initial=await store.read(), card=initial.cards[0].id,shortcode="Outcome-A";
    const publishedAt="2026-10-10";
    const publish=async(cardId:string)=>{
      await store.mutate({type:"update_card",cardId,expectedRevision:(await store.read()).revision,
        requestId:randomUUID(),patch:{publication:{url:"https://www.instagram.com/reel/"+shortcode+"/",publishedAt}}});
    };
    await publish(card);
    execFileSync("python3",["-c",`
import json,sqlite3,sys
db=sqlite3.connect(sys.argv[1])
db.execute("INSERT INTO reel_story_sources VALUES (?,?,?,?)",(sys.argv[2],"ref-a",json.dumps({"tags":["Мем"],"search_profile_ids":["R03"],"original_url":"https://www.instagram.com/reel/Source-A/"}),2))
for n in (1,2,3):
    stamp="2026-10-09T10:00:00+00:00" if n<3 else "2026-10-11T12:00:00+00:00"
    db.execute("INSERT INTO reel_story_versions(card,version,script,created,approved) VALUES(?,?,?,?,?)",(sys.argv[2],n,"сценарий",stamp,stamp))
db.commit()`,path.join(studio,"web/studio.sqlite3"),card]);
    const stamp="2026-10-17T20:59:59.000Z";
    await recordAnalyticsEvents("instagram",[
      {id:"before",at:"2026-10-16T20:59:59.000Z",kind:"mediaSnapshot",contentId:shortcode,publishedDay:publishedAt,metrics:{sends:900,reach:999}},
      {id:"match",at:stamp,kind:"mediaSnapshot",contentId:shortcode,publishedDay:publishedAt,metrics:{sends:0,reach:80}},
      {id:"after",at:"2026-10-17T21:00:00.000Z",kind:"mediaSnapshot",contentId:shortcode,publishedDay:publishedAt,metrics:{sends:1000,reach:900}},
      {id:"later-public",at:"2026-10-17T20:59:59.999Z",kind:"mediaSnapshot",contentId:shortcode,publishedDay:publishedAt,metrics:{publicViews:300}},
      {id:"mismatch",at:"2026-10-17T20:59:59.500Z",kind:"mediaSnapshot",contentId:shortcode,publishedDay:"2026-10-08",metrics:{sends:555,reach:200}},
    ],dir,new Date("2026-10-20"));
    assert.deepEqual(await readWeekOldReelMeasurements({[shortcode]:publishedAt},dir),{[shortcode]:{measuredAt:stamp,sends:0,reach:80}});
    await writeFile(path.join(dir,"instagram-media-101.json"),JSON.stringify({status:"ready",records:{[shortcode]:{
      measuredAt:stamp,views:120,reach:80,sends:0,shares:7,reposts:null}},attemptedAt:stamp}));
    const [row]=(await read()).rows;
    assert.equal(row.reference,"ref-a");assert.equal(row.measurement?.sends,0);assert.equal(row.measurement?.reposts,null);
    assert.deepEqual(row.versions,[2,1]);assert.equal(row.version,null);
    const choose=(version:number)=>handleStudio(new Request(url,{method:"POST",headers,body:JSON.stringify({card,shortcode,version})}),route);
    assert.equal((await choose(3)).status,409);
    assert.equal((await choose(1)).status,200);assert.equal((await choose(1)).status,200);
    assert.equal((await choose(2)).status,409);
    assert.equal((await read()).rows[0].version,1);
    await publish(initial.cards[1].id);
    const conflict=await read();assert.equal(conflict.rows.length,0);assert.equal(conflict.conflicting,1);
    const rows=Array.from({length:10},(_,i)=>({...row,shortcode:"sample-"+i,version:1,tags:i<5?["Мем"]:[],profiles:[]}));
    const weekly:Record<string,Measured>={};
    rows.forEach((r,i)=>{weekly[r.shortcode]={measuredAt:stamp,reach:100,sends:i===0?1000:1};});
    assert.equal(suggestReelProfiles(rows,weekly).length,0,"one outlier cannot trigger advice");
    rows.slice(0,5).forEach(r=>{weekly[r.shortcode].sends=4;});
    assert.deepEqual(suggestReelProfiles(rows,weekly),[{group:"Мем",metric:"sends",sample:5,baseline:5,rate:40,otherRate:10}]);
    weekly[rows[2].shortcode].reach=null;
    assert.equal(suggestReelProfiles(rows,weekly).length,0,"absent reach is unknown");
    console.log("PASS outcomes API authentication, real publication/source links, version confirmation, deduplication, 7-day Moscow age, zero vs missing and independent cohorts.");
  }finally{await rm(dir,{recursive:true,force:true});}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
