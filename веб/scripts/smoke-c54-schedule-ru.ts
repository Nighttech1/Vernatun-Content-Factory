/**
 * C-54: /plan calendar and release list + cf.schedule.v1 + RU chrome.
 * Run: npx tsx scripts/smoke-c54-schedule-ru.ts
 * Optional: BASE_URL=http://127.0.0.1:3000
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import {
  parseScheduleFile,
  SCHEDULE_STORAGE_KEY,
  upsertSlot,
} from "../lib/schedule/storage";

const ROOT = join(__dirname, "..");
const BASE = (process.env.BASE_URL ?? "http://127.0.0.1:3000").replace(
  /\/$/,
  "",
);

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

function read(rel: string): string {
  const p = join(ROOT, rel);
  assert(existsSync(p), `missing ${rel}`);
  return readFileSync(p, "utf8");
}

function assertScheduleUi(): void {
  assert(SCHEDULE_STORAGE_KEY === "cf.schedule.v1", "storage key");
  const shell = read("components/schedule/ScheduleShell.tsx");
  assert(shell.includes('data-testid="release-list"'), "release list");
  assert(shell.includes('data-testid="growth-publication-calendar"'), "publication calendar");
  assert(read("components/schedule/ScheduleCalendar.tsx").includes('data-testid="schedule-calendar"'), "calendar");
  assert(read("components/growth-center/ContentPlan.tsx").includes("<WorkspaceBoard"), "kanban");
  assert(read("app/schedule/page.tsx").includes('redirect("/plan")'), "schedule redirects to plan");

  const corrupt = parseScheduleFile({ version: 9, slots: "nope" });
  assert(corrupt.version === 1 && corrupt.slots.length === 0, "corrupt → empty");
  const junk = parseScheduleFile("not-json-object");
  assert(junk.slots.length === 0, "non-object → empty");
  const next = upsertSlot(
    { version: 1, slots: [] },
    {
      postId: "ours-ag-01",
      moduleId: "aesthetic-graphics",
      startsAt: "2026-10-06T12:00:00.000Z",
    },
  );
  assert(next.slots.length === 1, "upsert writes slot");
  console.log("SMOKE_C54_SCHEDULE_OK");
}

function assertRuChrome(): void {
  const nav = read("components/shell/SidebarNavigation.tsx");
  assert(!nav.includes('label: "Команда выпуска"'), "release team removed");
  assert(!nav.includes('label: "Расписание"'), "schedule removed");
  assert(nav.includes('label: "Контент-план"'), "content plan navigation");
  assert(nav.includes('label: "Студия"'), "sidebar Студия");
  assert(!nav.includes("Studio Launchpad"), "no Launchpad in nav");
  assert(!/label:\s*"Canvas"/.test(nav), "no Canvas nav label");
  assert(!/label:\s*"Schedule"/.test(nav), "no Schedule nav label");

  const studio = read("components/studio/StudioPageClient.tsx");
  assert(studio.includes("Студия"), "studio h1 RU");
  assert(!studio.includes("Studio Launchpad"), "C-46 EN superseded");

  const grid = read("components/studio/ModuleSelectorGrid.tsx");
  assert(grid.includes("Каналы рендера"), "render channels RU");
  assert(!grid.includes("Target Render Channels"), "no EN channels");

  const settings = read("components/settings/SettingsShell.tsx");
  assert(settings.includes("Настройки"), "settings RU");

  const mesh = read("app/admin/mesh/page.tsx");
  assert(!mesh.includes("Agent Mesh Canvas"), "mesh sr-only not EN leftover");
  assert(mesh.includes('redirect("/studio")'), "team redirects to Studio");

  const analytics = read("components/analytics/AnalyticsHeader.tsx");
  assert(
    analytics.includes("Самообучающаяся диагностика"),
    "analytics title RU",
  );
  assert(!analytics.includes("Self-Learning"), "no EN analytics title");

  const workspace = read("components/studio/StudioModuleWorkspace.tsx");
  assert(workspace.includes('title="Наши"'), "workspace Ours RU");
  assert(workspace.includes('title="Конкуренты"'), "workspace Competitors RU");

  const approve = read("components/inspect/ApproveScheduleModal.tsx");
  assert(approve.includes("«Запланировано»"), "approve Scheduled RU");
  assert(!approve.includes("«Scheduled»"), "no EN Scheduled copy");

  console.log("SMOKE_C54_RU_CHROME_OK");
}

async function optionalHttp(): Promise<void> {
  if (!process.env.BASE_URL) return;
  const schedule = await fetch(BASE + "/schedule", { signal: AbortSignal.timeout(10000) });
  assert(schedule.ok, "schedule redirect status " + schedule.status);
  assert(new URL(schedule.url).pathname === "/plan", "schedule redirects to plan");
  assert((await schedule.text()).includes("Контент-план"), "RU content plan");

  const studio = await fetch(BASE + "/studio", { signal: AbortSignal.timeout(10000) });
  assert(studio.ok, "studio status " + studio.status);
  const studioHtml = await studio.text();
  assert(!studioHtml.includes("Studio Launchpad"), "live no Launchpad");
  assert(!studioHtml.includes("Target Render Channels"), "live no Target Render");
  console.log("SMOKE_C54_HTTP_OK");
}

async function main(): Promise<void> {
  assertScheduleUi();
  assertRuChrome();
  await optionalHttp();
  console.log("SMOKE_C54_OK");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
