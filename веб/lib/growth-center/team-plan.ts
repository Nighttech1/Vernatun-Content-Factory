import type { WorkspaceView } from './workspace-model'
import { getGrowthCenterData } from './server'

// Use the same active IDs and explicit date overrides as ContentPlan.
// A cleared date must not fall back to the original slot.
export function teamPlan(view:Pick<WorkspaceView,'cards'|'activeCardIds'|'editorial'|'preparedDetails'|'releaseCompletions'>) {
  const active=new Set(view.activeCardIds)
  const dates=new Map<string,string|null>(getGrowthCenterData().content.map(c=>[c.id,c.plannedDate]))
  for (const [id,item] of Object.entries(view.preparedDetails ?? {})) dates.set(id,item.brief.plannedDate)
  for (const unit of view.editorial?.plan.units ?? []) dates.set(unit.id,unit.date)
  return view.cards.filter(c=>active.has(c.id) && !view.releaseCompletions?.[c.id] && !c.scheduleSlot?.inactive)
    .map(c=>({...c, plannedDate:c.plannedDate!==undefined ? c.plannedDate :
      c.studioDraft?.slotDate ?? c.scheduleSlot?.date ?? dates.get(c.id) ?? null}))
}
