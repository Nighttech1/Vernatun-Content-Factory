import { NextResponse } from "next/server";
import { confirmedClubReels } from "@/lib/growth-center/publication-register";
import { getWorkspaceAuth } from "@/lib/growth-center/workspace-auth";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control":"private, no-store" };
export async function GET(request: Request) {
  try {
    const auth = await getWorkspaceAuth(request);
    if (!auth.authenticated && !(auth.configured && process.env.VERNATUN_PUBLIC_DEVELOPMENT === "1"))
      return NextResponse.json({}, {status:401, headers});
    const registry = await confirmedClubReels();
    const gallery = new URL(request.url).searchParams.has("gallery") && process.env.GROWTH_EDITORIAL_SYNC !== "0";
    return NextResponse.json(registry.filter(r => gallery || r.measuredAt), {headers});
  } catch {
    return NextResponse.json({}, {status:503, headers});
  }
}
