import { displayFormats } from "../studio-production/display-catalog";
import { instagramPostKey } from "./media-results";
import { getWorkspaceStore } from "./workspace-store";

const editorialFormats: Record<string, string> = {
  REL: "custom-reels", CAR: "carousel-engine", ART: "site-articles", TGP: "tg-articles", YTB: "youtube",
};

const legacyNames: Record<string, string> = {
  "Рилс": "custom-reels", "Reels": "custom-reels", "Короткое видео": "custom-reels",
  "Карусель": "carousel-engine", "Статья": "site-articles", "Короткий TG-текст": "tg-articles",
  "YouTube": "youtube",
};

async function readFormats() {
  const [catalog, workspace] = await Promise.all([displayFormats(), getWorkspaceStore().read()]);
  const ids = new Set(catalog.map(format => format.id));
  const byName = new Map(catalog.flatMap(format => [format.id, format.label, ...format.moduleIds].map(name => [name, format.id] as const)));
  const cards = new Map<string, string>();
  for (const card of workspace.cards) {
    const code = /^V-\d{6}-([A-Z]+)-\d+$/.exec(card.id)?.[1];
    const format = byName.get(card.studioDraft?.moduleId || card.format) || legacyNames[card.format] || (code && editorialFormats[code]);
    if (!format || !ids.has(format)) continue;
    cards.set(card.id, format);
    const shortcode = card.publication && instagramPostKey(card.publication.url);
    if (shortcode) cards.set(shortcode, format);
  }
  return { ids, cards: Object.fromEntries(cards) };
}

// A fast-changing dashboard should not reopen the shared workspace once per viewer.
let last: { timeout: number; result: ReturnType<typeof readFormats> } | undefined;
export function analyticsFormats() {
  if (last && last.timeout > Date.now()) return last.result;
  const result = readFormats().catch(error => {
    if (last?.result === result) last = undefined;
    throw error;
  });
  last = { timeout: Date.now() + 10000, result };
  return result;
}
