"use client";

import Link from "next/link";
import { useState } from "react";
import { getPlanFact, type ContentEntry, type GrowthCenterDataset } from "@/lib/growth-center/model";
import { WORKSPACE_STAGE_IDS, getStageCards, type WorkspaceStageId, type BoardColumn } from "@/lib/growth-center/workspace-model";
import { useGrowthWorkspace } from "./useGrowthWorkspace";
import { WorkspaceBoard } from "./WorkspaceBoard";
import { WorkspaceCardDialog } from "./WorkspaceCardDialog";
import { EditorialPlan } from "./EditorialPlan";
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
  const { view, loading, busy, error, run } = workspace;
  const [selectedStage, setSelectedStage] = useState<WorkspaceStageId>("awareness");
  const [mode, setMode] = useState<"plan" | "fact">("plan");
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [month, setMonth] = useState(currentMonth);
  const analytics = useGrowthAnalytics(month);
  const reduce = useReducedMotion();
  const archiveLabels = Object.fromEntries(dataset.stages.map(item => [item.id, item.label])) as Record<WorkspaceStageId, string>;
  const editorialStage = dataset.stages.find(item => item.id === selectedStage)!;
  const editorialGoal = getPlanFact(dataset, selectedStage);
  const activeIds = new Set(view?.activeCardIds || []);
  const allCards = view ? getStageCards(view, selectedStage).filter((card) => activeIds.has(card.id)) : [];
  const cards = mode === "plan" ? allCards : allCards.filter((card) => card.publication !== null);
  const selectedCard = view?.cards.find((card) => card.id === selectedCardId);
  const editorialById = Object.fromEntries((view?.editorial?.plan.units || []).map(u => [u.id, u]));
  const planById = { ...Object.fromEntries(dataset.content.map((item) => [item.id, { product: item.product, plannedDate: item.plannedDate }])), ...Object.fromEntries(Object.entries(view?.preparedDetails || {}).map(([id, details]) => [id, { product: details.brief.product, plannedDate: details.brief.plannedDate }])) , ...Object.fromEntries((view?.editorial?.plan.units || []).map(u => [u.id, { product: u.product, plannedDate: u.date, shootingDate: u.shooting_date }])) } as Record<string, Pick<ContentEntry, "product"> & { plannedDate: string | null; shootingDate?: string | null }>;

  const move = async (cardId: string, column: BoardColumn, beforeCardId: string | null) => {
    setNotice(null);
    if (await run({ type: "move_card", cardId, column, beforeCardId })) setNotice("Сохранено.");
  };

  return <div className={styles.workspace} data-testid="growth-center">
    <nav className={styles.mobileNav} aria-label="Разделы фабрики"><Link href="/studio">Студия</Link><Link href="/schedule">Расписание</Link><Link href="/settings">Настройки</Link><Link href="/growth" aria-current="page">Ситуационный центр</Link></nav>
    <header className={styles.header}>
      <h1>Ситуационный центр</h1>
      <MonthSelector month={month} onChange={setMonth} />
    </header>
    {error && <div className={styles.error} role="alert">{error}{!view && <button type="button" className={styles.textButton} onClick={() => { void workspace.refresh().then(workspace.clearError).catch(() => {}); }}>Повторить загрузку</button>}</div>}
    {notice && <p className={styles.notice} role="status">{notice}</p>}

    <section className={styles.funnel} aria-label="Этапы пути участника" data-testid="growth-center-funnel">
      {WORKSPACE_STAGE_IDS.map(id => {
        const value = analytics.data?.counts[id] ?? null;
        return <motion.button type="button" key={id} className={styles.stage} data-testid={`growth-stage-${id}`}
          aria-pressed={selectedStage === id} title={stageDefinitions[id]}
          whileHover={reduce ? undefined : { y: -2 }} whileTap={reduce ? undefined : { scale: 0.98 }}
          transition={{ duration: 0.14 }} onClick={() => { setSelectedStage(id); setNotice(null); }}>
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
    {mode === "plan" && <details className={analyticsStyles.editorialBrief}>
      <summary>Редакционный план · {editorialStage.label}</summary>
      <div className={styles.profile}>
        <div><span>Аудитория</span><p>{editorialStage.audience}</p></div>
        <div><span>Потребность</span><p>{editorialStage.job}</p></div>
        <div><span>Барьер</span><p>{editorialStage.barrier}</p></div>
      </div>
      {editorialGoal.target && <p>Предложенная цель · {number(editorialGoal.planned)} за период {editorialGoal.target.periodStart} — {editorialGoal.target.periodEnd}</p>}
    </details>}
    <ContentImpact data={analytics.data} stage={selectedStage} view={view} />
    {mode === "plan" && view?.editorial && <EditorialPlan editorial={view.editorial} weekKey={view.weekKey} />}
    <section className={styles.boardSection}>
      <div className={styles.sectionHeading}><h2>Контент · {funnelLabels[selectedStage]}</h2>
        <div className={styles.mode} role="group" aria-label="План или факт контента"><button type="button" data-testid="growth-mode-plan" aria-pressed={mode === "plan"} onClick={() => setMode("plan")}>План</button><button type="button" data-testid="growth-mode-fact" aria-pressed={mode === "fact"} onClick={() => setMode("fact")}>Факт</button></div>
      </div>
      {loading && !view ? <div className={styles.loading}>Загружаем доску…</div> : view ? <>
        {cards.length === 0 && <p className={styles.muted} data-testid={mode === "fact" ? "growth-fact-empty" : "growth-catalog-empty"}>{mode === "fact" ? "Подтверждённых публикаций этого этапа пока нет." : view.catalogStatus?.state === "conflict" ? "Каталог требует проверки. Материалы пока недоступны." : "Утверждённых материалов этого этапа пока нет."}</p>}
        <WorkspaceBoard cards={cards} planById={planById} stageId={selectedStage} canWrite={view.capabilities.writeEnabled} busy={busy} onOpen={(id) => { workspace.clearError(); setSelectedCardId(id); }} onMove={(...args) => { void move(...args); }} />
      </> : <p className={styles.muted}>Доска появится после загрузки общих данных.</p>}
    </section>

    {selectedCard && view && <WorkspaceCardDialog key={selectedCard.id} card={selectedCard} plan={planById[selectedCard.id]} editorial={editorialById[selectedCard.id]} prepared={view.preparedDetails?.[selectedCard.id]} view={view} busy={busy} error={error} run={run} onClose={() => setSelectedCardId(null)} />}
  </div>;
}
