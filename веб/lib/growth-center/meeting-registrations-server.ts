import attendance from "@/data/growth/meeting-attendance.json";
import { cleanFacts, mergeFacts } from "./meeting-facts";
import { open } from "node:fs/promises";
import { z } from "zod";
import type { RegistrationMonth } from "./meeting-registrations";

const maxBytes = 1024 * 1024;
const dailyExportHourUtc = 6; // 09:00 Europe/Moscow
const exportGraceMs = 15 * 60_000;
const snapshotPath = "/var/lib/vernatun-growth-registrations/calendar.json";

export const registrationRow = z.object({
  date: z.iso.date(),
  direction: z.string().min(1).max(120),
  title: z.string().min(1).max(160),
  registrations: z.number().int().nonnegative(),
  meetings: z.number().int().positive(),
}).strict();

const snapshot = z.object({
  version: z.literal(1),
  generatedAt: z.iso.datetime(),
  rows: z.array(registrationRow),
}).strict();

const feed="https://raw.githubusercontent.com/Nighttech1/Vernatun-Content-Factory/refs/heads/codex/director-chatgpt-transfer/projects/vernatun/content-plan/meeting-attendance.json";
const localDay=(now:Date)=>new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Moscow"}).format(now);
let facts=cleanFacts(attendance,"9999-12-31");
let validUntil=0, offline=false;
let refreshing:Promise<void>|undefined;
async function syncFacts(now:Date) {
  if (process.env.GROWTH_EDITORIAL_SYNC==="0" || process.env.NODE_ENV==="test" ||
    Date.now()<validUntil) return;
  if (!refreshing) refreshing=(async()=>{
    try {
      const response=await fetch(feed,{cache:"no-store",redirect:"error",signal:AbortSignal.timeout(3000)});
      if (!response.ok || Number(response.headers.get("content-length"))>maxBytes) throw Error("Unavailable");
      const body=await response.text();
      if (body.length>maxBytes) throw Error("Invalid size");
      facts=mergeFacts(facts,cleanFacts(JSON.parse(body),localDay(now)));
      offline=false;
    } catch { offline=true; }
    finally { validUntil=Date.now()+60000; refreshing=undefined; }
  })();
  await refreshing;
}

export async function readRegistrationMonth(month: string, timestamp?: Date): Promise<RegistrationMonth> {
  const now=timestamp ?? new Date();
  const file = await open(process.env.GROWTH_REGISTRATION_SNAPSHOT || snapshotPath, "r");
  const bytes = Buffer.alloc(maxBytes + 1);
  let size = 0;
  try {
    while (size < bytes.length) {
      const { bytesRead } = await file.read(bytes, size, bytes.length - size);
      if (!bytesRead) break;
      size += bytesRead;
    }
  } finally {
    await file.close();
  }
  if (size > maxBytes) throw new Error("Snapshot too large");
  const { generatedAt, rows } = snapshot.parse(JSON.parse(bytes.toString("utf8", 0, size)));
  const generated = Date.parse(generatedAt);
  if (generated > now.getTime() + 60_000) throw new Error("Invalid snapshot timestamp");
  const expected = new Date(now);
  expected.setUTCHours(dailyExportHourUtc, 0, 0, 0);
  if (now.getTime() < expected.getTime() + exportGraceMs) expected.setUTCDate(expected.getUTCDate() - 1);
  if (!timestamp) await syncFacts(now); // Historical test cutoffs must never import a newer snapshot.
  const today=localDay(now);
  return {
    month,
    generatedAt,
    stale: generated < expected.getTime(),
    attendanceOffline:offline,
    attendance: facts.filter(row => row.date.startsWith(month+"-") && row.reportedOn<=today),
    rows: rows.filter(row => row.date.slice(0, 7) === month),
  };
}
