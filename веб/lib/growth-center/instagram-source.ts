import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

const id = z.string().regex(/^\d{1,32}$/);
const participants = z.object({
  sender: z.object({ id }),
  recipient: z.object({ id }),
  timestamp: z.number().int().positive(),
});
const referral = z.object({ ref: z.string().optional() });
const referralOnly = participants.extend({ referral });
const message = participants.extend({
  referral: referral.optional(),
  message: z.object({
    mid: z.string().min(1).max(2048),
    is_echo: z.boolean().optional(),
    is_self: z.boolean().optional(),
    is_deleted: z.boolean().optional(),
    is_unsupported: z.boolean().optional(),
    text: z.string().optional(),
    attachments: z.array(z.unknown()).optional(),
    quick_reply: z.unknown().optional(),
  }),
});
const envelope = z.object({
  object: z.literal("instagram"),
  entry: z.array(z.object({
    id,
    messaging: z.array(z.unknown()).optional(),
    changes: z.array(z.object({ field: z.string(), value: z.unknown() })).optional(),
  })),
});

export function validInstagramSignature(raw: Buffer, header: string | null, secret: string) {
  if (!secret || !/^sha256=[0-9a-f]{64}$/i.test(header ?? "")) return false;
  const digest = createHmac("sha256", secret).update(raw).digest();
  return timingSafeEqual(digest, Buffer.from(header!.slice(7), "hex"));
}

function sentAt(timestamp: number) {
  const at = new Date(timestamp < 1e12 ? timestamp * 1000 : timestamp);
  if (!Number.isFinite(+at) || +at > Date.now() + 300000 || at.getUTCFullYear() < 2000) return null;
  return at.toISOString();
}

function referredCard(ref?: string) {
  return /^gc_([A-Za-z0-9][A-Za-z0-9_-]{0,59})$/.exec(ref ?? "")?.[1];
}

export function instagramFunnelEvents(body: unknown, account: string, key: string) {
  const parsed = envelope.safeParse(body);
  if (!parsed.success) return [];
  const events = [];
  const hash = (value: string) => createHmac("sha256", key).update(value).digest("hex");
  for (const entry of parsed.data.entry) {
    if (entry.id !== account) continue;
    const notifications = [...(entry.messaging ?? []), ...(entry.changes ?? []).filter(c => c.field === "messages" || c.field === "messaging_referral").map(c => c.value)];
    for (const item of notifications) {
      const result = message.safeParse(item);
      if (!result.success) {
        const parsedRef = referralOnly.safeParse(item);
        if (!parsedRef.success) continue;
        const { sender, recipient, timestamp, referral: tag } = parsedRef.data;
        const contentId = referredCard(tag.ref);
        const at = sentAt(timestamp);
        if (recipient.id === account && sender.id !== account && at && contentId) {
          events.push({
            id: hash("referral:" + sender.id + ":" + timestamp + ":" + contentId), personId: hash("sender:" + sender.id),
            at, kind: "referral" as const, contentId,
          });
        }
        continue;
      }
      const { sender, recipient, message: msg, timestamp, referral } = result.data;
      if (sender.id === account || recipient.id !== account || msg.is_echo || msg.is_self || msg.is_deleted || msg.is_unsupported) continue;
      if (!(msg.text?.trim() || msg.attachments?.length || msg.quick_reply)) continue;
      const at = sentAt(timestamp);
      if (!at) continue;
      const contentId = referredCard(referral?.ref);
      events.push({
        id: hash("message:" + msg.mid), personId: hash("sender:" + sender.id),
        kind: "inquiry" as const, at, ...(contentId && { contentId }),
      });
    }
  }
  return events;
}

const DAY = 86400000;
const MSK = 3 * 3600000;

export function reachWindows(now: Date) {
  const local = new Date(+now + MSK);
  const month = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1) - MSK;
  const day = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - MSK;
  const week = day - ((local.getUTCDay() + 6) % 7) * DAY;
  const ranges = [
    { period: "month" as const, since: month, until: +now },
    { period: "month" as const, since: Date.UTC(local.getUTCFullYear(), local.getUTCMonth() - 1, 1) - MSK, until: month },
    { period: "week" as const, since: week, until: +now },
    { period: "week" as const, since: week - 7 * DAY, until: week },
    { period: "day" as const, since: day, until: +now },
    { period: "day" as const, since: day - DAY, until: day },
  ];
  return ranges.filter(r => r.until > r.since).map(r => ({
    ...r, key: new Date(r.since + MSK).toISOString().slice(0, r.period === "month" ? 7 : 10),
  }));
}
