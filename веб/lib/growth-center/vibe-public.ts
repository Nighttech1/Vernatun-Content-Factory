import { z } from "zod";
import baseline from "@/data/growth/vibe-public.json";
import { readFileSync } from "node:fs";
import { mkdir, rename, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

const counter = z.number().int().nonnegative().nullable();
const code = z.string().regex(/^[\w-]{1,64}$/);
const snapshot = z.object({
  measuredAt:z.iso.datetime(), followers:counter, postCount:counter,
  posts:z.array(z.object({code,title:z.string().max(240),date:z.iso.date(),moduleId:z.string(),
    likes:counter,comments:counter,views:counter,measuredAt:z.iso.datetime().optional(),viewsAt:z.iso.datetime().optional()})).max(500),
});
export type VibeSnapshot = z.infer<typeof snapshot>;
const directory = () => process.env.GROWTH_WORKSPACE_DATA_DIR || path.join(process.cwd(),"data/local/growth-workspace");
const file = () => path.join(directory(),"vibe-public.json");
let current = snapshot.parse(baseline);
let nextRead = 0;
export function publicVibe(): VibeSnapshot {
  if (Date.now() >= nextRead && process.env.GROWTH_EDITORIAL_SYNC !== "0") {
    nextRead = Date.now()+30_000;
    try {
      const saved = snapshot.parse(JSON.parse(readFileSync(file(),"utf8")));
      if (saved.measuredAt >= current.measuredAt) current = saved;
    } catch { /* First launch or unreadable cache: retain the last verified observation. */ }
  }
  return current;
}

const count = (n:unknown) => typeof n==="number" && Number.isSafeInteger(n) && n>=0 ? n : null;
function embed(html:string) {
  const start = html.indexOf('"contextJSON":"');
  if (start<0) throw Error("Missing public Instagram data");
  const raw = html.slice(start+14);
  // Read a single JSON string, never evaluate script delivered by the platform.
  for (let i=1;i<raw.length;i++) {
    if (raw[i]==="\\") i++;
    else if (raw[i]==='"') return JSON.parse(JSON.parse(raw.slice(0,i+1)));
  }
  throw Error("Incomplete embed");
}

export function parseVibe(html:string, measuredAt:string):VibeSnapshot {
  const profile = embed(html)?.context;
  if (profile?.username!=="mosarmclub.vibe" || !Array.isArray(profile.graphql_media)) throw Error("Wrong account");
  const posts:VibeSnapshot["posts"]=[];
  for (const entry of profile.graphql_media.slice(0,12)) {
    const m = entry?.shortcode_media;
    if (!code.safeParse(m?.shortcode).success || !Number.isSafeInteger(m.taken_at_timestamp) ||
        !["GraphVideo","GraphImage","GraphSidecar"].includes(m.__typename)) continue;
    const caption = m.edge_media_to_caption?.edges?.[0]?.node?.text;
    const title = typeof caption==="string" ? caption.trim().split("\n")[0].slice(0,160) : "";
    const moduleId = m.__typename==="GraphVideo" ? "custom-reels" : m.__typename==="GraphSidecar" ? "carousel-engine":"aesthetic-graphics";
    posts.push({code:m.shortcode,moduleId,title:title||"Instagram · "+m.shortcode,measuredAt,
      date:new Date(m.taken_at_timestamp*1000+10800000).toISOString().slice(0,10),
      views:null,likes:m.like_and_view_counts_disabled?null:count(m.edge_liked_by?.count),comments:count(m.edge_media_to_comment?.count)});
  }
  if (!posts.length) throw Error("Profile feed unavailable");
  return snapshot.parse({followers:count(profile.followers_count),postCount:count(profile.posts_count),measuredAt,posts});
}

export function publicViews(html:string, expected:string) {
  const post = embed(html)?.gql_data?.shortcode_media;
  return post?.shortcode===expected && !post.like_and_view_counts_disabled ? count(post.video_view_count) : null;
}

async function page(route:string) {
  const response = await fetch("https://www.instagram.com/"+route+"/embed/",{
    cache:"no-store", redirect:"error", signal:AbortSignal.timeout(9000),headers:{"Accept-Language":"en"},
  });
  if (!response.ok || !response.body) throw Error("Public Instagram unavailable");
  const reader=response.body.getReader();
  let size=0;
  const parts:Uint8Array[]=[];
  for (;;) {
    const {done,value}=await reader.read();
    if (done) break;
    size+=value.length;
    if (size>3_000_000) {await reader.cancel();throw Error("Oversize embed");}
    parts.push(value);
  }
  return Buffer.concat(parts).toString();
}

export async function refreshVibe(read=page) {
  const html = await read("mosarmclub.vibe");
  const fresh = parseVibe(html,new Date().toISOString());
  for (const post of fresh.posts.filter(p=>p.moduleId==="custom-reels")) {
    try {
      post.views=publicViews(await read("reel/"+post.code),post.code);
      if (post.views!=null) post.viewsAt=new Date().toISOString();
    } catch { /* Keep this counter's older observation independently. */ }
  }
  return saveVibe(fresh);
}

export async function saveVibe(data:VibeSnapshot) {
  const fresh=snapshot.parse(data);
  const previous=publicVibe();
  if (fresh.measuredAt<=previous.measuredAt) return false;
  const known = new Map(previous.posts.map(post=>[post.code,post]));
  for (const post of fresh.posts) {
    const old = known.get(post.code);
    if (old && old.views!=null && (post.views==null ||
        (old.viewsAt ?? old.measuredAt ?? previous.measuredAt)>(post.viewsAt ?? post.measuredAt ?? fresh.measuredAt))) {
      post.views=old.views;
      post.viewsAt=old.viewsAt ?? old.measuredAt ?? previous.measuredAt;
    }
    known.delete(post.code);
  }
  for (const old of known.values()) {
    if (fresh.posts.length>=500) break;
    fresh.posts.push({...old,measuredAt:old.measuredAt ?? previous.measuredAt});
  }
  await mkdir(directory(),{recursive:true,mode:0o700});
  const tmp=file()+"."+randomUUID();
  try {
    await writeFile(tmp,JSON.stringify(fresh),{flag:"wx",mode:0o600});
    await rename(tmp,file());
  } finally {await rm(tmp,{force:true});}
  current=fresh;
  return true;
}

let scheduled=false;
export function startVibeScheduler() {
  if (scheduled || process.env.NODE_ENV!=="production" || process.env.GROWTH_EDITORIAL_SYNC==="0") return;
  scheduled=true;
  const tick=async()=>{
    try {await (await import("./publication-register")).refreshRegister();}
    catch {console.warn("Instagram Vibe: резервный реестр недоступен.");}
    // One successful profile read per Moscow day. Retry failures on the next hour.
    const today=new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Moscow"});
    if (today.format(new Date(publicVibe().measuredAt))!==today.format(new Date())) {
      try {await refreshVibe();} catch {console.warn("Instagram Vibe: сохранён предыдущий публичный замер.");}
    }
    try {await (await import("./media-results-server")).persistPublicVibe();}
    catch {console.warn("Instagram Vibe: не удалось записать замер в аналитику.");}
  };
  setTimeout(()=>void tick(),15000).unref();
  setInterval(()=>void tick(),3600000).unref();
}
