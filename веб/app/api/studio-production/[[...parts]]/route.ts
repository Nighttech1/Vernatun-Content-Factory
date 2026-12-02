import { handleStudio } from "@/lib/studio-production/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
async function route(request: Request, { params }: { params: Promise<{ parts?: string[] }> }) {
  return handleStudio(request, (await params).parts ?? []);
}
export { route as GET, route as POST, route as PUT, route as PATCH, route as HEAD, route as DELETE };
