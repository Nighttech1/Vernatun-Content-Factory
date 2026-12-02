"use client";

import Link from "next/link";
import { StudioModuleIcon } from "../studio/StudioModuleIcon";
import { noProductionModules, useStudioCatalog } from "../studio/useStudioCatalog";
import type { StudioModule } from "../studio/modules";
import { useEffect, useMemo, useState } from "react";
import { AnalyticsShell } from "../analytics/AnalyticsShell";
import { isAnalyticsMonth } from "@/lib/growth-center/analytics-model";
import { getPlanFact, type GrowthCenterDataset } from "@/lib/growth-center/model";
import type { WorkspaceStageId } from "@/lib/growth-center/workspace-model";
import { useGrowthWorkspace } from "./useGrowthWorkspace";
import { WorkspaceMobileNav } from "./WorkspaceMobileNav";
import { motion, useReducedMotion } from "framer-motion";
import { MonthSelector } from "./MonthSelector";
import { ContentImpact, GrowthDynamics } from "./GrowthDynamics";
import { useGrowthAnalytics } from "./useGrowthAnalytics";
import { analyticsModuleId, currentMonth, displayValue, funnelStages, metricLabels, metricValue, stageColors } from "./funnel-display";
import analyticsStyles from "./dynamics.module.css";
import styles from "./workspace.module.css";

const number = (value: number | null) => value === null ? "Нет данных" : new Intl.NumberFormat("ru-RU").format(value);
type Props = {dataset:GrowthCenterDataset; productionModules?:StudioModule[]; initialModule?:string; initialMonth?:string};

export function GrowthCenter({dataset, productionModules=noProductionModules, initialModule="all", initialMonth}:Props) {
  const catalog = useStudioCatalog(productionModules);
  const formats = useMemo(() => {
    const measurable = new Set(productionModules.map(format => format.id));
    return catalog.filter(module => measurable.has(module.id) && analyticsModuleId(module.id) === module.id);
  }, [catalog, productionModules]);
  const workspace = useGrowthWorkspace();
  const { view, error } = workspace;
  const [activeStage, setSelectedStage] = useState<WorkspaceStageId>("awareness");
  const [month, setMonth] = useState(initialMonth || currentMonth);
  const [moduleId, setModuleId] = useState(analyticsModuleId(initialModule));
  const selectedFormat = formats.find(f => f.id === moduleId);
  const stages = useMemo(() => funnelStages(moduleId), [moduleId]);
  const selected = stages.find(s => s.id === activeStage) ?? stages[0];
  const selectedStage = selected.id;
  const analytics = useGrowthAnalytics(month,moduleId);
  useEffect(() => {
    function restore() {
      const params = new URL(window.location.href).searchParams;
      const selected = analyticsModuleId(params.get("module"));
      const value = params.get("month");
      const today = currentMonth();
      setModuleId(formats.some(f=>f.id === selected) ? selected : "all");
      setMonth(value && isAnalyticsMonth(value) && value <= today ? value : today);
    }
    window.addEventListener("popstate",restore);
    return () => window.removeEventListener("popstate",restore);
  },[formats]);
  function choose(id:string, period:string) {
    setModuleId(id); setMonth(period);
    const url = new URL(window.location.href);
    if (id === "all") url.searchParams.delete("module"); else url.searchParams.set("module",id);
    if (period === currentMonth()) url.searchParams.delete("month"); else url.searchParams.set("month",period);
    if (url.href !== window.location.href) window.history.pushState(null,"",url);
  }
  const firstVisits = formats.flatMap(f => {
    const count = analytics.data?.comparison?.[f.id]?.attendance;
    return count == null ? [] : [{...f,count}];
  }).sort((a,b)=>b.count-a.count);
  const reduce = useReducedMotion();
  const archiveLabels = Object.fromEntries(dataset.stages.map(item => [item.id, item.label])) as Record<WorkspaceStageId, string>;
  const editorialStage = dataset.stages.find(item => item.id === selectedStage)!;
  const editorialGoal = getPlanFact(dataset, selectedStage);
  return <div className={styles.workspace} data-testid="growth-center">
    <WorkspaceMobileNav current="/growth" />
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
          aria-pressed={selectedStage === id} title={definition}
          whileHover={reduce ? undefined : { y: -2 }} whileTap={reduce ? undefined : { scale: 0.98 }}
          transition={{ duration: 0.14 }} onClick={() => setSelectedStage(id)}>
          <span className={analyticsStyles.stageSwatch} style={{ background: stageColors[id] }} aria-hidden />
          <span className={styles.stageTitle}>{title}</span>
          {series.map(metric => {
            const value = metricValue(analytics.data, metric.id);
            return <span key={metric.id} className={series.length > 1 ? analyticsStyles.metricPair : analyticsStyles.singleMetric}>
              {series.length > 1 && <small>{metric.label}</small>}
              <strong data-metric={metric.id} className={value === null ? styles.unknownCount : styles.stageCount}>
                {displayValue(metric.id, value, "Нет данных")}
              </strong>
            </span>;
          })}
          {series.length === 1 && <small>{id === "awareness" && moduleId === "all" ? "Суммарный охват" :
            moduleId !== "all" && (id === "desire" || id === "awareness") ? "За месяц" : "Человек за месяц"}</small>}
        </motion.button>
      ))}
    </section>
    <GrowthDynamics data={analytics.data} month={month} stage={selectedStage} stages={stages}
      archiveLabels={archiveLabels} allowArchive={moduleId === "all"} onStage={setSelectedStage} view={view} error={analytics.error} retry={analytics.retry} />
    <div className={analyticsStyles.definition} data-testid="growth-stage-detail" data-stage-id={selectedStage}>
      <strong>{selected.title}</strong><span>{selected.definition}</span>
    </div>
    {moduleId === "all" && <details className={analyticsStyles.editorialBrief}>
      <summary>Редакционный план · {editorialStage.label}</summary>
      <div className={styles.profile}>
        <div><span>Аудитория</span><p>{editorialStage.audience}</p></div>
        <div><span>Потребность</span><p>{editorialStage.job}</p></div>
        <div><span>Барьер</span><p>{editorialStage.barrier}</p></div>
      </div>
      {editorialGoal.target && <p>Предложенная цель · {number(editorialGoal.planned)} за период {editorialGoal.target.periodStart} — {editorialGoal.target.periodEnd}</p>}
    </details>}
    {moduleId === "all" && analytics.data?.metrics && <section className={analyticsStyles.impact} aria-label="Сводка публикаций" data-testid="growth-media-summary">
      <h3>Публикации всех форматов за месяц</h3>
      <dl className={analyticsStyles.monthMetrics}>{Object.entries(analytics.data.metrics).map(([key, value]) => {
        const id = key as keyof typeof metricLabels;
        return <div key={id}><dt>{metricLabels[id]}</dt><dd data-metric={id}>{displayValue(id, value, "Нет данных")}</dd></div>;
      })}</dl>
    </section>}
    <ContentImpact data={analytics.data} stage={selected} view={view} />
    {moduleId === "all" && formats.length > 0 && <section className={analyticsStyles.impact} aria-label="Сравнение форматов" data-testid="growth-format-comparison">
      <h3>Из каких форматов приходят впервые</h3>
      {firstVisits.length > 0 ?
        <ol>{firstVisits.map(f=><li key={f.id}><button type="button" className={styles.textButton} onClick={()=>choose(f.id,month)}>{f.label}</button>
          <strong>{number(f.count)}</strong></li>)}</ol>
        : <p>{analytics.data ? "За месяц пока нет данных о первых визитах с привязкой к формату." : "Загружаем данные первых визитов…"}</p>}
    </section>}
    <Link className={styles.button} href={`/plan?stage=${selectedStage}`}>Контент этого этапа в плане</Link>
    {selectedFormat && <Link className={styles.button} href={`/studio/${selectedFormat.id}`}>Открыть в Студии · {selectedFormat.label}</Link>}
    {selectedFormat && <AnalyticsShell key={selectedFormat.id} moduleId={selectedFormat.id} formatId={selectedFormat.id} label={selectedFormat.label}/>}
  </div>;
}
