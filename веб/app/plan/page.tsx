import { ContentPlan } from "@/components/growth-center/ContentPlan";
import { getGrowthCenterData } from "@/lib/growth-center/server";
import { WORKSPACE_STAGE_IDS } from "@/lib/growth-center/workspace-model";

export const dynamic = "force-dynamic";
export const metadata = { title: "Контент-план · Vernatun" };

export default async function PlanPage({ searchParams }: { searchParams: Promise<{ stage?: string | string[] }> }) {
  const { stage } = await searchParams;
  const initialStage = WORKSPACE_STAGE_IDS.find(id => id === stage) ?? "all";
  return <ContentPlan key={initialStage} initialStage={initialStage} content={getGrowthCenterData().content} />;
}
