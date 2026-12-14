import { teamJournal } from "./team-journal";
import { analyticsReport, AnalyticsError } from "./analytics-store";
import { displayFormats } from "../studio-production/display-catalog";
import { instagramPostKey } from "./media-results";
import { getWorkspaceStore } from "./workspace-store";
import { measuredPublications, publicationRegister } from "./publication-register";
import { buildPublications } from "./published-content";
import { releaseModuleId } from "./release-format";

async function readWorkspaceCards() {
  try {
    return await getWorkspaceStore().readCardSnapshot();
  } catch {
    throw new AnalyticsError("analytics_workspace_unavailable", 503);
  }
}

async function readFormats() {
  const [catalog, snapshot] = await Promise.all([
    displayFormats().catch(() => { throw new AnalyticsError("analytics_catalog_unavailable", 503); }),
    readWorkspaceCards(),
  ]);
  const ids = new Set(catalog.map(format => format.id));
  const byName = new Map(catalog.flatMap(format => [format.id, format.label, ...format.moduleIds].map(name => [name, format.id] as const)));
  const aliases = new Map<string, string>();
  const cards = new Map<string, string>();
  for (const card of snapshot) {
    const format = byName.get(card.studioDraft?.moduleId || card.format) || releaseModuleId(card);
    if (!format || !ids.has(format)) continue;
    const group = format === "custom-clips-to-reels" ? "custom-reels" : format;
    cards.set(card.id, group);
    const shortcode = card.publication && instagramPostKey(card.publication.url);
    if (shortcode && !aliases.has(shortcode)) { cards.set(shortcode, group); aliases.set(shortcode, card.id); }
    if (shortcode) aliases.set(card.id, aliases.get(shortcode)!);
  }
  for (const post of publicationRegister()) {
    const owner = (post.code && aliases.get(post.code)) || aliases.get(post.id) || post.id;
    for (const key of [post.id, post.code]) if (key) {
      if (!cards.has(key)) cards.set(key,post.moduleId);
      aliases.set(key,owner);
    }
  }
  return { ids, snapshot, cards: Object.fromEntries(cards), aliases: Object.fromEntries(aliases) };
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

/** Resolve the default club period from recorded counts. Explicit periods stay selectable. */
export async function dashboardReport(month: string, moduleId: string, latestClub = false) {
  const formats = await analyticsFormats();
  if (moduleId !== "all" && !formats.ids.has(moduleId)) throw new AnalyticsError("invalid_module");
  const read = async (period: string) => {
    const [data, registry] = await Promise.all([
      analyticsReport(period, undefined, moduleId, formats.cards, formats.aliases),measuredPublications(),
    ]);
    const publications = buildPublications(data, formats.snapshot, formats.cards, registry);
    return {...data, publications, journal:teamJournal(period, moduleId)};
  };
  const report = await read(month);
  if (latestClub && moduleId === "all" && report.previousAvailableMonth && !report.publications.length &&
      Object.values(report.counts).every(value => value === null)) {
    return read(report.previousAvailableMonth);
  }
  return report;
}
