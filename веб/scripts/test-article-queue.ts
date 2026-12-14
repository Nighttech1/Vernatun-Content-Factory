import assert from "node:assert/strict";
import {mkdtemp,writeFile,rm,mkdir,symlink} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {randomUUID,createHash} from "node:crypto";
import {handleStudio} from "../lib/studio-production/server";

async function test(){
  const root=await mkdtemp(path.join(tmpdir(),"factory-articles-"));
  const origin="http://localhost:3100",secret=randomUUID(),id="V-202612-ART-1401";
  const dir=path.join(root,"articles",id);
  Object.assign(process.env,{STUDIO_ADMIN_SECRET:secret,STUDIO_ALLOWED_ORIGIN:origin,STUDIO_PRODUCTION_ROOT:root,
    STUDIO_REPO_ROOT:path.resolve(".."),VERNATUN_ARTICLES_DIR:path.dirname(dir),VERNATUN_PUBLIC_DEVELOPMENT:"1"});
  let cookie="";
  function req(part:string,data?:object){
    return handleStudio(new Request(origin+"/api/studio-production/"+part,{method:data?"POST":"GET",headers:{
      Origin:origin,Cookie:cookie,"Content-Type":"application/json"},body:data?JSON.stringify(data):undefined}),part.split("/"));
  }
  async function login(data:object){
    const result=await req("session",data);
    assert.equal(result.status,200);
    cookie=result.headers.get("set-cookie")!.split(";")[0];
  }
  try {
    assert.equal((await req("articles")).status,401);
    await login({publicDevelopment:true});
    assert.equal((await req("articles")).status,401);
    await login({secret});
    await mkdir(path.join(dir,"media"),{recursive:true});
    await symlink(dir,path.join(root,"articles","V-202612-ART-1402"));
    const meta={id,title:"Первая статья",tag:"Путешествия",question:"Что привезти из Гюмри?"};
    await writeFile(path.join(dir,"meta.json"),JSON.stringify(meta));
    const planned=await (await req("articles")).json();
    assert.equal(planned.rows.length,1);
    assert.equal(planned.rows[0].status,"Запланирована");
    const post={...meta,revision:2,reviewedByEditor:true,blocks:[{type:"p",text:"Введение"},
      {type:"image",url:"media/p.jpg",alt:"Гюмри"},{type:"p",text:"Заключение"}]};
    const bytes=JSON.stringify(post),hash=createHash("sha256").update(bytes).digest("hex");
    const publish=(key:string,data:object)=>writeFile(path.join(dir,key+".json"),JSON.stringify(data));
    await publish("article",post);
    await publish("decision-2",{hash:"stale",id,revision:2,action:"approve"});
    await publish("telegram-2",{hash,url:"https://t.me/mosarmclub/123"});
    await publish("vc-2",{hash,url:"https://example.org"});
    await publish("site-2",{hash:"stale",url:"https://vernatunspeakclub.com/articles/test"});
    const row=async()=>(await (await req("articles")).json()).rows[0];
    assert.equal((await row()).status,"На согласовании");
    await publish("decision-2",{hash,id,revision:2,action:"changes",comment:"Private feedback"});
    assert.equal((await row()).status,"На доработке");
    await publish("decision-2",{hash,id,revision:2,action:"approve"});
    const result=await row();
    assert.equal(result.status,"Одобрена");
    assert.deepEqual(result.links,{telegram:"https://t.me/mosarmclub/123"});
    const ep="articles/"+id+"/"+hash;
    assert.equal((await req("articles/"+id+"/"+planned.rows[0].hash)).status,404);
    assert.equal((await req("articles/../"+hash)).status,404);
    await publish("syndication-2",{hash,vc:{state:"ready_for_import",file:"vc-2.html"}});
    await writeFile(path.join(dir,"vc-2.html"),"sample");
    assert.equal((await req(ep+"/vc")).status,404);
    await publish("site-2",{hash,url:"https://vernatunspeakclub.com/articles/test"});
    assert.match((await req(ep+"/vc")).headers.get("content-disposition")!,/^attachment/);
    const detail=await req(ep);
    assert.match(detail.headers.get("cache-control")!,/no-store/);
    assert.deepEqual((await detail.json()).blocks.map((b:{type:string})=>b.type),["p","image","p"]);
    const photo=path.join(dir,"media","p.jpg");
    await symlink(path.join(dir,"article.json"),photo);
    assert.equal((await req(ep+"/1")).status,404);
    await rm(photo);
    await writeFile(photo,Buffer.from([255,216,255,255]));
    assert.equal((await req(ep+"/1")).headers.get("content-type"),"image/jpeg");
    await login({publicDevelopment:true});
    assert.equal((await req(ep+"/1")).status,401);
    assert.equal((await req(ep)).status,401);
    console.log("OK Studio articles: owner access, plan, draft, revision, feedback, receipts, media, no development disclosure");
  } finally { await rm(root,{recursive:true,force:true}); }
}
void test();
