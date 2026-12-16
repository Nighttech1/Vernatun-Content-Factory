import { renamedModuleLabels, studioModuleLabel } from "@/modules/labels";
import { toCanonicalModuleId } from "@/modules/id-map";

const editorialFormats: Record<string, string> = {
  REL: "custom-reels", CAR: "carousel-engine", ART: "site-articles", TGP: "tg-articles", YTB: "youtube",
};

const legacyNames: Record<string, string> = {
  ...Object.fromEntries(Object.entries(renamedModuleLabels).map(([id, label]) => [label, id])),
  "Полезные картинки и инфографика": "aesthetic-graphics", "Полезные картинки & Инфографика": "aesthetic-graphics",
  "Мульт-Reels": "cartoon-reels", "Мульт-Reels (2D сторителлинг)": "cartoon-reels",
  "Reels с аватаром": "heygen-reels", "HeyGen AI-Аватар Reels": "heygen-reels",
  "Видео для YouTube": "youtube",
  carousel: "carousel-engine", "Рилс": "custom-reels", "Reels": "custom-reels", "Короткое видео": "custom-reels",
  "Карусель": "carousel-engine", "Статья": "site-articles", "Короткий TG-текст": "tg-articles",
  "YouTube": "youtube", "Анонс + сторис": "posters",
};

type ReleaseFormat = {id?: string; format: string; studioDraft?: {moduleId:string} | null};

export function releaseModuleId(card: ReleaseFormat) {
  if (card.studioDraft) return legacyNames[card.studioDraft.moduleId] || toCanonicalModuleId(card.studioDraft.moduleId);
  const code = /^V-\d{6}-([A-Z]+)-\d+$/.exec(card.id ?? "")?.[1];
  return legacyNames[card.format] || (code && editorialFormats[code]) || toCanonicalModuleId(card.format);
}

export function releaseFormatLabel(card: ReleaseFormat) {
  return studioModuleLabel(releaseModuleId(card), card.format);
}

export function isMeetingAnnouncement(card:ReleaseFormat) {
  return releaseModuleId(card)==="posters" || /^(?:анонс(?:ы)?|афиш[аи] встреч)(?:\s|$|[.:])/iu.test(card.format);
}
