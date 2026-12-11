"use client";
import { usePublishedReels, ReelReceipt, reportHref } from "@/components/growth-center/PublishedReels";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { StudioModuleIcon } from "../studio/StudioModuleIcon";
import { noProductionModules, useStudioCatalog } from "../studio/useStudioCatalog";
import type { StudioModule } from "../studio/modules";
import { useEffect, useMemo, useState } from "react";
import { ClubReviews } from "./ClubReviews";
import { isAnalyticsMonth, type GrowthAnalytics } from "@/lib/growth-center/analytics-model";
import type { WorkspaceStageId } from "@/lib/growth-center/workspace-model";
import { useGrowthWorkspace } from "./useGrowthWorkspace";
import { motion, useReducedMotion } from "framer-motion";
import { MonthSelector } from "./MonthSelector";
import { MeetingRegistrations } from "./MeetingRegistrations";
import { GrowthDynamics } from "./GrowthDynamics";
import { useGrowthAnalytics } from "./useGrowthAnalytics";
import { analyticsModuleId, currentMonth, displayMonth, displayValue, funnelStages, metricValue, stageColors } from "./funnel-display";
import analyticsStyles from "./dynamics.module.css";
import styles from "./workspace.module.css";

type Props = {productionModules?:(StudioModule & {moduleIds?: string[]})[]; initialModule?:string; initialMonth?:string; initialReport?:GrowthAnalytics | null};

export function GrowthCenter({productionModules=noProductionModules, initialModule="all", initialMonth, initialReport=null}:Props) {
  const catalog = useStudioCatalog(productionModules);
  const formats = useMemo(() => {
    const measurable = new Set(productionModules.map(format => format.id));
    return catalog.filter(module => measurable.has(module.id) && analyticsModuleId(module.id) === module.id);
  }, [catalog, productionModules]);
  const workspace = useGrowthWorkspace();
  const { view, error } = workspace;
  const [activeStage, setSelectedStage] = useState<WorkspaceStageId>("awareness");
  const searchParams = useSearchParams();
  // Browser history can move between the HTML response and hydration.
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  const params = hydrated ? searchParams : null;
  const rawModule = params?.get("module") ?? "";
  const formatId = productionModules.find(format => format.moduleIds?.includes(rawModule))?.id ?? rawModule;
  const selectedFormat = formats.find(format => format.id === analyticsModuleId(params ? formatId : initialModule));
  const moduleId = selectedFormat?.id ?? "all";
  const rawMonth = params ? params.get("month") : initialMonth;
  const requestedMonth = rawMonth && isAnalyticsMonth(rawMonth) && rawMonth <= currentMonth() ? rawMonth : undefined;
  const stages = useMemo(() => funnelStages(moduleId), [moduleId]);
  const selected = stages.find(s => s.id === activeStage) ?? stages[0];
  const selectedStage = selected.id;
  const matchingReport = initialReport && (initialReport.module ?? "all") === moduleId && (!requestedMonth || initialReport.month === requestedMonth) ? initialReport : null;
  const analytics = useGrowthAnalytics(requestedMonth, moduleId, matchingReport);
  const month = requestedMonth || analytics.data?.month || currentMonth();
  function choose(id:string, period:string) {
    const url = new URL(window.location.href);
    if (id === "all") url.searchParams.delete("module"); else url.searchParams.set("module",id);
    url.searchParams.set("month",period);
    if (url.href !== window.location.href) window.history.pushState(null,"",url);
  }
  const publications = usePublishedReels(moduleId==="custom-reels");
  const latest = publications.slice().sort((a,b)=>b.date.localeCompare(a.date))[0];
  const priorMonth = analytics.data?.previousAvailableMonth;
  const monthIsEmpty = analytics.data && Object.values(analytics.data.counts).every(value => value == null);
  const reduce = useReducedMotion();
  return <div className={styles.workspace} data-testid="growth-center">
    <header className={analyticsStyles.growthHeading}>
      <h1>Ситуационный центр</h1>
      <div className={analyticsStyles.filters}>
        <label className={analyticsStyles.moduleField}>
          <StudioModuleIcon className={analyticsStyles.moduleIcon} moduleId={moduleId} icon={selectedFormat?.icon} size={17} />
          <select aria-label="Модуль статистики" disabled={!hydrated} value={moduleId} onChange={event => choose(event.target.value, requestedMonth ?? currentMonth())}
            style={{paddingInlineStart: "var(--module-inset)"}}>
            <option value="all">Общие</option>
            {formats.map(format => <option key={format.id} value={format.id}>{format.label}</option>)}
          </select>
        </label>
        <MonthSelector disabled={!hydrated} month={month} onChange={period => choose(moduleId,period)} />
      </div>
    </header>
    {error && <div className={styles.error} role="alert">{error}{!view && <button type="button" className={styles.textButton} onClick={() => { void workspace.refresh().then(workspace.clearError).catch(() => {}); }}>Повторить загрузку</button>}</div>}

    <section className={`${styles.funnel} ${stages.length === 5 ? analyticsStyles.funnelFive : ""}`} aria-label="Этапы пути участника" data-testid="growth-center-funnel">
      {stages.map(({id, title, definition, series}) => (
        <motion.button type="button" key={id} className={styles.stage} data-testid={`growth-stage-${id}`}
          aria-pressed={selectedStage === id} title={analytics.data?.reportedFact ? "Месячный итог по учёту клуба" : definition}
          whileHover={reduce ? undefined : { y: -2 }} whileTap={reduce ? undefined : { scale: 0.98 }}
          transition={{ duration: 0.14 }} onClick={() => setSelectedStage(id)}>
          <span className={analyticsStyles.stageSwatch} style={{ background: stageColors[id] }} aria-hidden />
          <span className={styles.stageTitle}>{title}</span>
          {series.map(metric => {
            const value = metricValue(analytics.data, metric.id);
            return <span key={metric.id} className={series.length > 1 ? analyticsStyles.metricPair : analyticsStyles.singleMetric}>
              {series.length > 1 && <small>{metric.label}</small>}
              <strong data-metric={metric.id} className={value === null ? styles.unknownCount : styles.stageCount}>
                {displayValue(metric.id, value, analytics.data ? "Нет данных" : "—")}
              </strong>
            </span>;
          })}
          {series.length === 1 && <small>{analytics.data?.reportedFact ? "По учёту клуба" : id === "awareness" && moduleId === "all" ? "Суммарный охват" :
            moduleId !== "all" && (id === "desire" || id === "awareness") ? "За месяц" : "Человек за месяц"}</small>}
        </motion.button>
      ))}
    </section>
    {publications.filter(r=>r.date.startsWith(month)).map(r=><ReelReceipt key={r.analyticsId} reel={r} report/>)}
    {monthIsEmpty && latest && latest.date.slice(0,7)>month && <p><a href={reportHref(latest)}>Перейти к выпуску «{latest.title}» · {displayMonth(latest.date.slice(0,7))}</a></p>}
    {monthIsEmpty && priorMonth && <button type="button" className={styles.button}
      data-testid="growth-last-measured-month" onClick={() => choose(moduleId, priorMonth)}>
      Последние данные · {displayMonth(priorMonth)}
    </button>}
    <GrowthDynamics data={analytics.data} month={month} stage={selected} error={analytics.error} retry={analytics.retry} />
    {moduleId === "all" && <MeetingRegistrations />}
    <ClubReviews />
    <Link className={styles.button} href={`/plan?stage=${selectedStage}`}>Контент этого этапа в плане</Link>
    {selectedFormat && <Link className={styles.button} href={`/studio/${selectedFormat.id}`}>Открыть в Студии · {selectedFormat.label}</Link>}
  </div>;
}
