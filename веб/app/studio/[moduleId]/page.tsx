import { notFound } from "next/navigation";
import { isArchivedModule, isReservedStudioSegment } from "@/components/studio/modules";
import { StudioModulePageClient } from "@/components/studio/StudioModulePageClient";

import { displayFormats, formatTile } from "@/lib/studio-production/display-catalog";

export const dynamic = "force-dynamic";

type StudioModulePageProps = {
  params: Promise<{ moduleId: string }>;
};

export default async function StudioModulePage({
  params,
}: StudioModulePageProps) {
  const { moduleId } = await params;

  if (!moduleId || isReservedStudioSegment(moduleId) || isArchivedModule(moduleId)) {
    notFound();
  }

  const formats = await displayFormats().catch(() => null);
  const format = formats?.find(f => f.id === moduleId || f.moduleIds.includes(moduleId));
  return <StudioModulePageClient moduleId={moduleId} catalogUnavailable={!formats} format={format} fallback={format && formatTile(format)} />;
}
