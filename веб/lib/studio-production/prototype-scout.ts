import { readFile } from "node:fs/promises";
import path from "node:path";
import { readScoutSnapshot } from "@/lib/studio/scout-snapshot-store";

export type ScoutedPrototype = {
  url: string; caption?: string; coverUrl?: string; visualObservedAt?: string; title?: string; tags?: string[]; author?: string; views?: number; likes?: number; comments?: number;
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
  const [rows, publicMetrics] = await Promise.all([
    read("reel-prototypes.json").catch(() => null),
    read("public-metrics.json").catch(() => null),
  ]);
  const fresh: ScoutedPrototype[] = Array.isArray(rows)
    ? rows.slice(0, 200).filter(row => row && typeof row.url === "string" && date(row.discoveredAt))
    : [];
  // The worker selects the edition. Refresh only display metadata for its exact
  // published code/author pairs, also for editions selected before cover capture.
  const snapshot = publicMetrics as { cards?: unknown; visuals?: unknown; observedAt?: string; version?: number } | null;
  const observed = date(snapshot?.observedAt);
  if (snapshot?.version === 1 && observed && Date.parse(observed) <= Date.now() && Array.isArray(snapshot.cards)) {
    const mediaRows = [...snapshot.cards.slice(0, 200), ...(Array.isArray(snapshot.visuals) ? snapshot.visuals.slice(0, 12) : [])];
    const byCode = new Map(mediaRows.filter(card =>
      card && typeof card.code === "string" && typeof card.author === "string" &&
      card.sourceUrl === "https://picmany.com/" + card.author).map(card => [card.code, card]));
    for (const item of fresh) {
      const code = /^https:\/\/(?:www\.)?instagram\.com\/reels?\/([a-z0-9_-]+)\/?$/i.exec(item.url)?.[1];
      const media = code && byCode.get(code);
      if (item.metricSource !== "picmany" || !media || media.author !== item.author ||
          (item.visualObservedAt && Date.parse(item.visualObservedAt) > Date.parse(observed))) continue;
      if (typeof media.coverUrl === "string") item.coverUrl = media.coverUrl;
      if (typeof media.caption === "string") item.caption = media.caption;
      item.visualObservedAt = observed;
    }
  }
  // Preserve links from the existing trusted Reels feed. Carousel/QA fixtures cannot enter the library.
  const old = readScoutSnapshot("custom-reels");
  const legacy: ScoutedPrototype[] = [];
  if (old && date(old.updatedAt)) {
    for (const post of old.competitors.slice(0, 200)) {
      if (!post || post.source !== "competitor" || post.sourceMode !== "live" || post.mediaType !== "VIDEO"
        || !post.permalink || !/^https:\/\/(?:www\.)?instagram\.com\/reels?\/[A-Za-z0-9_-]+\/?(?:\?.*)?$/.test(post.permalink)
        || (typeof post.username === "string" && post.username.toLowerCase() === "mosarmclub")) continue;
      // Older feed mappers use 0 for unavailable counters as well as actual zero.
      const recorded = (value?: number) => value && Number.isSafeInteger(value) && value > 0 ? value : undefined;
      legacy.push({url: post.permalink, title: post.title, coverUrl: post.thumbUrl, caption: post.description,
        sends: post.reelMetrics?.sends ?? undefined, tags: post.topicTags, author: post.username,
        views: recorded(post.metrics?.views), likes: recorded(post.metrics?.likes), comments: recorded(post.metrics?.comments),
        shares: recorded(post.metrics?.shares), saves: recorded(post.metrics?.saves), metricsObservedAt: old.updatedAt,
        metricSource: "legacy", discoveredAt: old.updatedAt});
    }
  }
  return [...fresh, ...legacy].slice(0, 200);
}

export async function getPrototypeScoutStatus(): Promise<PrototypeScoutStatus> {
  const row = await read("status.json").catch(() => ({status:"unavailable"})) as Partial<PrototypeScoutStatus> | null;
  const status = row && states.includes(row.status!) ? row.status! : row ? "unavailable" : "waiting";
  return {status, lastAttemptAt:date(row?.lastAttemptAt), lastSuccessAt:date(row?.lastSuccessAt),
    nextRunAt:date(row?.nextRunAt), slotAt:date(row?.slotAt),
    deliveredCount: typeof row?.deliveredCount === "number" && Number.isInteger(row.deliveredCount)
      && row.deliveredCount >= 0 && row.deliveredCount <= 3 ? row.deliveredCount : null};
}
