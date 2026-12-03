"use client";

import { useState, type ReactNode } from "react";
import styles from "./reel-filters.module.css";

export const sortLabels = {recent:"Сначала новые", oldest:"Сначала старые", views:"По просмотрам", likes:"По лайкам", tags:"По тегам", title:"По названию", freshness:"По свежести публикации", growth:"По подтверждённому росту",score:"По редакционной оценке"};
export type ReelSort = keyof typeof sortLabels;
const lower = (value: string) => value.toLocaleLowerCase("ru");
export function uniqueTags(values: string[]) {
  const tags = new Map<string,string>();
  for (const value of values) {
    const tag = value.trim().replace(/^#+/,"").trim();
    if (tag && !tags.has(lower(tag))) tags.set(lower(tag),tag);
  }
  return [...tags.values()].sort((a,b) => a.localeCompare(b,"ru"));
}
export function reelTags(tags: string[] | undefined, ...text: (string | undefined)[]) {
  const hashtags = Array.from(text.join(" ").matchAll(/(?:^|[^\p{L}\p{M}\p{N}_])#([\p{L}\p{M}\p{N}_]+)/gu), match => match[1]);
  return uniqueTags([...(tags || []),...hashtags]);
}
export function matchesReel(query: string, tag: string, tags: string[], ...fields: (string | undefined | null)[]) {
  return (!tag || tags.some(t => lower(t) === lower(tag))) &&
    lower([...fields,...tags].join(" ")).includes(lower(query.trim().replace(/^#/, "")));
}
export function ReelFilters({ours, query, setQuery, tag, setTag, tags, sort, setSort, metrics = true, children, active}: {
  ours?:boolean; query:string; setQuery:(v:string)=>void; tag:string; setTag:(v:string)=>void; tags:string[];
  sort:ReelSort; setSort:(v:ReelSort)=>void; metrics?:boolean; children?:ReactNode; active?:boolean;
}) {
  const [open,setOpen] = useState(false);
  const suffix = ours ? " наших рилсов" : "";
  return <div className={styles.root}>
    <button className={styles.toggle} type="button" aria-expanded={open} onClick={() => setOpen(v=>!v)}>Фильтры{(active || tag || query.trim() || sort !== "recent") ? " •" : ""}</button>
    <div className={styles.controls} data-open={open}>
      {children}
      <label>Поиск<input type="search" aria-label={ours ? "Поиск наших рилсов" : "Поиск референсов"} placeholder="Название, описание, тег" value={query} onChange={e=>setQuery(e.target.value)}/></label>
      <div className={styles.selects}>
        <label>Тег<select aria-label={"Тег"+suffix} value={tag} onChange={e=>setTag(e.target.value)}><option value="">Все теги</option>{tags.map(t=><option key={t}>{t}</option>)}</select></label>
        <label>Сортировка<select aria-label={"Сортировка"+suffix} value={sort} onChange={e=>setSort(e.target.value as ReelSort)}>{Object.entries(sortLabels).filter(([id])=>(!ours || !["growth","freshness","score"].includes(id)) && (metrics || (id!=="likes" && id!=="views"))).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
      </div>
    </div>
  </div>;
}
