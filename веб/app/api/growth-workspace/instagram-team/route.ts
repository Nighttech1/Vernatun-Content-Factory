import { NextResponse } from "next/server";
import { instagramTeam } from "@/lib/growth-center/instagram-team";
import { getWorkspaceAuth } from "@/lib/growth-center/workspace-auth";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control":"private, no-store" };
export async function GET(request: Request) {
  try {
    const auth = await getWorkspaceAuth(request);
    if (!auth.authenticated && !(auth.configured && process.env.VERNATUN_PUBLIC_DEVELOPMENT === "1"))
      return NextResponse.json({}, {status:401, headers});
    const registry = await instagramTeam();
    return NextResponse.json(registry, {headers});
  } catch {
    return NextResponse.json({}, {status:503, headers});
  }
}
