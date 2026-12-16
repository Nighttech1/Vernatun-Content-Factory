"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import type { FeedPost } from "@/lib/studio/feed-types";
import { Play, ArrowUpRight, Bookmark, Film, RefreshCw, Search, Plus, Tag, Trash2, X } from "lucide-react";
import { errorText, ProductionError, productionRequest, type CardSummary } from "../production/client";
import { embedUrl } from "./embed";
import { ReelFilters, matchesReel, uniqueTags, type ReelSort } from "./ReelFilters";
import { ReelPoster } from "./ReelPoster";
import { ReelGalleryCard } from "./ReelGalleryCard";
import { ProductionVideoPicker } from "./ProductionVideoPicker";
import { FindReels, type Runs } from "./FindReels";
import { type Intel, ReferenceEvidence, intelSummary, num, objects, strings, safeLink, textValue } from "./ReferenceEvidence";
import styles from "./prototypes.module.css";

const metrics = {views: "Просмотры", likes: "Лайки", comments: "Комментарии", shares: "Репосты", saves: "Сохранения"};
const sourceLabels = {live_web:"Открытый источник", instagram: "Instagram", picmany: "PicMany", imginn: "Imginn", legacy: "Архив ленты Студии"};
type Metric = keyof typeof metrics;
type Prototype = Record<Metric, number | null> & {
  id: string; title: string; url: string; coverUrl?: string; caption?: string; sends?: number | null; tags: string[]; source: "manual" | "scout";
  intelligence?: Intel | null; decision: string;
  comparison?: {medianViews: number; medianLikes: number; sampleSize: number} | null;
  pinned: boolean; createdAt: string; expiresAt: string | null; author: string | null; metricsObservedAt: string | null; publishedAt: string | null;
  metricSource: keyof typeof sourceLabels | null; metricSourceUrl: string | null;
};
type ScoutStatus = {
  status: "waiting" | "running" | "ready" | "partial" | "empty" | "auth_required" | "quota" | "unavailable";
  lastSuccessAt: string | null; nextRunAt: string | null; slotAt: string | null; deliveredCount: number | null;
};
type Library = {items: Prototype[]; retentionDays: number; tags: string[]; scout?: ScoutStatus};
type Props = {paused?:boolean; csrf: string | null | undefined; onCard: (card: CardSummary, monitor?: "source" | "script") => void; feed: FeedPost[]};
const date = new Intl.DateTimeFormat("ru-RU", {day: "numeric", month: "short", timeZone: "Europe/Moscow"});
const moscowTime = new Intl.DateTimeFormat("ru-RU", {day: "numeric", month: "short", year:"numeric", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Moscow"});
const metricKeys = Object.keys(metrics) as Metric[];
const count = new Intl.NumberFormat("ru-RU");
function splitTags(text: string) {
  const values = text.split(",").map(t => t.trim().replace(/^#+/, "").trim()).filter(Boolean);
  return values.filter((tag, index) => values.findIndex(t => t.toLocaleLowerCase() === tag.toLocaleLowerCase()) === index);
}
export function PrototypeLibrary({csrf, onCard, feed, paused}: Props) {
  if (csrf) return <OwnerLibrary key={csrf} csrf={csrf} onCard={onCard} feed={feed} paused={paused}/>;
  if (paused) return null;
  return <section aria-label="Рилсы-прототипы" className={styles.panel} tabIndex={0} data-testid="reel-prototypes">
    {!csrf && <header className={styles.heading}><Film size={21} aria-hidden/><h2>Референсы</h2></header>}
    {csrf === undefined ? <p role="status">Открываем подборку…</p> :
      <div className={styles.locked}><p>Войдите в производство, чтобы открыть сохранённые рилсы и подборку.</p>
        <button type="button" onClick={() => document.getElementById("production-create-entry")?.focus()}>К входу</button></div>}
  </section>;
}

function OwnerLibrary({csrf, onCard, feed, paused}: Props & {csrf:string}) {
  const lane=useRef<HTMLElement>(null);
  const position=useRef(0);
  useLayoutEffect(()=>{
    const node=lane.current;
    if (!node) return;
    node.scrollTop=position.current;
    return ()=>{position.current=node.scrollTop;};
  },[paused]);
  const [data, setData] = useState<Library | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [add, setAdd] = useState(false);
  const [addingTag, setAddingTag] = useState(false);
  const [newTag, setNewTag] = useState("");
  const [addedTag, setAddedTag] = useState("");
  const [query, setQuery] = useState("");
  const toolbar=useRef<HTMLDivElement>(null);
  const showNew=useRef(false);
  const [runs,setRuns] = useState<Runs|null>(null);
  const [find,setFind] = useState(false);
  const [runError,setRunError] = useState("");
  const terminalSignature=useRef("");
  const runSequence=useRef(0);
  const [sort, setSort] = useState<ReelSort>("recent");
  const [tag, setTag] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [full,setFull]=useState<Prototype|null>(null);
  useEffect(()=>{
    setFull(null);
    if(!selected)return;
    const ac=new AbortController();
    productionRequest<{item:Prototype}>(`/prototypes/${selected}/review`,{method:"POST",body:"{}",signal:ac.signal},csrf).then(({item})=>{if(!ac.signal.aborted)setFull(item);}).catch(e=>{if(!ac.signal.aborted)setError(errorText(e));});
    return ()=>ac.abort();
  },[selected,csrf]);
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
    if (paused) return;
    void refresh(controller.signal);
    const activeRefresh = () => { if (!document.hidden && !locked.current) void refresh(controller.signal); };
    const timer = window.setInterval(activeRefresh, 60_000);
    document.addEventListener("visibilitychange", activeRefresh);
    return () => {controller.abort(); clearInterval(timer); document.removeEventListener("visibilitychange", activeRefresh);};
  }, [refresh,paused]);

  const runState=textValue(runs?.status.status);
  const searching=Boolean(runs?.pending || ["queued","running","retrying"].includes(runState));
  const poll=useCallback(async (signal?:AbortSignal) => {
    const sequence=++runSequence.current;
    try {
      const r=await productionRequest<Runs>("/intelligence/runs",{signal});
      if(signal?.aborted || runSequence.current!==sequence)return;
      const receipt=[r.status.runId,r.status.lastAttemptAt,r.status.status,r.status.deliveredCount].join("/");
      if(terminalSignature.current && receipt!==terminalSignature.current && !r.pending && !["running","queued","retrying"].includes(textValue(r.status.status))) {
        // Committing terminal state restarts the polling effect and aborts its signal.
        // Finish importing the edition before switching out of the fast polling interval.
        await refresh(signal);
        if(signal?.aborted || runSequence.current!==sequence)return;
        if(showNew.current){
          showNew.current=false;
          requestAnimationFrame(()=>toolbar.current?.closest("section")?.scrollTo({top:0}));
        }
      }
      terminalSignature.current=receipt;
      setRuns(r);setRunError("");
    } catch(e) {if(!signal?.aborted && runSequence.current===sequence)setRunError(errorText(e));}
  },[refresh]);
  useEffect(()=>{
    const ac=new AbortController();void poll(ac.signal);
    const timer=window.setInterval(()=>{if(!document.hidden)void poll(ac.signal);},searching?3000:60000);
    return ()=>{ac.abort();clearInterval(timer);};
  },[poll,searching]);
  async function launch() {
    return change(async()=>{
      const receipt=await productionRequest<{requestId:string;requestedAt:string}>("/intelligence/runs",{method:"POST",body:JSON.stringify({requestId:crypto.randomUUID()})},csrf);
      showNew.current=true;
      terminalSignature.current="queued/"+receipt.requestId;
      ++runSequence.current;
      setRuns(old=>({status:old?.status||{},runs:old?.runs||[],pending:receipt}));
      setSort("recent");setQuery("");setTag("");
    });
  }
  async function change(action: () => Promise<void>) {
    if (locked.current) return false;
    locked.current = true; ++requestSeq.current; setBusy(true); setError("");
    try { await action(); return true; }
    catch (err) { report(err); return false; }
    finally { locked.current = false; setBusy(false); }
  }
  async function save(id: string | null, fields: Partial<Pick<Prototype, "url" | "tags" | "title" | "pinned" | "decision">>) {
    return change(async () => {
      const {item} = await productionRequest<{item: Prototype}>(id ? `/prototypes/${id}` : "/prototypes",
        {method: id ? "PATCH" : "POST", body: JSON.stringify(fields)}, csrf);
      setData(prev => prev && {...prev, tags:[...new Set([...(prev.tags || []), ...item.tags])], items:[item, ...prev.items.filter(row => row.id !== item.id)]});
      if(selected===item.id)setFull(item);
      window.dispatchEvent(new Event("studio-reel-prototypes-changed"));
      if (!id) {setAdd(false); setTag(""); setSelected(item.id);}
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
  async function openAnalysis(item: Prototype, script=false) {
    await change(async () => {
      const card = await productionRequest<CardSummary>(`/prototypes/${encodeURIComponent(item.id)}/draft`, {
        method: "POST", body: JSON.stringify({}),
      }, csrf);
      if(script) await productionRequest(`/cards/${card.id}/story`,{method:"POST",body:JSON.stringify({action:"generate",requestId:crypto.randomUUID()})},csrf);
      setSelected(null);
      onCard(card,script ? "script" : "source");
    });
  }
  if (paused) return null;
  const all = data?.items || [];
  const feedByUrl = new Map(feed.flatMap(post => {
    const url = post.sourceMode === "live" && post.permalink && embedUrl(post.permalink);
    return url ? [[url, post] as const] : [];
  }));
  function enrich(row: Prototype) {
    const sourceUrl = embedUrl(row.url);
    const post = sourceUrl ? feedByUrl.get(sourceUrl) : undefined;
    const caption = row.caption || post?.description;
    return {...row, sourceUrl, caption, author:row.author || post?.username || null, coverUrl:row.coverUrl || post?.thumbUrl, mediaUrl:post?.mediaType === "VIDEO" ? post.mediaUrl : undefined};
  }
  const enriched = all.map(enrich);
  const tags = uniqueTags([...(data?.tags || []), ...enriched.flatMap(row => row.tags)]);
  const activeTag = tags.includes(tag) ? tag : "";
  const rows = enriched.filter(row => row.decision === "active" && matchesReel(query,activeTag,row.tags,row.title,row.caption,row.author,textValue(row.intelligence?.adaptation_description))).sort((a,b) => {
    if (sort === "score" || sort==="growth") {
      const key=sort==="score"?"total_score":"outlier_multiplier";
      return (num(b.intelligence?.[key]) ?? -1)-(num(a.intelligence?.[key]) ?? -1) || b.createdAt.localeCompare(a.createdAt);
    }
    if (sort==="freshness") return (b.publishedAt||"").localeCompare(a.publishedAt||"") || b.createdAt.localeCompare(a.createdAt);
    if (sort === "title") return a.title.localeCompare(b.title,"ru");
    if (sort === "views" || sort === "likes") return (b[sort] ?? -1) - (a[sort] ?? -1) || b.createdAt.localeCompare(a.createdAt);
    if (sort === "tags") return Number(!a.tags.length) - Number(!b.tags.length) || (a.tags[0] || "").localeCompare(b.tags[0] || "","ru") || b.createdAt.localeCompare(a.createdAt);
    if(sort === "oldest") return a.createdAt.localeCompare(b.createdAt);
    return b.createdAt.localeCompare(a.createdAt)
      || Number(Boolean(b.intelligence?.is_daily_favorite))-Number(Boolean(a.intelligence?.is_daily_favorite))
      || (num(b.intelligence?.total_score) ?? -1)-(num(a.intelligence?.total_score) ?? -1);
  });
  const detail = full?.id===selected ? enrich(full) : enriched.find(row => row.id===selected);
  return <section ref={lane} aria-label="Рилсы-прототипы" className={styles.panel} tabIndex={0} data-testid="reel-prototypes">
    <div ref={toolbar} data-reel-toolbar><header className={styles.heading}>
      <Film size={21} aria-hidden/><h2>Референсы</h2>
      <div className={styles.headingActions}>
        <button className={styles.primary} type="button" disabled={!data || busy} aria-expanded={add} aria-label="Добавить рилс" title="Добавить рилс"
          onClick={() => {setAdd(v => !v); setAddingTag(false);}}><Plus size={17} aria-hidden/></button>
        <button type="button" disabled={busy || searching} aria-label="Обновить подборку" title="Найти ещё 5 Instagram Reels" onClick={() => void launch()}><RefreshCw size={16} aria-hidden/></button>
        <button type="button" aria-label="Найти Reels" title="Настроить поиск и посмотреть историю" onClick={()=>{setFind(true);}}><Search size={16} aria-hidden/></button>
        <button type="button" disabled={!data || busy} aria-expanded={addingTag} aria-label="Создать тег" title="Создать тег"
          onClick={() => {setAddingTag(v => !v); setAdd(false); setAddedTag("");}}><Tag size={16} aria-hidden/></button>
      </div>
      <small className={styles.syncTime} title="Последнее успешное обновление подборки">
        {data?.scout?.lastSuccessAt ? <time dateTime={data.scout.lastSuccessAt}>{moscowTime.format(new Date(data.scout.lastSuccessAt))} МСК</time> : data ? "Ещё не обновлялась" : "Загрузка…"}
      </small>
    </header>
    <ReelFilters query={query} setQuery={setQuery} tag={activeTag} setTag={setTag} tags={tags} sort={sort} setSort={setSort}/></div>
    {(searching || runError) && <p role="status" aria-live="polite" className={styles.statusLine}>{runError || (runState==="running"?"Разведка ищет референсы…":runState==="retrying"?"Повторяем поиск…":"Поиск поставлен в очередь")}</p>}
    {addingTag && <form className={styles.form} onSubmit={createTag}>
      <label>Новый тег<input value={newTag} maxLength={40} required pattern="[^,]+" placeholder="Армянская кухня" onChange={e => setNewTag(e.target.value)}/></label>
      <div className={styles.actions}><button type="submit" className={styles.primary} disabled={busy || !newTag.trim()}>Сохранить тег</button>
        <button type="button" onClick={() => setAddingTag(false)}>Отмена</button></div></form>}
    {addedTag && <small role="status">Тег «{addedTag}» доступен для рилсов.</small>}
    {add && <PrototypeForm catalog={tags} busy={busy} onSave={fields => save(null, fields)} onCancel={() => setAdd(false)}/>}
    {error && !detail && <div role="alert" className={styles.error}>{error} <button type="button" onClick={() => void refresh()}>Обновить</button></div>}
    <div className={styles.rows}>{rows.map(row => {
      const driveId = row.sourceUrl?.match(/^https:\/\/drive\.google\.com\/file\/d\/([\w-]+)\/preview$/)?.[1];
      const cover = row.coverUrl || (driveId ? `https://drive.google.com/thumbnail?id=${driveId}&sz=w480` : undefined);
      return <ReelGalleryCard key={row.id} title={row.title} description={row.caption} cover={cover}
        onRemove={() => remove(row)} video={row.mediaUrl} permalink={row.url}
        editor={{catalog:tags,save:values=>save(row.id,{tags:values})}}
        details={() => {setError(""); setSelected(row.id);}}
        pinned={row.pinned} tags={row.tags} byline={[row.intelligence && intelSummary(row.intelligence), row.intelligence && row.publishedAt && date.format(new Date(row.publishedAt)), row.author && "@" + row.author.replace(/^@/, ""), row.comparison && liftLabel(row)].filter(Boolean).join(" · ")}
        counts={driveId ? undefined : {likes: row.likes, views: row.views, sends: row.sends}}
        onOpen={() => window.history.pushState(null,"","?reference="+encodeURIComponent(row.id))}/>;
    })}
    {!rows.length && <p className={styles.empty}>{!data ? (error ? "Список недоступен" : "Загрузка прототипов…") : all.length ? "По этому фильтру рилсов пока нет." : "Добавьте ссылку на первый рилс. Здесь же появятся рекомендации для клуба."}</p>}</div>
    {detail && <PrototypeDetail key={detail.id} catalog={tags} item={detail} busy={busy} error={error} save={fields => save(detail.id,fields)}
      remove={() => void remove(detail)} openAnalysis={script => void openAnalysis(detail,script)} findSimilar={()=>{setSelected(null);setFind(true);}} close={() => {setSelected(null); setError("");}}/>}
    {find && <FindReels runs={runs} busy={busy||searching} error={error} launch={launch} close={()=>setFind(false)}/>}
  </section>;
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
    {!item && <label>Ссылка на Instagram Reel или видео Google Диска<input type="url" required maxLength={2000} value={url} onChange={e => setUrl(e.target.value)} placeholder="https://www.instagram.com/reel/…"/></label>}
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

function PrototypeDetail({item, catalog, busy, error, save, remove, openAnalysis, findSimilar, close}: {item: Prototype & {mediaUrl?:string}; catalog:string[]; busy:boolean; error:string;
  save:(fields:Partial<Pick<Prototype,"tags"|"pinned"|"title"|"decision">>)=>Promise<boolean>; remove:()=>void; openAnalysis:(script?:boolean)=>void; findSimilar:()=>void; close:()=>void}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [edit,setEdit] = useState(false);
  const tagButton = useRef<HTMLButtonElement>(null);
  function closeTags() {
    setEdit(false);
    tagButton.current?.focus();
  }
  const [confirm,setConfirm] = useState(false);
  const src = embedUrl(item.url);
  const isDrive = src?.startsWith("https://drive.google.com/");
  const instagram = src?.startsWith("https://www.instagram.com/");
  const [showEmbed,setShowEmbed] = useState(false);
  const [failedVideo,setFailedVideo] = useState("");
  const directVideo = item.mediaUrl && item.mediaUrl !== failedVideo ? item.mediaUrl : null;
  const evidence = objects(item.intelligence?.evidence);
  const publisher = [...evidence.map(row => row.source_url), ...strings(item.intelligence?.source_urls)]
    .map(safeLink).find(url => url && !embedUrl(url) && url !== item.url);
  const viewsProof = objects(item.intelligence?.metric_snapshots).find(v=>v.metric==="views" && v.value===item.views && v.source_url===item.metricSourceUrl);
  const metricLabel = viewsProof?.source_type==="third_party" ? "Сторонний замер" : viewsProof?.source_type==="original_platform" ? "Площадка оригинала" : item.metricSource && sourceLabels[item.metricSource];
  useEffect(() => {const el=dialog.current; el?.showModal(); return () => {el?.close();};}, []);
  return <dialog ref={dialog} className={styles.dialog} aria-labelledby="prototype-title" onCancel={e => {e.preventDefault(); close();}}>
    <header className={styles.heading}><h2 id="prototype-title">{item.title}</h2><button type="button" onClick={close} aria-label="Закрыть прототип"><X size={20}/></button></header>
    <div className={styles.detailToolbar}>
      {src && <a href={instagram ? src.replace(/embed\/$/,"") : item.url} target="_blank" rel="noopener noreferrer">{instagram ? "Открыть в Instagram" : isDrive ? "Открыть в Google Диске" : "Открыть оригинал"} <ArrowUpRight size={16}/></a>}
      <button ref={tagButton} type="button" aria-expanded={edit} onClick={() => setEdit(v => !v)}><Tag size={15} aria-hidden/>Теги</button>
    </div>
    {edit && <PrototypeForm catalog={catalog} item={item} busy={busy} onSave={save} onCancel={closeTags}/>}
    <div className={styles.detail}><div className={styles.media}>
      {item.author && <strong>@{item.author.replace(/^@/,"")}</strong>}
      {directVideo ? <video key={directVideo} src={directVideo} poster={item.coverUrl} controls playsInline preload="metadata" aria-label={item.title} onError={() => setFailedVideo(directVideo)}/> :
        instagram && !showEmbed ? <button type="button" className={styles.coverPlay} aria-label="Показать плеер Instagram" onClick={() => setShowEmbed(true)}>
          <ReelPoster cover={item.coverUrl} permalink={item.url}/>
          <span><Play size={24} fill="currentColor" aria-hidden/></span>
        </button> : src && <iframe src={src} title={`Просмотр рилса «${item.title}»`} allow="autoplay; encrypted-media; fullscreen; picture-in-picture" allowFullScreen referrerPolicy="strict-origin-when-cross-origin"/>}
      {publisher && <a href={publisher} target="_blank" rel="noopener noreferrer">Источник · {new URL(publisher).hostname.replace(/^www\./,"")} <ArrowUpRight size={15}/></a>}
      {isDrive && <small>Для просмотра нужен доступ к файлу на Диске.</small>}</div>
    <div className={styles.controls}>
      {metricKeys.some(key => item[key] != null) && <section className={styles.metrics} aria-label="Показатели рилса">
        <h3>Показатели рилса</h3>
        {item.comparison && <div><strong>{liftLabel(item)}</strong><p>Медиана по {item.comparison.sampleSize} предыдущим рилсам автора: {count.format(item.comparison.medianViews)} просмотров и {count.format(item.comparison.medianLikes)} лайков.</p></div>}
        <dl>{metricKeys.map(key => <div key={key}><dt>{metrics[key]}</dt><dd>{item[key] == null ? "Нет данных" : count.format(item[key])}</dd></div>)}</dl>
        <small>Источник показателей · {item.metricSource && item.metricSourceUrl
          ? <a className={styles.metricSource} href={safeLink(item.metricSourceUrl)} target="_blank" rel="noopener noreferrer">{metricLabel} <ArrowUpRight size={12}/></a>
          : item.metricSource ? sourceLabels[item.metricSource] : "Не указан в архиве"}</small>
        {item.publishedAt && <small>Ролик опубликован {date.format(new Date(item.publishedAt))}</small>}
        {item.metricsObservedAt && <small>Проверено {moscowTime.format(new Date(item.metricsObservedAt))} МСК</small>}
      </section>}
      {item.intelligence && !Array.isArray(item.intelligence.source_urls) && <small role="status">Открываем доказательства…</small>}
      {item.intelligence && Array.isArray(item.intelligence.source_urls) && <><ReferenceEvidence intel={item.intelligence}/><div className={styles.actions}>
        <button type="button" disabled={busy} onClick={findSimilar}>Открыть поиск</button>
        <button type="button" disabled={busy} onClick={()=>openAnalysis(true)}>{item.intelligence.is_daily_favorite?"Открыть на согласование":"Сценарий"}</button>
        {((item.decision==="active"||item.decision==="unverified")?[["deferred","Отложить"],["rejected","Отклонить"]]:[["active","Вернуть в подборку"]]).map(([decision,title])=><button type="button" key={decision} disabled={busy} onClick={async()=>{if(await save({decision}))close();}}>{title}</button>)}
      </div></>}
      <div className={styles.actions}><button type="button" className={styles.primary} disabled={busy} onClick={()=>openAnalysis()}>Разобрать в чате</button></div>
      <div className={styles.actions}><button type="button" aria-pressed={item.pinned} disabled={busy} onClick={() => void save({pinned:!item.pinned})}><Bookmark size={15} fill={item.pinned ? "currentColor":"none"}/>{item.pinned ? "Открепить" : "Закрепить"}</button>
        <button type="button" aria-expanded={confirm} onClick={() => setConfirm(v => !v)}><Trash2 size={15}/>Удалить</button></div>
      {confirm && <div className={styles.form}><p>Удалить этот рилс из вашей библиотеки?</p><div className={styles.actions}>
        <button type="button" disabled={busy} onClick={remove}>Да, удалить</button><button type="button" onClick={() => setConfirm(false)}>Оставить</button></div></div>}
      {error && <p className={styles.error} role="alert">{error}</p>}
    </div></div>
  </dialog>;
}
