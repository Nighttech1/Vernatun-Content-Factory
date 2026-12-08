import { NextResponse } from "next/server";
import { isAnalyticsMonth } from "@/lib/growth-center/analytics-model";
import { readRegistrationMonth } from "@/lib/growth-center/meeting-registrations-server";
import { getWorkspaceAuth } from "@/lib/growth-center/workspace-auth";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const headers = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  try {
    const auth = await getWorkspaceAuth(request);
    if (!auth.authenticated) {
      const error = process.env.VERNATUN_PUBLIC_DEVELOPMENT === "1" ? "development_session_required" : "owner_access_required";
      return NextResponse.json({ error }, { status: 401, headers });
    }
    const month = new URL(request.url).searchParams.get("month");
    if (!month || !isAnalyticsMonth(month)) {
      return NextResponse.json({ error: "invalid_month" }, { status: 400, headers });
    }
    return NextResponse.json(await readRegistrationMonth(month), { headers });
  } catch {
    return NextResponse.json({ error: "registrations_unavailable" }, { status: 503, headers });
  }
}
