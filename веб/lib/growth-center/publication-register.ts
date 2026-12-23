import { publicVibe, saveVibe, type VibeSnapshot } from "./vibe-public";
import { readConfirmedReels } from "./analytics-store";
import { readMediaResults } from "./media-results-server";
import type { MediaResults } from "./media-results";
import { z } from "zod";
import bundled from "@/data/growth/instagram-published.json";
import { EDITORIAL_SOURCE_URL } from "./editorial-source";

const counter = z.number().int().nonnegative().nullish();
const entry = z.object({
  title: z.string().trim().min(1).max(1000),
  format: z.string(),
  accounts: z.array(z.string()).nullish(),
  aliases: z.array(z.string()).nullish(),
  date: z.iso.date().nullable(),
  code: z.string().regex(/^[\w-]{1,64}$/).nullish(),
  analyticsId: z.string().regex(/^[\w-]{1,120}$/).nullish(),
  status: z.string(),
  url: z.string().nullish(),
  snapshot: z.object({
    at:z.string().nullish(), videoPlayCount:counter, publicViews:counter, likesCount:counter, commentsCount:counter, sharesCount:counter,
    savesCount:counter, repostsCount:counter, reach:counter, sendsCount:counter,
    reelsGrid:z.object({rounded:z.boolean(),at:z.string()}).optional().catch(undefined),
    measuredAtByField:z.record(z.string(),z.string()).optional(),
  }).nullish(),
});
const register = z.object({asOf:z.iso.date(), posts:z.array(entry).max(5000),
  vibeProfile:z.object({account:z.literal("mosarmclub.vibe"),measuredAt:z.iso.datetime(),
    followers:counter,postCount:counter}).optional(),
});
const formats = new Map([["REL","custom-reels"],["CAR","carousel-engine"],["PHOTO","aesthetic-graphics"]]);
let current = register.parse(bundled);
let nextCheck = 0;

// The daily backup uses the existing content director's publication register.
// Only copy observations with their own date. A stale counter must never be marked fresh.
export function backupFeed(data:z.infer<typeof register>):VibeSnapshot|undefined {
  const profile=data.vibeProfile;
  if (!profile || profile.account!=="mosarmclub.vibe" || Date.parse(profile.measuredAt)>Date.now()+300000) return;
  const posts:VibeSnapshot["posts"]=[];
  for (const row of data.posts) {
    const moduleId=formats.get(row.format);
    if (!moduleId || row.status!=="published" || !row.date || !row.code || !row.accounts?.includes(profile.account)) continue;
    const s=row.snapshot, times=s?.measuredAtByField;
    if (!s || !times) continue;
    const at=times.likesCount ?? times.commentsCount ?? times.publicViews;
    if (!at || !z.iso.datetime().safeParse(at).success) continue;
    posts.push({code:row.code, title:row.title.slice(0,240),date:row.date,moduleId,measuredAt:at,
      likes:times.likesCount===at ? s.likesCount ?? null : null,
      comments:times.commentsCount===at ? s.commentsCount ?? null : null,
      views:times.publicViews ? s.publicViews ?? null : null,viewsAt:times.publicViews});
  }
  if (!posts.length) return;
  return {followers:profile.followers ?? null,postCount:profile.postCount ?? null,measuredAt:profile.measuredAt,posts};
}

export async function refreshRegister() {
  const source = new URL("../instagram-published.json", EDITORIAL_SOURCE_URL);
  const result = await fetch(source, {cache:"no-store", redirect:"error", signal:AbortSignal.timeout(5000)});
  if (!result.ok) return;
  const update = register.parse(await result.json());
  if (update.asOf < current.asOf) return;
  current = update;
  teamCache=undefined;
  const feed=backupFeed(update);
  if (feed && feed.measuredAt>publicVibe().measuredAt && await saveVibe(feed))
    await (await import("./media-results-server")).persistPublicVibe();
}

export function teamRegister() {
  if (process.env.GROWTH_EDITORIAL_SYNC !== "0" && Date.now() >= nextCheck) {
    nextCheck = Date.now() + 60_000;
    void refreshRegister().catch(() => { /* Keep the last validated register while offline. */ });
  }
  return current;
}

const handle = "mosarmclub.vibe";
type Post = z.infer<typeof entry>;
type Snapshot = NonNullable<Post["snapshot"]>;
const names = {views:"videoPlayCount", publicViews:"publicViews", likes:"likesCount", comments:"commentsCount", saves:"savesCount",
  shares:"sharesCount", reposts:"repostsCount", reach:"reach", sends:"sendsCount"} as const;
type Field = keyof typeof names;
type Observation = Partial<Record<Field,number|null>> & {
  reelsGrid?:Snapshot["reelsGrid"];
  measuredAt?:string; measuredAtByField?:Record<string,string>;
};

// Keep each counter's own timestamp: a new public like count must not re-date
// an older owner-only view count. An observed zero differs from missing data.
function merge(post:Post, data:Observation) {
  const snapshot:Snapshot = post.snapshot ?? {};
  const times = snapshot.measuredAtByField ??= {};
  for (const field of Object.keys(names) as Field[]) {
    const key = names[field];
    const timestamp = data.measuredAtByField ? data.measuredAtByField[field] : data.measuredAt;
    const at = timestamp && Number.isFinite(Date.parse(timestamp)) ? timestamp : undefined;
    if (data[field] == null) continue;
    if (snapshot[key]!=null && (!at || (times[key] && Date.parse(times[key])>Date.parse(at)))) continue;
    if (field==="publicViews") {
      if (at && data.reelsGrid?.at===at) snapshot.reelsGrid=data.reelsGrid;
      else if (at!==times[key] || snapshot[key]!==data[field]) delete snapshot.reelsGrid;
    }
    snapshot[key] = data[field];
    if (at) {
      times[key] = at;
      if (!snapshot.at || Date.parse(snapshot.at)<Date.parse(at)) snapshot.at = at;
    }
    post.snapshot = snapshot;
  }
}

export function combinePublications(posts:Post[], publicFeed:ReturnType<typeof publicVibe>, graph?:MediaResults) {
  const index = new Map<string,Post>();
  const rows:Post[] = [];
  for (const item of posts) {
    const code = item.code ?? item.analyticsId;
    if (item.status !== "published" || !code) { rows.push(item); continue; }
    let row = index.get(code);
    if (!row) {
      row = {...item,snapshot:undefined};
      rows.push(row);
      index.set(code,row);
    }
    row.analyticsId ||= item.analyticsId;
    row.accounts = [...new Set([...(row.accounts ?? []),...(item.accounts ?? [])])];
    if (item.snapshot) {
      const data:Observation = {measuredAt:item.snapshot.at ?? undefined, reelsGrid:item.snapshot.reelsGrid,
        measuredAtByField:item.snapshot.measuredAtByField ? {} : undefined};
      for (const field of Object.keys(names) as Field[]) {
        data[field] = item.snapshot[names[field]];
        const at = item.snapshot.measuredAtByField?.[names[field]];
        if (at) data.measuredAtByField![field]=at;
      }
      merge(row,data);
    }
  }
  function add(code:string,title:string,date:string,moduleId:string,observation:Observation) {
    const format = [...formats].find(([,id])=>id===moduleId)?.[0];
    if (!format || !/^[A-Za-z0-9_-]{1,64}$/.test(code)) return;
    let row = index.get(code);
    if (!row) {
      row = {code,title,date,format,status:"published",accounts:[handle],
        url:`https://www.instagram.com/${handle}/${format==="REL"?"reel":"p"}/${code}/`};
      rows.push(row);
      index.set(code,row);
    } else if (!row.accounts?.includes(handle)) {
      row.accounts = [...(row.accounts ?? []),handle];
    }
    merge(row,observation);
  }
  for (const post of publicFeed.posts) {
    const at = post.measuredAt ?? publicFeed.measuredAt;
    add(post.code,post.title,post.date,post.moduleId,{likes:post.likes,comments:post.comments,publicViews:post.views,
      measuredAt:at,measuredAtByField:{publicViews:post.viewsAt ?? at,likes:at,comments:at}});
  }
  if (graph?.username===handle) for (const [code,record] of Object.entries(graph.records)) {
    if (record.publishedDay && record.observedFormat)
      add(code,record.title || "Instagram · "+code,record.publishedDay,record.observedFormat,record);
  }
  return rows;
}

export function viewsInfo(snapshot?:Snapshot|null) {
  const times = snapshot?.measuredAtByField;
  const recentPublic=snapshot?.publicViews!=null && (snapshot.videoPlayCount==null ||
    (times?.publicViews && (!times.videoPlayCount || Date.parse(times.publicViews)>Date.parse(times.videoPlayCount))));
  return {publicViews:snapshot?.publicViews ?? undefined,
    viewsRounded:Boolean(recentPublic && snapshot?.reelsGrid?.rounded && snapshot.reelsGrid.at===times?.publicViews),
    viewsSource:recentPublic ? "public" as const : snapshot?.videoPlayCount!=null ? "insights" as const : undefined,
    viewsMeasuredAt:recentPublic ? times?.publicViews : times?.videoPlayCount};
}

function mappedPosts(posts:Post[]) {
  return posts.flatMap(post => {
    const moduleId = formats.get(post.format);
    const id = post.analyticsId || post.code;
    if (!moduleId || !id || !post.date || post.status !== "published") return [];
    const info=viewsInfo(post.snapshot);
    const times=post.snapshot?.measuredAtByField;
    const metricDates={views:info.viewsMeasuredAt,likes:times?.likesCount,comments:times?.commentsCount,
      shares:times?.sharesCount,saves:times?.savesCount};
    return [{id,moduleId,...info,metricDates,code:post.code ?? undefined,title:post.title,date:post.date,measuredAt:post.snapshot?.at ?? undefined,
      reposts:post.snapshot?.repostsCount ?? undefined,metrics:{
        views:info.viewsSource==="public" ? info.publicViews : post.snapshot?.videoPlayCount, likes:post.snapshot?.likesCount, comments:post.snapshot?.commentsCount,
        shares:post.snapshot?.sharesCount, saves:post.snapshot?.savesCount,
      }}];
  });
}

export function publicationRegister() {
  if (process.env.GROWTH_EDITORIAL_SYNC === "0") return [];
  return mappedPosts(combinePublications(teamRegister().posts,publicVibe()));
}

async function loadTeam() {
  const {asOf,posts:base} = teamRegister();
  const results = await readMediaResults().catch(()=>null);
  const posts = combinePublications(base,publicVibe(),results ?? undefined);
  const dates:Record<string,string> = Object.create(null);
  for (const p of posts) if (p.status==="published" && p.date) {
    if (p.code) dates[p.code] = p.date;
    if (p.analyticsId) dates[p.analyticsId] = p.date;
  }
  const facts = await readConfirmedReels(dates).catch(()=>null);
  if (facts) for (const post of posts) {
    if (post.status!=="published") continue;
    for (const id of [post.code,post.analyticsId]) if (id && Object.hasOwn(facts,id)) merge(post,facts[id]);
  }
  return {asOf,posts,status:results?.status ?? "unavailable" as const,attemptedAt:results?.attemptedAt ?? null};
}

let teamCache:{expires:number;value:ReturnType<typeof loadTeam>}|undefined;
export function teamPublications() {
  if (!teamCache || Date.now()>=teamCache.expires)
    teamCache={expires:Date.now()+10000,value:loadTeam()};
  return teamCache.value;
}

export async function measuredPublications() {
  if (process.env.GROWTH_EDITORIAL_SYNC === "0") return [];
  return mappedPosts((await teamPublications()).posts);
}

export async function confirmedClubReels() {
  const posts = process.env.GROWTH_EDITORIAL_SYNC === "0" ? [] : (await teamPublications()).posts;
  return posts.flatMap(post => {
    const analyticsId = post.analyticsId || post.code;
    if (post.format !== "REL" || post.status !== "published" || !post.date || !analyticsId ||
        !post.accounts?.includes(handle)) return [];
    const s = post.snapshot;
    const info=viewsInfo(s);
    return [{analyticsId, ...info,views:info.viewsSource==="public" ? info.publicViews : s?.videoPlayCount ?? undefined, likes:s?.likesCount ?? undefined, comments:s?.commentsCount ?? undefined,
      shares:s?.sharesCount ?? undefined,saves:s?.savesCount ?? undefined,reposts:s?.repostsCount ?? undefined,
      sends:s?.sendsCount ?? undefined,measuredAt:s?.at ?? undefined,measuredAtByField:s?.measuredAtByField,
      date:post.date, title:post.title, aliases:post.aliases ?? [],
      code:post.code ?? undefined, url:post.code ? "https://www.instagram.com/mosarmclub.vibe/reel/"+post.code+"/" : undefined}];
  });
}
