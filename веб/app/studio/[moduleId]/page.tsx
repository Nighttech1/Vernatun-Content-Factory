import { publicReelPreview } from "@/lib/studio-production/public-reel-preview";
import type { Viewport } from "next";
import { sitePublications } from "@/lib/articles/site-publications";
import Link from "next/link";
import {ProductionPanel} from "@/components/studio/production/ProductionPanel";
import gallery from "@/components/studio/reels/gallery.module.css";
import {createHash, randomUUID} from "node:crypto";
import { notFound, redirect } from "next/navigation";
import { isArchivedModule, isReservedStudioSegment, usesReelEditor } from "@/components/studio/modules";
import { StudioModulePageClient } from "@/components/studio/StudioModulePageClient";

import { displayFormats, formatTile } from "@/lib/studio-production/display-catalog";

export const dynamic = "force-dynamic";

type StudioModulePageProps = {
  searchParams: Promise<{edit?: string | string[]; draft?: string | string[]; publication?: string; title?: string; reference?: string; code?: string; views?: string; likes?: string; shares?: string; comments?: string; saves?: string}>;
  params: Promise<{ moduleId: string }>;
};

// Keep the composer above the Android keyboard, including editor navigation via pushState.
export async function generateViewport({params}: StudioModulePageProps): Promise<Viewport> {
  return usesReelEditor((await params).moduleId) ? {interactiveWidget:"resizes-content"} : {};
}

export default async function StudioModulePage({
  params,searchParams,
}: StudioModulePageProps) {
  const { moduleId } = await params;

  if (!moduleId || isReservedStudioSegment(moduleId) || isArchivedModule(moduleId)) {
    notFound();
  }

  const formats = await displayFormats().catch(() => null);
  const format = formats?.find(f => f.id === moduleId || f.moduleIds.includes(moduleId));
  const {edit, draft, publication, title, reference, code, views, likes, shares, comments, saves} = await searchParams;
  const count = (n?:string) => typeof n === "string" && /^\d{1,15}$/.test(n) ? Number(n) : undefined;
  const referenceId = moduleId === "custom-reels" && typeof reference === "string" && /^[a-f0-9-]{36}$/.test(reference) ? reference : undefined;
  const reel = usesReelEditor(moduleId);
  const target = typeof edit === "string" && edit && (reel || edit !== "new") ? edit : null;
  const external = !target && typeof publication === "string" && publication.trim() ? {
    id: "pub-" + createHash("sha256").update(JSON.stringify([format?.id ?? moduleId, publication])).digest("hex").slice(0, 32),
    origin:moduleId === "custom-reels" ? publication : undefined,
    code:typeof code === "string" && /^[\w-]{1,64}$/.test(code) ? code : undefined,
    views:count(views), likes:count(likes), shares:count(shares), comments:count(comments), saves:count(saves),
    title: typeof title === "string" ? title.trim().slice(0, 200) : "",
  } : null;
  if (target || external || referenceId) {
    const draftId = target === "new" && typeof draft === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(draft) ? draft : undefined;
    if (target === "new" && !draftId) redirect(`/studio/${moduleId}?edit=new&draft=${randomUUID()}`);
    if (moduleId === "custom-reels" && format) return <StudioModulePageClient moduleId={moduleId} format={format} fallback={formatTile(format)}/>;
    return <div data-testid="studio-module-page" data-module-id={moduleId} className={gallery.editorPage}>
      <Link href={`/studio/${moduleId}`} className={gallery.deskLink}>{reel ? (moduleId === "youtube-shorts" ? "← К Shorts" : "← К рилсам") : "← К модулю"}</Link>
      {format ? <ProductionPanel key={moduleId+"-"+(draftId ?? target ?? referenceId ?? external?.id)} format={format} publication={external} referenceId={referenceId} editTarget={target} draftId={draftId}/> : <p role="alert">Не удалось загрузить каталог производства.</p>}
    </div>;
  }
  const publications = (moduleId === "site-articles" || moduleId === "tg-articles") ? await sitePublications() : undefined;
  return <StudioModulePageClient preview={moduleId==="custom-reels" ? publicReelPreview() : undefined} articlePublications={publications} moduleId={moduleId} catalogUnavailable={!formats} format={format} fallback={format && formatTile(format)} />;
}
