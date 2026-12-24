"use client";
import { usePublishedReels, matchesPublication } from "@/components/growth-center/PublishedReels";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Archive, Radio } from "lucide-react";
import { ReelFilters, matchesReel, reelTags, uniqueTags, type ReelSort } from "./ReelFilters";
import { ReelGalleryCard } from "./ReelGalleryCard";
import { errorText, productionRequest, type CardSummary } from "../production/client";
import type { FeedPost } from "@/lib/studio/feed-types";
import { instagramPostKey } from "@/lib/growth-center/media-results";
import styles from "./gallery.module.css";

type Props = {
  preview?: import("@/lib/studio-production/public-reel-preview").PublicPreview;
  csrf?: string | null;
  create?: React.ReactNode;
  paused?: boolean;
  posts: FeedPost[];
  limit: number;
  shorts?: boolean;
  drafts: CardSummary[];
  loading: boolean;
};

export function ClubReels({ preview, paused, create, posts, drafts, loading, limit, shorts = false, csrf }: Props) {
  const [tab, setTab] = useState<"published" | "drafts" | null>(null);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<ReelSort>("recent");
  const [tag, setTag] = useState("");
  const [removed, setRemoved] = useState<Set<string>>(() => new Set());
  const [removeError, setRemoveError] = useState("");
  async function remove(kind: "draft" | "published", id: string) {
    if (!csrf) return;
    setRemoveError("");
    try {
      await productionRequest(`/own-reels/${kind}/${encodeURIComponent(id)}`, {method:"DELETE"}, csrf);
      setRemoved(previous => new Set(previous).add(kind + "/" + id));
    } catch (error) { setRemoveError(errorText(error)); }
  }
  const refreshed = usePublishedReels(!shorts && Boolean(csrf),true);
  const releases = refreshed.length || !preview ? refreshed : preview.items;
  const [gallery,setGallery] = useState<{posts:Record<string,string[]>;catalog:string[];hidden:string[]}>({posts:{},catalog:[],hidden:[]});
  const [edited,setEdited] = useState<Record<string,string[]>>({});
  useEffect(()=>{
    if (!csrf || shorts) return;
    const controller = new AbortController();
    const refresh = () => productionRequest<typeof gallery>("/own-reels/tags",{signal:controller.signal},csrf)
      .then(data=>{if (!controller.signal.aborted) setGallery(data);}).catch(()=>{});
    void refresh();
    window.addEventListener("studio-reel-prototypes-changed",refresh);
    return ()=>{controller.abort();window.removeEventListener("studio-reel-prototypes-changed",refresh);};
  },[csrf,shorts]);
  const confirmed = useMemo(()=>[...releases].sort((a,b)=>b.date.localeCompare(a.date)).map(r=>{
    const feed = posts.find(p=>matchesPublication(r,p));
    const own = drafts.find(d=>d.id===r.analyticsId);
    return { ...feed, id:"ig-ours-"+(r.code || r.analyticsId), source:"ours", sourceMode:"live", title:r.title,
      username:feed?.username ?? "mosarmclub.vibe", metrics:feed?.metrics ?? {views:0,likes:0},
      permalink:r.url ?? feed?.permalink, topicTags:own?.tags ?? feed?.topicTags,
      thumbUrl:own?.archiveUrl ? undefined : (r.code && Object.hasOwn(preview?.posters ?? {},r.code) ? preview?.posters[r.code] : undefined) ?? own?.coverUrl ?? feed?.thumbUrl,
      mediaUrl:own?.archiveUrl ? undefined : own?.previewUrl ?? feed?.mediaUrl,
      reelMetrics:{shares:r.shares ?? feed?.reelMetrics?.shares,views:r.views ?? feed?.reelMetrics?.views,likes:r.likes ?? feed?.reelMetrics?.likes,sends:r.sends ?? feed?.reelMetrics?.sends},
      originalId:feed?.id, publication:r.analyticsId,
    } satisfies FeedPost & {originalId?:string;publication:string};
  }),[releases,posts,drafts,preview]);
  const published = tab ? tab === "published" : loading || confirmed.length > 0 || posts.length > 0 || !drafts.some(card => !card.archiveUrl);
  const lane = useRef<HTMLElement>(null);
  const positions = useRef({published:0, drafts:0});
  function changeTab(next: "published" | "drafts") {
    positions.current[published ? "published" : "drafts"] = lane.current?.scrollTop ?? 0;
    setTab(next);

  }
  useLayoutEffect(() => {
    const node = lane.current;
    if (!node) return;
    const key = published ? "published" : "drafts";
    node.scrollTop = positions.current[key];
  }, [published,paused]);
  const sources = useMemo(() => ({
    published: [...confirmed,...posts.filter(post=>!releases.some(r=>matchesPublication(r,post)))]
      .filter(post=>!removed.has("published/"+post.id) && !gallery.hidden.includes(post.id) &&
        !("originalId" in post && typeof post.originalId==="string" && gallery.hidden.includes(post.originalId)))
      .map(post=>({
        title:post.title, description:post.description, author:post.username, counts:post.reelMetrics,
        tags:edited[post.id] ?? gallery.posts[post.id] ?? (post.sourceMode==="live" ? reelTags(post.topicTags,post.title,post.description) : []),
        post, card:undefined,
      })),
    drafts: drafts.filter(card => !card.archiveUrl && !card.id.startsWith("pub-") && !releases.some(r=>r.analyticsId===card.id) && !removed.has("draft/" + card.id)).map(card => ({
      title:card.title, description:card.brief, author:undefined, counts:undefined,
      tags:edited[card.id] ?? reelTags(card.tags,card.title,card.brief), post:undefined, card,
    })),
  }), [posts,drafts,removed,confirmed,releases,gallery,edited]);
  // Captions are external historical records. Resolve their tags against the owner's current
  // names, including suppressed tags, without rewriting the original Instagram caption.
  const namesKey = JSON.stringify([...new Set([...sources.published,...sources.drafts].flatMap(item=>item.tags))]
    .filter(name => name.length <= 40 && !/[,\x00-\x1f\x7f]/.test(name)).sort());
  const [resolved, setResolved] = useState<Map<string,string|null>>(new Map());
  useEffect(() => {
    if (!csrf) return;
    const names: string[] = JSON.parse(namesKey);
    if (!names.length) return;
    let controller = new AbortController();
    async function sync() {
      controller.abort();
      controller = new AbortController();
      const {signal} = controller;
      const result = new Map<string,string|null>();
      for (let i=0; i<names.length; i+=256) {
        const data = await productionRequest<{resolved:Record<string,string|null>}>("/prototypes/tags/resolve", {
          method:"POST", body:JSON.stringify({names:names.slice(i,i+256)}), signal,
        },csrf!);
        for (const [name,current] of Object.entries(data.resolved)) result.set(name,current);
      }
      if (!signal.aborted) setResolved(result);
    }
    const refresh = () => {void sync().catch(()=>{/* Keep the last resolved names during a network outage. */});};
    refresh();
    window.addEventListener("focus",refresh);
    return () => {controller.abort(); window.removeEventListener("focus",refresh);};
  },[namesKey,csrf]);
  const items = (published ? sources.published : sources.drafts).map(item => ({
    ...item, tags:uniqueTags(item.tags.flatMap(name => {
      if (!resolved.has(name)) return [name];
      const current = resolved.get(name);
      return current ? [current] : [];
    })),
  }));
  const tags = uniqueTags(items.flatMap(item=>item.tags));
  const activeTag = tags.includes(tag) ? tag : "";
  const ranking = !published && (sort === "likes" || sort === "views") ? "recent" : sort;
  const filtered = items.filter(item=>matchesReel(query,activeTag,item.tags,item.title,item.description,item.author));
  if (ranking === "oldest") filtered.reverse();
  else if (ranking === "likes" || ranking === "views") filtered.sort((a,b)=>(b.counts?.[ranking] ?? -1) - (a.counts?.[ranking] ?? -1));
  else if (ranking === "title") filtered.sort((a,b)=>a.title.localeCompare(b.title,"ru"));
  else if (ranking === "tags") filtered.sort((a,b)=>Number(!a.tags.length)-Number(!b.tags.length) || (a.tags[0] || "").localeCompare(b.tags[0] || "","ru"));
  function editor(kind:"published"|"draft",id:string) {
    if (!csrf || shorts) return;
    return {catalog:uniqueTags([...gallery.catalog,...tags]),save:async (values:string[])=>{
      const saved = await productionRequest<{tags:string[]}>(`/own-reels/${kind}/${encodeURIComponent(id)}`,{method:"PATCH",body:JSON.stringify({tags:values})},csrf);
      setEdited(prev=>({...prev,[id]:saved.tags}));
      window.dispatchEvent(new Event("studio-reel-prototypes-changed"));
      return true;
    }};
  }
  const visible = published ? filtered.slice(0,Math.max(limit,confirmed.length)) : filtered;
  if (paused) return null;
  const delivered = drafts.filter(card => card.archiveUrl && !releases.some(r => r.analyticsId === card.id)
    && matchesReel(query,activeTag,card.tags ?? [],card.title,card.brief));
  return <section ref={lane} onScroll={event=>{positions.current[published ? "published" : "drafts"]=event.currentTarget.scrollTop;}} aria-label={shorts ? "Наши Shorts" : "Наши рилсы"} data-testid="carousel-ours" tabIndex={0} className={styles.club}>
    <div data-reel-toolbar><header className={styles.heading}>
      <h2>Наши</h2>{create}
      <div className={styles.tabs} role="group" aria-label={shorts ? "Наши Shorts" : "Наши рилсы"}>
        <button type="button" aria-label="Опубликовано" title="Опубликовано" aria-pressed={published} onClick={() => changeTab("published")}>
          <Radio size={16} aria-hidden/>
        </button>
        <button type="button" aria-label="Черновики" title="Черновики" aria-pressed={!published} onClick={() => changeTab("drafts")}>
          <Archive size={16} aria-hidden/>
        </button>
      </div>
    </header>
    <ReelFilters ours query={query} setQuery={setQuery} tag={activeTag} setTag={setTag} tags={tags} sort={ranking} setSort={setSort} metrics={published}/></div>
    {removeError && <p role="alert">{removeError}</p>}
    <div className={styles.list} data-testid="carousel-ours-scroll">

      {published && delivered.map(card =>
        <ReelGalleryCard key={card.id} title={card.title} byline="Готово" tags={card.tags}
          href={"?edit=" + encodeURIComponent(card.id)}/>)}
      {visible.map(({post,card,tags:cardTags}) => {
        if (card) return <ReelGalleryCard draft key={card.id} editor={editor("draft",card.id)} video={card.previewUrl} permalink={card.previewPermalink} onRemove={csrf && !shorts ? () => remove("draft",card.id) : undefined} title={card.title} description={card.brief} tags={cardTags} cover={card.coverUrl} href={"?edit=" + encodeURIComponent(card.id)}/>;
        if (!post) return null;
        const release = confirmed.find(r=>r.id===post.id);
        const params = new URLSearchParams({publication:release?.publication ?? post.id,title:post.title.slice(0,240)});
        const code = post.permalink && instagramPostKey(post.permalink);
        if (code) params.set("code",code);
        for (const key of ["views","likes","shares"] as const) {
          const value = post.reelMetrics?.[key];
          if (value != null) params.set(key,String(value));
        }
        return <ReelGalleryCard key={post.id} editor={editor("published",post.id)}
          onRemove={csrf && !shorts ? () => remove("published",post.id) : undefined} tags={cardTags}
          title={post.title} description={post.description} cover={post.thumbUrl} video={post.mediaUrl}
          permalink={csrf ? post.permalink : undefined} href={"?"+params} counts={post.reelMetrics || {}}/>;
      })}
      {!visible.length && !(published && delivered.length) && <p role="status" className={styles.empty}>{(query.trim() || activeTag) && items.length ? "По этому фильтру рилсов нет." : published ? loading ? "Загружаем рилсы…" : shorts ? "В ленте пока нет опубликованных Shorts." : "В ленте пока нет опубликованных рилсов." : "Черновиков пока нет."}</p>}
    </div>
  </section>;
}
