"use client";

import {useEffect,useState} from "react";
import {errorText,openProductionSession,productionRequest} from "../studio/production/client";
import {outcomeMetrics,type Outcomes,type OutcomeRow} from "@/lib/studio-production/intelligence-outcome-model";
import styles from "./reels-intelligence-settings.module.css";

const path="/intelligence/outcomes";
const num=new Intl.NumberFormat("ru-RU",{maximumFractionDigits:1});

function Version({row,save}:{row:OutcomeRow;save:(n:number)=>Promise<void>}) {
  const [number,setNumber]=useState(""), [busy,setBusy]=useState(false), [error,setError]=useState("");
  if(row.version!==null) return <p>В опубликованном рилсе — сценарий №{row.version}.</p>;
  if(!row.versions.length) return <p>Нет согласованной версии сценария.</p>;
  return <div><label>Сценарий опубликованного рилса <select value={number} disabled={busy} onChange={e=>setNumber(e.target.value)}>
    <option value="">Выберите версию</option>{row.versions.map(n=><option key={n} value={n}>№{n}</option>)}</select></label>{" "}
    <button type="button" disabled={busy||!number} onClick={async()=>{
      setError("");setBusy(true);try{await save(Number(number));}catch(e){setError(errorText(e));}finally{setBusy(false);}
    }}>Подтвердить версию</button>{error&&<p role="alert">{error}</p>}</div>;
}

export function IntelOutcomes() {
  const [open,setOpen]=useState(false), [data,setData]=useState<Outcomes|null>(null), [error,setError]=useState("");
  const [csrf,setCsrf]=useState(""), [attempt,setAttempt]=useState(0);
  useEffect(()=>{
    if(!open)return;
    const abort=new AbortController();const {signal}=abort;
    setError("");
    (async()=>{
      const auth=await openProductionSession(signal);
      if(!auth.authenticated||!auth.csrfToken)throw new Error("Войдите в Студию, чтобы посмотреть результаты.");
      const next=await productionRequest<Outcomes>(path,{signal});
      if(!signal.aborted){setData(next);setCsrf(auth.csrfToken);}
    })().catch(e=>{if(!signal.aborted)setError(errorText(e));});
    return ()=>abort.abort();
  },[open,attempt]);
  return <details className={styles.group} onToggle={e=>setOpen(e.currentTarget.open)}><summary>Результаты собственных рилсов</summary>
    <div className={styles.contents}>{error&&<p role="alert">{error}</p>}{!data&&!error&&<p>Загрузка результатов…</p>}
    <button type="button" className={styles.reload} onClick={()=>setAttempt(n=>n+1)}>Обновить результаты</button>
    {data&&<><h3>Рекомендации для разведки</h3>
      <p>Сравниваем показатели на 1 000 охваченных аккаунтов через семь календарных дней после публикации. Для сравнения нужны минимум пять рилсов с признаком и пять без него.</p>
      {data.recommendations.length?<ul>{data.recommendations.map(r=><li key={r.group+r.metric}>Попробуйте чаще искать «{r.group}». {outcomeMetrics[r.metric]} на 1 000 охваченных — медиана {num.format(r.rate)} у {r.sample} рилсов, у остальных {r.baseline} — {num.format(r.otherRate)}.</li>)}</ul>:<p>Пока нет устойчивого преимущества на сопоставимых замерах.</p>}
      {data.conflicting>0&&<p role="status">Одна и та же ссылка указана у нескольких карточек. Проверьте ссылки в контент-плане. Спорных публикаций — {data.conflicting}.</p>}
      {data.rows.length===0&&<p>Здесь появятся рилсы из разведки, когда в контент-плане будет указана ссылка на их публикацию в Instagram.</p>}
      {data.rows.map(row=><article key={row.card+row.shortcode}><h4>{row.title}</h4><p>
        <a href={row.url} target="_blank" rel="noreferrer">Публикация · {row.publishedAt}</a>{" · "}
        {row.referenceUrl?<a href={row.referenceUrl} target="_blank" rel="noreferrer">Исходный референс</a>:<span>Референс {row.reference}</span>}</p>
        <p>{[...row.tags,...row.profiles].join(" · ")}</p>
        <Version row={row} save={async version=>{
          const next=await productionRequest<Outcomes>(path,{method:"POST",body:JSON.stringify({card:row.card,shortcode:row.shortcode,version})},csrf);setData(next);
        }}/>
        {row.measurement?<><small>Замер {new Date(row.measurement.measuredAt).toLocaleString("ru-RU",{timeZone:"Europe/Moscow"})} МСК</small>
          <p>{(Object.keys(outcomeMetrics) as (keyof typeof outcomeMetrics)[]).map(m=>outcomeMetrics[m]+" — "+(row.measurement?.[m]==null?"нет данных":num.format(row.measurement[m]!))).join(" · ")}</p></>:<p>Замеров Instagram пока нет.</p>}
      </article>)}</>}</div></details>;
}
