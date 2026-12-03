"use client";

import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { type ScoutSettings, scoutSources } from "@/lib/studio-production/intelligence-types";
import { productionRequest, errorText } from "../production/client";
import { Value, label, textValue, objects, safeLink, type Intel } from "./ReferenceEvidence";
import styles from "./prototypes.module.css";

type Options = Pick<ScoutSettings,"target_count"|"max_actors"|"max_total_crew"|"max_shooting_minutes"|"max_cuts"|"max_difficulty"|"min_views_for_popularity"|"freshness_windows_days"|"meme_insert_required"|"humor_tags"|"sources"|"platforms">;
export type Launch = {profile_ids?:string[]; tags?:string[]; overrides?:Options};
export type Runs = {runs:Intel[]; pending:{requestId:string;requestedAt:string}|null; status:Intel};
const numeric = [
  ["max_actors","Актёров, максимум",0,5,1],["max_total_crew","Вся команда, максимум",1,5,1],["max_shooting_minutes","Время съёмки, мин",1,20,1],
  ["max_cuts","Склеек, максимум",0,2,1],["max_difficulty","Сложность из 5",1,5,1],["min_views_for_popularity","Минимум просмотров",1,1e10,1],["target_count","Референсов",1,50,1],
] as const;
const toggle=<T,>(xs:T[],v:T) => xs.includes(v)?xs.filter(x=>x!==v):[...xs,v];

export function FindReels({tags,runs,similar,busy,error,launch,close}:{tags:string[];runs:Runs|null;similar?:Intel|null;busy:boolean;error:string;launch:(options:Launch)=>Promise<boolean>;close:()=>void}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const [settings,setSettings]=useState<ScoutSettings|null>(null), [ids,setIds]=useState<string[]>([]), [fields,setFields]=useState<Options|null>(null), [loadError,setLoadError]=useState("");
  useEffect(()=>{
    const d=dialog.current; d?.showModal(); const ac=new AbortController();
    productionRequest<ScoutSettings>("/intelligence/settings",{signal:ac.signal}).then(s=>{
      if(ac.signal.aborted)return;
      setSettings(s);
      const seedIds=Array.isArray(similar?.search_profile_ids)?similar.search_profile_ids.filter(id=>s.profiles.some(p=>p.id===id)) as string[]:[];
      setIds(seedIds.length?seedIds:s.profile_ids);
      setFields({max_actors:s.max_actors,max_total_crew:s.max_total_crew,max_shooting_minutes:s.max_shooting_minutes,max_cuts:s.max_cuts,max_difficulty:s.max_difficulty,min_views_for_popularity:s.min_views_for_popularity,target_count:s.target_count,
        freshness_windows_days:s.freshness_windows_days,meme_insert_required:s.meme_insert_required,humor_tags:similar?tags.filter(t=>Array.isArray(similar.tags)&&similar.tags.includes(t)):s.humor_tags,sources:s.sources,platforms:s.platforms});
    }).catch(e=>{if(!ac.signal.aborted)setLoadError(errorText(e));});
    return ()=>{ac.abort();d?.close();};
  // The modal takes a snapshot of filters when opened.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  },[]);
  function set<K extends keyof Options>(key:K,v:Options[K]) {setFields(old=>old&&{...old,[key]:v});}
  const profiles=settings?.profiles.filter(p=>ids.includes(p.id)) || [];
  const conflicts=profiles.filter(p=>fields && settings && (Math.max(settings.min_actors,p.min_actors)>Math.min(fields.max_total_crew,fields.max_actors,p.max_actors) || p.min_cuts>fields.max_cuts ||
    (fields.meme_insert_required!==null && p.meme_insert_required!==null && fields.meme_insert_required!==p.meme_insert_required)));
  const choices=(title:string,options:string[],values:string[],update:(vals:string[])=>void,names:Record<string,string>={})=><fieldset><legend>{title}</legend>{options.map(v=><button key={v} type="button" aria-pressed={values.includes(v)} onClick={()=>update(toggle(values,v))}>{names[v]||v}</button>)}</fieldset>;
  return <dialog ref={dialog} className={styles.dialog} aria-labelledby="find-reels-title" onCancel={e=>{e.preventDefault();close();}}>
    <header className={styles.heading}><h2 id="find-reels-title">Найти Reels</h2><button type="button" aria-label="Закрыть поиск" onClick={close}><X size={18}/></button></header>
    {loadError && <p role="alert">{loadError}</p>}
    {(!settings || !fields) && !loadError && <p role="status">Загружаем параметры разведки…</p>}
    {settings && fields && <form className={styles.searchPanel} onSubmit={async e=>{e.preventDefault();if(await launch({profile_ids:ids,tags:fields.humor_tags,overrides:fields}))close();}}>
      {choices("Профили · выбрано "+ids.length,settings.profiles.map(p=>p.id),ids,setIds,Object.fromEntries(settings.profiles.map(p=>[p.id,p.id+" · "+p.label])))}
      <div className={styles.searchGrid}>{numeric.map(([key,name,min,max,step])=><label key={key}>{name}<input type="number" required min={min} max={max} step={step} value={fields[key]||fields[key]===0?fields[key]:""} onChange={e=>set(key,e.target.valueAsNumber)}/></label>)}
        <label>Мем-вставка<select value={String(fields.meme_insert_required)} onChange={e=>set("meme_insert_required",e.target.value==="null"?null:e.target.value==="true")}><option value="null">Любая</option><option value="true">Обязательна</option><option value="false">Без мемов</option></select></label></div>
      <fieldset><legend>Окна свежести, дни</legend>{[...new Set([1,3,7,14,30,...settings.freshness_windows_days])].sort((a,b)=>a-b).map(n=><button type="button" key={n} aria-pressed={fields.freshness_windows_days.includes(n)} onClick={()=>set("freshness_windows_days",toggle(fields.freshness_windows_days,n).sort((a,b)=>a-b))}>{n}</button>)}</fieldset>
      {choices("Платформы",settings.platforms,fields.platforms,v=>set("platforms",v),scoutSources)}
      {choices("Открытые источники",settings.sources,fields.sources,v=>set("sources",v),scoutSources)}
      {tags.length>0 && choices("Теги юмора",Array.from(new Set([...tags,...fields.humor_tags])),fields.humor_tags,v=>set("humor_tags",v))}
      {conflicts.length>0 && <p className={styles.error} role="status">За заданными пределами съёмки: {conflicts.map(p=>p.id).join(", ")}. Измените лимиты или снимите эти профили.</p>}
      <details><summary>Параметры и инструкции для поиска</summary><pre>{JSON.stringify({...fields,profile_ids:ids,prompt_version:settings.prompt_version},null,2)}</pre><pre>{[settings.prompts.system,...profiles.map(p=>[p.label,p.prompt,...p.queries].join("\n"))].join("\n\n")}</pre></details>
      {error && <p role="alert" className={styles.error}>{error}</p>}
      <button type="submit" className={styles.primary} disabled={busy || !ids.length || conflicts.length===profiles.length || !fields.freshness_windows_days.length || !fields.sources.length || !fields.platforms.length}>Найти Reels</button>
    </form>}
    <section className={styles.evidence}><h3>История разведки</h3>{runs?.runs.length?runs.runs.map((r,n)=><RunHistory key={textValue(r.runId || r.run_id) || n} run={r}/>):<small>Завершённых запусков пока нет.</small>}</section>
  </dialog>;
}

function RunHistory({run}:{run:Intel}) {
  const [edition,setEdition]=useState<Intel|null>(null);
  const [failure,setFailure]=useState(""),[opening,setOpening]=useState(false);
  const id=textValue(run.runId || run.run_id || run.requestId);
  const when=textValue(run.completedAt || run.completed_at || run.started_at || run.slotAt || run.lastAttemptAt);
  async function load(){
    if(!id || edition || opening)return;
    setOpening(true);setFailure("");
    try {setEdition(await productionRequest<Intel>("/intelligence/runs/"+encodeURIComponent(id)));}
    catch(e){setFailure(errorText(e));}
    finally{setOpening(false);}
  }
  const data=edition||run;
  return <details onToggle={e=>{if(e.currentTarget.open)void load();}}><summary>{when && new Date(when).toLocaleString("ru-RU",{timeZone:"Europe/Moscow"})+" МСК · "}{label(run.status) || "Запуск"}</summary>
    {opening && <small role="status">Открываем отчёт…</small>}
    {failure && <small role="alert">{failure}</small>}
    {(data.shortfall_reason || run.reason) ? <p><Value value={data.shortfall_reason || run.reason}/></p>:null}
    {(["reserve_candidates","hypotheses"] as const).map((k,n)=><section key={k}><h4>{n?"Гипотезы":"Резерв"} · {objects(data[k]).length || Number(n?run.hypothesisCount||0:run.reserveCount||0)}</h4>
      {objects(data[k]).map((v,j)=>{
        const info=(v.intelligence && typeof v.intelligence==="object"?v.intelligence:v) as Intel;
        const url=safeLink(v.url || info.original_url),title=textValue(info.original_title || (v.title!==info.adaptation_title ? v.title : "") || info.author) || "Кандидат";
        return <details key={j}><summary>{title}</summary>{url && <a href={url} target="_blank" rel="noopener noreferrer">Открыть оригинал</a>}
          <p><Value value={info.original_joke_mechanism || v.reason || info.virality_status}/></p>
          {info.adaptation_description!=null && <p>Идея для клуба · <Value value={info.adaptation_description}/></p>}<Value value={info.evidence}/></details>;
      })}</section>)}
    {([["Проверка источников", data.source_checks || run.sourceChecks],["Поисковые запросы",data.search_queries || run.queries],["Причины отклонений",data.rejections || data.rejected_candidates || run.rejections]] as const).map(([title,v])=>
      Array.isArray(v)&&v.length>0?<details key={title}><summary>{title}</summary><Value value={v}/></details>:null)}
  </details>;
}
