import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { handleStudio } from "../lib/studio-production/server";
import type { ProductionCard, ProductionJob } from "../lib/studio-production/server-contract";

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
  async function detail(): Promise<ProductionCard> { return ok("GET", base); }
  const mutate = (job: ProductionJob, action: string, extra: object = {}) => ok("POST",base + "/jobs/" + job.id, { action, requestId:randomUUID(),...extra });
  async function terminal(j: ProductionJob, result: Record<string, unknown> = {}, artifacts: {name:string;mimeType:string;driveVideo?:object}[] = []) {
    await mkdir(path.join(root,"results"),{recursive:true});
    await writeFile(path.join(root,"results",j.id + ".json"), JSON.stringify({jobId:j.id,cardId:"test-reel",type:j.type,status:"succeeded",result:{data:result},artifacts}));
  }
  try {
    assert.equal((await req("GET","cards")).status,401);
    assert.equal((await req("GET", base + "/edit-chat")).status, 401);
    assert.equal((await req("GET", "prototypes")).status, 401);
    assert.equal((await ok("GET","session")).configured,true);
    assert.equal((await ok("POST","session",{resume:true})).authenticated,false);
    const login = await req("POST","session",{secret:process.env.STUDIO_ADMIN_SECRET});
    assert.equal(login.status,200);
    cookie = login.headers.get("Set-Cookie")!.split(";")[0];
    csrf = (await login.json()).csrfToken;
    assert(cookie.startsWith("studio_production_session="));
    assert.equal((await ok("POST","session",{resume:true})).authenticated,true);
    const intel = await ok("GET","intelligence/settings");
    assert.equal(intel.profiles.length,15);
    const configChange = {expectedRevision:intel.revision,settings:{target_count:4}};
    assert.equal((await req("PATCH","intelligence/settings",configChange,{"X-Growth-CSRF":""})).status,403);
    assert.equal((await ok("PATCH","intelligence/settings",configChange)).target_count,4);
    assert.equal((await req("PATCH","intelligence/settings",configChange)).status,409);
    const search = {requestId:randomUUID(),profile_ids:["R01"],overrides:{target_count:2}};
    assert.equal((await req("POST","intelligence/runs",search,{"X-Growth-CSRF":""})).status,403);
    assert.equal((await ok("POST","intelligence/runs",search)).state,"queued");
    assert.equal((await ok("POST","intelligence/runs",search)).state,"existing");
    assert.equal((await ok("GET","intelligence/runs")).pending.requestId,search.requestId);
    const {formats}: {formats: {id: string; stages: {id: string}[]}[]} = await ok("GET","catalog");
    const shorts = formats.find(f => f.id === "youtube-shorts");
    assert.ok(shorts?.stages.some(stage => stage.id === "reel_render"));
    for (const retired of ["posters","word-cards"]) {
      assert.ok(!formats.some(f => f.id === retired));
      assert.equal((await req("POST","cards",{title:"Архив",format:retired})).status,422);
    }
    const short = await ok("POST","cards",{title:"Вертикальное видео",format:"youtube-shorts"});
    assert.equal(short.format, "youtube-shorts");
    assert.deepEqual((await ok("GET","cards/" + short.id + "/edit-chat")).turns, []);
    assert.equal((await ok("GET","cards/" + short.id + "/shoot-plan")).revision, 0);
    assert.deepEqual((await ok("GET","cards?format=youtube-shorts")).cards.map((row: {id: string}) => row.id), [short.id]);
    const linked = {url:"https://instagram.com/reel/fixture_123/?igsh=private", tags:["Хук"]};
    assert.equal((await req("POST", "prototypes", linked, {"X-Growth-CSRF":""})).status, 403);
    assert.equal((await req("POST", "prototypes", {...linked, source:"scout"})).status, 422);
    assert.equal((await req("POST","prototypes/tags",{name:"Музыка"},{"X-Growth-CSRF":""})).status,403);
    assert.equal((await ok("POST","prototypes/tags",{name:"Музыка"})).tag,"Музыка");
    assert.equal((await ok("POST","prototypes/tags",{name:"#музыка"})).tag,"Музыка");
    assert.equal((await req("PATCH","prototypes/tags",{name:"Музыка",newName:"Звук"},{"X-Growth-CSRF":""})).status,403);
    assert.equal((await req("DELETE","prototypes/tags",{name:"Музыка"},{"X-Growth-CSRF":""})).status,403);
    assert.equal((await req("POST","prototypes/tags/resolve",{names:["Съёмка"]},{"X-Growth-CSRF":""})).status,403);
    assert.equal((await req("PATCH","prototypes/tags",{name:"Музыка",newName:"x,y"})).status,422);
    assert.equal((await ok("GET","prototypes/settings")).retentionDays,30);
    const ref = (await ok("POST", "prototypes", linked)).item;
    assert.equal(ref.url, "https://www.instagram.com/reel/fixture_123/");
    assert.equal((await ok("PATCH", "prototypes/"+ref.id, {tags:["Монтаж"]})).item.tags[0], "Монтаж");
    await mkdir(path.join(root, "scout"), {recursive:true});
    await writeFile(path.join(root, "scout", "reel-prototypes.json"), JSON.stringify([
      {...linked, url:"https://instagram.com/reel/scouted-1/", discoveredAt:new Date().toISOString(), metricsObservedAt:new Date().toISOString(), views:5200, likes:240, author:"club", comparison:{version:1,author:"club",sampleSize:8,medianViews:1500,medianLikes:70}}
    ]));
    const refs = await ok("GET", "prototypes");
    assert.equal(refs.items.find((row: {source: string}) => row.source === "scout").views, 5200);
    assert.equal(refs.retentionDays, 30);
    assert.deepEqual(new Set(refs.tags),new Set(["Хук","Монтаж","Музыка"]));
    const linkedCard = "prototype-" + ref.id;
    await ok("POST", "cards", {id:linkedCard, format:"custom-reels", title:"Наша версия", brief:"Правки владельца"});
    const openDraft = (id:string) => ok("POST", "prototypes/"+id+"/draft", {});
    const [opened, reopened] = await Promise.all([openDraft(ref.id),openDraft(ref.id)]);
    assert.deepEqual(opened, {id:linkedCard,title:"Наша версия"});
    assert.deepEqual(reopened, opened);
    assert.equal((await ok("GET","cards/"+opened.id)).prototype.url, ref.url);
    const editChat = "cards/" + linkedCard + "/edit-chat";
    assert.deepEqual((await ok("GET", editChat)).turns, []);
    const message = { message: "Как смонтировать начало?", referenceId: ref.id, requestId: randomUUID(), time: 1.25 };
    assert.equal((await req("POST", editChat, message, {"X-Growth-CSRF":""})).status, 403);
    assert.equal((await req("POST", editChat, {...message, assetId:randomUUID()})).status, 422);
    const [turn] = (await ok("POST", editChat, message)).turns;
    assert.equal(turn.status, "queued");
    assert.equal(turn.referenceId, ref.id);
    assert.equal(turn.time, 1.25);
    assert.equal((await ok("POST", editChat, message)).turns.length, 1);
    assert.equal((await req("POST", editChat, {...message,time:4})).status, 409);
    assert.equal((await ok("GET", "cards/"+linkedCard)).jobs.length, 0);
    const append = (reply:string) => ok("POST", "prototypes/"+ref.id+"/brief", {reply});
    const [first, second] = await Promise.all([append("Хук А"), append("Хук Б")]);
    assert(first.appended && second.appended);
    assert.equal((await append("Хук А")).appended, false);
    const edited = (await ok("GET", "cards/"+linkedCard)).brief.split("\n\n");
    assert.deepEqual(new Set(edited), new Set(["Правки владельца","Хук А","Хук Б"]));
    assert.equal(edited.length, 3);
    assert.equal((await req("POST", "prototypes/"+ref.id+"/brief", {reply:"я".repeat(12000)})).status, 422);
    assert.equal((await ok("DELETE", "prototypes/"+ref.id)).deleted, true);
    assert.equal((await ok("GET", "prototypes")).items.length, 1);
    assert.equal((await ok("GET","session")).authenticated,true);
    assert.equal((await req("POST","cards", {title:"x"}, {"X-Growth-CSRF":"x"})).status,403);
    assert.equal((await req("POST","cards",{title:"x"},{Origin:"https://elsewhere.test"})).status,403);
    assert.equal((await req("POST","cards",{title:"x",id:"../escape"})).status,422);
    await ok("POST","cards",{id:"test-reel",title:"Сценарий"});
    await ok("POST","cards",{id:"test-reel",title:"Сценарий"});
    assert.equal((await req("POST","cards",{id:"test-reel",title:"Другой заголовок"})).status,409);
    const galleryPost = "ig-ours-QA123";
    await ok("PATCH","own-reels/published/"+galleryPost,{tags:["Юмор","юмор"]});
    assert.deepEqual((await ok("GET","own-reels/tags")).posts[galleryPost],["Юмор"]);
    await ok("PATCH","own-reels/draft/test-reel",{tags:["Юмор"]});
    assert.deepEqual((await ok("GET",base)).tags,["Юмор"]);
    await ok("PATCH","own-reels/draft/test-reel",{tags:[]});
    await ok("PATCH","own-reels/published/"+galleryPost,{tags:[]});
    assert.deepEqual((await ok("GET","own-reels/tags")).posts[galleryPost],[]);
    assert.deepEqual(new Set((await ok("GET","cards?format=custom-reels")).cards.map((c: {id:string}) => c.id)), new Set(["test-reel", linkedCard]));
    assert.equal((await req("PATCH",base,{links:[{url:"https://instagram.com.not-allowed.example/abc"}]})).status,422);
    const wav = Buffer.alloc(44 + 48000);
    wav.write("RIFF"); wav.writeUInt32LE(wav.length-8,4); wav.write("WAVEfmt ",8);
    wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(24000,24);
    wav.writeUInt32LE(48000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write("data",36);wav.writeUInt32LE(wav.length-44,40);
    const shot = {id:randomUUID(),scene:"Вход",timing:"00:00–00:03",text:"Снять крупным планом",done:false};
    const planUrl = base+"/shoot-plan", plan = {revision:0,script:"Сценарий встречи",shots:[shot]};
    assert.deepEqual(await ok("GET",planUrl),{revision:0,script:"",shots:[]});
    assert.equal((await ok("PUT",planUrl,plan)).revision,1);
    assert.equal((await ok("PUT",planUrl,plan)).revision,1);
    assert.equal((await req("PUT",planUrl,{...plan,script:"Конфликт"})).status,409);
    assert.equal((await ok("PATCH",planUrl,{shotId:shot.id,done:true})).revision,2);
    assert.equal((await ok("GET",planUrl)).shots[0].done,true);

    // Restore a card written by the previous release. Its old role choices survive.
    execFileSync("python3", ["-c", [
      "import sqlite3,sys",
      "db=sqlite3.connect(sys.argv[1])",
      "db.execute('INSERT INTO card_design(card,styles,guide) VALUES(?,?,?)',sys.argv[2:])",
      "db.commit()",
    ].join("\n"), path.join(root,"web","studio.sqlite3"), "test-reel",
      JSON.stringify({heading:{font:"noto-serif",animation:"pop"}}), JSON.stringify({id:"old-guide"})]);
    const restored = await detail();
    assert.deepEqual(restored.design?.heading,{font:"noto-serif",animation:"pop",size:57,color:"#FFFFFF"});
    assert.deepEqual(restored.design?.hook,{intro:true,animation:"inherit",duration:0.3});
    assert(!("designGuide" in restored));
    const expectedTitle = {font:"glanz",animation:"slide-left",size:91,color:"#00AAFF"};
    const expectedHook = {intro:false,animation:"rotate-right",duration:1.25};
    await Promise.all([
      ok("PATCH",base,{design:{title:{font:"glanz",color:"#00aaff"},hook:{intro:false}}}),
      ok("PATCH",base,{design:{title:{animation:"slide-left",size:91},body:{font:"noto-serif"},hook:{animation:"rotate-right",duration:1.25}}}),
    ]);
    const savedDesign = (await detail()).design;
    assert.deepEqual(savedDesign?.title,expectedTitle);
    assert.deepEqual(savedDesign?.hook,expectedHook);
    assert.deepEqual(savedDesign?.heading,restored.design?.heading);
    assert.equal(savedDesign?.body.font,"noto-serif");
    assert.equal((await ok("GET","cards/"+short.id)).design.title.font,"mv-weekend");
    for (const invalid of [{body:{font:"bad"}},{title:{animation:"inherit"}},{fourth:{font:"glanz"}},
      {title:{size:11}},{title:{size:241}},{title:{color:"red"}},{hook:{duration:0}},{hook:{duration:3.1}},
      {hook:{animation:"invalid"}},{hook:{intro:"false"}},{hook:{}}])
      assert.equal((await req("PATCH",base,{design:invalid})).status,422);
    const studioChat = base+"/edit-chat";
    const edit = (text:string) => ok("POST",studioChat,{requestId:randomUUID(),message:text}).then(x=>x.turns.at(-1));
    const planEdit = await edit("Перепиши заголовок сценария и уточни действие первого кадра");
    const revisedPlan = {script:"## Встреча в клубе",shots:[{...shot,done:undefined,text:"Улыбнуться в камеру"}]};
    const finishPlan = async (id:string, script = revisedPlan.script) => {
      await mkdir(path.join(root,"results"),{recursive:true});
      await writeFile(path.join(root,"results",id+".json"),JSON.stringify({jobId:id,cardId:"test-reel",
        type:"reel_edit_chat",status:"succeeded",result:{data:{reply:"Обновила текст.",shootingPlan:{...revisedPlan,script}}}}));
    };
    await ok("PATCH",planUrl,{shotId:shot.id,done:false});
    await ok("PATCH",planUrl,{shotId:shot.id,done:true});
    await finishPlan(planEdit.id);
    const projections = await Promise.all([ok("GET",planUrl),ok("GET",planUrl)]);
    assert.deepEqual(projections[0],projections[1]);
    assert.equal(projections[0].revision,5);
    assert.deepEqual(projections[0].shots,[{...shot,text:"Улыбнуться в камеру",done:true}]);
    assert.equal((await ok("GET",studioChat)).turns.at(-1).planStatus,"applied");
    const md = await req("GET",planUrl+".md");
    assert.equal(md.status,200);
    assert.match(md.headers.get("Content-Type")||"",/^text\/markdown/);
    assert.match(await md.text(),/## Встреча в клубе[\s\S]*\[x\] Кадр 1/);
    const conflict = await edit("Измени заголовок ещё раз");
    const queued = JSON.parse(await readFile(path.join(root,"queue",conflict.id+".json"),"utf8"));
    assert.deepEqual(queued.context.design.title,expectedTitle);
    assert.deepEqual(queued.context.design.hook,expectedHook);
    assert.equal(queued.context.shootingPlan.script,revisedPlan.script);
    await ok("PUT",planUrl,{...projections[0],script:"Сохранённая в другой вкладке редакция"});
    await finishPlan(conflict.id,"Запоздалая версия");
    assert.equal((await ok("GET",studioChat)).turns.at(-1).planStatus,"conflict");
    assert.equal((await ok("GET",planUrl)).script,"Сохранённая в другой вкладке редакция");

    const dictationId = randomUUID(), dictationUrl = base+"/dictation/"+dictationId;
    assert.equal((await req("POST",dictationUrl,wav)).status,415);
    for (let replay=0; replay<2; replay++) {
      assert.equal((await req("POST",dictationUrl,wav,{"Content-Type":"audio/wav"})).status,200);
    }
    assert.equal((await ok("GET",dictationUrl)).id,dictationId);
    assert(!(await detail()).jobs.some(j=>j.id===dictationId));
    await mkdir(path.join(root,"results"),{recursive:true});
    await writeFile(path.join(root,"results",dictationId+".json"), JSON.stringify({jobId:dictationId,cardId:"test-reel",
      type:"reel_dictation",status:"succeeded",result:{data:{text:"Сократи паузу"}},artifacts:[]}));
    assert.equal((await ok("GET",dictationUrl)).text,"Сократи паузу");
    const meta = {name:"voice.wav",size:wav.length,mime:"audio/wav",role:"voice"};
    const zip = await req("POST",base+"/uploads",{name:"SOURCE.ZIP",size:739_700_000,mime:"application/octet-stream",role:"footage"});
    assert.equal(zip.status,415);
    assert.equal((await zip.json()).error,"source_archive_unsupported");
    assert.equal((await req("POST",base+"/uploads",{...meta,role:"music"})).status,422);
    const upload = await ok("POST",base+"/uploads",meta);
    const u = base + "/uploads/" + upload.id;
    assert.equal((await req("PATCH",u,wav.subarray(0,10),{"Upload-Offset":"7"})).status,409);
    assert.equal((await req("PATCH",u,wav.subarray(0,256),{"Upload-Offset":"0"})).status,200);
    assert.equal((await req("PATCH",u,wav.subarray(0,256),{"Upload-Offset":"0"})).status,200);
    assert.equal((await ok("GET",u)).offset,256);
    assert.equal((await req("PATCH",u,wav.subarray(256),{"Upload-Offset":"256"})).status,200);
    const uploaded = await ok("GET",u);
    assert.equal(uploaded.asset.sha256,createHash("sha256").update(wav).digest("hex"));
    assert.equal(uploaded.asset.metadata.audioCodec,"pcm_s16le");
    assert.equal(uploaded.asset.metadata.duration,1);
    process.env.STUDIO_QUOTA_BYTES = "60000";
    assert.equal((await req("POST",base+"/uploads",meta)).status,507);
    delete process.env.STUDIO_QUOTA_BYTES;
    const a = base+"/assets/"+upload.id;
    const range = await req("GET",a,undefined,{Range:"bytes=0-3"});
    assert.equal(range.status,206); assert.equal(await range.text(),"RIFF");
    assert.equal((await req("HEAD",a)).headers.get("Content-Length"),String(wav.length));
    assert.equal((await req("GET",a,undefined,{Range:"bytes=999999999-"})).status,416);
    const wrong = await ok("POST",base+"/uploads",{...meta,size:3});
    assert.equal((await req("PATCH",base+"/uploads/"+wrong.id,new Uint8Array([1,2,3]),{"Upload-Offset":"0"})).status,422);
    assert.equal((await ok("GET",base)).assets.length,1);

    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+XkXcAAAAASUVORK5CYII=", "base64");
    const bg = await ok("POST",base+"/uploads",{name:"фон.png",size:png.length,mime:"image/png",role:"background"});
    assert.equal((await req("PATCH",base+"/uploads/"+bg.id,png,{"Upload-Offset":"0"})).status,200);
    const bgReady = await ok("GET",base+"/uploads/"+bg.id);
    assert.equal(bgReady.asset.metadata.width,1);
    assert.equal(bgReady.asset.mime,"image/png");
    assert.equal((await req("HEAD",base+"/assets/"+bg.id)).headers.get("Content-Type"),"image/png");

    const photo = await ok("POST",base+"/uploads",{name:"исходник.png",size:png.length,mime:"image/png",role:"footage"});
    assert.equal((await req("PATCH",base+"/uploads/"+photo.id,png,{"Upload-Offset":"0"})).status,200);
    const localFiles = (await detail()).assets;
    const directPhoto = localFiles.find(asset=>asset.id===photo.id)!;
    assert(directPhoto.url && !directPhoto.driveStatus && !directPhoto.driveVideo);
    const posterCard = (await ok("GET","cards?format=custom-reels")).cards.find((item: {id:string})=>item.id==="test-reel");
    assert.equal(posterCard.coverUrl,directPhoto.url+"?poster=1");
    const thumbnail = await req("GET",base+"/assets/"+photo.id+"?poster=1");
    assert.equal(thumbnail.headers.get("Content-Type"),"image/jpeg");
    assert.equal(Buffer.from(await thumbnail.arrayBuffer()).readUInt16BE(0),0xffd8);
    assert.equal((await req("GET",a+"?poster=1")).status,404);
    await assert.rejects(readFile(path.join(root,"queue",photo.id+".json")),{code:"ENOENT"});
    const folderId = randomUUID();
    await ok("POST",base+"/drive-assets",{url:"https://drive.google.com/drive/folders/test_incoming",role:"footage",requestId:folderId});
    await mkdir(path.join(root,"running"),{recursive:true});
    await writeFile(path.join(root,"running",folderId+".json"),JSON.stringify({
      jobId:folderId,cardId:"test-reel",type:"drive_folder_scan",status:"retrying",
      error:{code:"drive_not_connected",message:"Google Диск студии не подключён"},
    }));

    const timeline = "0:00–0:02 IMG_4697.MOV. В 0:02 включи voice.wav. Не используй IMG_4702.MOV.";
    const failedBrief = await edit(timeline);
    await writeFile(path.join(root,"results",failedBrief.id+".json"),JSON.stringify({
      jobId:failedBrief.id,cardId:"test-reel",type:"reel_edit_chat",status:"failed",error:{code:"engine_unavailable"},
    }));
    for (const message of ["Пока не монтируй", "Не надо монтировать", "Как склеить эти кадры?", "Что значит «смонтируй»?",
                           "Я смонтирую сам", "Сначала обсудим хук", "Я не просил смонтировать рилс", "Как сделать монтаж?", "Не делай монтаж", "Как я просил смонтировать?"]) {
      const planning = await edit(message);
      assert(!planning.montage);
      await writeFile(path.join(root,"results",planning.id+".json"),JSON.stringify({
        jobId:planning.id,cardId:"test-reel",type:"reel_edit_chat",status:"succeeded",result:{data:{reply:"Обсудим."}},
      }));
    }

    const firstCut = {requestId:randomUUID(),message:"Да сними ты уже блин вернее смонтирую ты уже видео. Я тебе уже дал чёткую раскадровку"};
    const montage = (await ok("POST",studioChat,firstCut)).turns.at(-1);
    assert.equal(montage.montage,true);
    assert.equal(montage.status,"queued");
    assert.equal((await ok("POST",studioChat,firstCut)).turns.at(-1).id,montage.id);
    const montageJob = JSON.parse(await readFile(path.join(root,"queue",montage.id+".json"),"utf8"));
    assert.equal(montageJob.context.instagramTeam.account,"mosarmclub.vibe");
    assert.equal(montageJob.type,"reel_rough_cut");
    assert(montageJob.assetIds.includes(photo.id) && montageJob.assetIds.includes(upload.id));
    assert.equal(montageJob.context.notes,firstCut.message);
    assert(montageJob.context.chatBuild.some((m:{role:string;text:string}) => m.role==="user" && m.text===timeline));
    await writeFile(path.join(root,"results",montage.id+".json"),JSON.stringify({
      jobId:montage.id,cardId:"test-reel",type:"reel_rough_cut",status:"failed",error:{code:"waiting_material"},
    }));

    assert((await ok("GET","cards?format=custom-reels")).cards.some((x:{id:string})=>x.id==="test-reel"));
    for (const message of [
      "Первый дубль — 4702 до 4 сек, второй — 4692 с 27 сек. ТЕБЕ ОСТАЛОСЬ ВСЕ НАРЕЗАТЬ СКЛЕИТЬ И НАЛОЖИТЬ АУДИО",
      "Я просто прошу смонтировать рилс", "Можешь собрать рилс?", "Я просил смонтировать рилс, а итог пустой",
      "Сделай монтаж", "Хочу смонтировать рилс", "Собери финальную версию",
    ]) {
      const cut = await edit(message);
      assert.equal(cut.montage,true,message);
      const job = JSON.parse(await readFile(path.join(root,"queue",cut.id+".json"),"utf8"));
      assert.equal(job.type,"reel_rough_cut");
      assert.equal(job.context.notes,message);
      await writeFile(path.join(root,"results",cut.id+".json"),JSON.stringify({
        jobId:cut.id,cardId:"test-reel",type:job.type,status:"failed",error:{code:"waiting_material"},
      }));
    }

    // Explicit assembly also accepts a timeline without an imperative verb.
    const instructions = {requestId:randomUUID(),intent:"render",message:"Поправка. С 0:02 до 0:04 оставь фото."};
    const explicitCut = (await ok("POST",studioChat,instructions)).turns.at(-1);
    assert(explicitCut.montage);
    const explicitJob = JSON.parse(await readFile(path.join(root,"queue",explicitCut.id+".json"),"utf8"));
    assert.equal(explicitJob.context.notes,instructions.message);
    assert(explicitJob.context.chatBuild.some((m:{role:string;text:string}) => m.role==="user" && m.text===firstCut.message));
    await writeFile(path.join(root,"results",explicitCut.id+".json"),JSON.stringify({
      jobId:explicitCut.id,cardId:"test-reel",type:"reel_rough_cut",status:"failed",error:{code:"waiting_material"},
    }));

    const command = {type:"full",requestId:randomUUID()};
    const ids = await Promise.all([ok("POST",base+"/jobs",command),ok("POST",base+"/jobs",command)]);
    assert.equal(ids[0].id,ids[1].id);
    let card = await detail();
    assert.equal(card.jobs.filter(j=>j.type==="reel_script").length,1);
    const sha = createHash("sha256").update("preview").digest("hex");
    let render: ProductionJob | undefined;
    for (const kind of ["reel_script","reel_storyboard","reel_transcription","reel_rough_cut","reel_motion","reel_render","reel_art_review"]) {
      const current = [...card.jobs].reverse().find(j=>j.type === kind)!;
      assert(current,kind);
      const queued = JSON.parse(await readFile(path.join(root,"queue",current.id+".json"),"utf8"));
      assert.equal(queued.context.formatId,"custom-reels");
      assert.deepEqual(queued.context.design.title,expectedTitle);
      assert.deepEqual(queued.context.design.hook,expectedHook);
      if (kind==="reel_render") {
        render = current;
        await mkdir(path.join(root,"jobs",current.id,"output"),{recursive:true});
        await writeFile(path.join(root,"jobs",current.id,"output","master.mp4"),"preview");
        await terminal(current,{masterSha256:sha,edit:{clips:[]}},[{name:"master.mp4",mimeType:"video/mp4"}]);
      } else if (kind==="reel_art_review") {
        const review = {masterSha256:sha,renderJobId:render!.id,requiresPlayback:true,modelArtVerdict:"ACCEPT",modelEditorVerdict:"ACCEPT",artVerdict:"BLOCKED",editorVerdict:"BLOCKED",findings:[]};
        await terminal(current,review);
        const endpoint=base+"/jobs/"+current.id;
        assert.equal((await req("POST",endpoint,{action:"approveFinal",requestId:randomUUID()})).status,409);
        const fileUrl=base+"/jobs/"+render!.id+"/artifacts/master.mp4";
        assert.equal((await req("GET",fileUrl+"?download=1")).status,403);
        assert.equal(await (await req("GET",fileUrl)).text(),"preview");
        assert.equal((await req("POST",endpoint,{action:"confirmPlayback",requestId:randomUUID(),renderJobId:render!.id,masterSha256:"0".repeat(64),artAccepted:true,editorAccepted:true})).status,409);
        await mutate(current,"confirmPlayback",{renderJobId:render!.id,masterSha256:sha,artAccepted:true,editorAccepted:true});
        assert.equal((await req("GET",fileUrl+"?download=1")).status,403);
        await mutate(current,"approveFinal");
        assert.match((await req("HEAD",fileUrl+"?download=1")).headers.get("Content-Disposition")! ,/^attachment/);
      } else if (kind==="reel_script") await terminal(current,{script:"Реплика сценариста"});
      else if (kind==="reel_storyboard") {
        await terminal(current,{storyboard:[{shot:"Крупный план",time:"0–3",action:"Показать дверь",dialogue:"Открыто!"}]});
        const generated = await ok("GET",planUrl+"?generated=1");
        assert.equal(generated.script,"Реплика сценариста");
        assert.deepEqual(generated.shots[0],{id:generated.shots[0].id,scene:"Крупный план",timing:"0–3",text:"Показать дверь\nОткрыто!",done:false});
        assert.deepEqual(await ok("GET",planUrl),{...projections[0],revision:6,script:"Сохранённая в другой вкладке редакция"});
      } else await terminal(current);
      if (["reel_script","reel_storyboard"].includes(kind)) {
        assert.equal((await detail()).jobs.find(j=>j.type==="full")?.status,"waiting_approval");
        await mutate(current,"approveScript");
      }
      card = await detail();
    }
    const delivery = card.jobs.find(j=>j.type==="reel_delivery")!;
    assert(delivery);
    const snapshot=JSON.parse(await readFile(path.join(root,"queue",delivery.id+".json"),"utf8"));
    assert.equal(snapshot.context.playbackApproval.masterSha256,sha);
    assert.equal(snapshot.context.approvedRenderJobId,render!.id);
    const audioArchive = path.join(root,"queue",upload.id+".json");
    const audioOriginal = path.join(root,"cards","test-reel","assets",upload.id,"original");
    await assert.rejects(readFile(audioArchive), {code:"ENOENT"});
    const deliveryReceipt = {storage:"google-drive", driveId:"approved-master", driveUrl:"https://drive.google.com/file/d/approved-master/view",
      sha256:sha, bytes:7, downloadVerified:true};
    const sentMaster = {name:"master.mp4",mimeType:"video/mp4",driveVideo:deliveryReceipt};
    const delivered = {...deliveryReceipt,cardId:"test-reel",versionId:render!.id};
    await terminal(delivery,{masterSha256:sha,delivery:{...delivered,versionId:randomUUID()}},[sentMaster]);
    await detail();
    await assert.rejects(readFile(audioArchive), {code:"ENOENT"});
    await terminal(delivery,{masterSha256:sha,delivery:delivered},[sentMaster]);
    assert.equal((await detail()).jobs.find(j=>j.type==="full")!.status,"succeeded");
    await assert.rejects(readFile(audioArchive), {code:"ENOENT"});
    assert.deepEqual(await readFile(audioOriginal),wav);
    assert.equal((await req("POST",base+"/jobs",{type:"reel_revision",baseJobId:randomUUID(),requestId:randomUUID()})).status,409);
    const revision = await ok("POST",base+"/jobs",{type:"reel_revision",baseJobId:render!.id,notes:"Сократи паузу",requestId:randomUUID()});
    const revisionInput = JSON.parse(await readFile(path.join(root,"queue",revision.id+".json"),"utf8"));
    assert.equal(revisionInput.context.revisionBase,render!.id);
    assert.equal(revisionInput.context.notes,"Сократи паузу");
    assert.equal(revisionInput.context.shootingPlan.shots[0].done,true);
    await terminal((await detail()).jobs.find(j=>j.id===revision.id)!);
    const another = await ok("POST",base+"/jobs",{type:"reel_reference_analysis",requestId:randomUUID()});
    const attempt = (await detail()).jobs.find(j=>j.id===another.id)!;
    await mutate(attempt,"cancel");
    assert.equal(JSON.parse(await readFile(path.join(root,"cancel",attempt.id+".json"),"utf8")).jobId,attempt.id);
    await mkdir(path.join(root,"failed"),{recursive:true});
    await writeFile(path.join(root,"failed",attempt.id+".json"),JSON.stringify({jobId:attempt.id,cardId:"test-reel",type:attempt.type,status:"cancelled"}));
    const replacement = await mutate(attempt,"retry"); assert.notEqual(replacement.id,attempt.id);
    const masterPath = path.join(root,"jobs",render!.id,"output","master.mp4");
    await rm(masterPath); await symlink("/etc/hosts",masterPath);
    assert.equal((await req("GET",base+"/jobs/"+render!.id+"/artifacts/master.mp4")).status,404);
    // Legacy immutable render reports can acquire a worker-owned Drive sidecar.
    // A foreign card's sidecar must never replace the reviewed version.
    const output = path.join(root,"jobs",render!.id);
    const driveId = "legacy_verified_id";
    const receipt = {storage:"google-drive", driveId, driveUrl:`https://drive.google.com/file/d/${driveId}/view`,
      sha256:sha, bytes:7, downloadVerified:true};
    const binding = {jobId:render!.id, cardId:"test-reel", sha256:sha, bytes:7, driveVideo:receipt, coverName:"drive-cover.jpg"};
    const sidecar = path.join(output,"drive-master.json");
    await writeFile(path.join(output,"output","drive-cover.jpg"),"cover");
    await writeFile(sidecar,JSON.stringify({...binding,cardId:"foreign"}));
    const legacy = (await detail()).jobs.find(j=>j.id===render!.id)!;
    assert(legacy.playbackUrl && !legacy.driveVideo);
    await writeFile(sidecar,JSON.stringify(binding));
    const migrated = (await detail()).jobs.find(j=>j.id===render!.id)!;
    assert.equal(migrated.driveVideo?.driveUrl,receipt.driveUrl);
    assert.equal(migrated.playbackUrl,undefined);
    const coverRoute = base+"/jobs/"+render!.id+"/artifacts/drive-cover.jpg";
    assert.equal((await req("GET",coverRoute)).headers.get("content-type"),"image/jpeg");
    assert.equal((await req("GET",base+"/jobs/"+render!.id+"/artifacts/master.mp4")).status,404);
    const renameFields = {brief:"Сохранить исходный хук", links:[{url:"https://www.instagram.com/reel/rename_fixture/", comment:"Референс"}]};
    await ok("POST","cards",{id:"rename-fixture", title:"Новый рилс", ...renameFields});
    await ok("PATCH","cards/rename-fixture",{title:"Монтаж в Ереване"});
    const renamed = await ok("GET","cards/rename-fixture");
    assert.equal(renamed.title,"Монтаж в Ереване");
    assert.equal(renamed.brief,renameFields.brief);
    assert.deepEqual(renamed.links,renameFields.links);
    const published = {id:"ig-ours-fixture",title:"Готовый рилс",code:"QAReview",views:500,likes:0};
    assert.equal((await req("POST","reel-publication",published,{"X-Growth-CSRF":""})).status,403);
    const reviewed = await ok("POST","reel-publication",published);
    assert.match(reviewed.id,/^pub-/);
    assert.equal((await ok("POST","reel-publication",{...published,title:"Внешний заголовок"})).id,reviewed.id);
    const reviewChat = "cards/"+reviewed.id+"/edit-chat";
    const reviewSummary = (await ok("GET",reviewChat)).review;
    assert.equal(reviewSummary.kind,"published");
    assert.equal(reviewSummary.likes,0);
    assert.equal(reviewSummary.views,500);
    assert.equal(reviewSummary.url,"https://www.instagram.com/reel/QAReview/");
    const reviewTurn = (await ok("POST",reviewChat,{message:"Что улучшить после выхода?",requestId:randomUUID()})).turns[0];
    const reviewInput = JSON.parse(await readFile(path.join(root,"queue",reviewTurn.id+".json"),"utf8"));
    assert.deepEqual(reviewInput.context.metrics,reviewSummary);
    const sample = refs.items.find((row:{source:string}) => row.source === "scout");
    const analysis = await ok("POST","prototypes/"+sample.id+"/draft",{analysis:true});
    const stats = (await ok("GET","cards/"+analysis.id+"/edit-chat")).review;
    assert.equal(stats.views,5200);
    assert.equal(stats.kind,"reference");
    const visible = (await ok("GET","cards?format=custom-reels")).cards.map((row:{id:string})=>row.id);
    assert(!visible.includes(reviewed.id) && !visible.includes(analysis.id));
    assert.equal((await openDraft(sample.id)).id,analysis.id);
    await ok("DELETE","session");
    assert.equal((await req("GET",coverRoute)).status,401);
    assert.equal((await req("GET",a)).status,401);
    console.log("Studio server passed: private owner, resumable originals, SHA/ffprobe/ranges, queue replay, approvals, full production, cancel/retry, download gate.");
  } finally { await rm(root,{recursive:true,force:true}); }
}
test().catch(error=>{console.error(error); process.exitCode=1;});
