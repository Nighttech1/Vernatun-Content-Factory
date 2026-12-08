"use strict";

const { readFile, rename, unlink, writeFile } = require("node:fs/promises");
const { randomUUID } = require("node:crypto");
const path = require("node:path");
const { createRequire } = require("node:module");

const botRoot = "/opt/vernatun-bot/bot";
const requireBot = createRequire(path.join(botRoot, "package.json"));
const destination = "/var/lib/vernatun-growth-registrations/calendar.json";

async function exportCalendar() {
  const { parse } = requireBot("dotenv");
  const { PrismaClient } = requireBot("@prisma/client");
  const { DATABASE_URL: url } = parse(await readFile(path.join(botRoot, "../.env")));
  if (!url) throw new Error("Database settings missing");
  const query = await readFile(path.join(__dirname, "registrations.sql"), "utf8");
  const db = new PrismaClient({ datasources: { db: { url } } });
  let rows;
  try {
    rows = await db.$transaction(async (tx) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      await tx.$executeRaw`SET LOCAL statement_timeout = '8s'`;
      return tx.$queryRawUnsafe(query);
    }, { timeout: 12_000 });
  } finally {
    await db.$disconnect();
  }

  const contents = JSON.stringify({ version: 1, generatedAt: new Date().toISOString(), rows });
  if (Buffer.byteLength(contents) > 1024 * 1024) throw new Error("Snapshot too large");
  const temporary = destination + "." + randomUUID();
  try {
    await writeFile(temporary, contents, { flag: "wx", mode: 0o640 });
    await rename(temporary, destination);
  } finally {
    await unlink(temporary).catch(() => {});
  }
}

exportCalendar().catch(() => {
  console.error("VERNATUN_REGISTRATION_CALENDAR_EXPORT_FAILED");
  process.exitCode = 1;
});
