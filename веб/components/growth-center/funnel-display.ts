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
export const displayMonth = (month: string) => monthName.format(new Date(month + "-01T12:00:00Z")).replace(/\s*г\.$/, "");
export const shortDate = (day: string) => day.slice(8, 10) + "." + day.slice(5, 7);
export const currentMonth = () => new Intl.DateTimeFormat("sv-SE", {
  year: "numeric", month: "2-digit", timeZone: "Europe/Moscow",
}).format(new Date());

export function moveMonth(month: string, distance: number) {
  const day = new Date(month + "-01T12:00:00Z");
  day.setUTCMonth(day.getUTCMonth() + distance);
  return day.toISOString().slice(0, 7);
}
