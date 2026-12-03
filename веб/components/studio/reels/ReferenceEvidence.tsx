import type { ReactNode } from "react";
import styles from "./prototypes.module.css";

export type Intel = Record<string, unknown>;
export const textValue = (value: unknown) => typeof value === "string" ? value : "";
export const num = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : undefined;
export const objects = (value: unknown): Intel[] => Array.isArray(value) ? value.filter(v => v && typeof v === "object" && !Array.isArray(v)) : [];
export const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter(v => typeof v === "string") : [];
const labels: Record<string,string> = {
  instagram:"Instagram", youtube:"YouTube Shorts", tiktok:"TikTok", confirmed_viral:"Подтверждённая вирусность", confirmed_popular:"Подтверждённая популярность", growing_trend:"Растущий тренд", hypothesis:"Гипотеза",
  status_source:"Статус источника",source:"Источник",original_opened:"Оригинал открылся",source_link:"Ссылка из подтверждённого источника",full_video:"Видео просмотрено полностью",partial_video:"Просмотрен фрагмент видео",transcript:"По транскрипту",third_party_description:"По описанию стороннего источника",metadata_only:"По метаданным",original_platform:"Площадка оригинала",evidence_excerpt:"Цитата источника",excerpt:"Цитата",
  verified:"Подтверждено", verified_original:"Оригинал подтверждён", visual:"Просмотр видео", direct_video:"Просмотр видео", text_only:"Только текст", source_description:"По описанию источника", third_party:"Сторонний замер",
  virality:"Вирусность", original_virality:"Вирусность оригинала", shareability:"Потенциал пересылки", production:"Производство", ease:"Простота съёмки", simplicity:"Простота съёмки", audience_fit:"Аудитория", audience:"Аудитория", freshness:"Свежесть", hook:"Хук",
  score:"Баллы", points:"Баллы", max:"Максимум", reason:"Обоснование", rationale:"Обоснование", source_url:"Источник", url:"Ссылка", quote:"Цитата", fact:"Факт", value:"Значение", checked_at:"Проверено", measured_at:"Замер", source_type:"Тип источника", metric:"Показатель", views:"Просмотры", likes:"Лайки", comments:"Комментарии", shares:"Репосты", start:"Начало", end:"Конец", action:"Действие", dialogue:"Реплика", title:"Название", timecode:"Таймкод", reason_code:"Причина", status:"Статус",
  running:"Идёт поиск", queued:"В очереди", ready:"Поиск завершён", partial:"Частичная подборка", empty:"Новых референсов нет", blocked:"Источник недоступен", failed:"Ошибка поиска", unavailable:"Поиск недоступен", live_search_unavailable:"Живой поиск недоступен", auth_required:"Нужен вход в ChatGPT", quota:"Лимит поиска", error:"Ошибка поиска", waiting:"Ожидает запуска",
};
export const label = (value: unknown) => labels[textValue(value)] || textValue(value).replaceAll("_"," ");
export function safeLink(v: unknown) {
  if (typeof v !== "string") return undefined;
  try { const u = new URL(v); return u.protocol === "https:" && !u.username && !u.password ? u.href : undefined; }
  catch { return undefined; }
}
export function Value({value}: {value:unknown}): ReactNode {
  if (value == null || value === "") return "Нет данных";
  if (typeof value === "boolean") return value ? "Да" : "Нет";
  if (typeof value === "number") return value.toLocaleString("ru-RU");
  if (typeof value === "string") {
    const link = safeLink(value);
    return link ? <a className={styles.metricSource} href={link} target="_blank" rel="noopener noreferrer">{new URL(link).hostname}</a> : label(value);
  }
  if (Array.isArray(value)) return <ul>{value.map((v,i) => <li key={i}><Value value={v}/></li>)}</ul>;
  if (typeof value === "object") return <dl>{Object.entries(value).filter(([,v]) => v != null).map(([k,v]) => <div key={k}><dt>{label(k)}</dt><dd><Value value={v}/></dd></div>)}</dl>;
  return null;
}
export function intelSummary(i: Intel) {
  const items = [i.is_daily_favorite && "★ Фаворит", label(i.platform), label(i.virality_status), label(i.verification_status)];
  for (const [key,unit] of [["total_score","/100"],["total_crew_count"," чел."],["shooting_minutes"," мин"],["difficulty","/5"],["cuts_count"," скл."]])
    if (num(i[key]) !== undefined) items.push(String(i[key])+unit);
  return items.filter(Boolean).join(" · ");
}
const groups: [string, Record<string,string>][] = [
  ["Проверка оригинала",{virality_status:"Статус",verification_status:"Доступность оригинала",video_analysis_method:"Метод анализа",original_joke_mechanism:"Механизм юмора",armenian_context_excerpt:"Армянский контекст в оригинале",source_urls:"Источники",baseline_views:"База просмотров",outlier_multiplier:"Рост относительно базы",evidence:"Доказательства"}],
  ["Адаптация для клуба",{production_status:"Этап производства",adaptation_title:"Название",adaptation_description:"Замысел",hook:"Хук",shooting_steps:"План съёмки",share_reason:"Причина пересылки",original_actor_count:"Актёров в оригинале",adaptation_actor_count:"Актёров для пересъёмки",camera_operator_required:"Нужен оператор",total_crew_count:"Вся команда",shooting_minutes:"Съёмка, мин",duration_seconds:"Хронометраж, с",cuts_count:"Склейки",meme_insert_count:"Мем-вставки",meme_alternative:"Альтернатива мем-вставке",meme_insert:"План вставки",props:"Реквизит",location_type:"Локация",difficulty:"Сложность из 5",difficulty_reason:"Обоснование сложности",audio_required:"Нужно аудио",audio_url:"Ссылка на аудио",rights_notes:"Права на материалы"}],

];
export function ReferenceEvidence({intel}:{intel:Intel}) {
  const snapshots=objects(intel.metric_snapshots);
  const scores=intel.score_breakdown && typeof intel.score_breakdown==="object"?intel.score_breakdown as Record<string,Intel>:null;
  const maxima: Record<string,number>={virality:25,shareability:25,simplicity:20,audience:15,freshness:10,hook:5};
  const views=snapshots.filter(v=>v.metric==="views" && num(v.value)!==undefined && Number.isFinite(Date.parse(textValue(v.measured_at)))).sort((a,b)=>Date.parse(textValue(a.measured_at))-Date.parse(textValue(b.measured_at)));
  const times=views.map(v=>Date.parse(textValue(v.measured_at))), values=views.map(v=>Number(v.value));
  const lo=Math.min(...values), hi=Math.max(...values);
  return <div className={styles.evidence}>
    {intel.is_daily_favorite === true && <p className={styles.favorite}>★ Фаворит подборки</p>}
    {groups.map(([name,fields])=><details key={name}><summary>{name}</summary><dl>{Object.entries(fields).filter(([k])=>intel[k]!=null).map(([k,title])=><div key={k}><dt>{title}</dt><dd><Value value={intel[k]}/></dd></div>)}</dl></details>)}
    {scores && <details><summary>Редакционная оценка · {num(intel.total_score) ?? "—"}/100</summary>
      <dl>{Object.entries(maxima).map(([k,max])=>{const value=num(scores[k]?.score);return <div key={k}><dt>{label(k)}</dt><dd>
        {value!==undefined && <><meter min={0} max={max} value={value} aria-label={label(k)}/> {value}/{max}</>}<p>{textValue(scores[k]?.reason)}</p>
      </dd></div>;})}</dl></details>}
    {snapshots.length>0 && <details><summary>История замеров · {snapshots.length}</summary>
      {times.length>1 && times[0]<times[times.length-1] && <svg viewBox="0 0 220 48" role="img" aria-label="Динамика просмотров по времени замера"><polyline fill="none" stroke="currentColor" strokeWidth="2" points={times.map((t,i)=>[4+(t-times[0])/(times[times.length-1]-times[0])*212,44-(values[i]-lo)/Math.max(1,hi-lo)*40].join(",")).join(" ")}/></svg>}
      <Value value={snapshots}/></details>}
    {intel.draft_script!=null && <details open><summary>Черновик сценария</summary><Value value={intel.draft_script}/></details>}
  </div>;
}

export const filterFields = {
  humor_mechanism:"Тип юмора",adaptation_actor_count:"Актёры", total_crew_count:"Вся команда", meme_insert_count:"Мем-вставки", difficulty:"Сложность",
  shooting_minutes:"Съёмка, мин", cuts_count:"Склейки", platform:"Платформа", virality_status:"Вирусность", video_analysis_method:"Метод проверки",
};
export type GalleryFilters = Record<string,string>;
export function matchesIntel(i:Intel|undefined|null, filters:GalleryFilters, decision:string) {
  if(decision !== (filters.decision || "active")) return false;
  return Object.entries(filters).every(([k,v])=>{
    if(!v || k==="decision") return true;
    if(k==="freshness"){
      const when=Date.parse(textValue(i?.published_at));
      return Number.isFinite(when) && Date.now()-when <= Number(v)*86400000;
    }
    return String(i?.[k] ?? "") === v;
  });
}
