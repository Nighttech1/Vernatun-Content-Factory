import attendance from "@/data/growth/meeting-attendance.json";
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

export async function readRegistrationMonth(month: string, now = new Date()): Promise<RegistrationMonth> {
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
  return {
    month,
    generatedAt,
    stale: generated < expected.getTime(),
    attendance: attendance.filter(row => row.date.startsWith(month+"-")),
    rows: rows.filter(row => row.date.slice(0, 7) === month),
  };
}
