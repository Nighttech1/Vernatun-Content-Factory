"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { FeedPost } from "@/lib/studio/feed-types";
import { ArrowUpRight, Bookmark, Film, RefreshCw, Plus, Tag, Trash2, X } from "lucide-react";
import { errorText, ProductionError, productionRequest, type CardSummary } from "../production/client";
import { embedUrl } from "./embed";
import { ReelFilters, matchesReel, reelTags, uniqueTags, type ReelSort } from "./ReelFilters";
import { ReelGalleryCard } from "./ReelGalleryCard";
import { ProductionVideoPicker } from "./ProductionVideoPicker";
import styles from "./prototypes.module.css";

const metrics = {views: "Просмотры", likes: "Лайки", comments: "Комментарии", shares: "Репосты", saves: "Сохранения"};
const sourceLabels = {instagram: "Instagram", picmany: "PicMany", imginn: "Imginn", legacy: "Архив ленты Студии"};
type Metric = keyof typeof metrics;
type Prototype = Record<Metric, number | null> & {
  id: string; title: string; url: string; coverUrl?: string; caption?: string; sends?: number | null; tags: string[]; source: "manual" | "scout";
  comparison?: {medianViews: number; medianLikes: number; sampleSize: number} | null;
  pinned: boolean; createdAt: string; expiresAt: string | null; author: string | null; metricsObservedAt: string | null; publishedAt: string | null;
  metricSource: keyof typeof sourceLabels | null; metricSourceUrl: string | null;
};
type ScoutStatus = {
  status: "waiting" | "running" | "ready" | "partial" | "empty" | "auth_required" | "quota" | "unavailable";
  lastSuccessAt: string | null; nextRunAt: string | null; slotAt: string | null; deliveredCount: number | null;
};
type Library = {items: Prototype[]; retentionDays: number; tags: string[]; scout?: ScoutStatus};
type Props = {csrf: string | null | undefined; onCard: (card: CardSummary) => void; feed: FeedPost[]};
const date = new Intl.DateTimeFormat("ru-RU", {day: "numeric", month: "short", timeZone: "Europe/Moscow"});
const moscowTime = new Intl.DateTimeFormat("ru-RU", {day: "numeric", month: "short", year:"numeric", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Moscow"});
const metricKeys = Object.keys(metrics) as Metric[];
const count = new Intl.NumberFormat("ru-RU");
function splitTags(text: string) {
  const values = text.split(",").map(t => t.trim().replace(/^#+/, "").trim()).filter(Boolean);
  return values.filter((tag, index) => values.findIndex(t => t.toLocaleLowerCase() === tag.toLocaleLowerCase()) === index);
}
const sourceFilters = {all: "Все", manual: "Мои", scout: "Подборка", pinned: "Закреплённые"};
export function PrototypeLibrary({csrf, onCard, feed}: Props) {
  return <section aria-label="Рилсы-прототипы" className={styles.panel} tabIndex={0} data-testid="reel-prototypes">
    {!csrf && <header className={styles.heading}><Film size={21} aria-hidden/><h2>Референсы</h2></header>}
    {csrf ? <OwnerLibrary key={csrf} csrf={csrf} onCard={onCard} feed={feed}/> :
      csrf === undefined ? <p role="status">Открываем подборку…</p> :
      <div className={styles.locked}><p>Войдите в производство, чтобы открыть сохранённые рилсы и подборку.</p>
        <button type="button" onClick={() => document.getElementById("production-create-entry")?.focus()}>К входу</button></div>}
  </section>;
}

function OwnerLibrary({csrf, onCard, feed}: {csrf: string; onCard: Props["onCard"]; feed: FeedPost[]}) {
  const [data, setData] = useState<Library | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [add, setAdd] = useState(false);
  const [addingTag, setAddingTag] = useState(false);
  const [newTag, setNewTag] = useState("");
  const [addedTag, setAddedTag] = useState("");
  const [query, setQuery] = useState("");
  const [source, setSource] = useState<keyof typeof sourceFilters>("all");
  const [sort, setSort] = useState<ReelSort>("recent");
  const [tag, setTag] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const requestSeq = useRef(0);
  const locked = useRef(false);
  const report = useCallback((err: unknown) => {
    if (err instanceof ProductionError && err.status === 401) window.dispatchEvent(new Event("studio-owner-session-expired"));
    else setError(errorText(err));
  }, []);
  const refresh = useCallback(async (signal?: AbortSignal) => {
    const sequence = ++requestSeq.current;
    try {
      const next = await productionRequest<Library>("/prototypes", {signal});
      if (!signal?.aborted && requestSeq.current === sequence) {setData(next); setError("");}
    } catch (err) { if (!signal?.aborted && requestSeq.current === sequence) report(err); }
  }, [report]);
  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    const activeRefresh = () => { if (!document.hidden && !locked.current) void refresh(controller.signal); };
    const timer = window.setInterval(activeRefresh, 60_000);
    document.addEventListener("visibilitychange", activeRefresh);
    return () => {controller.abort(); clearInterval(timer); document.removeEventListener("visibilitychange", activeRefresh);};
  }, [refresh]);

  async function change(action: () => Promise<void>) {
    if (locked.current) return false;
    locked.current = true; ++requestSeq.current; setBusy(true); setError("");
    try { await action(); return true; }
    catch (err) { report(err); return false; }
    finally { locked.current = false; setBusy(false); }
  }
  async function save(id: string | null, fields: Partial<Pick<Prototype, "url" | "tags" | "title" | "pinned">>) {
    return change(async () => {
      const {item} = await productionRequest<{item: Prototype}>(id ? `/prototypes/${id}` : "/prototypes",
        {method: id ? "PATCH" : "POST", body: JSON.stringify(fields)}, csrf);
      setData(prev => prev && {...prev, tags:[...new Set([...(prev.tags || []), ...item.tags])], items:[item, ...prev.items.filter(row => row.id !== item.id)]});
      window.dispatchEvent(new Event("studio-reel-prototypes-changed"));
      if (!id) {setAdd(false); setTag(""); setSource("all"); setSelected(item.id);}
    });
  }
  async function createTag(e: FormEvent) {
    e.preventDefault();
    await change(async () => {
      const result = await productionRequest<{tag:string; tags:string[]}>("/prototypes/tags",
        {method:"POST", body:JSON.stringify({name:newTag})}, csrf);
      setData(prev => prev && {...prev,tags:result.tags});
      setNewTag(""); setAddedTag(result.tag); setAddingTag(false);
    });
  }
  async function remove(item: Prototype) {
    await change(async () => {
      await productionRequest(`/prototypes/${item.id}`, {method:"DELETE"}, csrf);
      setData(prev => prev && {...prev, items:prev.items.filter(row => row.id !== item.id)});
      window.dispatchEvent(new Event("studio-reel-prototypes-changed"));
      setSelected(null);
    });
  }
  async function openAnalysis(item: Prototype) {
    await change(async () => {
      const card = await productionRequest<CardSummary>(`/prototypes/${encodeURIComponent(item.id)}/draft`, {
        method: "POST", body: JSON.stringify({}),
      }, csrf);
      setSelected(null);
      onCard(card);
    });
  }
  const all = data?.items || [];
  const feedByUrl = new Map(feed.flatMap(post => {
    const url = post.permalink && embedUrl(post.permalink);
    return url ? [[url, post] as const] : [];
  }));
  const enriched = all.map(row => {
    const sourceUrl = embedUrl(row.url);
    const post = sourceUrl ? feedByUrl.get(sourceUrl) : undefined;
    const caption = row.caption || post?.description;
    return {...row, sourceUrl, caption, coverUrl: row.coverUrl || post?.thumbUrl, tags: reelTags(row.tags, row.title, caption)};
  });
  const tags = uniqueTags([...(data?.tags || []), ...enriched.flatMap(row => row.tags)]);
  const activeTag = tags.includes(tag) ? tag : "";
  const rows = enriched.filter(row => (row.source === "manual" || row.comparison || source === "pinned") && (source === "all" || (source === "pinned" ? row.pinned : row.source === source)) && matchesReel(query, activeTag, row.tags, row.title, row.caption, row.author)).sort((a,b) => {
    if (sort === "title") return a.title.localeCompare(b.title,"ru");
    if (sort === "views" || sort === "likes") return (b[sort] ?? -1) - (a[sort] ?? -1) || b.createdAt.localeCompare(a.createdAt);
    if (sort === "tags") return Number(!a.tags.length) - Number(!b.tags.length) || (a.tags[0] || "").localeCompare(b.tags[0] || "","ru") || b.createdAt.localeCompare(a.createdAt);
    return sort === "oldest" ? a.createdAt.localeCompare(b.createdAt) : b.createdAt.localeCompare(a.createdAt);
  });
  const detail = all.find(row => row.id === selected);
  return <>
    <header className={styles.heading}>
      <Film size={21} aria-hidden/><h2>Референсы</h2>
      <div className={styles.headingActions}>
        <button className={styles.primary} type="button" disabled={!data || busy} aria-expanded={add} aria-label="Добавить рилс" title="Добавить рилс"
          onClick={() => {setAdd(v => !v); setAddingTag(false);}}><Plus size={17} aria-hidden/></button>
        <button type="button" disabled={busy} aria-label="Обновить подборку" title="Обновить подборку" onClick={() => void change(() => refresh())}><RefreshCw size={16} aria-hidden/></button>
        <button type="button" disabled={!data || busy} aria-expanded={addingTag} aria-label="Создать тег" title="Создать тег"
          onClick={() => {setAddingTag(v => !v); setAdd(false); setAddedTag("");}}><Tag size={16} aria-hidden/></button>
      </div>
      <small className={styles.syncTime} title="Последнее успешное обновление подборки">
        {data?.scout?.lastSuccessAt ? <time dateTime={data.scout.lastSuccessAt}>{moscowTime.format(new Date(data.scout.lastSuccessAt))} МСК</time> : data ? "Ещё не обновлялась" : "Загрузка…"}
      </small>
    </header>
    {addingTag && <form className={styles.form} onSubmit={createTag}>
      <label>Новый тег<input value={newTag} maxLength={40} required pattern="[^,]+" placeholder="Армянская кухня" onChange={e => setNewTag(e.target.value)}/></label>
      <div className={styles.actions}><button type="submit" className={styles.primary} disabled={busy || !newTag.trim()}>Сохранить тег</button>
        <button type="button" onClick={() => setAddingTag(false)}>Отмена</button></div></form>}
    {addedTag && <small role="status">Тег «{addedTag}» доступен для рилсов.</small>}
    {add && <PrototypeForm catalog={tags} busy={busy} onSave={fields => save(null, fields)} onCancel={() => setAdd(false)}/>}
    <ReelFilters query={query} setQuery={setQuery} tag={activeTag} setTag={setTag} tags={tags} sort={sort} setSort={setSort} active={source !== "all"}>
      <div aria-label="Источник прототипов" className={styles.segments}>{Object.entries(sourceFilters).map(([value,label]) =>
        <button type="button" aria-pressed={source === value} key={value} onClick={() => setSource(value as keyof typeof sourceFilters)}>{label}</button>)}</div>
    </ReelFilters>
    {error && !detail && <div role="alert" className={styles.error}>{error} <button type="button" onClick={() => void refresh()}>Обновить</button></div>}
    <div className={styles.rows}>{rows.map(row => {
      const driveId = row.sourceUrl?.match(/^https:\/\/drive\.google\.com\/file\/d\/([\w-]+)\/preview$/)?.[1];
      const cover = row.coverUrl || (driveId ? `https://drive.google.com/thumbnail?id=${driveId}&sz=w480` : undefined);
      return <ReelGalleryCard key={row.id} title={row.title} description={row.caption} cover={cover}
        pinned={row.pinned} tags={row.tags} byline={[row.author && "@" + row.author.replace(/^@/, ""), row.comparison && liftLabel(row)].filter(Boolean).join(" · ")}
        counts={driveId ? undefined : {likes: row.likes, views: row.views, sends: row.sends}}
        onOpen={() => {setError(""); setSelected(row.id);}}/>;
    })}
    {!rows.length && <p className={styles.empty}>{!data ? (error ? "Список недоступен" : "Загрузка прототипов…") : all.length ? "По этому фильтру рилсов пока нет." : "Добавьте ссылку на первый рилс. Здесь же появятся рекомендации для клуба."}</p>}</div>
    {detail && <PrototypeDetail key={detail.id} catalog={tags} item={detail} busy={busy} error={error} save={fields => save(detail.id,fields)}
      remove={() => void remove(detail)} openAnalysis={() => void openAnalysis(detail)} close={() => {setSelected(null); setError("");}}/>}
  </>;
}

function PrototypeForm({item, catalog, busy, onSave, onCancel}: {item?: Prototype; catalog:string[]; busy:boolean;
  onSave:(fields:{url?:string; title?:string; tags:string[]})=>Promise<boolean>; onCancel:()=>void}) {
  const [url,setUrl] = useState("");
  const [picker,setPicker] = useState(false);
  const [title,setTitle] = useState(item?.title || "");
  const [tags,setTags] = useState(item?.tags.join(", ") || "");
  const [invalid,setInvalid] = useState("");
  async function submit(e: FormEvent) {
    e.preventDefault();
    const values = splitTags(tags);
    if (values.length > 16 || values.some(value => [...value].length > 40)) {
      setInvalid("Можно добавить до 16 тегов, каждый длиной до 40 знаков.");
      return;
    }
    setInvalid("");
    const fields = {...(item ? {} : {url:url.trim()}), ...(title.trim() ? {title:title.trim()} : {}), tags:values};
    if (await onSave(fields)) onCancel();
  }
  return <form className={styles.form} onSubmit={submit}>
    {!item && <label>Ссылка на Instagram или видео в Google Диске<input type="url" required maxLength={2000} value={url} onChange={e => setUrl(e.target.value)} placeholder="https://www.instagram.com/reel/…"/></label>}
    {!item && <><button type="button" aria-expanded={picker} onClick={() => setPicker(v => !v)}>Выбрать видео из производства</button>
      {picker && <ProductionVideoPicker pick={choice => {setUrl(choice.url); setTitle(v => v || choice.title.slice(0,160)); setPicker(false);}}/>}</>}
    <label>Название<input value={title} maxLength={160} onChange={e => setTitle(e.target.value)} placeholder="Как запомнить этот рилс"/></label>
    {catalog.length > 0 && <label>Добавить тег из списка<select value="" onChange={e => {
      const value = e.target.value;
      if (value) setTags(current => splitTags(current + ", " + value).join(", "));
    }}><option value="">Выберите тег</option>{catalog.map(t => <option key={t} value={t}
      disabled={splitTags(tags).some(existing => existing.toLocaleLowerCase() === t.toLocaleLowerCase())}>{t}</option>)}</select></label>}
    <label>Теги через запятую<input value={tags} maxLength={500} onChange={e => setTags(e.target.value)} placeholder="юмор, армянский язык"/></label>
    {invalid && <p role="alert" className={styles.error}>{invalid}</p>}
    <div className={styles.actions}><button type="submit" className={styles.primary} disabled={busy}>Сохранить</button><button type="button" disabled={busy} onClick={onCancel}>Отмена</button></div>
  </form>;
}

function liftLabel(item: Prototype) {
  const c = item.comparison;
  if (!c || item.views == null || item.likes == null) return "";
  const ratio = (value:number) => value.toLocaleString("ru-RU", {maximumFractionDigits:1});
  return `Просмотры ×${ratio(item.views / c.medianViews)} · лайки ×${ratio(item.likes / c.medianLikes)}`;
}

function PrototypeDetail({item, catalog, busy, error, save, remove, openAnalysis, close}: {item: Prototype; catalog:string[]; busy:boolean; error:string;
  save:(fields:Partial<Pick<Prototype,"tags"|"pinned"|"title">>)=>Promise<boolean>; remove:()=>void; openAnalysis:()=>void; close:()=>void}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [edit,setEdit] = useState(false);
  const [confirm,setConfirm] = useState(false);
  const src = embedUrl(item.url);
  const isDrive = src?.startsWith("https://drive.google.com/");
  useEffect(() => {const el=dialog.current; el?.showModal(); return () => {el?.close();};}, []);
  return <dialog ref={dialog} className={styles.dialog} aria-labelledby="prototype-title" onCancel={e => {e.preventDefault(); close();}}>
    <header className={styles.heading}><h2 id="prototype-title">{item.title}</h2><button type="button" onClick={close} aria-label="Закрыть прототип"><X size={20}/></button></header>
    <div className={styles.detail}><div className={styles.media}>{src && <iframe src={src} title={`Просмотр рилса «${item.title}»`} allow="autoplay; encrypted-media; fullscreen; picture-in-picture" allowFullScreen referrerPolicy="strict-origin-when-cross-origin"/>}
      <a href={src ? item.url : undefined} target="_blank" rel="noopener noreferrer">Открыть в {isDrive ? "Google Диске" : "Instagram"} <ArrowUpRight size={16}/></a>
      <small>{isDrive ? "Видео доступно только тем, кому открыт доступ на Диске. Если плеер просит войти, откройте файл на Диске." : "Для просмотра здесь автор должен разрешить встраивание публичного рилса."}</small></div>
    <div className={styles.controls}><div className={styles.tags}>{item.tags.map(t => <span key={t}>#{t}</span>)}</div>
      <p>{item.source === "manual" ? "Добавлен вами" : "Подборка для клуба"} · {item.expiresAt && !item.pinned ? `До ${date.format(new Date(item.expiresAt))}` : "Хранится до ручного удаления"}</p>
      {(item.source === "scout" || metricKeys.some(key => item[key] != null)) && <section className={styles.metrics} aria-label="Показатели рилса">
        <h3>Показатели рилса</h3>
        {item.comparison && <div><strong>{liftLabel(item)}</strong><p>Медиана по {item.comparison.sampleSize} предыдущим рилсам автора: {count.format(item.comparison.medianViews)} просмотров и {count.format(item.comparison.medianLikes)} лайков.</p></div>}
        <dl>{metricKeys.map(key => <div key={key}><dt>{metrics[key]}</dt><dd>{item[key] == null ? "Нет данных" : count.format(item[key])}</dd></div>)}</dl>
        <small>Источник показателей · {item.metricSource && item.metricSourceUrl
          ? <a className={styles.metricSource} href={item.metricSourceUrl} target="_blank" rel="noopener noreferrer">{sourceLabels[item.metricSource]} <ArrowUpRight size={12}/></a>
          : item.metricSource ? sourceLabels[item.metricSource] : "Не указан в архиве"}</small>
        {item.publishedAt && <small>Ролик опубликован {date.format(new Date(item.publishedAt))}</small>}
        {item.metricsObservedAt && <small>Проверено {moscowTime.format(new Date(item.metricsObservedAt))} МСК</small>}
      </section>}
      <div className={styles.actions}><button type="button" className={styles.primary} disabled={busy} onClick={openAnalysis}>Разобрать в чате</button></div>
      <div className={styles.actions}><button type="button" aria-pressed={item.pinned} disabled={busy} onClick={() => void save({pinned:!item.pinned})}><Bookmark size={15} fill={item.pinned ? "currentColor":"none"}/>{item.pinned ? "Открепить" : "Закрепить"}</button>
        <button type="button" aria-expanded={edit} onClick={() => setEdit(v => !v)}>Название и теги</button>
        <button type="button" aria-expanded={confirm} onClick={() => setConfirm(v => !v)}><Trash2 size={15}/>Удалить</button></div>
      {edit && <PrototypeForm catalog={catalog} item={item} busy={busy} onSave={save} onCancel={() => setEdit(false)}/>}
      {confirm && <div className={styles.form}><p>Удалить этот рилс из вашей библиотеки?</p><div className={styles.actions}>
        <button type="button" disabled={busy} onClick={remove}>Да, удалить</button><button type="button" onClick={() => setConfirm(false)}>Оставить</button></div></div>}
      {error && <p className={styles.error} role="alert">{error}</p>}
    </div></div>
  </dialog>;
}
