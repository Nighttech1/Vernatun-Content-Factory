"use client";

import { useState, type ReactNode } from "react";
import { ReelPoster } from "./ReelPoster";
import { ReelTagButton, type TagEditor } from "./ReelTagButton";
import { Info, Eye, Heart, Pin, Play, Send, Trash2 } from "lucide-react";
import styles from "./reel-gallery-card.module.css";

const metricIcons = [
  { key: "likes", label: "Лайки", Icon: Heart },
  { key: "views", label: "Просмотры", Icon: Eye },
  { key: "sends", label: "Отправки", Icon: Send },
] as const;
type Metric = typeof metricIcons[number]["key"];
export type ReelCounts = Partial<Record<Metric, number | null>>;
const compact = new Intl.NumberFormat("ru", { notation: "compact", maximumFractionDigits: 1 });

type Props = {
  title: string;
  description?: string | null;
  cover?: string | null;
  video?: string | null;
  permalink?: string | null;
  editor?: TagEditor;
  details?: () => void;
  onOpen?: () => void;
  href?: string;
  counts?: ReelCounts;
  pinned?: boolean;
  draft?: boolean;
  tags?: string[];
  byline?: string;
  player?: ReactNode;
  originalUrl?: string;
  onRemove?: () => Promise<void>;
};

export function ReelGalleryCard({title, description, cover, video, permalink, editor, details, onOpen, href, counts, pinned, draft, tags, byline, player, originalUrl, onRemove}: Props) {
  const [removing, setRemoving] = useState(false);
  const fullCaption = description?.trim() || "";
  const titlePrefix = title.replace(/…$/, "");
  const subtitle = fullCaption.startsWith(titlePrefix) ? fullCaption.slice(titlePrefix.length).trim() : fullCaption;
  const face = (<>
      <ReelPoster cover={cover} video={video} permalink={permalink}/>
      <span className={styles.top}>{!draft && !details && <span className={styles.play}><Play size={13} fill="currentColor" aria-hidden/></span>}
        {pinned && <Pin size={14} aria-label="Закреплён"/>}</span>
      <span className={styles.caption}>
        {byline && <small>{byline}</small>}
        <strong>{title}</strong>
        {subtitle && <span className={styles.description}>{subtitle}</span>}
        {tags?.length ? <small>{tags.map(tag => "#" + tag).join(" ")}</small> : null}
      </span>
    </>);
  return <article className={styles.card}>
    {player || (href
      ? <a href={href} aria-label={title} className={styles.surface} onClick={event => {
          if ((!draft && window.location.pathname!=="/studio/custom-reels") || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          window.history.pushState(null,"",event.currentTarget.href);
        }}>{face}</a>
      : <button type="button" aria-label={title} className={styles.surface} onClick={onOpen}>{face}</button>)}
    {originalUrl && <a className={styles.original} href={originalUrl} target="_blank" rel="noopener noreferrer">Открыть в Instagram</a>}
    {details && <button type="button" className={styles.info} aria-label="Сведения о референсе" title="Сведения о референсе" onClick={details}><Info size={16}/></button>}
    {editor && <ReelTagButton title={title} tags={tags ?? []} editor={editor}/>}
    {onRemove && <button type="button" className={styles.remove} aria-label="Удалить из галереи" title="Удалить из галереи" disabled={removing}
      onClick={async () => {
        if (!window.confirm(`Удалить «${title}» из этой галереи?`)) return;
        setRemoving(true);
        try { await onRemove(); } finally { setRemoving(false); }
      }}><Trash2 size={16} aria-hidden/></button>}
    {counts && !player && <dl className={styles.counters}>
      {metricIcons.map(({key, label, Icon}) => {
        const n = counts[key];
        const known = typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
        return <div key={key} onClick={onOpen ?? (href ? ()=>window.location.pathname==="/studio/custom-reels" ? window.history.pushState(null,"",href) : window.location.assign(href) : undefined)} title={label + " · " + (known ? n.toLocaleString("ru") : "нет данных")}>
          <dt><Icon aria-hidden size={14}/><span className={styles.sr}>{label}</span></dt>
          <dd aria-label={known ? n.toLocaleString("ru") : "Нет данных"}>{known ? compact.format(n).replace(/\s*тыс\./u, "к").replace(/\s+млн/u, "млн") : "—"}</dd>
        </div>;
      })}
    </dl>}
  </article>;
}
