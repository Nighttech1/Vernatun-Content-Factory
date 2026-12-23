"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import { visitStats } from "@/lib/growth-center/meeting-facts";
import { CalendarDays } from "lucide-react";
import type { RegistrationMonth, RegistrationRow } from "@/lib/growth-center/meeting-registrations";
import { openDevelopmentWorkspace } from "./openDevelopmentWorkspace";
import { MonthSelector } from "./MonthSelector";
import { currentMonth, moveMonth } from "./funnel-display";
import styles from "./meeting-registrations.module.css";

const endpoint = "/api/growth-workspace/meeting-registrations";
const weekdays = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
const number = new Intl.NumberFormat("ru-RU");
const dayLabel = new Intl.DateTimeFormat("ru-RU", {day: "numeric", month: "long", timeZone: "UTC"});
type Feed = { kind: "loading" | "locked" | "unavailable" } | { kind: "ready"; data: RegistrationMonth };

export function MeetingRegistrations() {
  const [month, setMonth] = useState(currentMonth);
  const [picked, setPicked] = useState<string>();
  const [feed, setFeed] = useState<Feed>({ kind: "loading" });
  const [secret, setSecret] = useState("");
  const [loginError, setLoginError] = useState("");
  const [signingIn, setSigningIn] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    setHydrated(true);
    setMonth(currentMonth());
  }, []);

  useEffect(() => {
    let request: AbortController | undefined;
    async function load() {
      request?.abort();
      const pending = new AbortController();
      request = pending;
      try {
        const fetchMonth = () => fetch(endpoint + "?month=" + month, { cache: "no-store", signal: pending.signal });
        let response = await fetchMonth();
        if (response.status === 401 && (await response.json()).error === "development_session_required") {
          await openDevelopmentWorkspace();
          response = await fetchMonth();
        }
        const next: Feed = response.status === 401 ? { kind: "locked" } :
          response.ok ? { kind: "ready", data: await response.json() as RegistrationMonth } : { kind: "unavailable" };
        if (!pending.signal.aborted) setFeed(next);
      } catch {
        if (!pending.signal.aborted) setFeed({ kind: "unavailable" });
      }
    }
    void load();
    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, 60_000);
    window.addEventListener("focus", load);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", load);
      request?.abort();
    };
  }, [month, refresh]);

  async function unlock(event: FormEvent) {
    event.preventDefault();
    if (signingIn) return;
    setSigningIn(true);
    setLoginError("");
    try {
      const response = await fetch("/api/growth-workspace/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ secret }),
      });
      if (!response.ok) throw new Error("Owner sign-in failed");
      setFeed({ kind: "loading" });
      setRefresh(value => value + 1);
    } catch {
      setLoginError("Вход не выполнен. Проверь код владельца.");
    } finally {
      setSecret("");
      setSigningIn(false);
    }
  }

  const report = feed.kind === "ready" && feed.data.month === month ? feed.data : null;
  const grouped = useMemo(() => {
    const byDay = new Map<string, RegistrationRow[]>();
    const byDirection = new Map<string, RegistrationRow>();
    let total = 0;
    for (const row of report?.rows ?? []) {
      const day = byDay.get(row.date);
      if (day) day.push(row);
      else byDay.set(row.date, [row]);
      const direction = byDirection.get(row.direction);
      if (direction) {
        direction.registrations += row.registrations;
        direction.meetings += row.meetings;
      } else byDirection.set(row.direction, { ...row });
      total += row.registrations;
    }
    return { byDay, byDirection: [...byDirection.values()], total };
  }, [report]);

  const today = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/Moscow", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date());
  const selected = picked ?? (today.startsWith(month) && grouped.byDay.has(today) ? today : grouped.byDay.keys().next().value);
  const entries = selected ? grouped.byDay.get(selected) : undefined;
  const firstDay = new Date(month + "-01T00:00:00Z");
  const offset = (firstDay.getUTCDay() + 6) % 7;
  const days = new Date(moveMonth(month, 1) + "-01T00:00:00Z");
  days.setUTCDate(0);
  const length = Math.ceil((days.getUTCDate() + offset) / 7) * 7;

  return <section className={styles.panel} aria-labelledby="meeting-registrations-title" data-testid="growth-meeting-registrations">
    <div className={styles.header}>
      <h2 id="meeting-registrations-title"><CalendarDays aria-hidden size={21} /> Записи на встречи</h2>
      {feed.kind !== "locked" && <MonthSelector testId="meeting-registrations-period" month={month} disabled={!hydrated} latestMonth={moveMonth(currentMonth(), 12)} onChange={value => {
        if (value === month) return;
        setPicked(undefined);
        setFeed({ kind: "loading" });
        setMonth(value);
      }} />}
    </div>
    {feed.kind === "locked" && <form className={styles.login} onSubmit={unlock}>
      <label htmlFor="registration-owner-code">Код владельца</label>
      <input type="password" id="registration-owner-code" autoComplete="current-password" maxLength={1024} required value={secret} onChange={event => setSecret(event.target.value)} />
      <button type="submit" disabled={signingIn || !secret}>Открыть календарь</button>
      {loginError && <p role="alert">{loginError}</p>}
    </form>}
    {feed.kind === "unavailable" && <p role="status">Бот пока не передал данные о встречах.</p>}
    {feed.kind === "loading" && <p role="status">Загружаем записи…</p>}
    {report && <>
      <div className={styles.summary}>
        <strong>{number.format(grouped.total)} за месяц</strong>
        <time dateTime={report.generatedAt}>Данные на {new Date(report.generatedAt).toLocaleString("ru-RU", {
          timeZone: "Europe/Moscow", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit",
        })} МСК</time>
      </div>
      {report.stale && <p className={styles.status} role="status">Данные устарели. Показана последняя выгрузка бота.</p>}
      {grouped.byDirection.length > 0 && <ul className={styles.directions} aria-label="Итоги по направлениям">
        {grouped.byDirection.map(row => <li key={row.direction}>{row.title} <strong>{number.format(row.registrations)}</strong></li>)}
      </ul>}
      {report.attendanceOffline && <p role="status">Явка не обновилась. Показаны сохранённые подтверждения.</p>}
      {report.attendance?.map(fact=>{
        const {repeat,conversion}=visitStats(fact);
        const row=report.rows.find(r=>r.date===fact.date && r.direction===fact.direction);
        return <p className={styles.fact} key={fact.date+fact.direction}>
          {dayLabel.format(new Date(fact.date))} · {fact.title}
          {row && <span>Записались {number.format(row.registrations)}</span>}
          <strong>Пришли {number.format(fact.attended)}</strong>
          <span>Впервые {fact.newcomers??"—"} · Повторно {repeat??"—"}</span>
          <span>Отмены {fact.cancellations??"—"}</span>
          <span title="Пришли по списку / действующие регистрации после отмен">
            По списку {fact.registeredAttended??"—"} из {fact.activeRegistrations??"—"} · Конверсия {conversion==null?"—":number.format(conversion)+"%"}
          </span>
          <small>Подтверждено {dayLabel.format(new Date(fact.reportedOn))}</small>
        </p>;
      })}
      <div className={styles.calendar} aria-label="Календарь встреч">
        {weekdays.map(day => <span className={styles.weekday} key={day}>{day}</span>)}
        {Array.from({length}, (_, index) => {
          const day = index - offset + 1;
          if (day < 1 || day > days.getUTCDate()) return <span className={styles.blank} key={index} aria-hidden />;
          const date = month + "-" + String(day).padStart(2, "0");
          const rows = grouped.byDay.get(date);
          if (!rows) return <div className={styles.day} key={date}><span>{day}</span></div>;
          const count = rows.reduce((sum, row) => sum + row.registrations, 0);
          return <button className={styles.day} type="button" key={date}
            aria-pressed={date === selected}
            aria-label={dayLabel.format(new Date(date)) + ", записей: " + count}
            onClick={() => setPicked(date)}>
            <span>{day}</span>
            <strong className={count === 0 ? styles.zero : undefined}>{number.format(count)}</strong>
            <span className={styles.cellDirections} aria-hidden>
              {rows.map(row => <span key={row.direction}><span>{row.title}</span> <b>{number.format(row.registrations)}</b></span>)}
            </span>
          </button>;
        })}
      </div>
      {selected && entries && <div className={styles.detail} aria-live="polite">
        <h3>{dayLabel.format(new Date(selected))}</h3>
        <dl>{entries.map(row => <div key={row.direction}><dt>{row.title}</dt><dd>{number.format(row.registrations)}
          {report.attendance?.filter(f=>f.date===selected && f.direction===row.direction).map(f=>
            <span key={f.direction}> записей · Пришли {number.format(f.attended)}</span>)}</dd></div>)}</dl>
      </div>}
      {!grouped.byDay.size && <p className={styles.status}>В этом месяце встреч в афише нет.</p>}
    </>}
  </section>;
}
