"use client";
import { useEffect, useState } from "react";
import type { TeamSummary } from "@/lib/growth-center/instagram-team";
import styles from "./dynamics.module.css";

const number=(n?:number|null)=>n?.toLocaleString("ru-RU") ?? "—";
const stamp=(s:string)=>new Date(s).toLocaleString("ru-RU",{day:"numeric",month:"short",hour:"2-digit",minute:"2-digit",timeZone:"Europe/Moscow"})+" МСК";

export function InstagramTeam() {
  const [data,setData]=useState<TeamSummary>();
  const [error,setError]=useState(false);
  useEffect(()=>{
    const controller=new AbortController();
    const load=async()=>{
      if (document.hidden) return;
      try {
        const response=await fetch("/api/growth-workspace/instagram-team",{signal:controller.signal,cache:"no-store"});
        if (!response.ok) {
          if (response.status===401) setData(undefined);
          throw Error();
        }
        const summary=await response.json();
        setData(summary);
        setError(Date.now()-Date.parse(summary.measuredAt)>25*3600000);
      } catch {if(!controller.signal.aborted) setError(true);}
    };
    void load();
    const timer=setInterval(load,300000);
    document.addEventListener("visibilitychange",load);
    return ()=>{controller.abort();clearInterval(timer);document.removeEventListener("visibilitychange",load);};
  },[]);
  if (!data) return error ? <p role="status">Не удалось загрузить сводку Instagram.</p> : null;
  return <details id="instagram-team" className={styles.panel}>
    <summary style={{cursor:"pointer",lineHeight:1.7}}>
      <strong style={{color:"var(--accent-gold)"}}>@{data.account}</strong> · Подписчики {number(data.followers)} · Публикации {number(data.postCount)}
      <small style={{display:"block",color:"var(--text-muted)"}}>{error?"Обновление задерживается · ":""}{stamp(data.measuredAt)} · Для всех отделов</small>
    </summary>
    {data.posts.map(p=><div key={p.code} style={{borderTop:"1px solid var(--border-glass)",paddingTop:12,marginTop:12,fontSize:14,lineHeight:1.65,overflowWrap:"anywhere"}}>
      <a href={p.url} target="_blank" rel="noreferrer" style={{color:"var(--accent-blue-bright)"}}>{p.date.split("-").reverse().join(".")} · {p.title} ↗</a>
      <div>Публичные просмотры <b>{number(p.publicViews)}</b> · Лайки <b>{number(p.likes)}</b> · Комментарии <b>{number(p.comments)}</b></div>
      {p.measuredAtByField?.publicViews && <small>Просмотры на {stamp(p.measuredAtByField.publicViews)}</small>}
      {p.plays!=null && <div>Воспроизведения из статистики аккаунта {number(p.plays)} {p.measuredAtByField?.videoPlayCount && "· "+stamp(p.measuredAtByField.videoPlayCount)}</div>}
    </div>)}
    <p style={{fontSize:13,color:"var(--text-muted)",marginTop:14}}>Последние публикации за все месяцы. Прочерк означает, что данных нет. {data.insightsStatus==="unconfigured" && "Автообновление закрытой статистики Instagram не подключено."}</p>
  </details>;
}
