"use client";

import {useEffect, useState, type FormEvent} from "react";
import {Radar} from "lucide-react";
import {errorText, openProductionSession, productionRequest} from "../studio/production/client";
import {type ScoutSettings} from "@/lib/studio-production/intelligence-types";
import styles from "./reels-intelligence-settings.module.css";

type EditableSettings = Pick<ScoutSettings, "target_count" | "schedule_days" | "schedule_time" | "prompts">;
const weekdays = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];

function Editor({saved, persist}: {saved: ScoutSettings; persist: (patch: EditableSettings) => Promise<void>}) {
  const [target, setTarget] = useState(String(saved.target_count));
  const [days, setDays] = useState(saved.schedule_days);
  const [time, setTime] = useState(saved.schedule_time);
  const [prompts, setPrompts] = useState(saved.prompts);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setFeedback("");
    try {
      await persist({target_count: Number(target), schedule_days: days, schedule_time: time, prompts});
      setFeedback("Настройки сохранены");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return <form onSubmit={save} onChange={() => {setFeedback(""); setError("");}} className={styles.form}>
    <fieldset disabled={busy} className={styles.fields}>
      <div className={styles.grid}>
        <label>Рилсов за запуск по расписанию<input required name="target_count" type="number" min={1} max={50} step={1}
          value={target} onChange={event => setTarget(event.target.value)}/></label>
        <label>Время запуска, МСК<input aria-label="Время запуска разведки" required type="time" value={time}
          onChange={event => setTime(event.target.value)}/></label>
      </div>
      <fieldset className={styles.days}><legend>Дни запуска</legend>{weekdays.map((day, i) => <label key={day}>
        <input type="checkbox" checked={days.includes(i + 1)} onChange={event => setDays(event.target.checked
          ? [...days, i + 1].sort((a, b) => a - b) : days.filter(value => value !== i + 1))}/>{day}
      </label>)}</fieldset>
      {!days.length && <p>Автоматический поиск приостановлен. Ручной запуск доступен в референсах.</p>}
      <label>Промпт поиска Instagram Reels<textarea rows={9} required maxLength={18000} value={prompts.system}
        onChange={event => setPrompts({...prompts, system: event.target.value})}/></label>
      <details className={styles.group}><summary>Промпты для подготовки рилса</summary><div className={styles.contents}>
        <label>Сценарист<textarea rows={6} required maxLength={18000} value={prompts.writer}
          onChange={event => setPrompts({...prompts, writer: event.target.value})}/></label>
        <label>Режиссёр<textarea rows={6} required maxLength={18000} value={prompts.director}
          onChange={event => setPrompts({...prompts, director: event.target.value})}/></label>
      </div></details>
    </fieldset>
    <div className={styles.footer}><button type="submit" disabled={busy} data-testid="save-reels-intelligence">
      {busy ? "Сохранение…" : "Сохранить настройки"}</button></div>
    {feedback && <p role="status">{feedback}</p>}
    {error && <p role="alert">{error}</p>}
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
  async function persist(patch: EditableSettings) {
    if (!data || !csrf) throw new Error("Обновите настройки перед сохранением.");
    const result = await productionRequest<ScoutSettings>("/intelligence/settings", {
      method: "PATCH", body: JSON.stringify({expectedRevision: data.revision, settings: patch}),
    }, csrf);
    setData(result);
  }
  return <section id="settings-reels-intelligence" data-testid="settings-reels-intelligence" className={styles.panel}>
    <h2><Radar size={21} aria-hidden/>Разведка рилсов</h2>
    {data&&csrf?<Editor key={generation} saved={data} persist={persist}/>:!error&&<p>Загрузка настроек…</p>}
    {error&&<p role="alert">{error}</p>}{(error||data)&&<button type="button" className={styles.reload} onClick={()=>setAttempt(v=>v+1)}>Загрузить текущие настройки</button>}
  </section>;
}
