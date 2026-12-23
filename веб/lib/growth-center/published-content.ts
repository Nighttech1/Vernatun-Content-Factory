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
  const byPost = new Map(register.map(post=>[post.id,post]));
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
    rows.set(key, {...rows.get(key),id, code:code || undefined, date, moduleId, title:rows.get(key)?.title ?? title, metrics,
      counts:report.impact[id], editorId:card?.studioDraft ? card.id : undefined});
  }
  for (const post of register) {
    const linked = post.code ? byCode.get(post.code) : undefined;
    const id = linked?.id ?? post.id;
    add(id, linked?.publication?.publishedAt ?? post.date, post.moduleId, post.title, post.metrics, post.code);
    const row = rows.get(post.code || id);
    if (row) {
      Object.assign(row,{measuredAt:post.measuredAt,reposts:post.reposts,viewsSource:post.viewsSource,
        publicViews:post.publicViews,viewsMeasuredAt:post.viewsMeasuredAt,viewsRounded:post.viewsRounded,metricDates:post.metricDates});
      // Publication rows show lifetime counters, while the funnel remains period-specific.
      for (const [name,value] of Object.entries(post.metrics))
        if (value!=null) row.metrics[name as keyof typeof row.metrics] = value;
    }
  }
  for (const card of cards) {
    const moduleId = formats[card.id];
    const date = card.publication?.publishedAt ?? report.publishedDays?.[card.id];
    if (!moduleId || !date) continue;
    const code = (card.publication && instagramPostKey(card.publication.url)) || byPost.get(card.id)?.code;
    if (code && byCode.has(code) && byCode.get(code) !== card) continue;
    if (code && rows.has(code)) continue;
    add(card.id, date, moduleId, card.title, {}, code);
  }
  return [...rows.values()].sort((a,b) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title,"ru"));
}
