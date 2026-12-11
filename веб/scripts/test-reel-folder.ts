import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { handleStudio } from "../lib/studio-production/server";

async function test() {
  const root = await mkdtemp(path.join(os.tmpdir(), "vernatun-studio-"));
  const origin = "http://localhost:3100";
  Object.assign(process.env, {
    STUDIO_PRODUCTION_ROOT: root, STUDIO_REPO_ROOT: path.resolve(".."), STUDIO_MIN_FREE_BYTES: "0",
    STUDIO_ADMIN_SECRET: "studio-" + randomUUID(), STUDIO_ALLOWED_ORIGIN: origin,
  });
  delete process.env.GROWTH_ADMIN_SECRET;
  let cookie = "", csrf = "";
  async function req(method: string, endpoint: string, input?: unknown, headers: Record<string, string> = {}) {
    const parts = endpoint.split("?")[0].split("/");
    const raw = input instanceof Uint8Array;
    const body = raw ? new Uint8Array(input).buffer : input ? JSON.stringify(input) : undefined;
    return handleStudio(new Request(origin + "/api/studio-production/" + endpoint, { method,
      headers: { Origin: origin, "Content-Type": raw ? "application/octet-stream" : "application/json", Cookie: cookie, "X-Growth-CSRF": csrf, ...headers }, body,
    }), parts.map(decodeURIComponent));
  }
  async function ok(method: string, ep: string, body?: unknown) {
    const res = await req(method, ep, body);
    const data = await res.json();
    assert.equal(res.status, 200, ep + " " + JSON.stringify(data).slice(0,250));
    return data;
  }
  const base = "cards/test-reel";
  try {
    assert.equal((await ok("GET","session")).configured,true);
    const login = await req("POST","session",{secret:process.env.STUDIO_ADMIN_SECRET});
    assert.equal(login.status,200);
    cookie = login.headers.get("Set-Cookie")!.split(";")[0];
    csrf = (await login.json()).csrfToken;
    assert(cookie.startsWith("studio_production_session="));
    await ok("POST","cards",{id:"test-reel",format:"custom-reels",title:"Папка"});
    const url = "https://drive.google.com/drive/folders/folder-test";
    const importFolder = () => ok("POST",base+"/reel-folder",{requestId:randomUUID()});
    assert.deepEqual(await ok("GET","reel-folder"), {url:"",revision:0});
    assert.equal((await req("POST",base+"/reel-folder",{requestId:randomUUID()})).status,422);
    assert.equal((await req("PATCH","reel-folder",{url,revision:0},{"X-Growth-CSRF":""})).status,403);
    for (const invalid of ["https://drive.google.com/file/d/test/view", "https://other.example/drive/folders/test"])
      assert.equal((await req("PATCH","reel-folder",{url:invalid, revision:0})).status,422);
    const saved = await ok("PATCH","reel-folder",{url:url.replace("/folders/","/u/0/folders/")+"?usp=sharing", revision:0});
    assert.deepEqual(saved, {url,revision:1});
    assert.deepEqual(await ok("GET","reel-folder"),saved);
    assert.equal((await req("PATCH","reel-folder",{url:"",revision:0})).status,409);
    const first = await importFolder();
    assert.deepEqual(await importFolder(),first);
    const {driveFolders} = await ok("GET",base);
    assert.equal(driveFolders.length,1);
    assert.equal(driveFolders[0].id,first.id);
    assert.equal(driveFolders[0].url,url);
    assert.equal(driveFolders[0].role,"footage");
    for (const dir of ["failed","results"]) await mkdir(path.join(root,dir),{recursive:true});
    const command = {message:"Всё, теперь приступи к монтажу! Жду пилотную версию",requestId:randomUUID()};
    const cut = (await ok("POST",base+"/edit-chat",command)).turns[0];
    assert.equal(cut.montage,true);
    assert.equal(cut.status,"queued");
    assert.equal((await ok("POST",base+"/edit-chat",command)).turns[0].id,cut.id);
    const file = (id:string) => path.join(root,"queue",id+".json");
    const result = (id:string,type:string,data:unknown) => writeFile(path.join(root,"results",id+".json"),
      JSON.stringify({jobId:id,cardId:"test-reel",type,status:"succeeded",result:{data}}));
    await assert.rejects(readFile(file(cut.id)),{code:"ENOENT"});
    const files = ["video/mp4","image/jpeg","audio/mpeg"].map((mime,i)=>({id:"original_file_"+i,name:["clip.mp4","photo.jpg","voice.mp3"][i],mime}));
    await result(first.id,"drive_folder_scan",{files});
    await ok("GET",base);
    for (const item of files) {
      await assert.rejects(readFile(file(cut.id)),{code:"ENOENT"});
      const jobs = await Promise.all((await readdir(path.join(root,"queue"))).map(async n=>JSON.parse(await readFile(path.join(root,"queue",n),"utf8"))));
      const transfer = jobs.find(j=>j.context.assets?.[0]?.sourceDriveId===item.id);
      assert.equal(transfer.type,"drive_asset_import");
      const sha256 = String(files.indexOf(item)+1).repeat(64);
      await result(transfer.jobId,transfer.type,{asset:{name:item.name,mime:item.mime,size:42,sha256,metadata:{}},
        driveVideo:{storage:"google-drive",driveId:item.id,driveUrl:"https://drive.google.com/file/d/"+item.id+"/view",bytes:42,sha256,downloadVerified:true}});
      await ok("GET",base);
    }
    const packet = JSON.parse(await readFile(file(cut.id),"utf8"));
    assert.equal(packet.context.notes,command.message);
    assert.deepEqual(packet.context.assets.map((a:{role:string})=>a.role).sort(),["footage","footage","voice"]);
    const second = await ok("POST","cards",{format:"custom-reels",title:"Без файлов"});
    const route = "cards/"+second.id;
    const auto = (await ok("POST",route+"/edit-chat",{message:"смонтируй рилс",requestId:randomUUID()})).turns[0];
    const scan = (await ok("GET",route)).driveFolders[0];
    assert.equal(scan.url,url);
    await writeFile(path.join(root,"failed",scan.id+".json"),JSON.stringify({jobId:scan.id,cardId:second.id,type:"drive_folder_scan",
      status:"failed",error:{code:"drive_public_access",message:"Нет доступа к папке"}}));
    await ok("GET",route);
    const blocked = (await ok("GET",route+"/edit-chat")).turns[0];
    assert.equal(blocked.status,"waiting_material");
    assert.equal(blocked.error,"Нет доступа к папке");
    await assert.rejects(readFile(file(auto.id)),{code:"ENOENT"});
    const retry = (await ok("POST",route+"/edit-chat",{message:"Монтируй",requestId:randomUUID()})).turns.at(-1);
    await ok("POST",route+"/jobs/"+retry.id,{action:"cancel",requestId:randomUUID()});
    assert.equal((await ok("GET",route+"/edit-chat")).turns.at(-1).status,"cancelled");
    await assert.rejects(readFile(file(retry.id)),{code:"ENOENT"});

    assert.deepEqual(await ok("PATCH","reel-folder",{url:"",revision:1}),{url:"",revision:2});
    assert.equal((await req("POST",base+"/reel-folder",{requestId:randomUUID()})).status,422);
    console.log("Reels folder settings and import passed");
  } finally {
    await rm(root,{recursive:true,force:true});
  }
}
void test();
