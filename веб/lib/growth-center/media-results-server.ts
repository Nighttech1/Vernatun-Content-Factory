import { promises as fs } from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { readIgToken } from "../analytics/adapters/ig-token";
import { recordAnalyticsEvents } from "./analytics-store";
import { getWorkspaceStore } from "./workspace-store";
import { instagramPostKey, type MediaResults, type MediaResult, type InsightsInterval } from "./media-results";

type Snapshot = Omit<MediaResults, "intervalMinutes">;
const files = () => process.env.GROWTH_WORKSPACE_DATA_DIR || path.join(process.cwd(), "data/local/growth-workspace");
const defaultSnapshot: Snapshot = { records: {}, status: "pending", attemptedAt: null };

async function readFile<T>(name: string, fallback: T): Promise<T> {
  try { return JSON.parse(await fs.readFile(path.join(files(), name), "utf8")) as T; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return fallback;
    throw error;
  }
}
async function atomicWrite(name: string, data: unknown) {
  await fs.mkdir(files(), { recursive: true, mode: 0o700 });
  const destination = path.join(files(), name);
  const temp = destination + "." + randomUUID();
  try {
    await fs.writeFile(temp, JSON.stringify(data), { mode: 0o600, flag: "wx" });
    await fs.rename(temp, destination);
  } finally { await fs.rm(temp, { force: true }); }
}
const account = () => process.env.IG_USER_ID?.trim() ?? "";
const configured = () => Boolean(/^\d+$/.test(account()) && readIgToken());
function snapshotFile() {
  return "instagram-media-" + (/^\d+$/.test(account()) ? account() : "disconnected") + ".json";
}
export const saveInsightsInterval = (minutes: InsightsInterval) => atomicWrite("instagram-interval.json", minutes);
export async function readMediaResults(): Promise<MediaResults> {
  const [snapshot, intervalMinutes] = await Promise.all([
    readFile(snapshotFile(), defaultSnapshot),
    readFile<InsightsInterval>("instagram-interval.json", 60),
  ]);
  return { ...snapshot, status: configured() ? snapshot.status : "unconfigured", intervalMinutes };
}
class GraphError extends Error {
  constructor(readonly denied: boolean, readonly invalidField = false) { super("Instagram unavailable"); }
}
function count(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}
type GraphMedia = { id?: string; caption?:string; comments_count?:number; media_type?: string; media_product_type?: string; timestamp?: string; permalink?: string; like_count?: number; total_views_count?: number; reposts_count?: number; saved_count?: number; sends_count?: number };
type GraphPage = { data: GraphMedia[]; paging?: { next?: string, cursors?: { after?: string } } };

// Never follow provider-supplied absolute URLs or forward a token to a card URL.
export async function collectMediaResults(keys: Set<string>, readPage: (after?: string) => Promise<GraphPage>, measuredAt: string, enrich?: (media: GraphMedia, result: MediaResult) => Promise<void>, discoverLatest = false) {
  const records: Record<string, MediaResult> = Object.create(null);
  const cursors = new Set<string>();
  let cursor: string | undefined;
  const pending = new Set(keys);
  while (pending.size || (discoverLatest && cursor === undefined)) {
    const page = await readPage(cursor);
    if (!Array.isArray(page.data)) throw new GraphError(false);
    for (const media of page.data) {
      const key = media.permalink && instagramPostKey(media.permalink);
      if (!key || records[key]) continue;
      const observedFormat = media.media_type === "CAROUSEL_ALBUM" ? "carousel-engine"
        : media.media_type === "VIDEO" && (media.media_product_type === "REELS" || /\/reels?\//.test(media.permalink || "")) ? "custom-reels" : media.media_type === "IMAGE" && media.timestamp && media.media_product_type!=="STORY" ? "aesthetic-graphics" : undefined;
      if (!pending.has(key) && !(discoverLatest && !cursor && observedFormat && Object.keys(records).length < 12)) continue;
      pending.delete(key);
      const result: MediaResult = { measuredAt, likes: count(media.like_count), views: count(media.total_views_count), reposts: count(media.reposts_count), saves: count(media.saved_count) };
      if (count(media.comments_count)!==null) result.comments = media.comments_count;
      if (media.caption?.trim()) result.title = media.caption.trim().split("\n")[0].slice(0,200);
      if (observedFormat) result.observedFormat = observedFormat;
      if (media.timestamp && Number.isFinite(Date.parse(media.timestamp))) {
        result.publishedDay = new Date(Date.parse(media.timestamp) + 10800000).toISOString().slice(0,10);
      }
      // A provider may expose direct sends independently of reposts and general shares.
      if (count(media.sends_count) !== null) Object.assign(result, { sends: count(media.sends_count) });
      if (enrich) await enrich(media, result);
      records[key] = result;
    }
    if (!page.paging?.next) break;
    cursor = page.paging.cursors?.after;
    if (!cursor || cursors.has(cursor)) throw new GraphError(false);
    cursors.add(cursor);
  }
  return records;
}
type GraphHost = "graph.instagram.com" | "graph.facebook.com";
type Insight = { name?: string; values?: { value?: unknown }[]; total_value?: { value?: unknown } };

export function mediaReader(host: GraphHost, userId: string, version: string, token: string, request = fetch) {
  if (!/^v\d+\.\d+$/.test(version) || !/^\d+$/.test(userId)) throw new GraphError(false);
  async function get<T>(resource: string, params: Record<string, string>): Promise<T> {
    const url = new URL(`https://${host}/${version}/${resource}`);
    url.search = new URLSearchParams(params).toString();
    const response = await request(url, {
      cache: "no-store", redirect: "error", signal: AbortSignal.timeout(12000),
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!response.ok) {
      const error = (await response.json().catch(() => ({}))).error;
      throw new GraphError([401, 403].includes(response.status) || [10, 190, 200].includes(error?.code), error?.code === 100);
    }
    return response.json();
  }
  async function page(after?: string) {
    const params = { fields: "id,permalink,like_count,media_type,media_product_type,timestamp,comments_count,caption", limit: "100", ...(after ? { after } : {}) };
    // Discovery uses fields common to photos, carousels and reels on both hosts.
    try { return await get<GraphPage>(userId + "/media", params); }
    catch (error) {
      if (!(error instanceof GraphError && error.invalidField)) throw error;
      return get<GraphPage>(userId + "/media", { ...params, fields: "id,permalink,like_count" });
    }
  }
  async function enrich(media: GraphMedia, result: MediaResult) {
    if (!media.id || !/^\d+$/.test(media.id)) return;
    if (host === "graph.facebook.com") {
      // These object fields are Facebook Login only. Fetch them on each matched
      // publication so a field rejection on an old version never breaks discovery.
      try {
        const native = await get<GraphMedia>(media.id, { fields: "reposts_count,saved_count" });
        result.reposts = count(native.reposts_count);
        result.saves = count(native.saved_count);
      } catch { /* Keep exact reposts unknown on unsupported media/permission. */ }
    }
    const missing: string[] = [];
    if (result.views === null) missing.push("views");
    if (result.saves === null) missing.push("saved");
    missing.push("shares", "reach");
    const fill = async (names: readonly string[]) => {
      const insights = await get<{ data: Insight[] }>(media.id + "/insights", { metric: names.join(",") });
      for (const item of insights.data ?? []) {
        const value = count(item.values?.[0]?.value ?? item.total_value?.value);
        if (item.name === "views") result.views = value;
        if (item.name === "saved") result.saves = value;
        if (item.name === "shares") result.shares = value;
        if (item.name === "reach") result.reach = value;
      }
    };
    try { await fill(missing); }
    catch (error) {
      // Some older posts reject one metric in a list. Retry the requested metrics individually
      // only for an invalid parameter, never on quota/network/auth errors.
      if (error instanceof GraphError && error.invalidField && missing.length > 1) {
        for (const name of missing) {
          try { await fill([name]); } catch { /* Other fields keep their actual measurements. */ }
        }
      }
    }
  }
  async function username() {
    const profile = await get<{username?:string}>(userId, {fields:"username"});
    return profile.username?.toLowerCase();
  }
  return { page, enrich, username };
}

async function synchronize() {
  if (!configured()) return;
  const { intervalMinutes, attemptedAt, records, username } = await readMediaResults();
  const now = new Date();
  if (attemptedAt && now.getTime() - Date.parse(attemptedAt) < intervalMinutes * 60000) return;
  const stamp = now.toISOString();
  try {
    const workspace = await getWorkspaceStore().read();
    const keys = new Set<string>();
    const published = new Map<string,string>();
    for (const card of workspace.cards) {
      const key = card.publication && instagramPostKey(card.publication.url);
      if (key && card.publication) { keys.add(key); published.set(key, card.publication.publishedAt); }
    }
    const host = process.env.IG_GRAPH_HOST === "graph.instagram.com" ? "graph.instagram.com" : "graph.facebook.com";
    const reader = mediaReader(host, account(), process.env.IG_GRAPH_VERSION || "v27.0", readIgToken()!);
    const verified = await reader.username();
    if (verified !== "mosarmclub.vibe") throw new GraphError(true);
    const next = await collectMediaResults(keys, reader.page, stamp, reader.enrich, true);
    const observations = Object.entries(next).flatMap(([contentId, item]) => {
      const metrics = Object.fromEntries((["views","likes","saves","shares","sends","reposts","reach","comments"] as const)
        .flatMap(name => typeof item[name] === "number" ? [[name,item[name]]] : []));
      if (!Object.keys(metrics).length) return [];
      const id = createHash("sha256").update(account() + "/" + contentId + "/" + item.measuredAt).digest("hex");
      return [{id, at:item.measuredAt, kind:"mediaSnapshot", contentId,
        observedFormat:item.observedFormat, publishedDay:item.publishedDay ?? published.get(contentId), metrics}];
    });
    for (let i=0; i<observations.length; i+=100)
      await recordAnalyticsEvents("instagram", observations.slice(i,i+100));
    await atomicWrite(snapshotFile(), { status: "ready", username:verified, attemptedAt: stamp, records: username===verified ? {...records,...next} : next });
  } catch (error) {
    await atomicWrite(snapshotFile(), { status: error instanceof GraphError && error.denied ? "forbidden" : "unavailable", attemptedAt: stamp, records, username });
  }
}

let timer: ReturnType<typeof setInterval> | undefined;
let inProgress = false;
export function startMediaResultsScheduler() {
  if (timer) return;
  const tick = async () => {
    if (inProgress) return;
    inProgress = true;
    try { await synchronize(); }
    catch { /* Keep the last complete measurement on storage failure. */ }
    finally { inProgress = false; }
  };
  void tick();
  timer = setInterval(tick, 60000);
  timer.unref();
}

// Public observations use the same immutable store and per-metric chronology
// as owner insights. A replay after restart is idempotent.
export async function persistPublicVibe() {
  const {publicVibe} = await import("./vibe-public");
  const {measuredAt,posts} = publicVibe();
  const seen = new Set<string>();
  const events = posts.flatMap(post => {
    if (seen.has(post.code) || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(post.code)) return [];
    seen.add(post.code);
    const at = post.measuredAt ?? measuredAt;
    return ([
      ["likes",post.likes,at],["comments",post.comments,at],["publicViews",post.views,post.viewsAt ?? at],
    ] as const).flatMap(([name,value,stamp])=>{
      if (count(value)===null) return [];
      const id = createHash("sha256").update(["vibe-public",post.code,name,stamp].join("/")).digest("hex");
      return [{id,at:stamp,kind:"mediaSnapshot",contentId:post.code,
        observedFormat:post.moduleId,publishedDay:post.date,metrics:{[name]:value}}];
    });
  });
  for (let i=0;i<events.length;i+=100) await recordAnalyticsEvents("instagram",events.slice(i,i+100));
}
