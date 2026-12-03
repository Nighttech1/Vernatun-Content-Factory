import { MESH_PIPELINE_LABELS, isMeshPipelineId } from "@/lib/mesh-roles";
import type { ScheduleAutofillRule } from "@/lib/settings/schedule-autofill";
import { releaseModuleId } from "./release-format";
import type { WorkspaceCard } from "./workspace-model";

const weekdays = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

function applies(rule: ScheduleAutofillRule, weekday: number) {
  return rule.frequency === "every_day" || rule.frequency === "every_" + weekdays[weekday] ||
    rule.frequency === "weekdays" && weekday > 0 && weekday < 6;
}

type PlannedDate = {date:string | null; time?:string};
function channelKey(name: string) {
  const value = name.toLowerCase();
  if (/^(?:ig\b|instagram|инстаграм)/.test(value)) return "instagram";
  if (/^(?:tg\b|telegram|телеграм)/.test(value)) return "telegram";
  if (/^(?:yt\b|youtube|ютуб)/.test(value)) return "youtube";
  if (/^(?:site\b|website|сайт)/.test(value)) return "website";
  return value;
}

/** Called under the workspace lock, including the standalone server's minute tick. */
export function reconcileRuleSchedule(cards: WorkspaceCard[], rules: ScheduleAutofillRule[], completions: Record<string, string>, now: Date, plans: Map<string,PlannedDate> = new Map()) {
  const today = new Date(now.getTime() + 3 * 3600_000).toISOString().slice(0, 10);
  const start = new Date(today + "T00:00:00Z");
  const end = Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 2, 1);
  const expected = new Set<string>();
  const byId = new Map(cards.map(card => [card.id, card]));
  // One dated real material can fill one slot per channel. A manually cleared date wins.
  const booked = new Map<string, {channels:string[]; time?:string; filled:Set<string>}[]>();
  for (const card of cards) {
    if (card.scheduleSlot) continue;
    const plan = plans.get(card.id);
    const date = card.plannedDate !== undefined ? card.plannedDate : card.studioDraft?.slotDate ?? plan?.date;
    if (!date || date < today) continue;
    const key = date + "/" + releaseModuleId(card);
    const entries = booked.get(key) ?? [];
    entries.push({channels:card.channels.map(channelKey), time:plan?.time, filled:new Set()});
    booked.set(key, entries);
  }
  let changed = false;
  for (const rule of rules) {
    if (!rule.enabled) continue;
    for (let time = start.getTime(); time < end; time += 86400_000) {
      const day = new Date(time);
      if (!applies(rule, day.getUTCDay())) continue;
      const date = day.toISOString().slice(0, 10);
      const id = `rule-slot-${rule.id}-${date}`;
      const title = isMeshPipelineId(rule.contentTypeId) ? MESH_PIPELINE_LABELS[rule.contentTypeId] : "Публикация";
      const channel = rule.platformLabel || rule.platformId;
      const data = { ruleId: rule.id, date, time: rule.time };
      const existing = byId.get(id);
      const channelId = channelKey(rule.platformId);
      const channelLabel = channelKey(channel);
      const reservation = booked.get(date + "/" + rule.contentTypeId)?.find(entry =>
        (!entry.time || entry.time === rule.time) && !entry.filled.has(rule.platformId) &&
        (!entry.channels.length || entry.channels.includes(channelId) || entry.channels.includes(channelLabel)));
      if (reservation && !existing?.scheduleSlot?.manual && !completions[id]) {
        reservation.filled.add(rule.platformId);
        continue;
      }
      expected.add(id);
      if (!existing) {
        cards.push({ id, title, format: rule.contentTypeId, channels: [channel], stageIds: [], column: "task",
          order: cards.length, briefPath: "", scheduleSlot: data, script: null, shots: [],
          origin: {url:null, evidence:"unverified", observedAt:null, note:"Слот по правилу расписания."},
          departmentDecision: {status:"pending", note:"", at:null}, publication:null });
        changed = true;
      } else if (existing.scheduleSlot && !existing.scheduleSlot.manual && !completions[id]) {
        if (existing.scheduleSlot.inactive || existing.scheduleSlot.time !== rule.time || existing.format !== rule.contentTypeId ||
            existing.channels[0] !== channel || existing.title !== title) {
          Object.assign(existing, {title, format:rule.contentTypeId, channels:[channel], scheduleSlot:data});
          changed = true;
        }
      }
    }
  }
  for (const card of cards) {
    const slot = card.scheduleSlot;
    if (slot && slot.date >= today && !expected.has(card.id) && !slot.manual && !slot.inactive && !completions[card.id]) {
      slot.inactive = true;
      changed = true;
    }
  }
  return changed;
}
