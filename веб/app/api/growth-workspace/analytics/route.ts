import { NextResponse } from "next/server";
import { AnalyticsError, saveMonthlyFact } from "@/lib/growth-center/analytics-store";
import { currentAnalyticsMonth } from "@/lib/growth-center/analytics-model";

import { readWorkspaceJson, requireWorkspaceMutation } from "@/lib/growth-center/workspace-auth";
import { WorkspaceError } from "@/lib/growth-center/workspace-store";
import { dashboardReport } from "@/lib/growth-center/analytics-formats";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const headers = { "Cache-Control": "no-store" };

export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const month = params.get("month") ?? currentAnalyticsMonth();
    const requested = params.get("module") || "all";
    const moduleId = requested === "custom-clips-to-reels" ? "custom-reels" : requested;
    const latestClub = !params.has("month") && params.get("period") === "latest";
    return NextResponse.json(await dashboardReport(month, moduleId, latestClub), { headers });
  } catch (error) {
    const { code, status } = error instanceof AnalyticsError ? error : new AnalyticsError("analytics_unavailable", 503);
    return NextResponse.json({ error: code }, { status, headers });
  }
}

export async function PUT(request: Request) {
  try {
    await requireWorkspaceMutation(request);
    const result = await saveMonthlyFact(await readWorkspaceJson(request));
    return NextResponse.json(result, { headers });
  } catch (error) {
    const failure = error instanceof AnalyticsError || error instanceof WorkspaceError
      ? error : new AnalyticsError("analytics_unavailable", 503);
    return NextResponse.json({ error: failure.code }, { status: failure.status, headers });
  }
}
