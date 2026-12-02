"use client";

import type { EditorialView } from "@/lib/growth-center/editorial-model";
import type { WorkspaceCard } from "@/lib/growth-center/workspace-model";
import { ScheduleShell, type PlanRelease } from "@/components/schedule/ScheduleShell";
import { COLUMN_LABELS } from "./WorkspaceBoard";
import { funnelLabels } from "./funnel-display";
import styles from "./workspace.module.css";

type Props = {
  cards: WorkspaceCard[];
  plans: Record<string, { plannedDate: string | null; product: string }>;
  editorial?: EditorialView;
  canWrite: boolean;
  onAssign: (id: string, date: string) => Promise<boolean>;
  onOpen: (id: string) => void;
};

export function EditorialPlan({ cards, plans, editorial, onOpen, canWrite, onAssign }: Props) {
  const units = new Map(editorial?.plan.units.map(unit => [unit.id, unit]));
  const rows: PlanRelease[] = cards.map(card => {
    const unit = units.get(card.id);
    return {
      id: card.id, title: card.title, date: plans[card.id]?.plannedDate ?? null,
      manualDate: card.plannedDate !== undefined, editable: !card.publication, time: unit?.time, format: card.format, status: card.publication ? "Опубликовано" : COLUMN_LABELS[card.column],
      tags: [...new Set([...(card.studioDraft?.tags ?? []), ...card.channels, ...(unit?.subtype ? [unit.subtype] : []), ...card.stageIds.map(id => funnelLabels[id])])],
      open: () => onOpen(card.id),
    };
  });
  for (const item of editorial?.plan.announcements ?? []) {
    rows.push({
      id: `announcement:${item.date}:${item.title}`, title: item.title, date: item.date,
      format: item.format, status: "Запланировано", tags: [item.channel],
      details: [item.action, item.owner],
    });
  }
  return <>
    {editorial?.status === "stale" && <p role="status" className={styles.notice}>{editorial.message}</p>}
    {editorial && editorial.conflicts.length > 0 && <p role="status" className={styles.notice}>Есть локальные правки к карточкам: {editorial.conflicts.join(", ")}.</p>}
    <ScheduleShell releases={rows} canWrite={canWrite} onAssign={onAssign} />
  </>;
}
