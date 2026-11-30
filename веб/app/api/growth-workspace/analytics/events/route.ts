import { NextResponse } from "next/server";
import { AnalyticsError, authorizedEventSource, batchEnvelope, recordAnalyticsEvents } from "@/lib/growth-center/analytics-store";
import { readWorkspaceJson } from "@/lib/growth-center/workspace-auth";
import { WorkspaceError } from "@/lib/growth-center/workspace-store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const headers = { "Cache-Control": "no-store" };

export async function POST(request: Request) {
  try {
    const allowedSource = authorizedEventSource(request.headers.get("authorization"));
    const parsed = batchEnvelope.safeParse(await readWorkspaceJson(request));
    if (!parsed.success) throw new AnalyticsError("invalid_envelope", 422);
    if (parsed.data.source !== allowedSource) throw new AnalyticsError("source_forbidden", 403);
    return NextResponse.json(await recordAnalyticsEvents(allowedSource, parsed.data.events), {headers});
  } catch (error) {
    const { code, status } = error instanceof AnalyticsError || error instanceof WorkspaceError
      ? error : new AnalyticsError("analytics_unavailable", 503);
    return NextResponse.json({ error: code }, { status, headers });
  }
}
