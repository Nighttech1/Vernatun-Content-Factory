"use client";
import { instagramPostKey } from "@/lib/growth-center/media-results";
import { useEffect, useState } from "react";

export type Reel = {analyticsId:string; code?:string; url?:string; title:string; aliases:string[]; date:string; measuredAt?:string; sends?:number; publicViews?:number; viewsSource?:"public"|"insights"; viewsMeasuredAt?:string;
  views?:number; shares?:number; likes?:number; comments?:number; saves?:number; reposts?:number};
const labels = {views:"Просмотры",shares:"Пересылки",likes:"Лайки",comments:"Комментарии",reposts:"Репосты",saves:"Сохранения"} as const;
const date = new Intl.DateTimeFormat("ru-RU",{day:"numeric",month:"long",timeZone:"Europe/Moscow"});
const stamp = new Intl.DateTimeFormat("ru-RU",{day:"numeric",month:"short",hour:"2-digit",minute:"2-digit",timeZone:"Europe/Moscow"});
export function usePublishedReels(enabled=true,gallery=false) {
  const [items,setItems] = useState<Reel[]>([]);
  useEffect(()=>{
    if (!enabled) return;
    const controller = new AbortController();
    let busy=false;
    const refresh = async () => {
      if (document.hidden || busy) return;
      busy=true;
      try {
        const response = await fetch("/api/growth-workspace/published-reels"+(gallery?"?gallery=1":""),{cache:"no-store",signal:controller.signal});
        if (!response.ok) { if (response.status===401) setItems([]); return; }
        const data = await response.json();
        if (!controller.signal.aborted && Array.isArray(data)) setItems(data);
      } catch { /* Keep the last dated observation on a transient network error. */ }
      finally {busy=false;}
    };
    void refresh();
    const interval=setInterval(refresh,15*60*1000);
    document.addEventListener("visibilitychange",refresh);
    window.addEventListener("focus",refresh);
    return ()=>{clearInterval(interval);document.removeEventListener("visibilitychange",refresh);controller.abort();window.removeEventListener("focus",refresh);};
  },[enabled,gallery]);
  return enabled ? items : [];
}
export function matchesPublication(r:Reel,item:{id:string; title:string; permalink?:string; publication?:{url:string}|null}) {
  const key = instagramPostKey(item.permalink || item.publication?.url || "");
  if (item.id===r.analyticsId || (r.code && item.id===r.code)) return true;
  if (key && r.code) return key===r.code;
  return [r.title,...r.aliases].some(t=>t.toLowerCase()===item.title.trim().toLowerCase());
}
export function reportHref(r:Reel) {return "/growth?module=custom-reels&month="+r.date.slice(0,7)+"#"+r.analyticsId;}
export function ReelReceipt({reel:r,report=false}:{reel:Reel;report?:boolean}) {
  return <article id={r.analyticsId} style={{gridColumn:"1/-1",minWidth:0,border:"1px solid #94805966",borderRadius:14,padding:"12px 16px",marginBottom:12,overflowWrap:"anywhere",lineHeight:1.6}}>
    <small style={{color:"var(--accent-gold)"}}>Опубликовано · {date.format(new Date(r.date))} · @mosarmclub.vibe</small>
    <div><strong>{report ? r.title : <a style={{color:"inherit"}} href={reportHref(r)}>{r.title}</a>}</strong></div>
    <div style={{display:"flex",flexWrap:"wrap",gap:"4px 18px",fontSize:14}}>
      {(Object.keys(labels) as (keyof typeof labels)[]).map(k=>r[k]!=null && <span key={k}>{labels[k]} <b>{r[k]?.toLocaleString("ru-RU")}</b></span>)}
    </div>
    {r.measuredAt && <small>Последний замер · {stamp.format(new Date(r.measuredAt))} МСК</small>}
    {r.url && r.code && instagramPostKey(r.url)===r.code && <div>
      <a style={{color:"var(--accent-gold)",textDecoration:"underline"}} href={r.url} target="_blank" rel="noopener noreferrer">Смотреть в Instagram ↗</a>
    </div>}
  </article>;
}
