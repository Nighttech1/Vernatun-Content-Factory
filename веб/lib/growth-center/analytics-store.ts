import { createHash, timingSafeEqual } from "node:crypto";
import { execFile } from "node:child_process";
import path from "node:path";
import { z } from "zod";
import { currentAnalyticsMonth, isAnalyticsMonth, type AnalyticsSource, type GrowthAnalytics } from "./analytics-model";
import { countsSchema, moscowWeekKey } from "./workspace-model";

export class AnalyticsError extends Error {
  constructor(public code: string, public status = 400) { super(code); }
}

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,159}$/);
const card = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/);
const at = z.string().datetime({ offset: true }).transform(value => new Date(value).toISOString());
const common = { id, at };
const person = { ...common, personId: id, contentId: card.optional() };
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER / 2);
const metrics = z.object({
  publicViews: count.optional(), reach: count.optional(), sends: count.optional(), reposts: count.optional(),
  views: count.optional(), likes: count.optional(), shares: count.optional(), saves: count.optional(),
  comments: count.optional(), watchSeconds: count.optional(), watchedViews: count.optional(),
}).strict().refine(value => Object.keys(value).length > 0 &&
  (value.watchSeconds === undefined) === (value.watchedViews === undefined) &&
  !(value.watchedViews === 0 && value.watchSeconds), "invalid_media_metrics");
const periodKey = { period: z.enum(["day", "week", "month"]), key: z.string().max(10) };
const input = z.discriminatedUnion("kind", [
  z.object({ ...common, ...periodKey, kind: z.literal("mediaPeriod"), contentId: card, metrics }).strict(),
  z.object({ ...common, kind: z.literal("mediaSnapshot"), contentId: card, observedFormat: z.enum(["custom-reels","carousel-engine","aesthetic-graphics"]).optional(), publishedDay: z.string().regex(/^20\d{2}-\d\d-\d\d$/).optional(), metrics }).strict(),
  z.object({ ...person, kind: z.literal("visit") }).strict(),
  z.object({ ...person, kind: z.literal("inquiry") }).strict(),
  z.object({ ...person, kind: z.literal("referral"), contentId: card }).strict(),
  z.object({ ...person, kind: z.literal("registration") }).strict(),
  z.object({ ...person, kind: z.literal("attendance"), visitNumber: z.number().int().min(1).max(100000).optional() }).strict(),
  z.object({ ...common, ...periodKey, kind: z.literal("reach"), value: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER / 2) }).strict(),
]);
const permitted: Record<AnalyticsSource, readonly string[]> = {
  site: ["visit", "inquiry"], bot: ["registration", "attendance"], instagram: ["inquiry", "reach", "referral", "mediaPeriod", "mediaSnapshot"],
  youtube: ["mediaPeriod","mediaSnapshot"], telegram: ["mediaPeriod","mediaSnapshot"],
};
const SOURCE_KEYS = { site: "GROWTH_SITE_EVENT_SECRET", instagram: "GROWTH_INSTAGRAM_EVENT_SECRET", bot: "GROWTH_BOT_EVENT_SECRET", youtube: "GROWTH_YOUTUBE_EVENT_SECRET", telegram: "GROWTH_TELEGRAM_EVENT_SECRET" } as const;
export const batchEnvelope = z.object({ source: z.enum(["site", "instagram", "bot", "youtube", "telegram"]), events: z.array(z.unknown()).min(1).max(100) }).strict();

export function authorizedEventSource(header: string | null, env: Record<string, string | undefined> = process.env): AnalyticsSource {
  const credential = header?.match(/^Bearer ([^\s]{32,1024})$/i)?.[1];
  if (!credential) throw new AnalyticsError("invalid_credentials", 401);
  const hash = (value: string) => createHash("sha256").update(value).digest();
  const presented = hash(credential);
  const matches = (Object.keys(SOURCE_KEYS) as AnalyticsSource[]).filter(source => {
    const expected = env[SOURCE_KEYS[source]];
    return expected && expected.length >= 32 && timingSafeEqual(hash(expected), presented);
  });
  if (matches.length !== 1) throw new AnalyticsError("invalid_credentials", 401);
  return matches[0];
}

function storage<T>(operation: object, directory?: string): Promise<T> {
  const root = directory ?? process.env.GROWTH_WORKSPACE_DATA_DIR ?? path.join(process.cwd(), "data", "local", "growth-workspace");
  if (!path.isAbsolute(root)) throw new AnalyticsError("storage_not_configured", 503);
  return new Promise((resolve, reject) => {
    const child = execFile("python3", [path.join(process.cwd(), "scripts", "growth-analytics-store.py"), path.join(root, "analytics", "events.sqlite3")], {
      timeout: 30000, maxBuffer: 8 * 1024 * 1024,
    }, (error, stdout) => {
      if (error) { reject(new AnalyticsError("analytics_storage_unavailable", 503)); return; }
      try {
        const data = JSON.parse(stdout);
        if (data.error === "idempotency_conflict" || data.error === "monthly_revision_conflict") reject(new AnalyticsError(data.error, 409));
        else resolve(data);
      } catch { reject(new AnalyticsError("analytics_storage_unavailable", 503)); }
    });
    child.stdin?.on("error", () => { /* execFile reports a failed child. */ });
    child.stdin?.end(JSON.stringify(operation));
  });
}

export async function recordAnalyticsEvents(source: AnalyticsSource, events: readonly unknown[], directory?: string, now = new Date()) {
  const parsed = z.array(input).min(1).max(100).safeParse(events);
  if (!parsed.success) throw new AnalyticsError("invalid_events", 422);
  const records = parsed.data.map(event => {
    const date = new Date(event.at);
    const localDay = new Date(+date + 3 * 3600000).toISOString().slice(0, 10);
    if (!isAnalyticsMonth(localDay.slice(0, 7)) || +date > +now + 300000 || !permitted[source].includes(event.kind))
      throw new AnalyticsError("invalid_source_event", 422);
    if (event.kind === "mediaSnapshot" && event.observedFormat && source !== "instagram")
      throw new AnalyticsError("invalid_source_event", 422);
    if (event.kind === "mediaSnapshot" && event.publishedDay) {
      const publication = new Date(event.publishedDay + "T12:00Z");
      if (!Number.isFinite(+publication) || publication.toISOString().slice(0,10) !== event.publishedDay || event.publishedDay > localDay)
        throw new AnalyticsError("invalid_publication_date", 422);
    }
    if (event.kind === "reach" || event.kind === "mediaPeriod") {
      const startDay = event.period === "month" ? event.key + "-01" : event.key;
      const start = new Date(startDay + "T12:00:00Z");
      const validKey = event.period === "month" ? isAnalyticsMonth(event.key)
        : /^20\d{2}-\d\d-\d\d$/.test(event.key) && Number.isFinite(+start) &&
          start.toISOString().slice(0, 10) === event.key && (event.period !== "week" || start.getUTCDay() === 1);
      if (!validKey || localDay < startDay)
        throw new AnalyticsError("invalid_reach_period", 422);
    }
    const digest = createHash("sha256").update(JSON.stringify(event)).digest("hex");
    const identity = "personId" in event ? (event.personId.startsWith("member:") ? event.personId : source + ":" + event.personId) : undefined;
    return { ...event, person: identity, digest, month: localDay.slice(0, 7), week: moscowWeekKey(date) };
  });
  const result = await storage<{ accepted: number; replayed: number }>(
    { op: "write", source, received: now.toISOString(), events: records }, directory
  );
  if (!directory && result.accepted) recentReports.clear();
  return result;
}

const monthlyFact = z.object({
  month: z.string().refine(isAnalyticsMonth),
  counts: countsSchema.refine(counts => Object.values(counts).every(value => value !== null)),
  expectedRevision: z.number().int().nonnegative().safe(),
}).strict();

/** Club-wide reported totals, stored independently of attributable events. */
export async function saveMonthlyFact(input: unknown, directory?: string, now = new Date()) {
  const parsed = monthlyFact.safeParse(input);
  if (!parsed.success || parsed.data.month > currentAnalyticsMonth(now)) {
    throw new AnalyticsError("invalid_monthly_fact", 422);
  }
  const result = await storage<{ revision: number; recordedAt: string }>(
    { op: "monthlyFact", ...parsed.data, received: now.toISOString() }, directory,
  );
  if (!directory) recentReports.clear();
  return result;
}

export async function archiveClosedAnalyticsMonths(directory?: string, now = new Date()) {
  const result = await storage<{ changed: number }>({ op: "archiveClosedMonths", received: now.toISOString() }, directory);
  if (!directory && result.changed) recentReports.clear();
  return result;
}

let archiveTimer: ReturnType<typeof setInterval> | undefined;

export function startMonthlyAnalyticsArchive() {
  if (archiveTimer) return;
  let completedMonth = "";
  let running = false;
  const tick = async () => {
    const now = new Date();
    const month = currentAnalyticsMonth(now);
    if (running || completedMonth === month) return;
    running = true;
    try {
      await archiveClosedAnalyticsMonths(undefined, now);
      completedMonth = month;
    } catch {
      // Retry on the next tick. Startup also catches up after VPS downtime.
      console.error("[growth] Не удалось сохранить итоги закрытых месяцев");
    } finally {
      running = false;
    }
  };
  void tick();
  archiveTimer = setInterval(() => void tick(), 60000);
  archiveTimer.unref();
}

// Multiple open dashboards share the same short-lived aggregate. All retained values
// are anonymous aggregates; the private SQLite file remains the source of truth.
const recentReports = new Map<string, { expires: number; response: Promise<GrowthAnalytics> }>();
let activeReports = 0;

export function analyticsReport(month: string, directory?: string, module = "all", formats: Record<string, string> = {}, aliases: Record<string,string> = {}) {
  if (!isAnalyticsMonth(month)) throw new AnalyticsError("invalid_month");
  const query = { op: "read", month, module: module === "custom-clips-to-reels" ? "custom-reels" : module, formats, aliases };
  if (directory) return storage<GrowthAnalytics>(query, directory);
  const key = month + "/" + module;
  const now = Date.now();
  const cached = recentReports.get(key);
  if (cached && cached.expires > now) return cached.response;
  if (activeReports >= 6) throw new AnalyticsError("analytics_busy", 503);
  activeReports++;
  const response: Promise<GrowthAnalytics> = Promise.resolve().then(() => storage<GrowthAnalytics>(query))
    .catch(error => {
      if (recentReports.get(key)?.response === response) recentReports.delete(key);
      throw error;
    })
    .finally(() => { activeReports--; });
  for (const [key, entry] of recentReports)
    if (entry.expires <= now || recentReports.size >= 24) recentReports.delete(key);
  recentReports.set(key, { expires: now + 10000, response });
  return response;
}

/** One real snapshot per publication, from the seventh Moscow calendar day after publication. */
export async function readWeekOldReelMeasurements(publications:Record<string,string>, directory?:string) {
  if (!Object.keys(publications).length) return {};
  return storage<Record<string, import("../studio-production/intelligence-outcome-model").Measured>>(
    {op:"weekOldReels", publications}, directory,
  );
}

export function readConfirmedReels(publications: Record<string,string>) {
  return storage<Record<string, {measuredAt:string; measuredAtByField:Record<string,string>; publicViews?:number; reach?:number; sends?:number; views?:number; shares?:number; likes?:number; comments?:number; saves?:number; reposts?:number}>>(
    {op:"confirmedReels", publications}
  );
}
