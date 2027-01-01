"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft, ArrowRight, Bot, ChevronDown, ChevronRight, ExternalLink, GitBranch,
  History, Network, RefreshCw, UserRound, X,
} from "lucide-react";
import type { TeamEvent, TeamMember, TeamView } from "@/lib/growth-center/team-types";
import s from "./team.module.css";

const states = {
  assigned: "Поручено", started: "В работе", submitted: "На приёмке",
  accepted: "Принято", blocked: "Заблокировано",
} satisfies Record<TeamEvent["status"], string>;

const moscow = new Intl.DateTimeFormat("ru-RU", {
  timeZone: "Europe/Moscow", day: "2-digit", month: "2-digit", year: "numeric",
  hour: "2-digit", minute: "2-digit",
});

function stamp(value: string | null) {
  if (!value || !Number.isFinite(Date.parse(value))) return "Нет данных";
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value.split("-").reverse().join(".") : moscow.format(new Date(value));
}

function useTeam() {
  const [data, setData] = useState<TeamView | null>(null);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let pending: AbortController | undefined;
    async function read() {
      if (pending || document.hidden) return;
      pending = new AbortController();
      const { signal } = pending;
      setLoading(true);
      try {
        const response = await fetch("/api/growth-workspace/team", {
          credentials: "same-origin", cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
        });
        if (signal.aborted) return;
        if ([401, 403].includes(response.status) || response.redirected) {
          setData(null);
          setError("Доступ к разделу не подтверждён. Проверьте вход в Ситцентр.");
          return;
        }
        if (!response.ok) throw new Error();
        const view: TeamView = await response.json();
        if (!view.members?.length || !Array.isArray(view.events)) throw new Error();
        if (!signal.aborted) {
          setData(view);
          setError("");
        }
      } catch {
        if (!signal.aborted) {
          setData(previous => previous?.privateView ? null : previous);
          setError("Не удалось обновить данные команды.");
        }
      } finally {
        pending = undefined;
        if (!signal.aborted) setLoading(false);
      }
    }
    void read();
    const timer = window.setInterval(read, 30000);
    document.addEventListener("visibilitychange", read);
    window.addEventListener("focus", read);
    return () => {
      pending?.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", read);
      window.removeEventListener("focus", read);
    };
  }, [reload]);
  return { data, loading, error, refresh: () => setReload(n => n + 1) };
}

type Members = { members: TeamMember[]; open: (id: string) => void };

function Branch({ members, parent, open }: Members & { parent: string | null }) {
  const [folded, setFolded] = useState<string[]>([]);
  return <ul className={s.branch}>
    {members.filter(m => m.managerId === parent).map(m => {
      const hasChildren = members.some(child => child.managerId === m.id);
      const expanded = !folded.includes(m.id);
      const Icon = hasChildren ? (expanded ? ChevronDown : ChevronRight) : m.kind === "service" ? Bot : UserRound;
      return <li key={m.id}>
        <div className={s.person}>
          {hasChildren ? <button aria-expanded={expanded} aria-label={`${expanded ? "Свернуть" : "Раскрыть"} ветвь — ${m.name}`}
            onClick={() => setFolded(expanded ? [...folded, m.id] : folded.filter(id => id !== m.id))}>
            <Icon size={17} />
          </button> : <Icon size={16} aria-hidden />}
          <button aria-haspopup="dialog" onClick={() => open(m.id)}>
            <span>{m.name}{m.kind === "service" && <small>Сервис</small>}</span>
            <ChevronRight size={15} aria-hidden />
          </button>
        </div>
        {hasChildren && expanded && <Branch members={members} parent={m.id} open={open} />}
      </li>;
    })}
  </ul>;
}

function Profile({ data, member, close, showEvents }: {
  data: TeamView; member: TeamMember; close: () => void; showEvents: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  const manager = data.members.find(m => m.id === member.managerId);
  const direct = data.members.filter(m => m.managerId === member.id);
  const events = data.events.filter(e => e.to === member.id || e.from === member.id);
  function relation(e: TeamEvent) {
    const assigned = e.from === member.id;
    const counterpart = data.members.find(m => m.id === (assigned ? e.to : e.from));
    return (assigned ? "Исполнитель" : "Постановщик") + " — " + (counterpart?.name || "неизвестен");
  }
  const result = events.find(e => e.status === "accepted" && e.evidence);
  return <dialog ref={dialog} className={s.profile} onCancel={close} aria-labelledby="member-title">
    <header className={s.row}>
      <div>
        <small>{member.kind === "service" ? "Сервис" : "Роль"} · Профиль описан</small>
        <h2 id="member-title">{member.name}</h2>
      </div>
      <button aria-label="Закрыть карточку" onClick={close}><X size={19} /></button>
    </header>
    <div className={s.body}>
      <p>{member.mission}</p>
      <dl>
        <dt>Руководитель</dt><dd>{manager?.name ?? "Владелец клуба"}</dd>
        {direct.length > 0 && <><dt>В подчинении</dt><dd>{direct.map(m => m.name).join(", ")}</dd></>}
        <dt>Получает</dt><dd>{member.input}</dd>
        <dt>Передаёт</dt><dd>{member.output}</dd>
        <dt>Права и ограничения</dt><dd>{member.rule}</dd>
      </dl>
      <h3>Запуск и результаты</h3>
      <dl>
        <dt>Расписание</dt><dd>{member.schedule || "Нет подтверждённого расписания"}</dd>
        <dt>Последний этап</dt><dd>{events[0] ? `${states[events[0].status]} · ${stamp(events[0].at)} МСК · ${events[0].title}. ${relation(events[0])}` : "Нет записей"}</dd>
        <dt>Принятая работа</dt><dd>{result ? `${stamp(result.at)} МСК · ${relation(result)}. ${result.result} · ${result.evidence}` : "Нет подтверждения приёмки"}</dd>
      </dl>
      <small>Приёмку фиксирует автоматическая проверка по правилам клуба.</small>
      <button className={s.link} onClick={showEvents}>Поручения в журнале <ArrowRight size={16} /></button>
      <h3>Инструменты и подключения</h3>
      <dl>
        <dt>По инструкции</dt><dd>{member.tools.join(", ") || "Не указаны"}</dd>
        <dt>Плагины</dt><dd>{member.plugins.join(", ") || "Нет подтверждённых привязок"}</dd>
        <dt>MCP</dt><dd>{member.mcp.join(", ") || "Нет подтверждённых привязок"}</dd>
        <dt>Подключение</dt><dd>{member.connectionStatus === "unverified" ? "Не подтверждено" : "Нет данных"}</dd>
      </dl>
      <h3>Инструкции и навыки</h3>
      {!data.privateView && <small>Доступна выдержка из профиля. Полная инструкция требует прав.</small>}
      {!member.documents.some(doc => doc.url?.includes("/skills/")) && <small>Навыки не указаны.</small>}
      {member.documents.length ? member.documents.map(doc => doc.url
        ? <a className={s.link} key={doc.title} href={doc.url} target="_blank" rel="noopener noreferrer">{doc.title}<ExternalLink size={15} /></a>
        : <p key={doc.title}>{doc.title} · Документ недоступен</p>) : <p>Документы не указаны</p>}
      <small>Реестр Вернатуна · team.json · {data.version} · {stamp(data.updated)}</small>
    </div>
  </dialog>;
}

function Board({ view }: { view: TeamView }) {
  const [selected, open] = useState("");
  const [person, participant] = useState("");
  const [status, changeStatus] = useState("");
  const [task, chooseTask] = useState("");
  const [limit, setLimit] = useState(20);
  const heading = useRef<HTMLHeadingElement>(null);
  const { members } = view;
  // Several stages can share one run timestamp. Stable sort retains the server's
  // sequence within a run; reverse only the newest-first overview.
  const timeline = [...view.events].sort((a,b) => Date.parse(a.at) - Date.parse(b.at));
  const events = [...timeline].reverse();
  const member = members.find(m => m.id === selected);
  const name = (id: string) => members.find(m => m.id === id)?.name || "Участник не найден";
  const tasks = [...new Set(events.map(e => e.taskId))];
  const matches = (task ? timeline : events).filter(e => (!person || e.from === person || e.to === person)
    && (!status || e.status === status) && (!task || e.taskId === task));
  function reset(id = "", chain = "") {
    participant(id);
    chooseTask(chain);
    changeStatus("");
    setLimit(20);
    open("");
    requestAnimationFrame(() => heading.current?.focus());
  }
  return <>
    <div className={s.info}>
      <span>{view.scheduler ? "Автопроверки работают" : "Нет подтверждения автопроверок"}</span>
      {view.privateView && <span>{view.agents ? "ИИ · настроен запуск раз в день с 10:00 МСК" : "ИИ · запуск не настроен"}</span>}
      <span>Последний запуск · {view.lastRun ? stamp(view.lastRun) + " МСК" : "нет данных"}</span>
      <span>{view.privateView ? "Внутренний просмотр" : "Общие выдержки"}</span>
    </div>
    <nav className={s.jump} aria-label="Команда"><a href="#structure">Структура</a><a href="#journal">Журнал</a></nav>
    <div className={s.grid}>
      <aside id="structure">
        <h2><Network size={20} />Структура <small>{members.length}</small></h2>
        <Branch parent={null} members={members} open={open} />
        <small>Реестр Вернатуна · {stamp(view.updated)} · {view.version}</small>
        <a className={s.jump} href="#journal">К журналу ↑</a>
      </aside>
      <section id="journal">
        <h2 ref={heading} tabIndex={-1}><History size={21} />Журнал команды <small>{matches.length}</small></h2>
        <p className={s.caption}>От постановщика к исполнителю. Проверки принимаются по правилам клуба. Ответы ИИ остаются проектами до проверки. Действия людей и запуск отдельных чатов здесь не подтверждаются.</p>
        <div className={s.filters} onChange={() => setLimit(20)}>
          <label>Участник<select value={person} onChange={e => participant(e.target.value)}>
            <option value="">Вся команда</option>
            {members.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select></label>
          <label>Этап<select value={status} onChange={e => changeStatus(e.target.value)}>
            <option value="">Все этапы</option>
            {Object.entries(states).map(([id,title]) => <option key={id} value={id}>{title}</option>)}
          </select></label>
          <label>Поручение<select value={task} onChange={e => chooseTask(e.target.value)}>
            <option value="">Все цепочки</option>
            {tasks.map(id => <option key={id} value={id}>{id}</option>)}
          </select></label>
        </div>
        <div className={s.row}>
          <small>{task ? "С начала поручения" : "Сначала новые события"} · МСК</small>
          {(task || person || status) && <button className={s.link} onClick={() => reset()}>Сбросить фильтры</button>}
        </div>
        {!matches.length && <p className={s.empty}>{!events.length ? "Записей о поручениях пока нет." : "По выбранным фильтрам нет событий."}</p>}
        <ol className={s.feed}>
          {matches.slice(0,limit).map(e => <li key={e.id} data-state={e.status}>
            <div className={s.row}><strong>{states[e.status]}</strong><time dateTime={e.at}>{stamp(e.at)}</time></div>
            <h3>{e.title}</h3>
            <div className={s.people}>
              <button aria-label={`Постановщик — ${name(e.from)}`} onClick={() => open(e.from)}>{name(e.from)}</button>
              <ArrowRight size={15} aria-hidden />
              <button aria-label={`Исполнитель — ${name(e.to)}`} onClick={() => open(e.to)}>{name(e.to)}</button>
            </div>
            <p>{e.result || "Результат пока не получен"}</p>
            {e.evidence && <p className={s.proof}>Подтверждение · {e.evidence}</p>}
            <details>
              <summary>Срок и условия приёмки</summary>
              <dl>
                <dt>Срок по Москве</dt><dd>{stamp(e.due)}</dd>
                <dt>Критерий</dt><dd>{e.criterion || "Не указан"}</dd>
                <dt>Приёмка</dt><dd>{e.status === "accepted" && e.evidence ? name(e.from) + " · " + e.evidence : "Нет подтверждения"}</dd>
                <dt>Дальше</dt><dd>{e.next || "Нет данных"}</dd>
                <dt>Версия</dt><dd>{e.version}</dd>
              </dl>
            </details>
            <button className={s.link} onClick={() => reset("", e.taskId)}><GitBranch size={16} />Вся цепочка · {e.taskId}</button>
          </li>)}
        </ol>
        {matches.length > limit && <button className={s.link} onClick={() => setLimit(limit + 20)}>Показать ещё</button>}
      </section>
    </div>
    {member && <Profile data={{ ...view, events }} member={member} close={() => open("")} showEvents={() => reset(member.id)} />}
  </>;
}

export function TeamWorkspace() {
  const { data, loading, error, refresh } = useTeam();
  return <div className={s.team}>
    <Link href="/growth" className={s.link}><ArrowLeft size={16} />Ситцентр</Link>
    <div className={s.row}>
      <h1>Команда Вернатуна</h1>
      <button className={s.refresh} disabled={loading} onClick={refresh}>
        <RefreshCw size={16} />{loading ? "Обновляем…" : "Обновить"}
      </button>
    </div>
    {(error || data?.stale || data?.warning) && <p className={s.notice} role="status">
      {error || data?.warning} {(error || data?.stale) && data && "Показаны последние доступные данные."}
    </p>}
    {data && <Board key={String(data.privateView)} view={data} />}
  </div>;
}
