import type { Counts } from "./workspace-model";

export type AnalyticsSource = "site" | "instagram" | "bot";
export type ReachBreakdown = { site: number | null; instagram: number | null };
export type AnalyticsPeriod = { key: string; counts: Counts; reach: ReachBreakdown };

export type GrowthAnalytics = {
  module?: string;
  comparison?: Record<string, Counts>;
  month: string;
  counts: Counts;
  reach: ReachBreakdown;
  months: AnalyticsPeriod[];
  weeks: AnalyticsPeriod[];
  impact: Record<string, Counts>;
  sources: Record<AnalyticsSource, string | null>;
  updatedAt: string | null;
};
export type AnalyticsResponse = GrowthAnalytics;

export function isAnalyticsMonth(value: string) {
  return /^20\d{2}-(0[1-9]|1[0-2])$/.test(value);
}

export function currentAnalyticsMonth(now = new Date()) {
  return new Date(now.getTime() + 3 * 3600000).toISOString().slice(0, 7);
}
