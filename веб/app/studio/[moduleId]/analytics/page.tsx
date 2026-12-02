import { redirect } from "next/navigation";
import { displayFormats } from "@/lib/studio-production/display-catalog";

export const dynamic = "force-dynamic";

export default async function StudioModuleAnalyticsPage({params}: {params: Promise<{moduleId:string}>}) {
  const [{moduleId},formats] = await Promise.all([params, displayFormats()]);
  const format = formats.find(f => f.id === moduleId || f.moduleIds.includes(moduleId));
  redirect(format ? "/growth?module=" + encodeURIComponent(format.id) : "/growth");
}
