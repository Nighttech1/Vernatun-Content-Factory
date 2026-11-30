import { StudioPageClient } from "@/components/studio/StudioPageClient";

import { displayFormats, formatTile } from "@/lib/studio-production/display-catalog";

export const dynamic = "force-dynamic";

export default async function StudioPage() {
  const formats = await displayFormats().catch(() => null);
  return <StudioPageClient productionModules={formats?.map(formatTile) || []} catalogUnavailable={!formats} />;
}
