"use client";

import { useMemo, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { GrowthAnalytics } from "@/lib/growth-center/analytics-model";
import { WORKSPACE_STAGE_IDS, type Counts, type WorkspaceStageId, type WorkspaceView } from "@/lib/growth-center/workspace-model";
import { displayMonth, funnelLabels, moveMonth, shortDate, stageColors } from "./funnel-display";
import shared from "./workspace.module.css";
import styles from "./dynamics.module.css";

type Props = {
  data: GrowthAnalytics | null; month: string; stage: WorkspaceStageId;
  onStage: (stage: WorkspaceStageId) => void; archiveLabels: Record<WorkspaceStageId, string>;
  view: WorkspaceView | null; allowArchive: boolean; error: boolean; retry: () => void;
};

type PlotRow = Counts & { key: string; source?: string; version?: number; corrected?: boolean };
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

export function GrowthDynamics({ data, month, stage, onStage, archiveLabels, view, allowArchive, error, retry }: Props) {
  const [unit, setUnit] = useState<"month" | "week">("month");
  const [archive, setArchive] = useState(false);
  const archived = allowArchive && unit === "week" && archive;
  const reduce = useReducedMotion();
  const labels = archived ? archiveLabels : funnelLabels;
  const rows = useMemo<PlotRow[]>(() => archived ? archiveRows(view, month) :
    (unit === "month" ? data?.months : data?.weeks)?.map(row => ({ key: row.key, ...row.counts })) ?? [],
  [archived, view, month, unit, data]);
  const hasNumbers = rows.some(row => WORKSPACE_STAGE_IDS.some(id => row[id] !== null));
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
      {WORKSPACE_STAGE_IDS.map(id => <button type="button" key={id} aria-pressed={stage === id} onClick={() => onStage(id)}>
        <i style={{ backgroundColor: stageColors[id] }} aria-hidden />{labels[id]}</button>)}
    </div>
    <motion.div key={unit + String(archived)} className={styles.plot}
      initial={reduce ? false : { opacity: 0.75, y: 3 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.16 }}>
      {hasNumbers ? <ResponsiveContainer width="100%" height="100%"><LineChart data={rows} margin={{ top: 16, left: 0, right: 14, bottom: 4 }}>
        <CartesianGrid vertical={false} stroke="var(--border-glass)" />
        <XAxis dataKey="key" tickFormatter={axisLabel} minTickGap={22} tickLine={false} axisLine={false} tick={{ fill: "var(--text-muted)", fontSize: 11 }} />
        <YAxis allowDecimals={false} width={44} axisLine={false} tickLine={false} tick={{ fill: "var(--text-muted)", fontSize: 11 }} />
        <Tooltip content={({ active, payload }) => {
          if (!active || !payload?.length) return null;
          const row = payload[0].payload as PlotRow;
          return <div className={shared.chartTooltip}><strong>{periodLabel(row.key)}</strong>
            {WORKSPACE_STAGE_IDS.map(id => <span key={id}>{labels[id]} · {show(row[id])}</span>)}
            {archived && <><span>{row.source}</span><span>{row.corrected ? "Исправленный снимок · версия " + row.version : "Недельный снимок"}</span></>}
          </div>;
        }} />
        {WORKSPACE_STAGE_IDS.map(id => <Line key={id} type="linear" dataKey={id} name={labels[id]} stroke={stageColors[id]}
          strokeWidth={id === stage ? 3 : 1.8} strokeOpacity={id === stage ? 1 : 0.72} dot={{ r: id === stage ? 3 : 2 }}
          connectNulls={false} isAnimationActive={false} />)}
      </LineChart></ResponsiveContainer> : <p className={styles.empty}>{!data && !error && !archived ? "Загрузка показателей…" : archived ? "За этот месяц недельных замеров нет." : "За этот период ещё нет измерений."}</p>}
    </motion.div>
    {hasNumbers && <details className={styles.details}><summary>Таблица значений</summary><div className={styles.scroll}>
      <table><caption>{archived ? "Архив недельных замеров" : "Количество по этапам"}</caption><thead><tr><th scope="col">Период</th>{WORKSPACE_STAGE_IDS.map(id => <th key={id} scope="col">{labels[id]}</th>)}</tr></thead>
        <tbody>{rows.map(row => <tr key={row.key}><th scope="row">{periodLabel(row.key)}</th>{WORKSPACE_STAGE_IDS.map(id => <td key={id}>{show(row[id])}</td>)}</tr>)}</tbody></table>
    </div></details>}
    {data && !archived && <details className={styles.details}><summary>Источники данных</summary>
      {allowArchive ? <p>Узнали о клубе за месяц · Instagram {show(data.reach.instagram)} · сайт {show(data.reach.site)}. Аудитории могут пересекаться.</p> :
        <p>Сайт · {show(data.reach.site)}. Учитываем материал, указанный в событии, или последнюю отметку материала у этого участника за предыдущие 7 дней.</p>}
      <p>Последнее поступление по московскому времени</p>
      <dl className={styles.sources}>{(["instagram", "site", "bot"] as const).map(key => {
        const stamp = data.sources[key];
        return <div key={key}><dt>{{ instagram: "Instagram", site: "Сайт", bot: "Бот" }[key]}</dt><dd>{stamp ? humanTime(stamp) : "Данные ещё не поступали"}</dd></div>;
      })}</dl>
    </details>}
  </section>;
}

export function ContentImpact({ data, stage, view }: Pick<Props, "data" | "stage" | "view">) {
  if (!data) return null;
  const titles = new Map(view?.cards.map(card => [card.id, card.title]));
  const rows = Object.entries(data.impact)
    .flatMap(([contentId, counts]) => counts[stage] === null ? [] : [{ contentId, count: counts[stage] }])
    .sort((a, b) => b.count - a.count || a.contentId.localeCompare(b.contentId));
  return <section className={styles.impact} aria-labelledby="growth-impact-heading">
    <h3 id="growth-impact-heading">Вклад контента</h3>
    <p>{funnelLabels[stage]} · {displayMonth(data.month)}</p>
    {rows.length === 0 ? <p>Пока нет событий с привязкой к материалу на этом этапе.</p> :
      <ol>{rows.map(row => <li key={row.contentId}><span>{titles.get(row.contentId) ?? row.contentId}</span><strong>{number.format(row.count)}</strong></li>)}</ol>}
  </section>;
}
