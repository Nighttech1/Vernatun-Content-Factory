import { readIgToken } from "../analytics/adapters/ig-token";
import { recordAnalyticsEvents } from "./analytics-store";
import { reachWindows } from "./instagram-source";

export async function syncInstagramReach(now = new Date()) {
  const token = readIgToken();
  const account = process.env.IG_USER_ID ?? "";
  if (!token || !/^\d+$/.test(account)) return;
  const version = process.env.IG_GRAPH_VERSION ?? "v27.0";
  const host = process.env.IG_GRAPH_HOST ?? "graph.facebook.com";
  if (!/^v\d+\.\d+$/.test(version) || !["graph.facebook.com", "graph.instagram.com"].includes(host)) return;

  for (const range of reachWindows(now)) {
    const url = new URL(`https://${host}/${version}/${account}/insights`);
    url.search = new URLSearchParams({
      metric: "reach", period: "day", metric_type: "total_value",
      since: String(Math.floor(range.since / 1000)), until: String(Math.floor(range.until / 1000)),
    }).toString();
    const response = await fetch(url, {
      headers: { Authorization: "Bearer " + token }, signal: AbortSignal.timeout(12000),
      cache: "no-store", redirect: "error",
    });
    if (response.status === 401 || response.status === 403 || response.status === 429) return;
    if (!response.ok) continue;
    const result = await response.json() as { data?: { name: string; total_value?: { value: unknown } }[] };
    // Reach counts unique accounts for this entire range. Daily reach values cannot be summed.
    const value = result.data?.find(row => row.name === "reach")?.total_value?.value;
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) continue;
    await recordAnalyticsEvents("instagram", [{
      id: `reach:${range.period}:${range.key}:${now.getTime()}`, kind: "reach",
      period: range.period, key: range.key, at: now.toISOString(), value,
    }]);
  }
}

let timer: ReturnType<typeof setInterval> | undefined;
export function startInstagramReachScheduler() {
  if (timer || !readIgToken() || !process.env.IG_USER_ID || process.env.NODE_ENV !== "production") return;
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try { await syncInstagramReach(); }
    catch { console.warn("Не удалось обновить охват Instagram, следующая попытка через час."); }
    finally { running = false; }
  };
  void tick();
  timer = setInterval(() => { void tick(); }, 3600000);
  timer.unref();
}
