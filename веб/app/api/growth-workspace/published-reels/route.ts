import { NextResponse } from "next/server";
import { confirmedClubReels } from "@/lib/growth-center/publication-register";
import { readConfirmedReels } from "@/lib/growth-center/analytics-store";
import { getWorkspaceAuth } from "@/lib/growth-center/workspace-auth";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control":"private, no-store" };
export async function GET(request: Request) {
  try {
    const auth = await getWorkspaceAuth(request);
    if (!auth.authenticated && !(auth.configured && process.env.VERNATUN_PUBLIC_DEVELOPMENT === "1"))
      return NextResponse.json({}, {status:401, headers});
    const registry = confirmedClubReels();
    const metrics = await readConfirmedReels(Object.fromEntries(registry.map(r => [r.analyticsId, r.date])));
    const gallery = new URL(request.url).searchParams.has("gallery") && process.env.GROWTH_EDITORIAL_SYNC !== "0";
    return NextResponse.json(registry.filter(r => gallery || Object.hasOwn(metrics, r.analyticsId))
      .map(r => ({...r, ...metrics[r.analyticsId]})), {headers});
  } catch {
    return NextResponse.json({}, {status:503, headers});
  }
}
