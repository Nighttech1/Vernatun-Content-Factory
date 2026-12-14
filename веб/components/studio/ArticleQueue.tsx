"use client";

import {useCallback, useEffect, useRef, useState} from "react";
import {ChevronDown, RefreshCw} from "lucide-react";
import type {ArticleRow, ArticleView} from "@/lib/articles/queue";
import {ProductionError, productionRequest} from "./production/client";

const channels = {site:"Сайт",telegram:"Telegram",vc:"vc.ru",dzen:"Дзен"};
const link = "underline decoration-current/50 underline-offset-4";
const control = "rounded-lg border border-[var(--border-glass)] bg-transparent px-3 py-2 text-sm text-inherit";
const muted = "text-sm text-[var(--text-muted)]";

function Preview({row, expire}:{row:ArticleRow;expire:()=>void}) {
  const [view,setView]=useState<ArticleView | null>();
  useEffect(()=>{
    const ctrl=new AbortController();
    productionRequest<ArticleView>("/articles/"+row.id+"/"+row.hash,{signal:ctrl.signal}).then(setView).catch(error=>{
      if (ctrl.signal.aborted) return;
      if(error instanceof ProductionError && error.status===401) expire();
      else setView(null);
    });
    return ()=>ctrl.abort();
  },[row.id,row.hash,expire]);
  if(!view) return <p role="status">{view===null?"Версия недоступна. Обновите список статей.":"Загружаем материал…"}</p>;
  return <article className="mx-auto grid max-w-[65ch] min-w-0 gap-4 py-5 leading-relaxed [overflow-wrap:anywhere]">
    {view.description && <p className="font-medium">{view.description}</p>}
    {view.blocks.map((block,i)=>block.type==="image" ? <figure key={i}>
      {block.src ? /* eslint-disable-next-line @next/next/no-img-element */
        <img loading="lazy" src={block.src} alt={block.alt} className="w-full rounded-xl"/>
        : block.external ? <a className={link} href={block.external} target="_blank" rel="noreferrer">Открыть иллюстрацию</a> : "Иллюстрация недоступна"}
      <figcaption className={muted+" mt-1"}>{block.alt}</figcaption>
    </figure> : block.type==="p" ? <p key={i} className="whitespace-pre-line">{block.text}</p>
      : <h3 key={i} className="mt-2 text-xl font-semibold">{block.text}</h3>)}
    {view.question && !view.blocks.length && <p>{view.question}</p>}
    {view.sources.length>0 && <div><h3 className="mb-2 font-medium">Источники</h3>
      {view.sources.map((source,i)=><a className={"block "+link} key={i} href={source.url} target="_blank" rel="noreferrer">{source.title}</a>)}</div>}
    <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm">{(Object.keys(channels) as (keyof typeof channels)[]).map(id=>
      row.links[id] ? <a key={id} className={link} href={row.links[id]} target="_blank" rel="noreferrer">{channels[id]} ↗</a>
      : id==="vc" && row.vcReady ? <a key={id} className={link} download href={"/api/studio-production/articles/"+row.id+"/"+row.hash+"/vc"}>Скачать для vc.ru</a>
      : id==="dzen" && row.rssReady ? <a key={id} className={link} href="https://vernatunspeakclub.com/articles/rss.xml" target="_blank" rel="noreferrer">Дзен · только RSS</a>
      : <span key={id} className={muted}>{channels[id]} · нет подтверждения</span>)}</div>
  </article>;
}

export function ArticleQueue({session}:{session?:string|null}) {
  const [queue,setQueue]=useState<{rows:ArticleRow[];skipped:number}>();
  const [locked,setLocked]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [tag,setTag]=useState("");
  const [active,setActive]=useState("");
  const [attempt,reload]=useState(0);
  const generation=useRef(0);
  const expire=useCallback(()=>{setQueue(undefined); setLocked(true); setActive(""); setTag("");},[]);
  useEffect(()=>{
    if(session===undefined) return;
    const ctrl=new AbortController();
    async function refresh(){
      const current=++generation.current;
      try {
        const result=await productionRequest<{rows:ArticleRow[];skipped:number}>("/articles",{signal:ctrl.signal});
        if(ctrl.signal.aborted || current!==generation.current) return;
        setQueue(result);setLocked(false);setError("");
      }catch(e){
        if(ctrl.signal.aborted || current!==generation.current) return;
        if(e instanceof ProductionError && e.status===401) expire();
        else { setQueue(undefined);setError("Нет связи с очередью статей."); }
      }
    }
    void refresh();
    const timer=setInterval(()=>{if (!document.hidden) void refresh();},60000);
    window.addEventListener("focus",refresh);
    return ()=>{ctrl.abort();clearInterval(timer);window.removeEventListener("focus",refresh);};
  },[attempt,session,expire]);
  const tags = [...new Set(queue?.rows.map(row=>row.tag))];
  const selected = tags.includes(tag) ? tag : "";
  const rows=queue?.rows.filter(row=>!selected || row.tag===selected) || [];
  return <div className="min-w-0 border-y border-[var(--border-glass)] py-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-medium">Материалы бота{queue && " · "+rows.length}</h3>
      {queue && <div className="flex items-center gap-2">
        <select aria-label="Рубрика" value={selected} onChange={e=>setTag(e.target.value)} className={control+" max-w-[60vw] truncate"}>
          <option value="">Все рубрики</option>{tags.map(t=><option key={t}>{t}</option>)}
        </select>
        <button aria-label="Обновить статьи" onClick={()=>reload(n=>n+1)} className={control}><RefreshCw size={16}/></button>
        <button className={control} onClick={async()=>{
          try{
            const {csrfToken}=await productionRequest<{csrfToken:string}>("/session");
            await productionRequest("/session",{method:"DELETE"},csrfToken);
            location.reload();
          }catch{setError("Не удалось завершить сеанс.");}
        }}>Выйти</button>
      </div>}
    </div>
    {locked && <form className="mt-3 flex flex-wrap items-center gap-2" onSubmit={async e=>{
      e.preventDefault();const form=e.currentTarget;
      const secret=new FormData(form).get("secret");form.reset();setBusy(true);setError("");
      try {await productionRequest("/session",{method:"POST",body:JSON.stringify({secret})}); location.reload();}
      catch { setError("Не удалось войти. Проверьте пароль владельца Студии."); setBusy(false); }
    }}>
      <label className={muted+" basis-full"} htmlFor="article-secret">Войдите как владелец Студии, чтобы увидеть темы и черновики.</label>
      <input className={control+" min-w-0"} type="password" name="secret" id="article-secret" autoComplete="current-password" required/>
      <button className={control} disabled={busy}>Войти</button>
    </form>}
    {error && <p role="alert">{error} <button className={link} onClick={()=>reload(n=>n+1)}>Повторить</button></p>}
    {queue && <>
      <p className={muted+" my-2"}>Согласование и замечания доступны в разделе «Статьи» <a href="https://t.me/vernatunbot" className={link} target="_blank" rel="noreferrer">бота Вернатуна</a>.</p>
      {queue.skipped>0 && <p role="status">Не удалось прочитать материалов — {queue.skipped}.</p>}
      {!rows.length && <p>Очередь пуста.</p>}
      <div className="max-h-[72vh] overflow-auto">
        {rows.map(row=><div className="border-t border-[var(--border-glass)]" key={row.id}>
          <button onClick={()=>setActive(a=>a===row.hash?"":row.hash)} aria-expanded={active===row.hash}
            className="flex w-full items-center justify-between gap-3 py-3 text-left">
            <span className="min-w-0 [overflow-wrap:anywhere]">
              <span className={muted}>{row.tag} · {row.status}{row.revision>0 && " · v"+row.revision}</span>
              <span className="block font-medium">{row.title}</span>
            </span>
            <ChevronDown size={18} className={"shrink-0 "+(active===row.hash?"rotate-180":"")}/>
          </button>
          {active===row.hash && <Preview key={row.hash} row={row} expire={expire}/>}
        </div>)}
      </div>
    </>}
  </div>;
}
