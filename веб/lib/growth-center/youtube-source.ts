import { recordAnalyticsEvents } from "./analytics-store";
import { releaseModuleId } from "./release-format";
import { getWorkspaceStore } from "./workspace-store";

export function youtubeVideoId(input: string): string | null {
  try {
    const url = new URL(input);
    if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
    let id: string | null | undefined;
    if (url.hostname === "youtu.be") id = /^\/([^/]+)\/?$/.exec(url.pathname)?.[1];
    else if (["youtube.com", "www.youtube.com", "m.youtube.com"].includes(url.hostname)) {
      id = url.pathname === "/watch" ? url.searchParams.get("v") : /^\/(?:shorts|live|embed)\/([^/]+)\/?$/.exec(url.pathname)?.[1];
    }
    return id && /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

type YouTubeVideo = {
  id?: string;
  snippet?: { publishedAt?: string };
  statistics?: { viewCount?: string; likeCount?: string; commentCount?: string };
};

export function youtubeSnapshot(video: YouTubeVideo, contentId: string, stamp: Date) {
  if (!video.statistics || !video.snippet?.publishedAt) return null;
  const published = Date.parse(video.snippet.publishedAt);
  if (!Number.isFinite(published) || published > stamp.getTime()) return null;
  const metrics: {views?: number; likes?: number; comments?: number} = {};
  const fields = {views: "viewCount", likes: "likeCount", comments: "commentCount"} as const;
  for (const field of ["views", "likes", "comments"] as const) {
    const value = video.statistics[fields[field]];
    if (typeof value === "string" && /^\d+$/.test(value) && Number.isSafeInteger(Number(value))) metrics[field] = Number(value);
  }
  if (!Object.keys(metrics).length) return null;
  return {
    id: `yt:${video.id}:${stamp.getTime()}`, kind: "mediaSnapshot", at: stamp.toISOString(), contentId,
    publishedDay: new Date(published + 3 * 3600000).toISOString().slice(0, 10), metrics,
  };
}

async function syncYouTube(key: string) {
  const workspace = await getWorkspaceStore().read();
  const byVideo = new Map<string, string>();
  for (const card of [...workspace.cards].sort((a, b) => a.id.localeCompare(b.id))) {
    if (!card.publication || !["youtube", "youtube-shorts"].includes(releaseModuleId(card))) continue;
    const id = youtubeVideoId(card.publication.url);
    if (id && !byVideo.has(id)) byVideo.set(id, card.id);
  }
  const ids = [...byVideo.keys()];
  for (let i = 0; i < ids.length; i += 50) {
    const url = new URL("https://www.googleapis.com/youtube/v3/videos");
    url.search = new URLSearchParams({part:"snippet,statistics", fields:"items(id,snippet/publishedAt,statistics(viewCount,likeCount,commentCount))", id:ids.slice(i, i + 50).join(",")}).toString();
    const response = await fetch(url, {headers:{"X-Goog-Api-Key":key}, redirect:"error", cache:"no-store", signal:AbortSignal.timeout(12000)});
    if (!response.ok) throw new Error("youtube_unavailable");
    const result: {items?: YouTubeVideo[]} = await response.json();
    const stamp = new Date();
    const events = (result.items ?? []).flatMap(video => {
      const card = video.id && byVideo.get(video.id);
      const event = card && youtubeSnapshot(video, card, stamp);
      return event ? [event] : [];
    });
    if (events.length) await recordAnalyticsEvents("youtube", events);
  }
}

let timer: ReturnType<typeof setInterval> | undefined;
export function startYouTubeScheduler() {
  const key = process.env.YOUTUBE_API_KEY?.trim() || process.env.YOUTUBE_DATA_API_KEY?.trim();
  if (timer || !key || process.env.NODE_ENV !== "production") return;
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try { await syncYouTube(key); }
    catch { console.warn("Не удалось обновить статистику публикаций YouTube. Следующая попытка через час."); }
    finally { running = false; }
  };
  void tick();
  timer = setInterval(tick, 3600000);
  timer.unref();
}
