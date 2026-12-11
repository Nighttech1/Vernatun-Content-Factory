import type { GrowthAnalytics, PublishedContent } from "./analytics-model";
import { instagramPostKey } from "./media-results";
import type { WorkspaceCard } from "./workspace-model";

export function buildPublications(
  report: GrowthAnalytics,
  cards: WorkspaceCard[],
  formats: Record<string,string>,
  register: PublishedContent[],
) {
  const rows = new Map<string, PublishedContent>();
  const byId = new Map(cards.map(card => [card.id, card]));
  const byCode = new Map<string, WorkspaceCard>();
  for (const card of cards) {
    const code = card.publication && instagramPostKey(card.publication.url);
    if (code && (!byCode.has(code) || card.studioDraft)) byCode.set(code, card);
  }
  function add(id: string, date: string, moduleId: string, title: string, fallback: PublishedContent["metrics"] = {}, code?: string | null) {
    if (!date.startsWith(report.month) || (report.module && report.module !== "all" && report.module !== moduleId)) return;
    const card = byId.get(id);
    const key = code || id;
    const metrics = {...rows.get(key)?.metrics};
    const measured = report.impactMetrics?.[id] ?? (code ? report.impactMetrics?.[code] : undefined);
    for (const [name, value] of [...Object.entries(fallback), ...Object.entries(measured ?? {})]) {
      if (value != null) metrics[name as keyof typeof metrics] = value;
    }
    rows.set(key, {id, code:code || undefined, date, moduleId, title:rows.get(key)?.title ?? title, metrics,
      counts:report.impact[id], editorId:card?.studioDraft ? card.id : undefined});
  }
  for (const post of register) {
    const linked = post.code ? byCode.get(post.code) : undefined;
    add(linked?.id ?? post.id, linked?.publication?.publishedAt ?? post.date, post.moduleId, post.title, post.metrics, post.code);
  }
  for (const card of cards) {
    const moduleId = formats[card.id];
    const date = card.publication?.publishedAt ?? report.publishedDays?.[card.id];
    if (!moduleId || !date) continue;
    const code = card.publication && instagramPostKey(card.publication.url);
    if (code && byCode.get(code) !== card) continue;
    add(card.id, date, moduleId, card.title, {}, code);
  }
  return [...rows.values()].sort((a,b) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title,"ru"));
}
