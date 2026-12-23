import type { JournalEntry } from "./team-journal";
import type { Counts } from "./workspace-model";

export type AnalyticsSource = "site" | "instagram" | "bot" | "telegram" | "youtube";
export type ReachBreakdown = { site: number | null; instagram: number | null };
export type MediaFunnelMetrics = Record<"views" | "likes" | "shares" | "saves" | "comments" | "averageWatchSeconds", number | null>;
type ReportedMonth = { revision: number; recordedAt: string };
export type AnalyticsPeriod = { key: string; reportedFact?: ReportedMonth; metrics?: MediaFunnelMetrics; counts: Counts; reach: ReachBreakdown };

export type PublishedContent = {
  id: string;
  title: string;
  date: string;
  moduleId: string;
  editorId?: string;
  code?: string;
  measuredAt?: string;
  publicViews?: number;
  viewsMeasuredAt?: string;
  viewsRounded?: boolean;
  metricDates?: Partial<Record<keyof MediaFunnelMetrics,string>>;
  viewsSource?: "public" | "insights";
  reposts?: number;
  metrics: Partial<MediaFunnelMetrics>;
  counts?: Counts;
};

export type GrowthAnalytics = {
  publications?: PublishedContent[];
  journal?: JournalEntry[];
  publishedDays?: Record<string, string>;
  previousAvailableMonth?: string | null;
  reportedFact?: ReportedMonth | null;
  module?: string;
  metrics?: MediaFunnelMetrics;
  impactMetrics?: Record<string, MediaFunnelMetrics>;
  comparison?: Record<string, Counts>;
  month: string;
  counts: Counts;
  reach: ReachBreakdown;
  months: AnalyticsPeriod[];
  weeks: AnalyticsPeriod[];
  days: AnalyticsPeriod[];
  impact: Record<string, Counts>;
  sources: Record<"site" | "instagram" | "bot", string | null> & Partial<Record<"telegram" | "youtube", string | null>>;
  updatedAt: string | null;
};
export type AnalyticsResponse = GrowthAnalytics;

export function isAnalyticsMonth(value: string) {
  return /^20\d{2}-(0[1-9]|1[0-2])$/.test(value);
}

export function currentAnalyticsMonth(now = new Date()) {
  return new Date(now.getTime() + 3 * 3600000).toISOString().slice(0, 7);
}
