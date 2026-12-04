"use client";

import { useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { GrowthAnalytics } from "@/lib/growth-center/analytics-model";
import { displayMonth, displayValue, metricValue, moveMonth, shortDate, type FunnelStage } from "./funnel-display";
import shared from "./workspace.module.css";
import styles from "./dynamics.module.css";

const ranges = [
  { months: 1, label: "Месяц" }, { months: 3, label: "3 месяца" },
  { months: 6, label: "Полгода" }, { months: 12, label: "Год" },
] as const;
const shortMonth = new Intl.DateTimeFormat("ru-RU", { month: "short", timeZone: "UTC" });
const fullDay = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
type Props = { data: GrowthAnalytics | null; month: string; stage: FunnelStage; error: boolean; retry: () => void };

export function GrowthDynamics({ data, month, stage, error, retry }: Props) {
  const [months, setMonths] = useState<(typeof ranges)[number]["months"]>(1);
  const reduce = useReducedMotion();
  const daily = months === 1;
  const periods = daily ? data?.days : data?.months.slice(-months);
  const rows = (periods ?? []).map(period => ({
    key: period.key, values: Object.fromEntries(stage.series.map(item => [item.id, metricValue(period, item.id)])),
  }));
  const hasNumbers = rows.some(row => stage.series.some(item => row.values[item.id] != null));
  const monthlyOnly = daily && !hasNumbers && data && stage.series.some(item => metricValue(data, item.id) != null);
  const hasDuration = stage.series.some(item => item.id === "averageWatchSeconds");
  const caption = daily ? displayMonth(month) : displayMonth(moveMonth(month, 1 - months)) + " — " + displayMonth(month);
  const periodLabel = (key: string) => daily ? fullDay.format(new Date(key + "T12:00:00Z")) : displayMonth(key);
  const axisLabel = (key: string) => daily ? shortDate(key) : shortMonth.format(new Date(key + "-01T12:00:00Z"));

  return <section className={styles.panel} data-testid="growth-dynamics" data-stage-id={stage.id} data-range={months}
    aria-labelledby="growth-dynamics-heading">
    <div className={styles.panelHeading}>
      <div><h2 id="growth-dynamics-heading">Динамика воронки</h2>
        <p data-testid="growth-stage-detail" data-stage-id={stage.id}>{stage.title} · {caption}</p>
      </div>
      <div className={shared.mode + " " + styles.ranges} role="group" aria-label="Период графика">
        {ranges.map(range => <button key={range.months} type="button" data-testid={`growth-range-${range.months}`}
          aria-pressed={months === range.months} onClick={() => setMonths(range.months)}>{range.label}</button>)}
      </div>
    </div>
    {error && <p className={shared.error} role="status">{data ? "Показаны последние загруженные данные." : "Не удалось загрузить аналитику."} <button type="button" onClick={retry} className={shared.textButton}>Повторить</button></p>}
    {hasNumbers && stage.series.length > 1 && <div className={styles.legend}>{stage.series.map(item =>
      <span key={item.id}><i style={{background: item.color}} aria-hidden />{item.label}{item.id === "averageWatchSeconds" && " · с"}</span>)}</div>}
    <motion.div key={stage.id + months + month} className={styles.plot}
      initial={reduce ? false : { opacity: 0.75, y: 3 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.16 }}>
      {hasNumbers ? <ResponsiveContainer width="100%" height="100%"><LineChart data={rows} margin={{ top: 16, left: 0, right: 14, bottom: 4 }}>
        <CartesianGrid vertical={false} stroke="var(--border-glass)" />
        <XAxis dataKey="key" tickFormatter={axisLabel} minTickGap={22} tickLine={false} axisLine={false} tick={{ fill: "var(--text-muted)", fontSize: 11 }} />
        <YAxis yAxisId="count" allowDecimals={false} width={46} axisLine={false} tickLine={false} tick={{ fill: "var(--text-muted)", fontSize: 11 }} />
        {hasDuration && <YAxis yAxisId="duration" orientation="right" width={46} unit=" с" axisLine={false}
          tickLine={false} tick={{ fill: "var(--text-muted)", fontSize: 11 }} />}
        <Tooltip content={({ active, payload }) => {
          if (!active || !payload?.length) return null;
          const row = payload[0].payload as (typeof rows)[number];
          return <div className={shared.chartTooltip}><strong>{periodLabel(row.key)}</strong>
            {stage.series.map(item => <span key={item.id}>{item.label} · {displayValue(item.id, row.values[item.id])}</span>)}
          </div>;
        }} />
        {stage.series.map(item => <Line key={item.id} yAxisId={item.id === "averageWatchSeconds" ? "duration" : "count"} type="linear"
          dataKey={`values.${item.id}`} name={item.label} stroke={item.color} strokeWidth={2.5} dot={{ r: 3 }}
          connectNulls={false} isAnimationActive={false} />)}
      </LineChart></ResponsiveContainer> : monthlyOnly ? <div className={styles.monthSummary} data-testid="growth-month-total">
        <span>Итог за {displayMonth(month)}</span>
        {stage.series.map(item => <strong key={item.id}>{stage.series.length > 1 && item.label + " · "}{displayValue(item.id, metricValue(data, item.id))}</strong>)}
        <small>Разбивка по дням отсутствует</small>
      </div> : <p className={styles.empty}>{!data ? (error ? "График недоступен." : "Загрузка показателей…") : "За этот период ещё нет измерений."}</p>}
    </motion.div>
    {hasNumbers && <details className={styles.details}><summary>Таблица значений</summary><div className={styles.scroll}>
      <table><caption>{stage.title} · {caption}</caption><thead><tr><th scope="col">{daily ? "Дата" : "Месяц"}</th>{stage.series.map(item => <th key={item.id} scope="col">{item.label}</th>)}</tr></thead>
        <tbody>{rows.map(row => <tr key={row.key}><th scope="row">{periodLabel(row.key)}</th>{stage.series.map(item => <td key={item.id}>{displayValue(item.id, row.values[item.id])}</td>)}</tr>)}</tbody></table>
    </div></details>}
  </section>;
}
