"use client";

import { useState } from "react";
import { Archive, Radio } from "lucide-react";
import { ReelGalleryCard } from "./ReelGalleryCard";
import type { CardSummary } from "../production/client";
import type { FeedPost } from "@/lib/studio/feed-types";
import { embedUrl } from "./embed";
import styles from "./gallery.module.css";

type Props = {
  posts: FeedPost[];
  drafts: CardSummary[];
  loading: boolean;
  onCard: (card: CardSummary) => void;
};

export function ClubReels({ posts, drafts, loading, onCard }: Props) {
  const [tab, setTab] = useState<"published" | "drafts" | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const [failedVideo, setFailedVideo] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState("newest");
  const published = tab ? tab === "published" : loading || posts.length > 0 || drafts.length === 0;
  const matches = (title: string) => title.toLocaleLowerCase("ru").includes(query.trim().toLocaleLowerCase("ru"));
  const visiblePosts = posts.filter(post => matches(post.title));
  if (sort === "oldest") visiblePosts.reverse();
  if (sort === "likes") visiblePosts.sort((a, b) => b.metrics.likes - a.metrics.likes);
  const visibleDrafts = drafts.filter(card => matches(card.title));
  return <section aria-label="Наши рилсы" data-testid="carousel-ours" className={styles.club}>
    <header className={styles.heading}>
      <h2>Наши</h2>
      <div className={styles.tabs} role="group" aria-label="Наши рилсы">
        <button type="button" aria-label="Опубликовано" title="Опубликовано" aria-pressed={published} onClick={() => {setTab("published"); setPlaying(null);}}>
          <Radio size={16} aria-hidden/><span>Опубликовано</span>
        </button>
        <button type="button" aria-label="Черновики" title="Черновики" aria-pressed={!published} onClick={() => {setTab("drafts"); setPlaying(null);}}>
          <Archive size={16} aria-hidden/><span>Черновики</span>
        </button>
      </div>
    </header>
    {(published ? posts.length : drafts.length) > 0 && <details className={styles.tools}>
      <summary>Поиск и сортировка</summary>
      <input aria-label="Поиск наших рилсов" type="search" placeholder="Поиск по названию" value={query} onChange={e => setQuery(e.target.value)}/>
      {published && <select aria-label="Сортировка наших рилсов" value={sort} onChange={e => setSort(e.target.value)}>
        <option value="newest">Сначала новые</option><option value="oldest">Сначала старые</option><option value="likes">По лайкам</option>
      </select>}
    </details>}
    <div className={styles.list} data-testid="carousel-ours-scroll">
      {published ? visiblePosts.map(post => {
        // Instagram sometimes returns /p/ permalinks for media marked REELS.
        const embed = post.permalink && embedUrl(post.permalink.replace(/\/p\/([\w-]+)\/?$/, "/reel/$1/"));
        const player = playing !== post.id ? undefined :
          post.mediaUrl && failedVideo !== post.id ? <video controls playsInline autoPlay preload="metadata" src={post.mediaUrl} poster={post.thumbUrl}
            aria-label={post.title} onError={() => setFailedVideo(post.id)}/> :
          embed ? <iframe title={post.title} src={embed} allowFullScreen/> : <p role="status">Видео временно недоступно.</p>;
        return <ReelGalleryCard key={post.id} title={post.title} description={post.description} cover={post.thumbUrl}
          onOpen={() => setPlaying(post.id)} player={player} counts={post.reelMetrics || {}}/>;
      }) : visibleDrafts.map(card =>
        <ReelGalleryCard draft key={card.id} title={card.title} description={card.brief} cover={card.coverUrl} onOpen={() => onCard(card)}/>
      )}
      {(published ? !visiblePosts.length : !visibleDrafts.length) && <p role="status" className={styles.empty}>{query.trim() && (published ? posts.length : drafts.length) ? "По этому запросу рилсов нет." : published ? loading ? "Загружаем рилсы…" : "В ленте пока нет опубликованных рилсов." : "Черновиков пока нет."}</p>}
    </div>
  </section>;
}
