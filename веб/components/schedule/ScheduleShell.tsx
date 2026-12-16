"use client";

import { useEffect, useRef, useState } from "react";
import { nextWeekKey, moscowWeekKey } from "@/lib/growth-center/workspace-model";
import { CalendarDays, ChevronRight, Plus, X } from "lucide-react";
import { ScheduleCalendar, moscowCalendarDate, timeFromIso, toDayKey, type CalendarRelease } from "./ScheduleCalendar";
import { apiDeleteScheduleSlotByPostId, apiUpsertScheduleSlot } from "@/lib/studio/sprint8-client";
import { hydrateScheduleFromApi, readScheduleFromStorage, type ScheduleSlotV1 } from "@/lib/schedule/storage";
import { readPlatformsFromStorage, type PublishPlatform } from "@/lib/settings/platforms";
import { useStudioCatalog } from "@/components/studio/useStudioCatalog";
import { StudioModuleIcon } from "@/components/studio/StudioModuleIcon";
import type { StudioModule } from "@/components/studio/modules";
import { releaseModuleId } from "@/lib/growth-center/release-format";
import { releaseDeadline, releaseTiming } from "@/lib/schedule/release-deadline";
import { listReadyPostsForModule } from "@/lib/schedule/ready-posts";
import styles from "./release-plan.module.css";

export type PlanRelease = {
  id: string;
  title: string;
  date: string | null;
  manualDate?: boolean;
  editable?: boolean;
  confirmed?: boolean;
  time?: string;
  startsAt?: string;
  moduleId: string;
  format: string;
  status: string;
  tags: string[];
  open?: () => void;
  details?: string[];
};

const prettyDate = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "short" });

function rowDeadline(row: PlanRelease) {
  return row.startsAt ? Date.parse(row.startsAt) : releaseDeadline(row.date, row.time);
}

export function ScheduleShell({ renderBoard, releases = [], canWrite = false, canComplete = canWrite, onAssign, productionModules, completions = {}, onComplete }: { renderBoard?: (rows:PlanRelease[])=>React.ReactNode; productionModules?: StudioModule[]; releases?: PlanRelease[]; completions?: Record<string,string>; onComplete?: (id: string, completed: boolean) => Promise<void>; canWrite?: boolean; canComplete?: boolean; onAssign?: (id: string, date: string) => Promise<boolean> }) {
  const [month, setMonth] = useState(() => moscowCalendarDate(new Date()));
  const [now, setNow] = useState<number | null>(null);
  const [day, setDay] = useState<Date | null>(null);
  const [range, setRange] = useState<"month" | "all" | "day" | "week" | "upcoming">(renderBoard ? "all" : "month");
  const [slots, setSlots] = useState<ScheduleSlotV1[]>([]);
  const [platforms, setPlatforms] = useState<PublishPlatform[]>([]);
  const [editRequest, setEditRequest] = useState<ScheduleSlotV1 | null>(null);
  const [draftId, setDraftId] = useState("");
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [error, setError] = useState("");
  const [pickingDraft, setPickingDraft] = useState(false);
  const addButton = useRef<HTMLButtonElement>(null);
  const picker = useRef<HTMLDivElement>(null);
  const agenda = useRef<HTMLElement>(null);
  useEffect(() => {
    if (pickingDraft && window.matchMedia("(max-width:767px)").matches) picker.current?.scrollIntoView({block:"center"});
  }, [pickingDraft]);
  function closeDraftPicker() {
    setPickingDraft(false); setDraftId(""); setDay(null); setRange("all");
    addButton.current?.focus({preventScroll:true});
    if (window.matchMedia("(max-width:767px)").matches) agenda.current?.scrollIntoView({block:"start"});
  }
  const calendarArea = useRef<HTMLDivElement>(null);
  const catalog = useStudioCatalog(productionModules);

  useEffect(() => {
    let alive = true;
    const read = () => { if (alive) setSlots(readScheduleFromStorage().slots); };
    read();
    void hydrateScheduleFromApi().then(read).catch(() => { if (alive) setError("Не удалось обновить слоты студии."); });
    const onHydrate = (event: Event) => {
      if ((event as CustomEvent<{source?: string}>).detail?.source === "schedule") read();
    };
    window.addEventListener("cf-sprint8-hydrated", onHydrate);
    setPlatforms(readPlatformsFromStorage());
    return () => { alive = false; window.removeEventListener("cf-sprint8-hydrated", onHydrate); };
  }, []);

  async function saveSlot(slot: ScheduleSlotV1, remove = false) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      const saved = remove ? await apiDeleteScheduleSlotByPostId(slot.postId) : await apiUpsertScheduleSlot(slot);
      if (!saved) throw new Error();
      await hydrateScheduleFromApi();
      setSlots(readScheduleFromStorage().slots);
      setDraftId("");
    } catch {
      setError("Не удалось сохранить слот. Проверь подключение и повтори действие.");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const modules = new Map(catalog.map(module => [module.id, module]));
  const cardById = new Map(releases.map(row => [row.id, row]));
  const calendarSlots = slots.filter(slot => {
    const row = cardById.get(slot.postId);
    if (row) return !row.manualDate;
    if (renderBoard) return false; // The board is authoritative for membership.
    return !listReadyPostsForModule(slot.moduleId).some(fixture => fixture.id === slot.postId);
  });
  const titles = Object.fromEntries(calendarSlots.map(slot => {
    return [slot.postId, cardById.get(slot.postId)?.title ?? slot.postId];
  }));
  const rows = new Map(cardById);
  for (const slot of calendarSlots) {
    const card = rows.get(slot.postId);
    const moduleId = card?.moduleId ?? releaseModuleId({format:slot.moduleId});
    rows.set(slot.postId, {
      id: slot.postId, title: titles[slot.postId], startsAt: slot.startsAt, date: toDayKey(moscowCalendarDate(slot.startsAt)), time: timeFromIso(slot.startsAt),
      moduleId,
      format: card?.format ?? modules.get(moduleId)?.label ?? slot.moduleId,
      status: card?.status ?? "В расписании", tags: Array.from(new Set([...(card?.tags ?? []),
        ...platforms.filter(platform => platform.id === slot.platformId).map(platform => platform.label)])),
      open: card?.open ?? (() => setEditRequest({ ...slot })),
    });
  }
  const slotsByPost = new Map(calendarSlots.map(slot => [slot.postId, slot]));
  const releasesByDay = new Map<string, CalendarRelease[]>();
  for (const row of rows.values()) {
    if (!row.date) continue;
    const day = releasesByDay.get(row.date) ?? [];
    const mod = modules.get(row.moduleId);
    day.push({id:row.id, title:row.title, moduleId:row.moduleId, label:mod?.label ?? row.format,
      icon:mod?.icon, slot:slotsByPost.get(row.id)});
    releasesByDay.set(row.date, day);
  }
  const undated = [...rows.values()].filter(row => row.editable && !row.date);
  const monthKey = toDayKey(month).slice(0, 7);
  const weekStart = moscowWeekKey(new Date());
  const weekEnd = nextWeekKey(weekStart);
  const visible = [...rows.values()].filter(row => {
    if (range === "all") return true;
    if (!row.date) return false;
    if (range === "day" && day) return row.date === toDayKey(day);
    if (range === "week") return row.date >= weekStart && row.date < weekEnd;
    if (range === "upcoming") return row.date >= weekStart;
    return row.date.startsWith(monthKey);
  })
    .sort((a, b) => (a.date ?? "9999").localeCompare(b.date ?? "9999") ||
      (a.time ?? "24:00").localeCompare(b.time ?? "24:00") || a.title.localeCompare(b.title, "ru"));

  // Sleep until a displayed card changes state. Updating the full calendar once per second is unnecessary.
  const nextDeadline = visible.reduce((next, row) => {
    const deadline = rowDeadline(row);
    return !Object.hasOwn(completions, row.id) && deadline !== null && deadline >= (now ?? Infinity) ? Math.min(next, deadline) : next;
  }, Infinity);
  useEffect(() => {
    let timer: number | undefined;
    function updateClock() {
      window.clearTimeout(timer);
      const current = Date.now();
      setNow(current);
      if (Number.isFinite(nextDeadline) && current <= nextDeadline) {
        timer = window.setTimeout(updateClock, Math.min(nextDeadline - current + 1, 2_147_000_000));
      }
    }
    updateClock();
    window.addEventListener("focus", updateClock);
    return () => { window.clearTimeout(timer); window.removeEventListener("focus", updateClock); };
  }, [nextDeadline]);

  function changeDay(next: Date, dropped?: {postId: string; moduleId: string}) {
    setDay(next);
    setRange("day");
    if (toDayKey(next).slice(0, 7) !== monthKey) setMonth(next);
    if (!dropped && pickingDraft && draftId && canWrite && onAssign && !inFlight.current) {
      inFlight.current = true;
      void onAssign(draftId, toDayKey(next)).then(saved => {
        if (saved) closeDraftPicker();
      }).finally(() => { inFlight.current = false; });
    }
    const moved = dropped && slots.find(slot => slot.postId === dropped.postId);
    if (moved) void saveSlot({ ...moved, startsAt: slotTime(next, timeFromIso(moved.startsAt)) });
  }

  function slotTime(date: Date, clock: string) {
    return new Date(toDayKey(date) + "T" + clock + ":00+03:00").toISOString();
  }

  return <><section className={styles.planner} aria-label="Календарь выпусков" data-testid="growth-publication-calendar">
    <div className={styles.layout} data-testid="plan-release-layout">
      <div ref={calendarArea} className={styles.calendar}>
        <ScheduleCalendar month={month} onMonthChange={value => { setMonth(value); setDay(null); setRange("month"); }}
          selectedDay={range === "day" ? day : null} onSelectDay={changeDay} releasesByDay={releasesByDay}
          postTitles={titles}
          platforms={platforms} editRequest={editRequest}
          onSlotSave={(slot, date, time, platformId) => { void saveSlot({...slot, startsAt: slotTime(date, time), platformId}); }}
          onSlotRemove={id => { const slot = slots.find(item => item.postId === id); if (slot) void saveSlot(slot, true); }} />
        {error && <p role="alert">{error}</p>}
      </div>
      <section ref={agenda} className={styles.agenda} data-testid="release-list" aria-label="План выпуска">
        <header><h2>План выпуска</h2><div className={styles.planActions}>
          <button type="button" className={styles.addRelease} ref={addButton} data-testid="plan-add-release" aria-label="Добавить выпуск" aria-expanded={pickingDraft} onClick={() => { if (pickingDraft) closeDraftPicker(); else setPickingDraft(true); }} disabled={!canWrite || busy}><Plus size={18} /></button>
          <select aria-label="Период плана выпусков" value={range} onChange={event => setRange(event.target.value as typeof range)}>
          <option value="month">За месяц</option><option value="week">Текущая неделя</option>
          <option value="upcoming">С этой недели</option><option value="all">Весь план</option>
          {day && <option value="day">{prettyDate.format(day)}</option>}
        </select></div></header>
        {pickingDraft && <div ref={picker} className={styles.picker} onKeyDown={event => { if (event.key === "Escape") closeDraftPicker(); }}>
          <button type="button" className={styles.closePicker} aria-label="Закрыть выбор черновика и показать весь план" onClick={closeDraftPicker}><X size={20}/></button>
          {undated.length ? <label>Черновик без даты<select data-testid="plan-unscheduled-draft" value={draftId} onChange={event => {
            setDraftId(event.target.value);
            if (event.target.value && window.matchMedia("(max-width:850px)").matches) {
              calendarArea.current?.scrollIntoView({block:"start"});
            }
          }}>
            <option value="">Выберите черновик</option>
            {undated.map(row => <option key={row.id} value={row.id}>{row.title} · {modules.get(row.moduleId)?.label ?? row.format}</option>)}
          </select></label> : <p>Все черновики уже с датой выпуска.</p>}
          {draftId && <p role="status">Выберите день выпуска в календаре.</p>}
        </div>}
        <div className={styles.list}>
          {visible.length === 0 && <p className={styles.empty}>На этот период выпусков пока нет.</p>}
          {visible.map(row => {
            const mod = modules.get(row.moduleId);
            const completedAt = Object.hasOwn(completions, row.id) ? completions[row.id] : undefined;
            const deadline = rowDeadline(row);
            const timing = releaseTiming(deadline, completedAt, now);
            const label = row.confirmed ? "" : {pending:"", overdue:"Просрочено", late:"Выполнено с опозданием", "on-time":"Выполнено в срок", "done-undated":"Выполнено · без срока"}[timing];
            const body = <>
              <span className={styles.releaseMeta}><span className={styles.date}><CalendarDays size={14} aria-hidden />{row.date ? prettyDate.format(new Date(row.date + "T12:00:00")) : "Без даты"}{row.time ? " · " + row.time + " МСК" : ""}</span>
              {label && <span className={styles.timing} title={label}>{label}</span>}</span>
              <strong>{row.title}</strong><span className={styles.tags}>
                <span className={styles.format}><StudioModuleIcon moduleId={row.moduleId} icon={mod?.icon} size={14}/>{mod?.label ?? row.format}</span><span className={styles.status}>{row.status}</span>
                {row.tags.map(tag => <span key={tag}>{tag}</span>)}
              </span>
              <ChevronRight className={styles.arrow} size={16} aria-hidden />
            </>;
            return <div key={row.id} className={styles.entry} data-release-id={row.id} data-release-timing={row.confirmed ? undefined : timing}>
              {row.open ? <button type="button" className={styles.row} onClick={row.open} data-testid={`release-card-${row.id}`}>{body}</button>
              : <details className={styles.annotation}><summary className={styles.row}>{body}</summary>
                {row.details?.map((text, i) => <p key={i}>{text}</p>)}</details>}
              {onComplete && !row.confirmed && <label className={styles.check}>
                <input type="checkbox" aria-label={`Выполнение: ${row.title}`}
                  checked={Boolean(completedAt)} disabled={!canComplete || busy}
                  onChange={event => { void onComplete(row.id, event.currentTarget.checked); }} />
              </label>}
            </div>;
          })}
        </div>
      </section>
    </div>
  </section>
  {renderBoard?.(visible)}</>;
}
