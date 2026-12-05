import { analyticsModuleId } from "@/components/growth-center/funnel-display";
import { dashboardReport } from "@/lib/growth-center/analytics-formats";
import { GrowthCenter } from "@/components/growth-center/GrowthCenter";
import { currentAnalyticsMonth, isAnalyticsMonth } from "@/lib/growth-center/analytics-model";
import { displayFormats, formatTile } from "@/lib/studio-production/display-catalog";

export const dynamic = "force-dynamic";
export const metadata = { title: "Ситуационный центр · Vernatun" };

export default async function GrowthPage({searchParams}: {searchParams:Promise<{module?:string; month?:string}>}) {
  const [params,catalog] = await Promise.all([searchParams,displayFormats()]);
  const selected = catalog.find(format => format.id === params.module || format.moduleIds.includes(params.module || ""));
  const today = currentAnalyticsMonth();
  const month = typeof params.month === "string" && isAnalyticsMonth(params.month) && params.month <= today ? params.month : undefined;
  const moduleId = analyticsModuleId(selected?.id);
  const report = await dashboardReport(month || today, moduleId, !month).catch(() => null);
  return <GrowthCenter productionModules={catalog.map(format => ({...formatTile(format), moduleIds:format.moduleIds}))}
    initialModule={moduleId} initialMonth={month} initialReport={report}/>;
}
