"use client";

import type { StudioModule } from "../studio/modules";
import { useState } from "react";
import type { ContentEntry } from "@/lib/growth-center/model";
import { WORKSPACE_STAGE_IDS, getStageCards, type BoardColumn, type WorkspaceStageId } from "@/lib/growth-center/workspace-model";
import { EditorialPlan } from "./EditorialPlan";
import { WorkspaceBoard } from "./WorkspaceBoard";
import { WorkspaceCardDialog } from "./WorkspaceCardDialog";
import { WorkspaceMobileNav } from "./WorkspaceMobileNav";
import { funnelLabels } from "./funnel-display";
import { useGrowthWorkspace } from "./useGrowthWorkspace";
import styles from "./workspace.module.css";

type StageFilter = WorkspaceStageId | "all";

export function ContentPlan({ content, initialStage, productionModules }: { content: ContentEntry[]; initialStage: StageFilter; productionModules?: StudioModule[] }) {
  const workspace = useGrowthWorkspace();
  const { view, loading, busy, error } = workspace;
  const [stage, setStage] = useState<StageFilter>(initialStage);
  const [mode, setMode] = useState<"plan" | "fact">("plan");
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const activeIds = new Set(view?.activeCardIds);
  const cards = view ? getStageCards(view, stage === "all" ? undefined : stage).filter(
    card => activeIds.has(card.id) && (mode === "plan" || card.publication !== null),
  ) : [];
  const units = view?.editorial?.plan.units ?? [];
  const editorialById = Object.fromEntries(units.map(unit => [unit.id, unit]));
  const planById = {
    ...Object.fromEntries(content.map(item => [item.id, { product: item.product, plannedDate: item.plannedDate }])),
    ...Object.fromEntries(Object.entries(view?.preparedDetails ?? {}).map(([id, { brief }]) => [id, { product: brief.product, plannedDate: brief.plannedDate }])),
    ...Object.fromEntries(units.map(unit => [unit.id, { product: unit.product, plannedDate: unit.date, shootingDate: unit.shooting_date }])),
  };
  for (const card of view?.cards ?? []) {
    if (card.plannedDate !== undefined || card.studioDraft?.slotDate) {
      planById[card.id] = {...planById[card.id], product:planById[card.id]?.product ?? "", plannedDate: card.plannedDate !== undefined ? card.plannedDate : card.studioDraft?.slotDate ?? null};
    }
  }
  async function assignDate(cardId: string, plannedDate: string) {
    const saved = await workspace.run({type:"update_card", cardId, patch:{plannedDate}});
    if (saved) setNotice("Дата выпуска сохранена.");
    return Boolean(saved);
  }
  const selectedCard = view?.cards.find(card => card.id === selectedCardId);

  async function move(cardId: string, column: BoardColumn, beforeCardId: string | null) {
    setNotice("");
    if (await workspace.run({ type: "move_card", cardId, column, beforeCardId })) setNotice("Сохранено.");
  }

  return <div className={styles.workspace} data-testid="content-plan">
    <WorkspaceMobileNav current="/plan" />
    <header className={styles.header}><h1>Контент-план</h1></header>
    {error && <div className={styles.error} role="alert">{error} {!view && <button className={styles.textButton}
      onClick={() => { void workspace.refresh().then(workspace.clearError).catch(() => {}); }}>Повторить загрузку</button>}</div>}
    {notice && <p className={styles.notice} role="status">{notice}</p>}
    {loading && !view && <p role="status" className={styles.loading}>Загружаем контент-план…</p>}
    {view?.studioDraftsIncomplete && <p role="status" className={styles.notice}>Не удалось обновить все черновики студии. Показываем последние сохранённые карточки.</p>}
    {view && <EditorialPlan productionModules={productionModules} cards={view.cards.filter(card => activeIds.has(card.id))} plans={planById}
      editorial={view.editorial} onAssign={assignDate} canWrite={view.capabilities.writeEnabled && !busy} onOpen={id => { workspace.clearError(); setSelectedCardId(id); }} />}
    <section className={styles.boardSection}>
      <div className={styles.sectionHeading}>
        <h2>Канбан разработки</h2>
        <div className={styles.headerActions}>
          <label className={styles.planFilter}>Этап воронки
            <select value={stage} onChange={event => setStage(WORKSPACE_STAGE_IDS.find(id => id === event.target.value) ?? "all")}>
              <option value="all">Все этапы</option>
              {WORKSPACE_STAGE_IDS.map(id => <option key={id} value={id}>{funnelLabels[id]}</option>)}
            </select>
          </label>
          <div className={styles.mode} role="group" aria-label="План или факт контента">
            <button type="button" data-testid="growth-mode-plan" aria-pressed={mode === "plan"} onClick={() => setMode("plan")}>План</button>
            <button type="button" data-testid="growth-mode-fact" aria-pressed={mode === "fact"} onClick={() => setMode("fact")}>Факт</button>
          </div>
        </div>
      </div>
      {view && <>
        {cards.length === 0 && <p className={styles.muted} data-testid={mode === "fact" ? "growth-fact-empty" : "growth-catalog-empty"}>
          {mode === "fact" ? "Подтверждённых публикаций пока нет." : view.catalogStatus?.state === "conflict" ? "Каталог требует проверки." : "Утверждённых материалов пока нет."}
        </p>}
        <WorkspaceBoard cards={cards} planById={planById} stageId={stage} canWrite={view.capabilities.writeEnabled}
          busy={busy} onOpen={id => { workspace.clearError(); setSelectedCardId(id); }} onMove={move} />
      </>}
    </section>
    {selectedCard && view && <WorkspaceCardDialog key={selectedCard.id} card={selectedCard} plan={planById[selectedCard.id]}
      editorial={editorialById[selectedCard.id]} prepared={view.preparedDetails?.[selectedCard.id]} view={view}
      busy={busy} error={error} run={workspace.run} onClose={() => setSelectedCardId(null)} />}
  </div>;
}
