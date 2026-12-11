import { z } from "zod";
import bundled from "@/data/growth/team-journal.json";

// Only reviewed summaries are public. Never scan the agents' personal records.
const scope = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);
const entry = z.object({
  date: z.iso.date(),
  modules: z.array(scope).min(1).max(24).refine(ids => !ids.includes("all") || ids.length === 1),
  kind: z.enum(["rule","skill","note"]),
  author: z.string().trim().min(1).max(80),
  title: z.string().trim().min(1).max(140),
  text: z.string().trim().min(1).max(700),
  source: z.string().max(250).regex(/^(?:projects\/vernatun\/(?:departments|cmo|content-plan)|shared\/skills)\/(?:[\w-]+\/)*[\w-]+\.md$/).optional(),
});
export const journalSchema = z.object({
  revision: z.number().int().positive(),
  entries: z.array(entry).max(2000),
});
export type JournalEntry = Omit<z.infer<typeof entry>, "modules">;
let current = journalSchema.parse(bundled);
let nextRead = 0;

async function refresh() {
  const url = "https://raw.githubusercontent.com/Nighttech1/Vernatun-Content-Factory/refs/heads/main/веб/data/growth/team-journal.json";
  const response = await fetch(url, {cache:"no-store", redirect:"error", signal:AbortSignal.timeout(5000)});
  if (!response.ok) return;
  const update = journalSchema.parse(await response.json());
  if (update.revision > current.revision) current = update;
}

export function teamJournal(month: string, moduleId: string): JournalEntry[] {
  if (process.env.GROWTH_EDITORIAL_SYNC !== "0" && Date.now() >= nextRead) {
    nextRead = Date.now() + 60_000;
    void refresh().catch(() => { /* Keep the last validated revision. */ });
  }
  return current.entries
    .filter(row => row.modules.includes(moduleId) && row.date.startsWith(month + "-"))
    .map(({modules: _modules, ...row}) => row)
    .sort((a,b) => b.date.localeCompare(a.date));
}
