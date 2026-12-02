"use client";

import { useMemo, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { GrowthAnalytics } from "@/lib/growth-center/analytics-model";
import { type WorkspaceStageId, type WorkspaceView } from "@/lib/growth-center/workspace-model";
import { displayMonth, displayValue, metricValue, moveMonth, shortDate, type FunnelMetricId, type FunnelStage } from "./funnel-display";
import shared from "./workspace.module.css";
import styles from "./dynamics.module.css";

type Props = {
  data: GrowthAnalytics | null; stages: FunnelStage[]; month: string; stage: WorkspaceStageId;
  onStage: (stage: WorkspaceStageId) => void; archiveLabels: Record<WorkspaceStageId, string>;
  view: WorkspaceView | null; allowArchive: boolean; error: boolean; retry: () => void;
};

type PlotRow = Partial<Record<FunnelMetricId, number | null>> & { key: string; source?: string; version?: number; corrected?: boolean };
const number = new Intl.NumberFormat("ru-RU");
const show = (value: number | null) => value === null ? "—" : number.format(value);

function archiveRows(view: WorkspaceView | null, month: string): PlotRow[] {
  const end = moveMonth(month, 1) + "-01";
  const latest = new Map<string, NonNullable<Props["view"]>["snapshots"][number]>();
  for (const entry of view?.snapshots ?? []) {
    const sunday = new Date(Date.parse(entry.weekKey + "T12:00:00Z") + 6 * 86400_000).toISOString().slice(0, 10);
    if (sunday < month + "-01" || entry.weekKey >= end) continue;
    if ((latest.get(entry.weekKey)?.version ?? 0) < entry.version) latest.set(entry.weekKey, entry);
  }
  return Array.from(latest.values()).sort((a, b) => a.weekKey.localeCompare(b.weekKey))
    .map(s => ({ key: s.weekKey, ...s.counts, source: s.source, version: s.version, corrected: s.kind === "correction" }));
}

const humanTime = (at: string) => new Date(at).toLocaleString("ru-RU", {
  day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Moscow",
});

export function GrowthDynamics({ data, month, stage, stages, onStage, archiveLabels, view, allowArchive, error, retry }: Props) {
  const [unit, setUnit] = useState<"month" | "week">("month");
  const [highlight, setHighlight] = useState<FunnelMetricId | null>(null);
  const [archive, setArchive] = useState(false);
  const archived = allowArchive && unit === "week" && archive;
  const reduce = useReducedMotion();
  const series = useMemo(() => stages.flatMap(group => group.series.map(item =>
    archived ? {...item, label: archiveLabels[group.id]} : item)), [stages, archived, archiveLabels]);
  const rows = useMemo<PlotRow[]>(() => archived ? archiveRows(view, month) :
    (unit === "month" ? data?.months : data?.weeks)?.map(row => ({
      key: row.key, ...Object.fromEntries(series.map(item => [item.id, metricValue(row, item.id)])),
    })) ?? [], [archived, view, month, unit, data, series]);
  const activeMetric = series.find(item => item.slot === stage && item.id === highlight)?.id ?? series.find(item => item.slot === stage)?.id;
  const hasNumbers = rows.some(row => series.some(item => row[item.id] != null));
  const hasDuration = rows.some(row => row.averageWatchSeconds != null);
  const periodLabel = (key: string) => unit === "month" ? displayMonth(key) : "Неделя с " + shortDate(key);
  const axisLabel = (key: string) => unit === "month" ? new Intl.DateTimeFormat("ru-RU", { month: "short", timeZone: "UTC" }).format(new Date(key + "-01T12:00:00Z")) : shortDate(key);

  return <section className={styles.panel} data-testid="growth-dynamics" data-stage-id={stage} data-period={unit} aria-labelledby="growth-dynamics-heading">
    <div className={styles.panelHeading}>
      <div><h2 id="growth-dynamics-heading">Динамика воронки</h2>
        <p>{archived ? "Прежние этапы воронки · " + displayMonth(month) : unit === "month" ? "12 месяцев по " + displayMonth(month) : "Недели, попавшие в " + displayMonth(month)}</p></div>
      <div className={shared.mode} role="group" aria-label="Интервал графика">{(["month", "week"] as const).map(key =>
        <button key={key} type="button" data-testid={key === "month" ? "growth-period-months" : "growth-period-weeks"}
          aria-pressed={unit === key} onClick={() => setUnit(key)}>{key === "month" ? "Месяцы" : "Недели"}</button>)}</div>
    </div>
    {allowArchive && unit === "week" && <div className={styles.archiveControls}>
      <button type="button" data-testid="growth-archive" aria-pressed={archived} onClick={() => setArchive(!archive)}>
        {archived ? "Вернуться к событиям" : "Архив недельных замеров"}
      </button></div>}
    {error && !archived && <p className={shared.error} role="status">{data ? "Показаны последние загруженные данные." : "Не удалось загрузить аналитику."} <button type="button" onClick={retry} className={shared.textButton}>Повторить</button></p>}

    <div className={styles.legend} aria-label="Выделить линию этапа">
      {series.map(item => <button type="button" key={item.id} aria-pressed={activeMetric === item.id} onClick={() => { setHighlight(item.id); onStage(item.slot); }}>
        <i style={{ backgroundColor: item.color }} aria-hidden />{item.label}{item.id === "averageWatchSeconds" ? " · с" : ""}</button>)}
    </div>
    <motion.div key={unit + String(archived)} className={styles.plot}
      initial={reduce ? false : { opacity: 0.75, y: 3 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.16 }}>
      {hasNumbers ? <ResponsiveContainer width="100%" height="100%"><LineChart data={rows} margin={{ top: 16, left: 0, right: 14, bottom: 4 }}>
        <CartesianGrid vertical={false} stroke="var(--border-glass)" />
        <XAxis dataKey="key" tickFormatter={axisLabel} minTickGap={22} tickLine={false} axisLine={false} tick={{ fill: "var(--text-muted)", fontSize: 11 }} />
        <YAxis yAxisId="count" allowDecimals={false} width={44} axisLine={false} tickLine={false} tick={{ fill: "var(--text-muted)", fontSize: 11 }} />
        {hasDuration && <YAxis yAxisId="duration" orientation="right" width={42} unit=" с" axisLine={false}
          tickLine={false} tick={{ fill: "var(--text-muted)", fontSize: 11 }} />}
        <Tooltip content={({ active, payload }) => {
          if (!active || !payload?.length) return null;
          const row = payload[0].payload as PlotRow;
          return <div className={shared.chartTooltip}><strong>{periodLabel(row.key)}</strong>
            {series.map(item => <span key={item.id}>{item.label} · {displayValue(item.id, row[item.id])}</span>)}
            {archived && <><span>{row.source}</span><span>{row.corrected ? "Исправленный снимок · версия " + row.version : "Недельный снимок"}</span></>}
          </div>;
        }} />
        {series.filter(item => item.id !== "averageWatchSeconds" || hasDuration).map(item => <Line key={item.id} yAxisId={item.id === "averageWatchSeconds" ? "duration" : "count"} type="linear" dataKey={item.id} name={item.label} stroke={item.color}
          strokeWidth={item.id === activeMetric ? 3 : 1.8} strokeOpacity={item.id === activeMetric ? 1 : 0.72} dot={{ r: item.id === activeMetric ? 3 : 2 }}
          connectNulls={false} isAnimationActive={false} />)}
      </LineChart></ResponsiveContainer> : <p className={styles.empty}>{!data && !error && !archived ? "Загрузка показателей…" : archived ? "За этот месяц недельных замеров нет." : "За этот период ещё нет измерений."}</p>}
    </motion.div>
    {hasNumbers && <details className={styles.details}><summary>Таблица значений</summary><div className={styles.scroll}>
      <table><caption>{archived ? "Архив недельных замеров" : "Показатели по этапам"}</caption><thead><tr><th scope="col">Период</th>{series.map(item => <th key={item.id} scope="col">{item.label}</th>)}</tr></thead>
        <tbody>{rows.map(row => <tr key={row.key}><th scope="row">{periodLabel(row.key)}</th>{series.map(item => <td key={item.id}>{displayValue(item.id,row[item.id])}</td>)}</tr>)}</tbody></table>
    </div></details>}
    {data && !archived && <details className={styles.details}><summary>Источники данных</summary>
      {allowArchive ? <p>Узнали о клубе за месяц · Instagram {show(data.reach.instagram)} · сайт {show(data.reach.site)}. Аудитории могут пересекаться.</p> :
        <p>Для записей и визитов учитываем материал в событии или последнюю отметку материала у участника за предыдущие 7 дней.</p>}
      <p>Последнее поступление по московскому времени</p>
      <dl className={styles.sources}>{(["instagram", "site", "bot", "telegram", "youtube"] as const).map(key => {
        const stamp = data.sources[key];
        return <div key={key}><dt>{{ instagram: "Instagram", site: "Сайт", bot: "Бот", telegram: "Telegram", youtube: "YouTube" }[key]}</dt><dd>{stamp ? humanTime(stamp) : "Данные ещё не поступали"}</dd></div>;
      })}</dl>
    </details>}
  </section>;
}

export function ContentImpact({ data, stage, view }: Pick<Props, "data" | "view"> & { stage: FunnelStage }) {
  if (!data) return null;
  const titles = new Map(view?.cards.map(card => [card.id, card.title]));
  const ids = new Set([...Object.keys(data.impact), ...Object.keys(data.impactMetrics ?? {})]);
  const rows = Array.from(ids, contentId => ({
    contentId,
    values: stage.series.map(metric => metricValue({
      counts: data.impact[contentId], metrics: data.impactMetrics?.[contentId],
    }, metric.id)),
  })).filter(row => row.values.some(value => value !== null)).sort((a,b) => {
    for (let i = 0; i < stage.series.length; i++) {
      const diff = (b.values[i] ?? -1) - (a.values[i] ?? -1);
      if (diff) return diff;
    }
    return a.contentId.localeCompare(b.contentId);
  });
  return <section className={styles.impact} aria-labelledby="growth-impact-heading">
    <h3 id="growth-impact-heading">Вклад контента</h3>
    <p>{stage.title} · {displayMonth(data.month)}</p>
    {rows.length === 0 ? <p>Пока нет измерений с привязкой к материалу на этом этапе.</p> :
      <ol>{rows.map(row => <li key={row.contentId}><span>{titles.get(row.contentId) ?? row.contentId}</span><strong>
        {stage.series.map((metric, index) => displayValue(metric.id, row.values[index])).join(" / ")}
      </strong></li>)}</ol>}
  </section>;
}
