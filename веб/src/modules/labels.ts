/** Display names used by every Studio surface, including cards saved before a rename. */
export const renamedModuleLabels = {
  "aesthetic-graphics": "Инфографика",
  "cartoon-reels": "Мульт-рилс",
  "heygen-reels": "AI-аватар рилс",
  youtube: "Ютуб",
} as const;

export function studioModuleLabel(id: string, fallback: string): string {
  return Object.hasOwn(renamedModuleLabels, id)
    ? renamedModuleLabels[id as keyof typeof renamedModuleLabels]
    : fallback;
}
