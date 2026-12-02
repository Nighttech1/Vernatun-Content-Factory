"use client";

import { useState } from "react";
import { Clapperboard, Film, Play } from "lucide-react";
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
    <header className={styles.heading}><Clapperboard size={19} aria-hidden/><h2>Наши</h2>
      <span aria-label="Количество рилсов">{published ? visiblePosts.length : visibleDrafts.length}</span>
    </header>
    <div className={styles.tabs} role="group" aria-label="Наши рилсы">
      <button type="button" aria-pressed={published} onClick={() => {setTab("published"); setPlaying(null);}}>Опубликовано</button>
      <button type="button" aria-pressed={!published} onClick={() => {setTab("drafts"); setPlaying(null);}}>Черновики</button>
    </div>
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
        return <article key={post.id} className={styles.post}>
          {playing === post.id && post.mediaUrl && failedVideo !== post.id ? <video controls playsInline autoPlay preload="metadata" src={post.mediaUrl} poster={post.thumbUrl} aria-label={post.title}
            onError={() => setFailedVideo(post.id)}/> :
            playing === post.id && embed ? <iframe title={post.title} src={embed} allowFullScreen/> :
            <button type="button" className={styles.watch} aria-label={`Смотреть: ${post.title}`} disabled={!post.mediaUrl && !embed} onClick={() => setPlaying(post.id)}>
              {post.thumbUrl && <img src={post.thumbUrl} alt="" loading="lazy" onError={e => {e.currentTarget.hidden = true;}}/>}
              <Play size={23} fill="currentColor" aria-hidden/>
            </button>}
          <h3>{post.title}</h3>{playing === post.id && failedVideo === post.id && !embed && <p role="status">Видео временно недоступно.</p>}{post.permalink && embed && <a href={post.permalink} target="_blank" rel="noopener noreferrer">В Instagram ↗</a>}
        </article>;
      }) : visibleDrafts.map(card => <button className={styles.draft} type="button" key={card.id} onClick={() => onCard(card)}><Film size={20} aria-hidden/>{card.title}</button>)}
      {(published ? !visiblePosts.length : !visibleDrafts.length) && <p role="status" className={styles.empty}>{query.trim() && (published ? posts.length : drafts.length) ? "По этому запросу рилсов нет." : published ? loading ? "Загружаем рилсы…" : "В ленте пока нет опубликованных рилсов." : "Черновиков пока нет."}</p>}
    </div>
  </section>;
}
