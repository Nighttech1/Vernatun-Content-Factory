"use client";
import { usePublishedReels, reportHref } from "@/components/growth-center/PublishedReels";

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
import { TeamJournal } from "./TeamJournal";
import { PublishedTable } from "./PublishedTable";
import { InstagramTeam } from "./InstagramTeam";
import { GrowthDynamics } from "./GrowthDynamics";
import { useGrowthAnalytics } from "./useGrowthAnalytics";
import { averageMetric, analyticsModuleId, currentMonth, displayMonth, displayValue, funnelStages, metricValue, stageColors } from "./funnel-display";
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
  const matchingReport = initialReport && (initialReport.module ?? "all") === moduleId && (!requestedMonth || initialReport.month === requestedMonth) ? initialReport : null;
  const analytics = useGrowthAnalytics(requestedMonth, moduleId, matchingReport);
  const month = requestedMonth || analytics.data?.month || currentMonth();
  function choose(id:string, period:string) {
    const url = new URL(window.location.href);
    if (id === "all") url.searchParams.delete("module"); else url.searchParams.set("module",id);
    url.searchParams.set("month",period);
    if (url.href !== window.location.href) window.history.pushState(null,"",url);
  }
  const confirmed = usePublishedReels(moduleId==="custom-reels" || moduleId==="all");
  const latest = confirmed.slice().sort((a,b)=>b.date.localeCompare(a.date))[0];
  const publications = (analytics.data?.publications ?? []).map(row => {
    const reel = confirmed.find(item => item.analyticsId === row.id);
    if (!reel) return row;
    const metrics = {...row.metrics};
    for (const key of ["views","likes","shares","saves","comments"] as const) {
      if (reel[key] != null) metrics[key] = reel[key];
    }
    return {...row, metrics, measuredAt:reel.measuredAt, reposts:reel.reposts};
  });
  const stageFormat = moduleId === "all" && publications.length && !analytics.data?.reportedFact
    && analytics.data?.counts.awareness == null && analytics.data?.counts.desire == null ? "carousel-engine" : moduleId;
  const stages = useMemo(() => funnelStages(stageFormat), [stageFormat]);
  const selected = stages.find(s => s.id === activeStage) ?? stages[0];
  const selectedStage = selected.id;
  const moduleNames = new Map(formats.map(format => [format.id, format.label]));
  const priorMonth = analytics.data?.previousAvailableMonth;
  const monthIsEmpty = !publications.length && analytics.data && Object.values(analytics.data.counts).every(value => value == null);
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
          aria-pressed={selectedStage === id} title={publications.length && !analytics.data?.reportedFact ? "Среднее по публикациям с известным показателем" : analytics.data?.reportedFact ? "Месячный итог по учёту клуба" : definition}
          whileHover={reduce ? undefined : { y: -2 }} whileTap={reduce ? undefined : { scale: 0.98 }}
          transition={{ duration: 0.14 }} onClick={() => setSelectedStage(id)}>
          <span className={analyticsStyles.stageSwatch} style={{ background: stageColors[id] }} aria-hidden />
          <span className={styles.stageTitle}>{title}</span>
          {series.map(metric => {
            const value = publications.length && !analytics.data?.reportedFact ? averageMetric(publications, metric.id) : metricValue(analytics.data, metric.id);
            return <span key={metric.id} className={series.length > 1 ? analyticsStyles.metricPair : analyticsStyles.singleMetric}>
              {series.length > 1 && <small>{metric.label}</small>}
              <strong data-metric={metric.id} className={value === null ? styles.unknownCount : styles.stageCount}>
                {displayValue(metric.id, value, analytics.data ? "Нет данных" : "—")}
              </strong>
            </span>;
          })}
          {publications.length && !analytics.data?.reportedFact ? <small>В среднем на публикацию</small> : series.length === 1 && <small>{analytics.data?.reportedFact ? "По учёту клуба" : id === "awareness" && moduleId === "all" ? "Суммарный охват" :
            moduleId !== "all" && (id === "desire" || id === "awareness") ? "За месяц" : "Человек за месяц"}</small>}
        </motion.button>
      ))}
    </section>
    {monthIsEmpty && latest && latest.date.slice(0,7)>month && <p><a href={reportHref(latest)}>Перейти к выпуску «{latest.title}» · {displayMonth(latest.date.slice(0,7))}</a></p>}
    {monthIsEmpty && priorMonth && <button type="button" className={styles.button}
      data-testid="growth-last-measured-month" onClick={() => choose(moduleId, priorMonth)}>
      Последние данные · {displayMonth(priorMonth)}
    </button>}
    <GrowthDynamics data={analytics.data} month={month} stage={selected} error={analytics.error} retry={analytics.retry} />
    <InstagramTeam />
    <PublishedTable rows={publications} modules={moduleNames} month={month} loading={!analytics.data} error={analytics.error} />
    <TeamJournal rows={analytics.data?.journal} month={month} moduleLabel={selectedFormat?.label} error={analytics.error} />
    {moduleId === "all" && <MeetingRegistrations />}
    <ClubReviews />
    <Link className={styles.button} href={`/plan?stage=${selectedStage}`}>Контент этого этапа в плане</Link>
    {selectedFormat && <Link className={styles.button} href={`/studio/${selectedFormat.id}`}>Открыть в Студии · {selectedFormat.label}</Link>}
  </div>;
}
