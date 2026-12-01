"use client";

import Link from "next/link";
import { useState } from "react";
import { getPlanFact, type GrowthCenterDataset } from "@/lib/growth-center/model";
import { WORKSPACE_STAGE_IDS, type WorkspaceStageId } from "@/lib/growth-center/workspace-model";
import { useGrowthWorkspace } from "./useGrowthWorkspace";
import { WorkspaceMobileNav } from "./WorkspaceMobileNav";
import { motion, useReducedMotion } from "framer-motion";
import { MonthSelector } from "./MonthSelector";
import { ContentImpact, GrowthDynamics } from "./GrowthDynamics";
import { useGrowthAnalytics } from "./useGrowthAnalytics";
import { currentMonth, funnelLabels, stageColors } from "./funnel-display";
import analyticsStyles from "./dynamics.module.css";
import styles from "./workspace.module.css";

const number = (value: number | null) => value === null ? "Нет данных" : new Intl.NumberFormat("ru-RU").format(value);
const stageDefinitions: Record<WorkspaceStageId, string> = {
  awareness: "Охват Instagram и посетители сайта. Один человек может попасть в оба источника.",
  desire: "Люди, которые задали вопрос или сразу записались на встречу.",
  registration: "Люди с подтверждённой записью на встречу.",
  attendance: "Участники, впервые пришедшие на встречу клуба.",
  return: "Участники, посетившие свою вторую встречу.",
  membership: "Участники, побывавшие на своей третьей или последующей встрече.",
};

export function GrowthCenter({ dataset }: { dataset: GrowthCenterDataset }) {
  const workspace = useGrowthWorkspace();
  const { view, error } = workspace;
  const [selectedStage, setSelectedStage] = useState<WorkspaceStageId>("awareness");
  const [month, setMonth] = useState(currentMonth);
  const analytics = useGrowthAnalytics(month);
  const reduce = useReducedMotion();
  const archiveLabels = Object.fromEntries(dataset.stages.map(item => [item.id, item.label])) as Record<WorkspaceStageId, string>;
  const editorialStage = dataset.stages.find(item => item.id === selectedStage)!;
  const editorialGoal = getPlanFact(dataset, selectedStage);
  return <div className={styles.workspace} data-testid="growth-center">
    <WorkspaceMobileNav current="/growth" />
    <header className={styles.header}>
      <h1>Ситуационный центр</h1>
      <MonthSelector month={month} onChange={setMonth} />
    </header>
    {error && <div className={styles.error} role="alert">{error}{!view && <button type="button" className={styles.textButton} onClick={() => { void workspace.refresh().then(workspace.clearError).catch(() => {}); }}>Повторить загрузку</button>}</div>}

    <section className={styles.funnel} aria-label="Этапы пути участника" data-testid="growth-center-funnel">
      {WORKSPACE_STAGE_IDS.map(id => {
        const value = analytics.data?.counts[id] ?? null;
        return <motion.button type="button" key={id} className={styles.stage} data-testid={`growth-stage-${id}`}
          aria-pressed={selectedStage === id} title={stageDefinitions[id]}
          whileHover={reduce ? undefined : { y: -2 }} whileTap={reduce ? undefined : { scale: 0.98 }}
          transition={{ duration: 0.14 }} onClick={() => setSelectedStage(id)}>
          <span className={analyticsStyles.stageSwatch} style={{ background: stageColors[id] }} aria-hidden />
          <span className={styles.stageTitle}>{funnelLabels[id]}</span>
          <strong className={value === null ? styles.unknownCount : styles.stageCount}>{number(value)}</strong>
          <small>{id === "awareness" ? "Суммарный охват" : "Человек за месяц"}</small>
        </motion.button>;
      })}
    </section>
    <GrowthDynamics data={analytics.data} month={month} stage={selectedStage}
      archiveLabels={archiveLabels} onStage={setSelectedStage} view={view} error={analytics.error} retry={analytics.retry} />
    <div className={analyticsStyles.definition} data-testid="growth-stage-detail" data-stage-id={selectedStage}>
      <strong>{funnelLabels[selectedStage]}</strong><span>{stageDefinitions[selectedStage]}</span>
    </div>
    <details className={analyticsStyles.editorialBrief}>
      <summary>Редакционный план · {editorialStage.label}</summary>
      <div className={styles.profile}>
        <div><span>Аудитория</span><p>{editorialStage.audience}</p></div>
        <div><span>Потребность</span><p>{editorialStage.job}</p></div>
        <div><span>Барьер</span><p>{editorialStage.barrier}</p></div>
      </div>
      {editorialGoal.target && <p>Предложенная цель · {number(editorialGoal.planned)} за период {editorialGoal.target.periodStart} — {editorialGoal.target.periodEnd}</p>}
    </details>
    <ContentImpact data={analytics.data} stage={selectedStage} view={view} />
    <Link className={styles.button} href={`/plan?stage=${selectedStage}`}>Контент этого этапа в плане</Link>
  </div>;
}
