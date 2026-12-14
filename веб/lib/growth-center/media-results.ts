export const INSIGHTS_INTERVALS = [15, 60, 360, 1440] as const;
export type InsightsInterval = (typeof INSIGHTS_INTERVALS)[number];
export type MediaCounts = {
  likes: number | null;
  views: number | null;
  reposts: number | null;
  saves: number | null;
};

export type MediaResult = MediaCounts & { measuredAt: string; title?:string; comments?:number; publishedDay?: string; observedFormat?: "custom-reels" | "carousel-engine" | "aesthetic-graphics"; reach?: number | null; sends?: number | null; shares?: number | null };
export type MediaResults = {
  username?:string;
  intervalMinutes: InsightsInterval;
  status: "pending" | "ready" | "unconfigured" | "forbidden" | "unavailable";
  attemptedAt: string | null;
  records: Record<string, MediaResult>;
};

// /p/, /reel/ and /tv/ can point to the same globally unique shortcode.
export function instagramPostKey(input: string): string | null {
  try {
    const url = new URL(input);
    if (url.protocol !== "https:" || url.username || url.password || url.port ||
        !["www.instagram.com", "instagram.com", "m.instagram.com"].includes(url.hostname)) return null;
    return /^\/(?:[A-Za-z0-9._]{1,30}\/)?(?:p|reels?|tv)\/([A-Za-z0-9_-]{1,64})\/?$/.exec(url.pathname)?.[1] ?? null;
  } catch { return null; }
}
