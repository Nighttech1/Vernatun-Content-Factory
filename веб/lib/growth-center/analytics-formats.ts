import { displayFormats } from "../studio-production/display-catalog";
import { instagramPostKey } from "./media-results";
import { getWorkspaceStore } from "./workspace-store";
import { releaseModuleId } from "./release-format";

async function readFormats() {
  const [catalog, workspace] = await Promise.all([displayFormats(), getWorkspaceStore().read()]);
  const ids = new Set(catalog.map(format => format.id));
  const byName = new Map(catalog.flatMap(format => [format.id, format.label, ...format.moduleIds].map(name => [name, format.id] as const)));
  const cards = new Map<string, string>();
  for (const card of workspace.cards) {
    const format = byName.get(card.studioDraft?.moduleId || card.format) || releaseModuleId(card);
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
