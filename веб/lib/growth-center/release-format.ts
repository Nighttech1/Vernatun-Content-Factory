import { toCanonicalModuleId } from "@/modules/id-map";

const editorialFormats: Record<string, string> = {
  REL: "custom-reels", CAR: "carousel-engine", ART: "site-articles", TGP: "tg-articles", YTB: "youtube",
};

const legacyNames: Record<string, string> = {
  carousel: "carousel-engine", "Рилс": "custom-reels", "Reels": "custom-reels", "Короткое видео": "custom-reels",
  "Карусель": "carousel-engine", "Статья": "site-articles", "Короткий TG-текст": "tg-articles",
  "YouTube": "youtube", "Анонс + сторис": "posters",
};

export function releaseModuleId(card: {id?: string; format: string; studioDraft?: {moduleId:string} | null}) {
  if (card.studioDraft) return legacyNames[card.studioDraft.moduleId] || toCanonicalModuleId(card.studioDraft.moduleId);
  const code = /^V-\d{6}-([A-Z]+)-\d+$/.exec(card.id ?? "")?.[1];
  return legacyNames[card.format] || (code && editorialFormats[code]) || toCanonicalModuleId(card.format);
}
