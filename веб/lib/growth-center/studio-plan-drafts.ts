import { isDeepStrictEqual } from "node:util";
import { displayFormats } from "../studio-production/display-catalog";
import { listProductionPlanDrafts } from "../studio-production/server";
import type { DraftApi } from "../db/sprint8-mappers";
import { listDrafts } from "../db/drafts-repository";
import { listScheduleSlots } from "../db/schedule-repository";
import { SEED_ADMIN_USER_ID } from "../db/actor";
import type { WorkspaceCard } from "./workspace-model";

export type StudioPlanDraft = {
  id: string;
  title: string;
  moduleId: string;
  format: string;
  tags?: string[];
  slotDate?: string | null;
};

export type StudioDraftSnapshot = { drafts: StudioPlanDraft[]; incomplete: boolean };
const validId = /^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/;

// Exact outputs documented by the useful-smoke-51-1-17 and layered-html-pipeline reports.
// Other drafts generated from the same sheet are ordinary production drafts.
const sheetSmokeRuns = new Set([
  "sheet_496b194d561a406d", "sheet_0af56f7a68fa48d1",
  "sheet_87bac88721ec4409", "sheet_f49f4cfa0ddb4dbf",
]);

export function isLegacyPlanFixture(draft: DraftApi, hasSlot: boolean) {
  if (hasSlot || draft.status !== "unpublished" || draft.moduleId !== "carousel-engine" ||
      draft.createdAt !== draft.updatedAt || draft.contentJobId) return false;
  if (draft.sourceCompetitorId === "vernatun-smoke") {
    // seed-vernatun-smoke-drafts.ts and run-wave2-mode-a.ts
    return /^vernatun-smoke-[1-4]-[AB]$/.test(draft.id) || /^vernatun-a-wave2-[12]$/.test(draft.id);
  }
  if (!Array.isArray(draft.slides)) return false;
  const run = draft.id.replace(/^draft_correct_/, "");
  if (sheetSmokeRuns.has(run) && draft.id === "draft_correct_" + run) {
    return draft.slides.some(slide => typeof slide?.imageUrl === "string" && slide.imageUrl.startsWith("/generated/carousel/" + run + "/"));
  }
  // live-gen-e2e-carousel.ts and live-gen-s54-anchor-bakeoff.ts write these fixed IDs.
  if (!/^draft-(?:e2e-[ab]|s54-[abc])$/.test(draft.id)) return false;
  const demoRun = draft.id.slice("draft-".length);
  return draft.slides.some(slide => typeof slide?.imageUrl === "string" && slide.imageUrl.startsWith("/generated/carousel/" + demoRun + "-"));
}

export async function isStudioScheduledPost(postId: string) {
  const userId = process.env.CF_DEV_USER_ID || SEED_ADMIN_USER_ID;
  const slots = await listScheduleSlots({userId});
  return slots.some(slot => slot.postId === postId);
}

export async function readStudioPlanDrafts(): Promise<StudioDraftSnapshot> {
  // Existing per-owner storage is scoped to the factory's configured shared owner.
  const owner = process.env.CF_DEV_USER_ID || SEED_ADMIN_USER_ID;
  const [formats, production, legacy, slots] = await Promise.allSettled([
    displayFormats(), listProductionPlanDrafts(), listDrafts({userId: owner}), listScheduleSlots({userId: owner}),
  ]);
  const incomplete = [formats, production, legacy, slots].some(result => result.status === "rejected");
  const labels = new Map<string, string>();
  if (formats.status === "fulfilled") {
    for (const format of formats.value) {
      for (const id of [format.id, ...format.moduleIds]) labels.set(id, format.label);
    }
  }
  const slotDates = new Map<string, string>();
  if (slots.status === "fulfilled") {
    for (const slot of slots.value) {
      const moscowTime = Date.parse(slot.startsAt) + 3 * 3600000;
      if (Number.isFinite(moscowTime)) slotDates.set(slot.postId, new Date(moscowTime).toISOString().slice(0,10));
    }
  }
  const rows = new Map<string, StudioPlanDraft>();
  function add(id: string, moduleId: string, title: string, tags?: string[]) {
    if (!validId.test(id) || !validId.test(moduleId) || !title.trim()) return;
    rows.set(id, {
      id, moduleId, title: title.trim().slice(0, 4000), format: labels.get(moduleId) ?? moduleId,
      ...(tags && {tags}),
      ...(slots.status === "fulfilled" && {slotDate: slotDates.get(id) ?? null}),
    });
  }
  if (legacy.status === "fulfilled") {
    for (const draft of legacy.value) {
      if (!isLegacyPlanFixture(draft, slotDates.has(draft.id))) add(draft.id, draft.moduleId, draft.title);
    }
  }
  if (production.status === "fulfilled") {
    for (const draft of production.value) add(draft.id, draft.format, draft.title, draft.tags);
  }
  return { drafts: Array.from(rows.values()), incomplete };
}

export function reconcileStudioDrafts(cards: WorkspaceCard[], drafts: StudioPlanDraft[]) {
  const existing = new Map(cards.map(card => [card.id, card]));
  let order = cards.reduce((max, card) => card.column === "task" ? Math.max(max, card.order + 1) : max, 0);
  let changed = false;
  for (const draft of drafts) {
    const card = existing.get(draft.id);
    const source = {
      ...card?.studioDraft,
      moduleId: draft.moduleId,
      sourceTitle: draft.title,
      ...(draft.slotDate !== undefined && {slotDate: draft.slotDate}),
      ...(draft.tags && {tags: draft.tags}),
    };
    if (card) {
      if (!card.studioDraft) continue;
      const format = draft.format === draft.moduleId ? card.format : draft.format;
      if (isDeepStrictEqual(source, card.studioDraft) && format === card.format) continue;
      if (card.title === card.studioDraft.sourceTitle) card.title = draft.title;
      card.studioDraft = source;
      card.format = format;
    } else {
      const added: WorkspaceCard = {
        id: draft.id, title: draft.title, format: draft.format, studioDraft: source,
        channels: [], stageIds: [], column: "task", order: order++, briefPath: "", script: null, shots: [],
        origin: {url: null, evidence: "unverified", observedAt: null, note: ""},
        departmentDecision: {status: "pending", at: null, note: ""}, publication: null,
      };
      cards.push(added);
      existing.set(added.id, added);
    }
    changed = true;
  }
  return changed;
}
