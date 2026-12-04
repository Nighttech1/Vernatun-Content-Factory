"use client";

import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { embedUrl } from "./embed";
import { productionRequest, errorText } from "../production/client";
import { Value, label, textValue, objects, safeLink, type Intel } from "./ReferenceEvidence";
import styles from "./prototypes.module.css";

export type Runs = {runs:Intel[]; pending:{requestId:string;requestedAt:string}|null; status:Intel};

type Props = {
  runs: Runs | null;
  busy: boolean;
  error: string;
  launch: () => Promise<boolean>;
  close: () => void;
};

export function FindReels({runs, busy, error, launch, close}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  return <dialog ref={dialog} className={styles.dialog} aria-labelledby="find-reels-title" onCancel={event => {event.preventDefault(); close();}}>
    <header className={styles.heading}><h2 id="find-reels-title">Найти Reels</h2><button type="button" aria-label="Закрыть поиск" onClick={close}><X size={18}/></button></header>
    <form className={styles.searchPanel} onSubmit={async event => {
      event.preventDefault();
      if (!busy && await launch()) close();
    }}>
      <p>Разведка подберёт до пяти новых Instagram Reels об Армении и армянской диаспоре. Найденные ролики можно отфильтровать по тегам в галерее.</p>
      {error && <p role="alert" className={styles.error}>{error}</p>}
      <button type="submit" className={styles.primary} disabled={busy}>Найти ещё 5 рилсов</button>
    </form>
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
  return <details onToggle={e=>{if(e.currentTarget.open)void load();}}><summary>{when && new Date(when).toLocaleString("ru-RU",{timeZone:"Europe/Moscow"})+" МСК · "}{run.status === "partial" ? "Завершено" : label(run.status) || "Запуск"}</summary>
    {opening && <small role="status">Открываем отчёт…</small>}
    {failure && <small role="alert">{failure}</small>}
    {run.status !== "partial" && (data.shortfall_reason || run.reason) ? <p><Value value={data.shortfall_reason || run.reason}/></p>:null}
    {(["reserve_candidates", "hypotheses"] as const).map(key => {
      const rows = objects(data[key]).flatMap(candidate => {
        const info = (candidate.intelligence ?? candidate) as Intel;
        const url = safeLink(candidate.url || info.original_url);
        if (!url || !embedUrl(url)?.startsWith("https://www.instagram.com/reel/")) return [];
        return [{info, url, title: textValue(info.original_title || candidate.title || info.author) || "Кандидат"}];
      });
      if (!rows.length) return null;
      return <section key={key}><h4>{key === "hypotheses" ? "Гипотезы" : "Резерв"} · {rows.length}</h4>
        {rows.map(({info, url, title}) => <details key={url}><summary>{title}</summary>
          <a href={url} target="_blank" rel="noopener noreferrer">Открыть оригинал</a>
          {info.adaptation_description != null && <p>Идея для клуба · <Value value={info.adaptation_description}/></p>}
          <Value value={info.evidence}/></details>)}
      </section>;
    })}
    {([["Проверка источников", data.source_checks || run.sourceChecks],["Поисковые запросы",data.search_queries || run.queries],["Причины отклонений",data.rejections || data.rejected_candidates || run.rejections]] as const).map(([title,v])=>
      v && typeof v === "object" && Object.keys(v).length > 0 ? <details key={title}><summary>{title}</summary><Value value={v}/></details>:null)}
  </details>;
}
