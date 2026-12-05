import { sitePublications } from "@/lib/articles/site-publications";
import Link from "next/link";
import {ProductionPanel} from "@/components/studio/production/ProductionPanel";
import gallery from "@/components/studio/reels/gallery.module.css";
import {randomUUID} from "node:crypto";
import { notFound, redirect } from "next/navigation";
import { isArchivedModule, isReservedStudioSegment, usesReelEditor } from "@/components/studio/modules";
import { StudioModulePageClient } from "@/components/studio/StudioModulePageClient";

import { displayFormats, formatTile } from "@/lib/studio-production/display-catalog";

export const dynamic = "force-dynamic";

type StudioModulePageProps = {
  searchParams: Promise<{edit?: string | string[]; draft?: string | string[]}>;
  params: Promise<{ moduleId: string }>;
};

export default async function StudioModulePage({
  params,searchParams,
}: StudioModulePageProps) {
  const { moduleId } = await params;

  if (!moduleId || isReservedStudioSegment(moduleId) || isArchivedModule(moduleId)) {
    notFound();
  }

  const formats = await displayFormats().catch(() => null);
  const format = formats?.find(f => f.id === moduleId || f.moduleIds.includes(moduleId));
  const {edit,draft} = await searchParams;
  if (usesReelEditor(moduleId) && typeof edit === "string" && edit) {
    const draftId = edit === "new" && typeof draft === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(draft) ? draft : undefined;
    if (edit === "new" && !draftId) redirect(`/studio/${moduleId}?edit=new&draft=${randomUUID()}`);
    return <div data-testid="studio-module-page" data-module-id={moduleId} className={gallery.editorPage}>
      <Link href={`/studio/${moduleId}`} className={gallery.deskLink}>{moduleId === "youtube-shorts" ? "← К Shorts" : "← К рилсам"}</Link>
      {format ? <ProductionPanel key={moduleId+"-"+(draftId ?? edit)} format={format} editTarget={edit} draftId={draftId}/> : <p role="alert">Не удалось загрузить каталог производства.</p>}
    </div>;
  }
  const publications = moduleId === "site-articles" ? await sitePublications() : undefined;
  return <StudioModulePageClient articlePublications={publications} moduleId={moduleId} catalogUnavailable={!formats} format={format} fallback={format && formatTile(format)} />;
}
