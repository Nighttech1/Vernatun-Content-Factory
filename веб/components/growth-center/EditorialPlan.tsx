"use client";
import { usePublishedReels, reportHref } from "@/components/growth-center/PublishedReels";

import type { StudioModule } from "../studio/modules";
import { releaseFormatLabel, releaseModuleId } from "@/lib/growth-center/release-format";
import type { EditorialView } from "@/lib/growth-center/editorial-model";
import type { WorkspaceCard, WorkspaceStageId } from "@/lib/growth-center/workspace-model";
import { ScheduleShell, type PlanRelease } from "@/components/schedule/ScheduleShell";
import { COLUMN_LABELS } from "./WorkspaceBoard";
import { funnelLabels } from "./funnel-display";
import { planItems, type PlanItem } from "./plan-items";
import styles from "./workspace.module.css";

type Props = {
  productionModules?: StudioModule[];
  cards: WorkspaceCard[];
  stage: WorkspaceStageId|"all";
  renderBoard: (pending: WorkspaceCard[], results: PlanItem[], plans: Props["plans"]) => React.ReactNode;
  plans: Record<string, { plannedDate: string | null; product: string }>;
  editorial?: EditorialView;
  canWrite: boolean;
  canComplete: boolean;
  completions: Record<string,string>;
  onComplete: (releaseId: string, completed: boolean) => Promise<void>;
  onAssign: (id: string, date: string) => Promise<boolean>;
  onOpen: (id: string) => void;
};

export function EditorialPlan({ stage, renderBoard, cards, plans, editorial, onOpen, canWrite, canComplete, onAssign, completions, onComplete, productionModules }: Props) {
  const units = new Map(editorial?.plan.units.map(unit => [unit.id, unit]));
  const published = usePublishedReels(true,true);
  const items = planItems(cards,published,stage);
  const rows: PlanRelease[] = items.map(({id,card,reel}) => {
    const unit = units.get(id);
    const confirmed = Boolean(card?.publication || reel);
    return {
      id, moduleId:card ? releaseModuleId(card) : "custom-reels", title:reel?.title ?? card!.title,
      date:reel?.date ?? card?.publication?.publishedAt ?? plans[id]?.plannedDate ?? null,
      manualDate: confirmed || card?.plannedDate !== undefined, editable: !confirmed, confirmed,
      time: confirmed ? undefined : card?.scheduleSlot?.time ?? unit?.time,
      format: card ? releaseFormatLabel(card) : "Рилсы",
      status: confirmed ? "Опубликовано" : COLUMN_LABELS[card!.column],
      tags: [...new Set([...(card?.studioDraft?.tags ?? []), ...(card?.channels ?? []), ...(unit?.subtype ? [unit.subtype] : []),
        ...(card?.stageIds.map(stageId => funnelLabels[stageId]) ?? []), ...(reel ? ["Instagram","@mosarmclub.vibe"] : [])])],
      open: card ? () => onOpen(id) : () => window.location.assign(reportHref(reel!)),
    };
  });
  return <>
    {editorial?.status === "stale" && <p role="status" className={styles.notice}>{editorial.message}</p>}
    {editorial && editorial.conflicts.length > 0 && <p role="status" className={styles.notice}>Есть локальные правки к карточкам: {editorial.conflicts.join(", ")}.</p>}
    <ScheduleShell productionModules={productionModules} releases={rows} completions={completions} onComplete={onComplete} canWrite={canWrite} canComplete={canComplete} onAssign={onAssign}
      renderBoard={visible=>{
        const dates = new Map(visible.map(row=>[row.id,row.date]));
        const pending: WorkspaceCard[] = [];
        const results: PlanItem[] = [];
        const effectivePlans = {...plans};
        for (const item of items) {
          if (!dates.has(item.id)) continue;
          if (item.reel || item.card?.publication) results.push(item);
          else if (item.card) {
            pending.push(item.card);
            effectivePlans[item.id] = {...plans[item.id],plannedDate:dates.get(item.id) ?? null};
          }
        }
        return renderBoard(pending,results,effectivePlans);
      }} />
  </>;
}
