"use client";
import { usePublishedReels, matchesPublication, reportHref } from "@/components/growth-center/PublishedReels";

import type { StudioModule } from "../studio/modules";
import { releaseFormatLabel, releaseModuleId } from "@/lib/growth-center/release-format";
import type { EditorialView } from "@/lib/growth-center/editorial-model";
import { announcementReleaseId, type WorkspaceCard } from "@/lib/growth-center/workspace-model";
import { ScheduleShell, type PlanRelease } from "@/components/schedule/ScheduleShell";
import { COLUMN_LABELS } from "./WorkspaceBoard";
import { funnelLabels } from "./funnel-display";
import styles from "./workspace.module.css";

type Props = {
  productionModules?: StudioModule[];
  cards: WorkspaceCard[];
  plans: Record<string, { plannedDate: string | null; product: string }>;
  editorial?: EditorialView;
  canWrite: boolean;
  canComplete: boolean;
  completions: Record<string,string>;
  onComplete: (releaseId: string, completed: boolean) => Promise<void>;
  onAssign: (id: string, date: string) => Promise<boolean>;
  onOpen: (id: string) => void;
};

export function EditorialPlan({ cards, plans, editorial, onOpen, canWrite, canComplete, onAssign, completions, onComplete, productionModules }: Props) {
  const units = new Map(editorial?.plan.units.map(unit => [unit.id, unit]));
  const rows: PlanRelease[] = cards.map(card => {
    const unit = units.get(card.id);
    return {
      moduleId: releaseModuleId(card), id: card.id, title: card.title, date: plans[card.id]?.plannedDate ?? null,
      manualDate: card.plannedDate !== undefined, editable: !card.publication, time: card.scheduleSlot?.time ?? unit?.time, format: releaseFormatLabel(card), status: card.publication ? "Опубликовано" : COLUMN_LABELS[card.column],
      tags: [...new Set([...(card.studioDraft?.tags ?? []), ...card.channels, ...(unit?.subtype ? [unit.subtype] : []), ...card.stageIds.map(id => funnelLabels[id])])],
      open: () => onOpen(card.id),
    };
  });
  const confirmed = usePublishedReels();
  for (const r of confirmed) {
    const index = cards.findIndex(card=>matchesPublication(r,card));
    if (index >= 0) {
      const row = rows[index];
      Object.assign(row, {date:r.date, title:r.title, manualDate:true, editable:false, status:"Опубликовано",
        confirmed:true, tags:Array.from(new Set([...row.tags,"Instagram","@mosarmclub.vibe"]))});
      continue;
    }
    rows.push({id:r.analyticsId,title:r.title,date:r.date,manualDate:true,editable:false,confirmed:true,
      moduleId:"custom-reels",format:"Рилсы",status:"Опубликовано",tags:["Instagram","@mosarmclub.vibe"],
      open:()=>window.location.assign(reportHref(r))});
  }
  for (const item of editorial?.plan.announcements ?? []) {
    rows.push({
      id: announcementReleaseId(item), title: item.title, date: item.date,
      moduleId: releaseModuleId({format:item.format}), format: item.format, status: "Запланировано", tags: [item.channel],
      details: [item.action, item.owner],
    });
  }
  return <>
    {editorial?.status === "stale" && <p role="status" className={styles.notice}>{editorial.message}</p>}
    {editorial && editorial.conflicts.length > 0 && <p role="status" className={styles.notice}>Есть локальные правки к карточкам: {editorial.conflicts.join(", ")}.</p>}
    <ScheduleShell productionModules={productionModules} releases={rows} completions={completions} onComplete={onComplete} canWrite={canWrite} canComplete={canComplete} onAssign={onAssign} />
  </>;
}
