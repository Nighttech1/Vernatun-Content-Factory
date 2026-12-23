import type { MediaFunnelMetrics, PublishedContent } from "@/lib/growth-center/analytics-model";
import type { WorkspaceStageId } from "@/lib/growth-center/workspace-model";

export const funnelLabels: Record<WorkspaceStageId, string> = {
  awareness: "Узнали о клубе",
  desire: "Интересуются",
  registration: "Записались на встречу",
  attendance: "Пришли впервые",
  return: "Пришли во 2-й раз",
  membership: "Пришли на 3+ встречи",
};

export const stageColors: Record<WorkspaceStageId, string> = {
  awareness: "#81b7fc", desire: "#d9a2e8", registration: "#efb67e",
  attendance: "#75c6b7", return: "#d9cd83", membership: "#ee94a6",
};

const monthName = new Intl.DateTimeFormat("ru-RU", { month: "long", year: "numeric", timeZone: "UTC" });
const shortMonthName = new Intl.DateTimeFormat("ru-RU", { month: "short", year: "numeric", timeZone: "UTC" });
export function displayMonth(month: string, length: "long" | "short" = "long") {
  const format = length === "long" ? monthName : shortMonthName;
  return format.format(new Date(month + "-01T12:00:00Z")).replace(/\s*г\.$/, "");
}
export const shortDate = (day: string) => day.slice(8, 10) + "." + day.slice(5, 7);
export const currentMonth = () => new Intl.DateTimeFormat("sv-SE", {
  year: "numeric", month: "2-digit", timeZone: "Europe/Moscow",
}).format(new Date());

export function moveMonth(month: string, distance: number) {
  const day = new Date(month + "-01T12:00:00Z");
  day.setUTCMonth(day.getUTCMonth() + distance);
  return day.toISOString().slice(0, 7);
}

type PublicationMetric = keyof MediaFunnelMetrics;
export type FunnelMetricId = WorkspaceStageId | PublicationMetric;
export type MetricSeries = { id: FunnelMetricId; label: string; slot: WorkspaceStageId; color: string };
export type FunnelStage = { id: WorkspaceStageId; title: string; definition: string; series: MetricSeries[] };
type Values = { counts?: Partial<Record<WorkspaceStageId, number | null>>; metrics?: Partial<Record<PublicationMetric, number | null>> };

const definitions: Record<WorkspaceStageId, string> = {
  awareness: "Охват Instagram и посетители сайта. Аудитории могут пересекаться.",
  desire: "Люди, которые задали вопрос или сразу записались на встречу.",
  registration: "Люди с подтверждённой записью на встречу.",
  attendance: "Участники, впервые пришедшие на встречу клуба.",
  return: "Участники, посетившие свою вторую встречу.",
  membership: "Участники, побывавшие на своей третьей или последующей встрече.",
};

export const metricLabels: Record<PublicationMetric, string> = {
  views: "Просмотры", likes: "Лайки", shares: "Пересылки", saves: "Сохранения",
  comments: "Комментарии", averageWatchSeconds: "Среднее время просмотра",
};

function participantStage(id: WorkspaceStageId, title = funnelLabels[id]): FunnelStage {
  return { id, title, definition: definitions[id], series: [{id, label: title, slot: id, color: stageColors[id]}] };
}

function publicationStage(id: "awareness" | "desire", metrics: PublicationMetric[], definition: string): FunnelStage {
  const series = metrics.map((metric, index) => ({
    id: metric, label: metricLabels[metric], slot: id,
    color: index === 0 ? stageColors[id] : id === "awareness" ? "#46c9ed" : "#f39acb",
  }));
  return { id, title: series.map(s => s.label).join(" / "), definition, series };
}

export function funnelStages(moduleId: string): FunnelStage[] {
  const visits = [participantStage("attendance"), participantStage("return"), participantStage("membership")];
  const registration = participantStage("registration", moduleId === "youtube" ? "Записались в боте" : funnelLabels.registration);
  const views = publicationStage("awareness", ["views"], "Сумма просмотров материалов этого формата за период, включая повторные просмотры.");
  const shares = publicationStage("desire", ["shares"], "Сколько раз зрители поделились публикациями этого формата.");
  const conversions = [registration, ...visits];
  switch (moduleId) {
    case "all": return [participantStage("awareness"), participantStage("desire"), ...conversions];
    case "site-articles":
    case "tg-articles": return [views, ...conversions];
    case "aesthetic-graphics":
    case "carousel-engine": return [
      publicationStage("awareness", ["views", "likes"], "Просмотры и отметки «Нравится» у публикаций за выбранный период."),
      publicationStage("desire", ["shares", "saves"], "Сколько раз зрители поделились публикациями и сколько раз сохранили их."),
      ...conversions,
    ];
    case "youtube": return [
      publicationStage("awareness", ["views", "averageWatchSeconds"], "Сколько раз посмотрели видео и сколько в среднем длился просмотр."),
      publicationStage("desire", ["likes", "comments"], "Сколько отметок «Нравится» и комментариев собрали видео за выбранный период."),
      ...conversions,
    ];
    default: return [views, shares, ...conversions];
  }
}

export function metricValue(values: Values | undefined | null, id: FunnelMetricId): number | null {
  return id in definitions ? values?.counts?.[id as WorkspaceStageId] ?? null : values?.metrics?.[id as PublicationMetric] ?? null;
}

const decimal = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 });
export function displayValue(id: FunnelMetricId, value: number | null | undefined, empty = "—") {
  if (value == null) return empty;
  return decimal.format(value) + (id === "averageWatchSeconds" ? " с" : "");
}

export function analyticsModuleId(moduleId: string | null | undefined) {
  if (moduleId === "custom-clips-to-reels") return "custom-reels";
  if (!moduleId || moduleId === "posters" || moduleId === "word-cards") return "all";
  return moduleId;
}

export function averageMetric(rows: Values[], id: FunnelMetricId) {
  const values = rows.map(row => metricValue(row,id)).filter(value => value !== null);
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

export function moscowDay(instant: number) {
  return new Date(instant + 3 * 3600_000).toISOString().slice(0,10);
}

export function metricTime(row: PublishedContent, id:FunnelMetricId) {
  if (!(id in metricLabels)) return null;
  const at = row.metricDates?.[id as PublicationMetric] ?? (id==="views" ? row.viewsMeasuredAt : undefined);
  return at && Number.isFinite(Date.parse(at)) ? Date.parse(at) : null;
}

// Only aggregate cumulative counters. Participant counts are already de-duplicated
// by the club report. Neither people nor watch duration may be summed across posts.
export function publicationTotal(rows:PublishedContent[], id:FunnelMetricId, today:string) {
  if (!(id in metricLabels) || !rows.length) return null;
  let sum=0, known=0, fresh=0, freshSum=0, dated=0;
  let rounded=false, freshRounded=false, oldest="", latest="";
  for (const row of rows) {
    const count=metricValue(row,id);
    if (count==null || !Number.isFinite(count) || count<0) continue;
    const at=metricTime(row,id);
    const day=at==null ? "" : moscowDay(at);
    if (today && day>today) continue;
    const approximate=id==="views" && Boolean(row.viewsRounded);
    known++;
    sum+=count;
    rounded ||= approximate;
    if (!day) continue;
    dated++;
    if (!oldest || day<oldest) oldest=day;
    if (day>latest) latest=day;
    if (day===today) {
      fresh++;
      freshSum+=count;
      freshRounded ||= approximate;
    }
  }
  const aggregate=(value:number, n:number)=>n ? id==="averageWatchSeconds" ? value/n : value : null;
  return {value:aggregate(sum,known), freshValue:aggregate(freshSum,fresh), rounded, freshRounded,
    total:rows.length, known, fresh, dated, oldest, latest};
}
