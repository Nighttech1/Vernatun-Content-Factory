import { AnalyticsShell } from "@/components/analytics/AnalyticsShell";
import { displayFormats } from "@/lib/studio-production/display-catalog";

export const dynamic = "force-dynamic";

export default async function StudioModuleAnalyticsPage({params}: {params: Promise<{moduleId: string}>}) {
  const {moduleId} = await params;
  const formats = await displayFormats();
  const format = formats.find(f => f.id === moduleId || f.moduleIds.includes(moduleId));
  return <div data-testid="studio-module-analytics" data-module-id={moduleId}>
    <AnalyticsShell key={moduleId} moduleId={moduleId} formatId={format?.id} label={format?.label}/>
  </div>;
}
