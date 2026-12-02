import { analyticsModuleId } from "@/components/growth-center/funnel-display";
import { GrowthCenter } from "@/components/growth-center/GrowthCenter";
import { getGrowthCenterData } from "@/lib/growth-center/server";
import { currentAnalyticsMonth, isAnalyticsMonth } from "@/lib/growth-center/analytics-model";
import { displayFormats, formatTile } from "@/lib/studio-production/display-catalog";

export const dynamic = "force-dynamic";
export const metadata = { title: "Ситуационный центр · Vernatun" };

export default async function GrowthPage({searchParams}: {searchParams:Promise<{module?:string; month?:string}>}) {
  const [params,catalog] = await Promise.all([searchParams,displayFormats()]);
  const selected = catalog.find(format => format.id === params.module || format.moduleIds.includes(params.module || ""));
  const today = currentAnalyticsMonth();
  const month = typeof params.month === "string" && isAnalyticsMonth(params.month) && params.month <= today ? params.month : today;
  return <GrowthCenter dataset={getGrowthCenterData()} productionModules={catalog.map(formatTile)}
    initialModule={analyticsModuleId(selected?.id)} initialMonth={month}/>;
}
