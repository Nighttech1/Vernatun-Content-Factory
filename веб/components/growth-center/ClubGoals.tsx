"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ClubPlan, PlanChange } from "../../lib/growth-center/club-types";
import { rolledProgress, yearlyProgressFromMonths } from "../../lib/growth-center/club-types";
import type { ClubSummary } from "../../lib/growth-center/club-summary";
import { actionWeeks } from "../../lib/growth-center/club-action-weeks";
import styles from "./club-goals.module.css";

const endpoint = "/api/growth-workspace/goals";
const titles = { year:"Цель года", month:"Цель месяца", week:"Задача недели", day:"Задача дня", note:"Заметка", done:"Выполнение" };
const moscow = () => new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Moscow"}).format(new Date());
const fmt = new Intl.DateTimeFormat("ru-RU",{month:"long",year:"numeric",timeZone:"UTC"});
type Props = { loaded:boolean; csrf:string|null; unlock:(secret:string)=>Promise<unknown>; lock:()=>Promise<unknown> };
type Draft = { change:PlanChange; version:string };
const errors:Record<string,string> = {
  scoped:"Цели клуба доступны только для чтения. Управление остаётся в Спутнике.",
  configuration:"Подключение к Спутнику ещё не настроено.",
  ambiguous:"Нужно уточнить, какая сфера Спутника принадлежит клубу.",
  changed:"План изменился. Сверь свежие данные перед повтором.",
  readonly:"Доступно только чтение.",
  invalid:"Проверь название и дату в выбранном месяце.",
};
function Meter({value}:{value:number}) {
  return <span className={styles.meter}><progress max="100" value={value}/>{value}%</span>;
}

const monthNames = ["Январь","Февраль","Март","Апрель","Май","Июнь","Июль","Август","Сентябрь","Октябрь","Ноябрь","Декабрь"];
const monthCase = new Intl.DateTimeFormat("ru-RU",{day:"numeric",month:"long",timeZone:"UTC"});
const percent = (value:number|null) => value === null ? "Нет данных" : value + "%";
const clock = new Intl.DateTimeFormat("ru-RU",{day:"numeric",month:"short",hour:"2-digit",minute:"2-digit",second:"2-digit",timeZone:"Europe/Moscow"});
const summaryIssues:Record<string,string> = {
  configuration:"Чтение целей клуба из Спутника ещё не подключено.",
  period:"Для этого года просмотр целей не настроен.",
  ambiguous:"Не удалось однозначно определить цели клуба. Данные скрыты.",
  revoked:"Источник больше не предоставляет доступ к целям клуба.",
  private:"Для просмотра нужна сессия Ситцентра.",
};

function useClubSummary(year:string, session:string|null) {
  const [summary,setSummary] = useState<ClubSummary>();
  const [problem,setProblem] = useState("");
  useEffect(()=>{
    setProblem("");
    if (!year) return;
    let closed = false;
    let pending:AbortController|undefined;
    async function refresh() {
      if (pending || document.visibilityState !== "visible") return;
      pending = new AbortController();
      try {
        const response = await fetch("/api/growth-workspace/club-summary?year="+year,{
          credentials:"same-origin", cache:"no-store", signal:pending.signal,
        });
        const data = await response.json();
        if (closed) return;
        if (!response.ok) {
          if (Object.hasOwn(summaryIssues,data.error)) {
            setSummary(undefined);
            setProblem(summaryIssues[data.error]);
            return;
          }
          throw new Error();
        }
        if (String(data.year)!==year || data.months?.length!==12 || !Number.isFinite(Date.parse(data.readAt))) {
          throw new Error();
        }
        setSummary(data);
        setProblem(data.stale ? "Связь со Спутником прервана." : "");
      } catch {
        if (!closed) setProblem("Связь со Спутником прервана.");
      } finally { pending = undefined; }
    }
    void refresh();
    const timer = window.setInterval(refresh,30000);
    document.addEventListener("visibilitychange",refresh);
    return ()=>{
      closed = true;
      pending?.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange",refresh);
    };
  },[year,session]);
  return {summary:summary?.year===Number(year) ? summary : undefined,problem};
}

function ActionList({actions}:{actions:ClubSummary["actions"]}) {
  return actions.map((action,index)=><article className={styles.week} key={index}>
    <strong>{action.period.length===7 ? "На месяц" : action.period.slice(8)+"."+action.period.slice(5,7)} · {action.text}</strong>
    <p>Ответственный — {action.responsible}</p>
    <p>Критерий приёмки — {action.criterion}</p>
  </article>);
}

function GoalTimeline({summary,month,select}:{summary:ClubSummary;month:number;select:(index:number)=>void}) {
  const [zoom,setZoom] = useState(1);
  const rail = useRef<HTMLDivElement>(null);
  useEffect(()=>{
    const strip = rail.current;
    const active = strip?.children[month] as HTMLElement|undefined;
    if (strip && active) strip.scrollLeft = active.offsetLeft - (strip.clientWidth - active.offsetWidth)/2;
  },[month,zoom]);
  const selected = summary.months[month];
  const monthLabel = monthCase.formatToParts(new Date(selected.period+"-01T00:00:00Z")).find(part=>part.type==="month")?.value;
  const { monthly, weeks } = actionWeeks(selected.period,summary.actions);
  const covered = summary.months.filter(item=>item.progress!==null).length;
  return <>
    <div className={styles.overview}>
      <div className={styles.ring} style={{background:summary.progress===null ? undefined :
        "conic-gradient(var(--ice) "+summary.progress+"%,var(--edge) 0)"}}>
        <span>{percent(summary.progress)}</span>
      </div>
      <div>
        <span className={styles.sync}>Цель года · {summary.year}</span>
        <h3>{summary.text}</h3>
        <span className={styles.sync}>В расчёте {covered} из 12 месяцев</span>
      </div>
    </div>
    <div className={styles.row}>
      <h3>Динамика по месяцам</h3>
      <button type="button" aria-label="Уменьшить масштаб" disabled={zoom===0} onClick={()=>setZoom(zoom-1)}>−</button>
      <span>{[75,100,125][zoom]}%</span>
      <button type="button" aria-label="Увеличить масштаб" disabled={zoom===2} onClick={()=>setZoom(zoom+1)}>+</button>
    </div>
    <div className={styles.trend} aria-hidden="true">
      {summary.months.map((item,i)=><span key={item.period} data-selected={month===i}>
        <i style={{height:(item.progress ?? 0)+"%",opacity:item.progress===null ? 0 : 1}}/>
        {i+1}
      </span>)}
    </div>
    <div ref={rail} className={styles.timeline} role="group" aria-label="Цели по месяцам"
      style={{gridAutoColumns:"minmax(min(100%, "+[135,180,225][zoom]+"px), 1fr)"}}>
      {summary.months.map((item,i)=><button key={item.period} type="button" onClick={()=>select(i)} aria-pressed={i===month}>
        <span className={styles.row}><strong>{monthNames[i]}</strong><b>{item.progress===null?"—":percent(item.progress)}</b></span>
        {item.text || "Нет данных"}
      </button>)}
    </div>
    <details>
      <summary>План действий · {monthNames[month]} {summary.year}</summary>
      {!monthly.length && !weeks.length && <p>На этот месяц нет опубликованных действий.</p>}
      <ActionList actions={monthly}/>
      {weeks.map(week=><details key={selected.period+"-"+week.start}>
        <summary>Неделя · {week.start===week.end ? week.start : week.start+"–"+week.end} {monthLabel}</summary>
        <ActionList actions={week.days}/>
      </details>)}
      <a href="/plan">Производственные задания в контент-плане</a>
    </details>
  </>;
}

export function ClubGoals(props:Props) {
  const [period,setPeriod] = useState("");
  const [manage,setManage] = useState(false);
  useEffect(()=>{ setPeriod(moscow().slice(0,7)); },[]);
  const year = period.slice(0,4);
  const month = Number(period.slice(5))-1;
  const {summary,problem} = useClubSummary(year,props.csrf);
  function move(delta:number) {
    const day = new Date(Date.UTC(Number(year),month+delta,1));
    if (day.getUTCFullYear()>=2000 && day.getUTCFullYear()<2100) setPeriod(day.toISOString().slice(0,7));
  }
  return <section className={styles.panel} aria-label="Цели Вернатуна">
    <div className={styles.top}>
      <h2>Цели клуба</h2>
      {summary && <span className={styles.sync}>Спутник · {problem?"Последние данные":"Обновлено"} <time dateTime={summary.readAt}>{clock.format(new Date(summary.readAt))} МСК</time></span>}
    </div>
    {period && <div className={styles.period}>
      <button type="button" aria-label="Предыдущий год" onClick={()=>move(-12)}>− год</button>
      <button type="button" aria-label="Предыдущий месяц" onClick={()=>move(-1)}>‹</button>
      <strong>{monthNames[month]} {year}</strong>
      <button type="button" aria-label="Следующий месяц" onClick={()=>move(1)}>›</button>
      <button type="button" aria-label="Следующий год" onClick={()=>move(12)}>+ год</button>
      <button type="button" onClick={()=>setPeriod(moscow().slice(0,7))}>Сегодня</button>
    </div>}
    {problem && <p role="status">{problem}{summary && " Показаны последние проверенные данные."}</p>}
    {summary ? <GoalTimeline summary={summary} month={month} select={index=>setPeriod(summary.months[index].period)}/>
      : !problem && <p role="status">Читаем цели клуба…</p>}
    {!summary && (problem===summaryIssues.configuration || problem===summaryIssues.private) && <details onToggle={event=>setManage(event.currentTarget.open)}>
      <summary>Управление для владельца</summary>
      {manage && <PrivateGoals {...props}/>}
    </details>}
  </section>;
}

function PrivateGoals({loaded, csrf, unlock, lock}:Props) {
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
    const sequence = seq;
    return ()=>{ ++sequence.current; clearInterval(timer); window.removeEventListener("focus",update); document.removeEventListener("visibilitychange",update); };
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
  return <section className={styles.panel} aria-label="Управление планом">
    <div className={styles.top}>
      <h3>Закрытый план</h3>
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
