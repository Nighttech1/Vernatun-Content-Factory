import { NextResponse } from "next/server";
import { analyticsReport, AnalyticsError } from "@/lib/growth-center/analytics-store";
import { currentAnalyticsMonth } from "@/lib/growth-center/analytics-model";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const headers = { "Cache-Control": "no-store" };

export async function GET(request: Request) {
  try {
    const month = new URL(request.url).searchParams.get("month") ?? currentAnalyticsMonth();
    return NextResponse.json(await analyticsReport(month), { headers });
  } catch (error) {
    const { code, status } = error instanceof AnalyticsError ? error : new AnalyticsError("analytics_unavailable", 503);
    return NextResponse.json({ error: code }, { status, headers });
  }
}
