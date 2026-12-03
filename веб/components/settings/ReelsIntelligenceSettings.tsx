"use client";

import {useEffect, useState, type FormEvent, type ReactNode} from "react";
import {Radar} from "lucide-react";
import {errorText, openProductionSession, productionRequest} from "../studio/production/client";
import {scoutSources, type ScoutProfile, type ScoutSettings} from "@/lib/studio-production/intelligence-types";
import {IntelOutcomes} from "./IntelOutcomes";
import styles from "./reels-intelligence-settings.module.css";

type NumberKey = {[K in keyof ScoutSettings]:ScoutSettings[K] extends number ? K : never}[keyof ScoutSettings];
type RangeField = readonly [NumberKey,string,number,number,number?];
const thresholds:RangeField[] = [
  ["min_views_for_popularity","Минимум просмотров для популярности",1,1e10],["views_24h","Просмотры в первые 24 часа",1,1e10],
  ["views_72h","Просмотры в первые 72 часа",1,1e10],["views_7d","Просмотры за первую неделю",1,1e10],
  ["relative_min_views","Минимум просмотров для сравнения с автором",1,1e10],["relative_multiplier","Превышение обычных просмотров, ×",1,1000,0.1],
];
const crewLimits:RangeField[]=[
  ["min_actors","Минимум актёров",0,5],["max_actors","Максимум актёров",0,5],["max_total_crew","Вся команда, человек",1,5],
  ["max_duration_seconds","Длительность рилса, до секунд",1,20],["max_shooting_minutes","Время съёмки, до минут",1,20],
  ["max_cuts","Склейки, до",0,2],["max_difficulty","Сложность, до (из 5)",1,5],
];
const weekdays=["Пн","Вт","Ср","Чт","Пт","Сб","Вс"];
const profileFields=[
  ["min_actors","Минимум актёров",0,5],["max_actors","Максимум актёров",0,5],
  ["min_cuts","Минимум склеек",0,2],["max_cuts","Максимум склеек",0,2],["max_difficulty","Сложность, до (из 5)",1,5],
] as const;
const roles = {system:"Общий поиск и редакционный отбор",writer:"Сценарист",director:"Режиссёр"};
function flip<T>(items:T[], value:T) { return items.includes(value) ? items.filter(v=>v!==value) : [...items,value]; }

function Group({label, children}: {label:string; children:ReactNode}) {
  return <details className={styles.group}><summary>{label}</summary><div className={styles.contents}>{children}</div></details>;
}
function Tokens({items, onChange, label, separator=", "}: {items:string[]; onChange:(v:string[])=>void; label:string; separator?:string}) {
  const [text,setText]=useState(items.join(separator));
  function update(raw:string) {
    setText(raw);
    onChange([...new Set(raw.split(separator==="\n" ? /\n/ : /[,;]/).map(v=>v.trim()).filter(Boolean))]);
  }
  return <label>{label}{separator==="\n" ? <textarea value={text} rows={4} onChange={e=>update(e.target.value)}/> :
    <input type="text" value={text} onChange={e=>update(e.target.value)} placeholder="Через запятую"/>}</label>;
}
function Meme({value, onChange}: {value:boolean|null; onChange:(v:boolean|null)=>void}){
  return <label>Мем-вставка<select value={value===null?"any":String(value)} onChange={e=>onChange(e.target.value==="any"?null:e.target.value==="true")}>
    <option value="any">Любая</option><option value="true">Обязательна</option><option value="false">Без мем-вставки</option>
  </select></label>;
}

function Editor({saved, persist}: {saved:ScoutSettings; persist:(s:ScoutSettings)=>Promise<void>}) {
  const [draft,setDraft]=useState(saved);
  const [selected,setSelected]=useState(saved.profiles[0].id);
  const [busy,setBusy]=useState(false), [feedback,setFeedback]=useState("");
  const [error,setError]=useState("");
  const profile=draft.profiles.find(p=>p.id===selected)!;
  function update<K extends keyof ScoutSettings>(key:K,value:ScoutSettings[K]){setDraft(prev=>({...prev,[key]:value}));setFeedback("");setError("");}
  function editProfile(patch:Partial<ScoutProfile>) {update("profiles",draft.profiles.map(p=>p.id===selected?{...p,...patch}:p));}
  function numbers(fields:RangeField[]){return fields.map(([k,label,min,max,step])=><label key={k}>{label}
    <input name={k} required type="number" min={min} max={max} step={step??1} value={Number.isFinite(draft[k])?draft[k]:""}
      onChange={e=>update(k,e.target.valueAsNumber)}/></label>);}
  async function save(e:FormEvent){
    e.preventDefault();setError("");setBusy(true);
    try{await persist(draft);setFeedback("Настройки сохранены");}catch(err){setError(errorText(err));}finally{setBusy(false);}
  }
  return <form onSubmit={save} className={styles.form}>
    <fieldset disabled={busy} className={styles.fields}>
      <div className={styles.grid}>{numbers([["target_count","Новых референсов в день",1,50]])}
        <label>Время запуска, МСК<input aria-label="Время запуска разведки" required type="time" value={draft.schedule_time} onChange={e=>update("schedule_time",e.target.value)}/></label>
      </div>
      <fieldset className={styles.days}><legend>Дни запуска</legend>{weekdays.map((d,i)=><label key={d}><input type="checkbox"
        checked={draft.schedule_days.includes(i+1)} onChange={()=>update("schedule_days",flip(draft.schedule_days,i+1).sort())}/>{d}</label>)}</fieldset>
      {!draft.schedule_days.length&&<p>Автоматический поиск приостановлен. Ручной запуск доступен в референсах.</p>}
      <Group label="Поисковые профили">
        <fieldset className={styles.options}><legend>Активные профили · {draft.profile_ids.length} из 15</legend>
          {draft.profiles.map(p=><label key={p.id}><input type="checkbox" checked={draft.profile_ids.includes(p.id)}
            onChange={()=>update("profile_ids",flip(draft.profile_ids,p.id))}/>{p.label}</label>)}
        </fieldset>
        <label>Редактировать профиль<select value={selected} onChange={e=>setSelected(e.target.value)}>
          {draft.profiles.map(p=><option key={p.id} value={p.id}>{p.id} · {p.label}</option>)}</select></label>
        <label>Название профиля<input required maxLength={80} value={profile.label} onChange={e=>editProfile({label:e.target.value})}/></label>
        <div className={styles.grid}>{profileFields.map(([k,title,min,max])=><label key={k}>{title}<input type="number" required min={min} max={max}
          value={Number.isFinite(profile[k])?profile[k]:""} onChange={e=>editProfile({[k]:e.target.valueAsNumber})}/></label>)}
          <Meme value={profile.meme_insert_required} onChange={v=>editProfile({meme_insert_required:v})}/>
        </div>
        <label>Поисковый промпт<textarea rows={5} maxLength={12000} required value={profile.prompt} onChange={e=>editProfile({prompt:e.target.value})}/></label>
        <Tokens key={profile.id} label="Стартовые запросы, по одному на строку" separator={"\n"} items={profile.queries} onChange={queries=>editProfile({queries})}/>
      </Group>
      <Group label="Свежесть и вирусность">
        <fieldset className={styles.days}><legend>Окна поиска, от свежих к резервным</legend>
          {[...new Set([1,3,7,14,30,...draft.freshness_windows_days])].sort((a,b)=>a-b).map(days=><label key={days}><input type="checkbox"
            checked={draft.freshness_windows_days.includes(days)} onChange={()=>update("freshness_windows_days",flip(draft.freshness_windows_days,days).sort((a,b)=>a-b))}/>{days} дн.</label>)}
        </fieldset>
        <div className={styles.grid}>{numbers(thresholds)}</div>
      </Group>
      <Group label="Условия съёмки"><div className={styles.grid}>{numbers(crewLimits)}<Meme value={draft.meme_insert_required} onChange={v=>update("meme_insert_required",v)}/></div>
        <Tokens label="Теги юмора" items={draft.humor_tags} onChange={v=>update("humor_tags",v)}/>
      </Group>
      <Group label="Источники и лимиты">
        <fieldset className={styles.days}><legend>Площадки оригиналов</legend>{["instagram","tiktok","youtube"].map(id=><label key={id}><input
          type="checkbox" checked={draft.platforms.includes(id)} onChange={()=>{
            const platforms=flip(draft.platforms,id);
            setDraft(v=>({...v,platforms,priority_platform:platforms.includes(v.priority_platform)?v.priority_platform:platforms[0]??""}));
            setFeedback("");setError("");
          }}/>{scoutSources[id]}</label>)}</fieldset>
        <label>Приоритетная площадка<select value={draft.priority_platform} onChange={e=>update("priority_platform",e.target.value)}>
          {draft.platforms.map(id=><option key={id} value={id}>{scoutSources[id]}</option>)}</select></label>
        <fieldset className={styles.options}><legend>Источники разведки</legend>{Object.entries(scoutSources).map(([id,label])=><label key={id}>
          <input type="checkbox" checked={draft.sources.includes(id)} onChange={()=>update("sources",flip(draft.sources,id))}/>{label}</label>)}</fieldset>
        <div className={styles.grid}>
          <Tokens label="Языки поиска" items={draft.languages} onChange={v=>update("languages",v)}/>
          <Tokens label="Страны поиска" items={draft.countries} onChange={v=>update("countries",v)}/>
          {numbers([["max_queries","Поисковых запросов за запуск",1,100],["max_retries","Повторных попыток",0,10]])}
        </div>
      </Group>
      <Group label="Промпты команды">{(Object.entries(roles) as [keyof typeof roles,string][]).map(([id,label])=><label key={id}>{label}
        <textarea rows={8} required maxLength={18000} value={draft.prompts[id]} onChange={e=>update("prompts",{...draft.prompts,[id]:e.target.value})}/></label>)}</Group>
    </fieldset>
    <div className={styles.footer}><button type="submit" disabled={busy} data-testid="save-reels-intelligence">{busy?"Сохранение…":"Сохранить настройки"}</button>
      <small>Версия промптов {saved.prompt_version.slice(0,8)}</small></div>
    {feedback&&<p role="status">{feedback}</p>}{error&&<p role="alert">{error}</p>}
  </form>;
}

export function ReelsIntelligenceSettings(){
  const [data,setData]=useState<ScoutSettings|null>(null), [csrf,setCsrf]=useState<string>();
  const [error,setError]=useState(""),[attempt,setAttempt]=useState(0);
  const [generation,setGeneration]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();const signal=controller.signal;
    setError("");
    (async()=>{
      const session=await openProductionSession(signal);
      if(!session.authenticated||!session.csrfToken) throw new Error("Войдите в Студию для редактирования разведки.");
      const settings=await productionRequest<ScoutSettings>("/intelligence/settings",{signal});
      if(!signal.aborted){setData(settings);setCsrf(session.csrfToken);setGeneration(v=>v+1);}
    })().catch(err=>{if(!signal.aborted)setError(errorText(err));});
    return ()=>controller.abort();
  },[attempt]);
  async function persist(settings:ScoutSettings){
    const patch=Object.fromEntries(Object.entries(settings).filter(([key])=>key!=="revision" && key!=="prompt_version"));
    const result=await productionRequest<ScoutSettings>("/intelligence/settings",{method:"PATCH",body:JSON.stringify({expectedRevision:data?.revision??settings.revision,settings:patch})},csrf);
    setData(result);
  }
  return <section id="settings-reels-intelligence" data-testid="settings-reels-intelligence" className={styles.panel}>
    <h2><Radar size={21} aria-hidden/>Разведка рилсов</h2>
    {data&&csrf?<Editor key={generation} saved={data} persist={persist}/>:!error&&<p>Загрузка настроек…</p>}
    {error&&<p role="alert">{error}</p>}{(error||data)&&<button type="button" className={styles.reload} onClick={()=>setAttempt(v=>v+1)}>Загрузить текущие настройки</button>}
    <IntelOutcomes/>
  </section>;
}
