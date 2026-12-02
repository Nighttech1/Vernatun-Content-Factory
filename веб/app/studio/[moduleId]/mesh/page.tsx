import { redirect } from "next/navigation";

export default async function LegacyModuleTeam({ params }: { params: Promise<{ moduleId: string }> }) {
  const { moduleId } = await params;
  redirect(`/studio/${encodeURIComponent(moduleId)}`);
}
