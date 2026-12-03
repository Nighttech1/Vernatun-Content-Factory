import { readFile } from "node:fs/promises";
import path from "node:path";

export type ScoutedPrototype = {
  url: string; caption?: string; coverUrl?: string; visualObservedAt?: string; title?: string; tags?: string[]; author?: string; views?: number; likes?: number; comments?: number;
  comparison?: {version: number; author: string; sampleSize: number; medianViews: number; medianLikes: number};
  shares?: number; saves?: number; sends?: number; metricSource?: string; metricSourceUrl?: string; metricsObservedAt?: string; publishedAt?: string; discoveredAt: string;
};
const states = ["waiting", "running", "ready", "partial", "empty", "auth_required", "quota", "unavailable"] as const;
export type PrototypeScoutStatus = {
  status: (typeof states)[number]; lastAttemptAt: string | null; lastSuccessAt: string | null; nextRunAt: string | null;
  slotAt: string | null; deliveredCount: number | null;
};
const date = (value: unknown) => typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : null;
async function read(name: string): Promise<unknown> {
  const folder = path.join(process.env.STUDIO_PRODUCTION_ROOT || "/var/lib/vernatun-content", "scout");
  try { return JSON.parse(await readFile(path.join(folder, name), "utf8")); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function getScoutedPrototypes(): Promise<ScoutedPrototype[]> {
  // A malformed or temporarily unavailable snapshot must not block manual references.
  const rows = await read("reel-prototypes.json").catch(() => null);
  return Array.isArray(rows) ? rows.slice(0, 2000).filter(row => row && typeof row.url === "string" && date(row.discoveredAt)) : [];
}

export async function getPrototypeScoutStatus(): Promise<PrototypeScoutStatus> {
  const row = await read("status.json").catch(() => ({status:"unavailable"})) as Partial<PrototypeScoutStatus> | null;
  const status = row && states.includes(row.status!) ? row.status! : row ? "unavailable" : "waiting";
  return {status, lastAttemptAt:date(row?.lastAttemptAt), lastSuccessAt:date(row?.lastSuccessAt),
    nextRunAt:date(row?.nextRunAt), slotAt:date(row?.slotAt),
    deliveredCount: typeof row?.deliveredCount === "number" && Number.isInteger(row.deliveredCount)
      && row.deliveredCount >= 0  ? row.deliveredCount : null};
}
