"use client";

import Link from "next/link";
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
import { GrowthDynamics } from "./GrowthDynamics";
import { useGrowthAnalytics } from "./useGrowthAnalytics";
import { analyticsModuleId, currentMonth, displayMonth, displayValue, funnelStages, metricValue, stageColors } from "./funnel-display";
import analyticsStyles from "./dynamics.module.css";
import styles from "./workspace.module.css";

type Props = {productionModules?:StudioModule[]; initialModule?:string; initialMonth?:string; initialReport?:GrowthAnalytics | null};

export function GrowthCenter({productionModules=noProductionModules, initialModule="all", initialMonth, initialReport=null}:Props) {
  const catalog = useStudioCatalog(productionModules);
  const formats = useMemo(() => {
    const measurable = new Set(productionModules.map(format => format.id));
    return catalog.filter(module => measurable.has(module.id) && analyticsModuleId(module.id) === module.id);
  }, [catalog, productionModules]);
  const workspace = useGrowthWorkspace();
  const { view, error } = workspace;
  const [activeStage, setSelectedStage] = useState<WorkspaceStageId>("awareness");
  const [requestedMonth, setMonth] = useState(initialMonth);
  const [moduleId, setModuleId] = useState(analyticsModuleId(initialModule));
  const selectedFormat = formats.find(f => f.id === moduleId);
  const stages = useMemo(() => funnelStages(moduleId), [moduleId]);
  const selected = stages.find(s => s.id === activeStage) ?? stages[0];
  const selectedStage = selected.id;
  const analytics = useGrowthAnalytics(requestedMonth, moduleId, initialReport);
  const month = requestedMonth || analytics.data?.month || currentMonth();
  useEffect(() => {
    function restore() {
      const params = new URL(window.location.href).searchParams;
      const selected = analyticsModuleId(params.get("module"));
      const value = params.get("month");
      const today = currentMonth();
      setModuleId(formats.some(f=>f.id === selected) ? selected : "all");
      setMonth(value && isAnalyticsMonth(value) && value <= today ? value : undefined);
    }
    window.addEventListener("popstate",restore);
    return () => window.removeEventListener("popstate",restore);
  },[formats]);
  function choose(id:string, period:string) {
    setModuleId(id); setMonth(period);
    const url = new URL(window.location.href);
    if (id === "all") url.searchParams.delete("module"); else url.searchParams.set("module",id);
    url.searchParams.set("month",period);
    if (url.href !== window.location.href) window.history.pushState(null,"",url);
  }
  const priorMonth = analytics.data?.previousAvailableMonth;
  const monthIsEmpty = analytics.data && Object.values(analytics.data.counts).every(value => value == null);
  const reduce = useReducedMotion();
  return <div className={styles.workspace} data-testid="growth-center">
    <header className={analyticsStyles.growthHeading}>
      <h1>Ситуационный центр</h1>
      <MonthSelector month={month} onChange={period => choose(moduleId,period)} />
      <div className={analyticsStyles.formatRail} role="group" aria-label="Формат контента">
        {[{id:"all",label:"Общие",icon:""},...formats].map(format =>
          <motion.button type="button" key={format.id} data-testid={"growth-format-"+format.id} aria-pressed={moduleId===format.id}
            onClick={()=>choose(format.id,month)} whileTap={reduce ? undefined : {scale:0.98}}><StudioModuleIcon moduleId={format.id} icon={format.icon} size={16}/>{format.label}</motion.button>)}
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
    {monthIsEmpty && priorMonth && <button type="button" className={styles.button}
      data-testid="growth-last-measured-month" onClick={() => choose("all", priorMonth)}>
      Последние данные · {displayMonth(priorMonth)}
    </button>}
    <GrowthDynamics data={analytics.data} month={month} stage={selected} error={analytics.error} retry={analytics.retry} />
    <ClubReviews />
    <Link className={styles.button} href={`/plan?stage=${selectedStage}`}>Контент этого этапа в плане</Link>
    {selectedFormat && <Link className={styles.button} href={`/studio/${selectedFormat.id}`}>Открыть в Студии · {selectedFormat.label}</Link>}
  </div>;
}
