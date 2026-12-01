import { NextResponse } from "next/server";
import { z } from "zod";
import { getWorkspaceAuth, readWorkspaceJson, requireWorkspaceMutation } from "@/lib/growth-center/workspace-auth";
import { WorkspaceError } from "@/lib/growth-center/workspace-store";
import { readMediaResults, saveInsightsInterval } from "@/lib/growth-center/media-results-server";
import { INSIGHTS_INTERVALS, type InsightsInterval } from "@/lib/growth-center/media-results";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const headers = { "Cache-Control": "private, no-store" };
const settings = z.object({ intervalMinutes: z.number().refine(value => INSIGHTS_INTERVALS.includes(value as InsightsInterval)) }).strict();
function failed(error: unknown) {
  return NextResponse.json({ error: error instanceof WorkspaceError ? error.code : "insights_unavailable" }, { headers, status: error instanceof WorkspaceError ? error.status : 503 });
}
export async function GET(request: Request) {
  try {
    const [results, auth] = await Promise.all([readMediaResults(), getWorkspaceAuth(request)]);
    return NextResponse.json({ ...results, publicDevelopment: process.env.VERNATUN_PUBLIC_DEVELOPMENT === "1" && auth.configured, csrfToken: auth.csrfToken }, { headers });
  } catch (error) { return failed(error); }
}
export async function PUT(request: Request) {
  try {
    await requireWorkspaceMutation(request);
    const parsed = settings.safeParse(await readWorkspaceJson(request));
    if (!parsed.success) throw new WorkspaceError("invalid_interval", 400);
    await saveInsightsInterval(parsed.data.intervalMinutes as InsightsInterval);
    return NextResponse.json(parsed.data, { headers });
  } catch (error) { return failed(error); }
}
