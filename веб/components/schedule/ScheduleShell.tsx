"use client";

import { useEffect, useRef, useState } from "react";
import { nextWeekKey, moscowWeekKey } from "@/lib/growth-center/workspace-model";
import { CalendarDays, ChevronRight } from "lucide-react";
import { ScheduleCalendar, moscowCalendarDate, timeFromIso, toDayKey } from "./ScheduleCalendar";
import { apiDeleteScheduleSlotByPostId, apiUpsertScheduleSlot } from "@/lib/studio/sprint8-client";
import { useCarouselDraftsStore } from "@/lib/studio/carousel-drafts-store";
import { hydrateScheduleFromApi, readScheduleFromStorage, type ScheduleSlotV1 } from "@/lib/schedule/storage";
import { readPlatformsFromStorage, type PublishPlatform } from "@/lib/settings/platforms";
import { useStudioStore } from "@/lib/studio-store";
import { mergeStudioModules } from "@/components/studio/modules";
import { listReadyPostsForModule } from "@/lib/schedule/ready-posts";
import styles from "./release-plan.module.css";

export type PlanRelease = {
  id: string;
  title: string;
  date: string | null;
  time?: string;
  format: string;
  status: string;
  tags: string[];
  open?: () => void;
  details?: string[];
};

const prettyDate = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "short" });

export function ScheduleShell({ releases = [] }: { releases?: PlanRelease[] }) {
  const [month, setMonth] = useState(() => moscowCalendarDate(new Date()));
  const [day, setDay] = useState<Date | null>(null);
  const [range, setRange] = useState<"month" | "all" | "day" | "week" | "upcoming">("month");
  const [slots, setSlots] = useState<ScheduleSlotV1[]>([]);
  const [platforms, setPlatforms] = useState<PublishPlatform[]>([]);
  const [editRequest, setEditRequest] = useState<ScheduleSlotV1 | null>(null);
  const [draftId, setDraftId] = useState("");
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [error, setError] = useState("");
  const drafts = useCarouselDraftsStore(state => state.drafts);
  const customModules = useStudioStore(state => state.customModules);
  const hydrateModules = useStudioStore(state => state.hydrateCustomModules);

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
    void hydrateModules();
    return () => { alive = false; window.removeEventListener("cf-sprint8-hydrated", onHydrate); };
  }, [hydrateModules]);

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

  const modules = mergeStudioModules(customModules);
  const cardById = new Map(releases.map(row => [row.id, row]));
  const titles = Object.fromEntries(slots.map(slot => {
    const existing = cardById.get(slot.postId)?.title ?? drafts.find(d => d.id === slot.postId)?.title;
    // Resolve labels of slots saved by the previous calendar without importing its demo queue.
    const oldTitle = existing ?? listReadyPostsForModule(slot.moduleId).find(post => post.id === slot.postId)?.title;
    return [slot.postId, oldTitle ?? slot.postId];
  }));
  const rows = new Map(cardById);
  for (const slot of slots) {
    const card = rows.get(slot.postId);
    rows.set(slot.postId, {
      id: slot.postId, title: titles[slot.postId], date: toDayKey(moscowCalendarDate(slot.startsAt)), time: timeFromIso(slot.startsAt),
      format: card?.format ?? modules.find(mod => mod.id === slot.moduleId)?.label ?? slot.moduleId,
      status: card?.status ?? "В расписании", tags: Array.from(new Set([...(card?.tags ?? []),
        ...platforms.filter(platform => platform.id === slot.platformId).map(platform => platform.label)])),
      open: card?.open ?? (() => setEditRequest({ ...slot })),
    });
  }
  const counts = new Map<string, number>();
  const scheduled = new Set(slots.map(slot => slot.postId));
  for (const row of releases) {
    if (row.date && !scheduled.has(row.id)) counts.set(row.date, (counts.get(row.date) ?? 0) + 1);
  }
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

  function changeDay(next: Date, dropped?: {postId: string; moduleId: string}) {
    setDay(next);
    setRange("day");
    if (toDayKey(next).slice(0, 7) !== monthKey) setMonth(next);
    const moved = dropped && slots.find(slot => slot.postId === dropped.postId);
    if (moved) void saveSlot({ ...moved, startsAt: slotTime(next, timeFromIso(moved.startsAt)) });
  }

  function slotTime(date: Date, clock: string) {
    return new Date(toDayKey(date) + "T" + clock + ":00+03:00").toISOString();
  }

  return <section className={styles.planner} aria-label="Календарь выпусков" data-testid="growth-publication-calendar">
    <div className={styles.layout} data-testid="plan-release-layout">
      <div className={styles.calendar}>
        <ScheduleCalendar month={month} onMonthChange={value => { setMonth(value); setDay(null); setRange("month"); }}
          selectedDay={range === "day" ? day : null} onSelectDay={changeDay} releaseCounts={counts}
          slots={slots} postTitles={titles}
          platforms={platforms} editRequest={editRequest}
          onSlotSave={(slot, date, time, platformId) => { void saveSlot({...slot, startsAt: slotTime(date, time), platformId}); }}
          onSlotRemove={id => { const slot = slots.find(item => item.postId === id); if (slot) void saveSlot(slot, true); }} />
        {drafts.length > 0 && <details className={styles.drafts}>
          <summary>Назначить слот черновику</summary>
          <label>Черновик<select value={draftId} onChange={event => setDraftId(event.target.value)}>
            <option value="">Выбрать черновик</option>{drafts.map(draft => <option key={draft.id} value={draft.id}>{draft.title}</option>)}
          </select></label>
          <button type="button" disabled={busy || !draftId || !day} onClick={() => day && void saveSlot({
            postId: draftId, moduleId: "carousel-engine", startsAt: slotTime(day, "12:00"),
          })}>{day ? "Назначить на " + prettyDate.format(day) : "Выбери день в календаре"}</button>
        </details>}
        {error && <p role="alert">{error}</p>}
      </div>
      <section className={styles.agenda} data-testid="release-list" aria-label="План выпусков">
        <header><h2>План выпусков</h2><select aria-label="Период плана выпусков" value={range} onChange={event => setRange(event.target.value as typeof range)}>
          <option value="month">За месяц</option><option value="week">Текущая неделя</option>
          <option value="upcoming">С этой недели</option><option value="all">Весь план</option>
          {day && <option value="day">{prettyDate.format(day)}</option>}
        </select></header>
        <div className={styles.list}>
          {visible.length === 0 && <p className={styles.empty}>На этот период выпусков пока нет.</p>}
          {visible.map(row => {
            const body = <>
              <span className={styles.date}><CalendarDays size={14} aria-hidden />{row.date ? prettyDate.format(new Date(row.date + "T12:00:00")) : "Без даты"}{row.time ? " · " + row.time + " МСК" : ""}</span>
              <strong>{row.title}</strong><span className={styles.tags}>
                <span className={styles.format}>{row.format}</span><span className={styles.status}>{row.status}</span>
                {row.tags.map(tag => <span key={tag}>{tag}</span>)}
              </span>
              <ChevronRight className={styles.arrow} size={16} aria-hidden />
            </>;
            return row.open ? <button key={row.id} type="button" className={styles.row} onClick={row.open} data-testid={`release-card-${row.id}`}>{body}</button>
              : <details key={row.id} className={styles.annotation}><summary className={styles.row}>{body}</summary>
                {row.details?.map((text, i) => <p key={i}>{text}</p>)}</details>;
          })}
        </div>
      </section>
    </div>
  </section>;
}
