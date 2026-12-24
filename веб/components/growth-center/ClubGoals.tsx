"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ClubPlan, PlanChange } from "../../lib/growth-center/club-types";
import { rolledProgress, yearlyProgressFromMonths } from "../../lib/growth-center/club-types";
import styles from "./club-goals.module.css";

const endpoint = "/api/growth-workspace/goals";
const titles = { year:"Цель года", month:"Цель месяца", week:"Задача недели", day:"Задача дня", note:"Заметка", done:"Выполнение" };
const moscow = () => new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Moscow"}).format(new Date());
const fmt = new Intl.DateTimeFormat("ru-RU",{month:"long",year:"numeric",timeZone:"UTC"});
type Props = { loaded:boolean; csrf:string|null; unlock:(secret:string)=>Promise<unknown>; lock:()=>Promise<unknown> };
type Draft = { change:PlanChange; version:string };
const errors:Record<string,string> = {
  configuration:"Подключение к Спутнику ещё не настроено.",
  ambiguous:"Нужно уточнить, какая сфера Спутника принадлежит клубу.",
  changed:"План изменился. Сверь свежие данные перед повтором.",
  readonly:"Доступно только чтение.",
  invalid:"Проверь название и дату в выбранном месяце.",
};
function Meter({value}:{value:number}) {
  return <span className={styles.meter}><progress max="100" value={value}/>{value}%</span>;
}

export function ClubGoals({loaded, csrf, unlock, lock}:Props) {
  const [period, setPeriod] = useState("");
  const [chosen, choose] = useState("");
  const [plan, setPlan] = useState<ClubPlan>();
  const [privateMode, setPrivate] = useState(false);
  const [problem, warn] = useState("");
  const [busy, wait] = useState(false);
  const [updated, stamp] = useState("");
  const [draft, edit] = useState<Draft>();
  const [fold, collapse] = useState(false);
  const seq = useRef(0);
  const writing = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(()=>{ setPeriod(moscow().slice(0,7)); },[]);
  useEffect(()=>{ if (draft) dialog.current?.showModal(); },[draft]);

  const transfer = useCallback(async (mutation?:Draft) => {
    if (!csrf || writing.current) return;
    const n = ++seq.current;
    if (mutation) { writing.current=true; wait(true); }
    try {
      const response = await fetch(endpoint,{
        credentials:"same-origin", cache:"no-store",
        ...(mutation ? {method:"POST", headers:{"Content-Type":"application/json","X-Growth-CSRF":csrf},
          body:JSON.stringify(mutation)} : {})
      });
      const result = await response.json();
      if (n !== seq.current) return;
      if (response.status===401 || result.error==="csrf_forbidden") {
        setPlan(undefined); edit(undefined); setPrivate(true); warn(""); return;
      }
      setPrivate(false);
      if (!response.ok) {
        warn(errors[result.error] || (mutation ? "Сохранение не подтверждено. Обнови план перед повтором." : "Нет связи со Спутником."));
        if (response.status===409 && mutation) edit(undefined);
        return;
      }
      setPlan(result);
      if (mutation) {
        if (mutation.change.kind==="year" && !mutation.change.id) {
          const rows = result.board.yearlyGoalsArray[mutation.change.period.slice(0,4)];
          choose(rows[rows.length-1].id);
        }
        edit(undefined);
      }
      stamp(new Date().toLocaleTimeString("ru-RU",{hour:"2-digit",minute:"2-digit",timeZone:"Europe/Moscow"}));
      warn("");
    } catch {
      if (n===seq.current) warn(mutation?"Сохранение не подтверждено. Обнови план перед повтором.":"Нет связи со Спутником.");
    } finally {
      if (mutation) { writing.current=false; wait(false); }
    }
  },[csrf]);
  useEffect(()=>{
    setPlan(undefined); edit(undefined); setPrivate(loaded && !csrf); warn("");
    if (!csrf) return;
    void transfer();
    function update() { if (document.visibilityState==="visible" && !dialog.current?.open) void transfer(); }
    const timer = window.setInterval(update,30000);
    window.addEventListener("focus",update);
    document.addEventListener("visibilitychange",update);
    return ()=>{ ++seq.current; clearInterval(timer); window.removeEventListener("focus",update); document.removeEventListener("visibilitychange",update); };
  },[csrf,loaded,transfer]);

  const year = period.slice(0,4);
  const years = plan?.board.yearlyGoalsArray[year] ?? [];
  const active = years.find(y=>y.id===chosen) ?? years[0];
  const goals = (plan?.board.months[period]?.goals ?? []).filter(g=>active && g.yearlyGoalId===active.id);
  const tasks = goals.flatMap(g=>g.weeks.flatMap(w=>w.days));
  const disabled = busy || !plan?.writable || !!problem;
  function changeMonth(delta:number) {
    const when = new Date(period+"-01T00:00:00Z");
    when.setUTCMonth(when.getUTCMonth()+delta);
    const next = when.toISOString().slice(0,7);
    if (next.startsWith("20")) setPeriod(next);
  }
  function start(kind:PlanChange["kind"],values:Partial<PlanChange>={}) {
    if (plan && !disabled) edit({version:plan.version,change:{kind,period,yearId:active?.id,...values}});
  }
  const date = moscow();
  const c = draft?.change;
  return <section className={styles.panel} aria-label="Цели Вернатуна">
    <div className={styles.top}>
      <h2>Цели клуба</h2>
      {plan && <span className={styles.sync}>Спутник · {updated} МСК{plan.writable?"":" · Только чтение"}</span>}
      {plan && <button type="button" onClick={()=>collapse(!fold)} aria-expanded={!fold}>{fold?"Показать":"Свернуть"}</button>}
      {(plan || (csrf && !privateMode && problem)) && <button type="button" disabled={busy} onClick={()=>void lock()}>Выйти</button>}
    </div>
    {privateMode ? <form className={styles.login} onSubmit={async e=>{
      e.preventDefault();
      const form=e.currentTarget;
      const code=String(new FormData(form).get("owner"));
      form.reset(); wait(true);
      try {await unlock(code);} catch {warn("Не удалось открыть план. Проверь код владельца.");} finally {wait(false);}
    }}>
      <label>Закрытый план Спутника <input type="password" name="owner" placeholder="Код владельца Ситцентра" required autoComplete="off"/></label>
      <button disabled={busy}>Открыть цели</button>
    </form> : !plan && !problem && <span role="status">Проверяем доступ к плану…</span>}
    {problem && <div role="alert">{problem} {!privateMode && <button type="button" disabled={busy} onClick={()=>void transfer()}>Обновить</button>}</div>}
    {plan && !fold && period && <>
      <div className={styles.period}>
        <button type="button" aria-label="Предыдущий год" onClick={()=>changeMonth(-12)}>− год</button>
        <button type="button" aria-label="Предыдущий месяц" onClick={()=>changeMonth(-1)}>‹</button>
        <strong>{fmt.format(new Date(period+"-01T00:00:00Z"))}</strong>
        <button type="button" aria-label="Следующий месяц" onClick={()=>changeMonth(1)}>›</button>
        <button type="button" aria-label="Следующий год" onClick={()=>changeMonth(12)}>+ год</button>
        <button type="button" onClick={()=>setPeriod(date.slice(0,7))}>Сегодня</button>
      </div>
      <div className={styles.layout}>
        <aside>
          <h3>Год · {year}</h3>
          {years.map(y=><button type="button" key={y.id} className={styles.annual} aria-pressed={y.id===active.id}
            onClick={()=>choose(y.id)}>{y.text}<Meter value={yearlyProgressFromMonths(plan.board,+year,y.id)}/></button>)}
          {!years.length && <p>На этот год целей пока нет.</p>}
          <button type="button" disabled={disabled} onClick={()=>start("year")}>+ Цель года</button>
          {active && <button type="button" disabled={disabled} onClick={()=>start("year",{id:active.id,text:active.text})}>Изменить цель года</button>}
        </aside>
        <div>
          <div className={styles.row}><h3>Месяц · {tasks.filter(t=>t.done).length} из {tasks.length} дел</h3>
            <button type="button" disabled={disabled||!active} onClick={()=>start("month")}>+ Цель месяца</button></div>
          {!goals.length && <p>{active?"Добавь цель месяца для выбранной годовой цели.":"Сначала выбери или добавь годовую цель."}</p>}
          <div className={styles.columns}>
            {goals.map(g=><article key={g.id}>
              <button type="button" className={styles.title} disabled={disabled}
                onClick={()=>start("month",{id:g.id,text:g.text})}>{g.text}</button>
              <Meter value={rolledProgress(g)}/>
              {g.weeks.map(w=><div key={w.id} className={styles.week}>
                <div className={styles.row}>
                  <button type="button" className={styles.title} disabled={disabled} onClick={()=>start("week",{goalId:g.id,id:w.id,text:w.label})}>{w.label}</button>
                  <small>{w.progress}%</small>
                </div>
                {w.days.map(d=><div className={styles.day} key={d.id}>
                  <input type="checkbox" aria-label={d.text} checked={d.done} disabled={disabled} onChange={e=>void transfer({
                    version:plan.version, change:{kind:"done",period,yearId:active.id,goalId:g.id,weekId:w.id,id:d.id,done:e.target.checked}
                  })}/>
                  <button type="button" disabled={disabled} onClick={()=>start("day",{goalId:g.id,weekId:w.id,id:d.id,text:d.text,date:d.date})}>
                    {d.date && <time dateTime={d.date}>{d.date.slice(0,10).split("-").reverse().slice(0,2).join(".")} · </time>}{d.text}
                  </button>
                </div>)}
                <button type="button" disabled={disabled} onClick={()=>start("day",{goalId:g.id,weekId:w.id})}>+ Задача дня</button>
              </div>)}
              <button type="button" disabled={disabled} onClick={()=>start("week",{goalId:g.id})}>+ Задача недели</button>
            </article>)}
          </div>
        </div>
      </div>
      <details><summary>Заметки и решения · {plan.board.tacticalLog?.length ?? 0}</summary>
        <button type="button" disabled={disabled||!(Object.keys(plan.board.yearlyGoalsArray).length)} onClick={()=>start("note")}>+ Заметка</button>
        {plan.board.tacticalLog?.slice().reverse().map(n=><p key={n.id}><time>{n.date}</time> · {n.text}</p>)}
      </details>
      <span role="status">{busy?"Сохраняем в Спутнике…":""}</span>
    </>}
    {draft && c && <dialog ref={dialog} aria-label={titles[c.kind]} onCancel={e=>{e.preventDefault(); if (!busy) edit(undefined);}}>
      <form onSubmit={e=>{
        e.preventDefault();
        const form=new FormData(e.currentTarget);
        const change={...c,text:String(form.get("text")).trim()};
        if (c.kind==="day") change.date=String(form.get("date"));
        if (c.kind==="note") change.date=moscow();
        if (change.text) void transfer({version:draft.version,change});
      }}>
        <h3>{titles[c.kind]}</h3>
        <label>Текст<textarea name="text" required defaultValue={c.text} rows={3} maxLength={c.kind==="note"?4000:250}/></label>
        {c.kind==="day" && <label>Дата<input type="date" name="date" required min={period+"-01"}
          max={new Date(Date.UTC(+year,+period.slice(5),0)).toISOString().slice(0,10)}
          defaultValue={c.date?.slice(0,10) || (date.startsWith(period)?date:period+"-01")}/></label>}
        {problem && <p role="alert">{problem}</p>}
        <div className={styles.row}><button type="button" disabled={busy} onClick={()=>edit(undefined)}>Отмена</button>
          <button disabled={disabled}>Сохранить</button></div>
      </form>
    </dialog>}
  </section>;
}
