"use client";
import { usePublishedReels, matchesPublication, ReelReceipt } from "@/components/growth-center/PublishedReels";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Archive, Radio } from "lucide-react";
import { ReelFilters, matchesReel, reelTags, uniqueTags, type ReelSort } from "./ReelFilters";
import { ReelGalleryCard } from "./ReelGalleryCard";
import { errorText, productionRequest, type CardSummary } from "../production/client";
import type { FeedPost } from "@/lib/studio/feed-types";
import { embedUrl } from "./embed";
import styles from "./gallery.module.css";

type Props = {
  csrf?: string | null;
  posts: FeedPost[];
  limit: number;
  shorts?: boolean;
  drafts: CardSummary[];
  loading: boolean;
};

export function ClubReels({ posts, drafts, loading, limit, shorts = false, csrf }: Props) {
  const [tab, setTab] = useState<"published" | "drafts" | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const [failedVideo, setFailedVideo] = useState<string | null>(null);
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
  const releases = usePublishedReels(!shorts);
  const confirmed = useMemo(()=>releases.filter(r=>!posts.some(p=>matchesPublication(r,p))),[releases,posts]);
  const published = tab ? tab === "published" : loading || confirmed.length > 0 || posts.length > 0 || drafts.length === 0;
  const lane = useRef<HTMLElement>(null);
  const positions = useRef({published:0, drafts:0});
  function changeTab(next: "published" | "drafts") {
    positions.current[published ? "published" : "drafts"] = lane.current?.scrollTop ?? 0;
    setTab(next);
    setPlaying(null);
  }
  useLayoutEffect(() => {
    if (lane.current) lane.current.scrollTop = positions.current[published ? "published" : "drafts"];
  }, [published]);
  const sources = useMemo(() => ({
    published: posts.filter(post => !removed.has("published/" + post.id)).map(post => ({
      title:post.title, description:post.description, author:post.username, counts:post.reelMetrics,
      tags:post.sourceMode === "live" ? reelTags(post.topicTags, post.title, post.description) : [],
      post, card:undefined,
    })),
    drafts: drafts.filter(card => !confirmed.some(r=>r.analyticsId===card.id) && !removed.has("draft/" + card.id)).map(card => ({
      title:card.title, description:card.brief, author:undefined, counts:undefined,
      tags:reelTags(card.tags,card.title,card.brief), post:undefined, card,
    })),
  }), [posts,drafts,removed,confirmed]);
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
      if (!resolved.has(name)) return item.card?.tags?.includes(name) ? [name] : [];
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
  const receipts = published && !activeTag ? confirmed.filter(r=>[r.title,...r.aliases,"@mosarmclub.vibe"].join(" ").toLowerCase().includes(query.trim().toLowerCase())) : [];
  const visible = published ? filtered.slice(0,limit) : filtered;
  return <section ref={lane} aria-label={shorts ? "Наши Shorts" : "Наши рилсы"} data-testid="carousel-ours" tabIndex={0} className={styles.club}>
    <div data-reel-toolbar><header className={styles.heading}>
      <h2>Наши</h2>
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
      {receipts.map(r=><ReelReceipt key={r.analyticsId} reel={r}/>)}
      {visible.map(({post,card,tags:cardTags}) => {
        if (card) return <ReelGalleryCard draft key={card.id} onRemove={csrf && !shorts ? () => remove("draft",card.id) : undefined} title={card.title} description={card.brief} tags={cardTags} cover={card.coverUrl} href={"?edit=" + encodeURIComponent(card.id)}/>;
        if (!post) return null;
        const embed = post.permalink && embedUrl(post.permalink);
        const instagramUrl = embed?.startsWith("https://www.instagram.com/") ? embed.replace(/embed\/$/,"") : undefined;
        const active = playing === post.id;
        const player = !active ? undefined :
          post.mediaUrl && failedVideo !== post.id ? <video controls playsInline autoPlay preload="metadata" src={post.mediaUrl} poster={post.thumbUrl}
            aria-label={post.title} onError={() => setFailedVideo(post.id)}/> :
          instagramUrl ? undefined : embed ? <iframe title={post.title} src={embed} allowFullScreen/> : <p role="status">Видео временно недоступно.</p>;
        return <ReelGalleryCard key={post.id} onRemove={csrf && !shorts ? () => remove("published",post.id) : undefined} tags={cardTags} title={post.title} description={post.description} cover={post.thumbUrl}
          onOpen={() => setPlaying(post.id)} player={player} originalUrl={active ? instagramUrl : undefined} counts={post.reelMetrics || {}}/>;
      })}
      {!receipts.length && !visible.length && <p role="status" className={styles.empty}>{(query.trim() || activeTag) && items.length ? "По этому фильтру рилсов нет." : published ? loading ? "Загружаем рилсы…" : shorts ? "В ленте пока нет опубликованных Shorts." : "В ленте пока нет опубликованных рилсов." : "Черновиков пока нет."}</p>}
    </div>
  </section>;
}
