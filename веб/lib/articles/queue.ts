// Private read model. Never serialize the raw files, feedback or filesystem paths.
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

const articleId = /^V-\d{6}-ART-\d{1,12}$/;
const localImage = /^media\/[a-z0-9_-][a-z0-9_.-]{0,155}\.(?:png|webp|jpe?g)$/i;
const roots = () => path.resolve(process.env.VERNATUN_ARTICLES_DIR || "/var/lib/vernatun-articles");
const text = z.string().trim().min(1).max(12000);
const base = z.object({ id:z.string().regex(articleId), title:text, tag:text,
  description:z.string().max(4000).optional(), question:z.string().max(1000).optional(),
  sources:z.array(z.object({ title:text, url:z.string().max(2048) })).max(100).optional().catch([]) });
const article = base.extend({revision:z.number().int().positive(), reviewedByEditor:z.boolean().optional(),
  blocks:z.array(z.union([z.object({type:z.enum(["p","h2","h3"]),text}),
    z.object({type:z.literal("image"),url:z.string().max(2048),alt:z.string().max(1000),file:z.string().optional()})])).max(500) });
const hosts = {site:"vernatunspeakclub.com",telegram:"t.me",vc:"vc.ru",dzen:"dzen.ru"};
type Channel = keyof typeof hosts;
const channels = Object.keys(hosts) as Channel[];
const unavailable = () => new Response(null,{status:404,headers:privateHeaders});
const privateHeaders = {"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Cross-Origin-Resource-Policy":"same-origin"};
const json = (value:unknown) => Response.json(value,{headers:privateHeaders});

function https(raw:unknown, host?:string) {
  if (typeof raw !== "string") return;
  try {
    const url = new URL(raw);
    if (url.protocol === "https:" && !url.username && !url.password && !url.port && (!host || host===url.hostname)) return url.href;
  } catch { /* Don't turn untrusted input into a link. */ }
}

async function bytes(dir:string, file:string, max=512*1024) {
  const target = path.join(dir,file);
  try {
    if (await realpath(target) !== target) throw new Error("unsafe path");
    const handle = await open(target,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > max || info.nlink !== 1) throw new Error("unsafe file");
      return await handle.readFile();
    } finally { await handle.close(); }
  } catch(e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
}

async function readEntry(id:string) {
  const dir = path.join(roots(),id);
  const raw = await bytes(dir,"article.json");
  const input = raw ?? await bytes(dir,"meta.json");
  if (!input) throw new Error("no article");
  const hash = createHash("sha256").update(input).digest("hex");
  const parsed = JSON.parse(input.toString("utf8"));
  const draft = raw ? article.parse(parsed) : undefined;
  const a = draft ?? base.parse(parsed);
  if(a.id !== id) throw new Error("wrong id");
  const revision = draft?.revision ?? 0;
  const evidence = async (name:string) => {
    const data = await bytes(dir,name+"-"+revision+".json",32*1024);
    const value = data && JSON.parse(data.toString("utf8"));
    return value?.hash === hash ? value : null;
  };
  const decision = revision ? await evidence("decision") : null;
  const action = decision?.id === id && decision.revision === revision ? decision.action : null;
  const links:Partial<Record<Channel,string>> = {};
  if(action === "approve") {
    for (const channel of channels) {
      const receipt = await evidence(channel);
      const link = https(receipt?.url, hosts[channel]);
      if (link && (!receipt.status || ["sent","published"].includes(receipt.status))) links[channel]=link;
    }
  }
  const status = !revision ? "Запланирована" : action === "changes" ? "На доработке"
    : action === "approve" ? links.site && links.telegram ? "Сайт и Telegram" : "Одобрена"
    : draft?.reviewedByEditor ? "На согласовании" : "У редактора";
  const dist = links.site && links.telegram ? await evidence("syndication") : null;
  const vcReady = dist?.vc?.state === "ready_for_import" && dist.vc.file === "vc-"+revision+".html";
  const rssReady = dist?.dzen?.state === "rss_only" && dist.dzen.feed === "https://vernatunspeakclub.com/articles/rss.xml";
  const summary = {id, title:a.title, tag:a.tag, revision, status, hash, links, vcReady, rssReady};
  const sources = (a.sources || []).flatMap(s => { const url=https(s.url); return url ? [{title:s.title,url}] : []; });
  const blocks = draft?.blocks ?? [];
  return {summary,dir,blocks,sources,description:a.description,question:a.question};
}

export type ArticleRow = Awaited<ReturnType<typeof readEntry>>["summary"];
type ViewBlock = {type:"p"|"h2"|"h3";text:string} | {type:"image";alt:string;src?:string;external?:string};
export type ArticleView = {blocks:ViewBlock[]; description?:string;question?:string;sources:{title:string;url:string}[]};

export async function queueResponse(parts:string[]) {
  if (!parts.length) {
    const entries = (await readdir(roots(), {withFileTypes:true})).filter(e => e.isDirectory() && articleId.test(e.name))
      .sort((a,b)=> b.name.localeCompare(a.name,"en",{numeric:true}));
    const rows:ArticleRow[] = [];
    let skipped=0;
    for(let index=0;index<entries.length;index+=8) {
      const results = await Promise.allSettled(entries.slice(index,index+8).map(e=>readEntry(e.name)));
      for(const r of results) if(r.status==="fulfilled") rows.push(r.value.summary); else skipped++;
    }
    return json({rows,skipped});
  }
  const [id,hash,index] = parts;
  if (!articleId.test(id) || !/^[0-9a-f]{64}$/.test(hash) || parts.length>3) return unavailable();
  const entry = await readEntry(id).catch(()=>null);
  if (!entry || entry.summary.hash!==hash) return unavailable();
  const {dir,blocks,sources,question,description} = entry;
  if (index === "vc" && entry.summary.vcReady) {
    const file = "vc-"+entry.summary.revision+".html";
    const html = await bytes(dir,file,2*1024*1024).catch(()=>null);
    return html ? new Response(new Uint8Array(html),{headers:{...privateHeaders,
      "Content-Type":"application/octet-stream","Content-Disposition":'attachment; filename="'+id+'-'+file+'"',
      "Content-Security-Policy":"default-src 'none'; sandbox"}}) : unavailable();
  }
  if (index !== undefined) {
    const b = blocks[Number(index)];
    if (!/^\d{1,3}$/.test(index) || b?.type!=="image") return unavailable();
    const file=b.file || b.url;
    if (!localImage.test(file)) return unavailable();
    const image=await bytes(dir,file,14*1024*1024).catch(()=>null);
    if (!image) return unavailable();
    const mime = image.subarray(0,3).toString("hex")==="ffd8ff" ? "image/jpeg"
      : image.subarray(0,8).toString("hex")==="89504e470d0a1a0a" ? "image/png"
      : image.toString("ascii",0,4)==="RIFF" && image.toString("ascii",8,12)==="WEBP" ? "image/webp" : null;
    return mime ? new Response(new Uint8Array(image),{headers:{...privateHeaders,"Content-Type":mime}}) : unavailable();
  }
  const result:ArticleView = {description,question,sources,blocks:blocks.map((b,i)=>b.type!=="image" ? b : {
    type:b.type,alt:b.alt,...(localImage.test(b.file || b.url) ?
      {src:"/api/studio-production/articles/"+id+"/"+hash+"/"+i} : {external:https(b.url)})})};
  return json(result);
}
