import { createHash, timingSafeEqual } from "node:crypto";
import { recordAnalyticsEvents } from "@/lib/growth-center/analytics-store";
import { instagramFunnelEvents, validInstagramSignature } from "@/lib/growth-center/instagram-source";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const digest = (s: string) => createHash("sha256").update(s).digest();
const LIMIT = 2 * 1024 * 1024;

export async function GET(req: Request) {
  const query = new URL(req.url).searchParams;
  const token = process.env.IG_WEBHOOK_VERIFY_TOKEN;
  if (!token || query.get("hub.mode") !== "subscribe" ||
      !timingSafeEqual(digest(query.get("hub.verify_token") ?? ""), digest(token))) {
    return new Response(null, { status: 403 });
  }
  return new Response(query.get("hub.challenge") ?? "", { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request) {
  const secret = process.env.IG_WEBHOOK_APP_SECRET;
  const account = process.env.IG_USER_ID;
  if (!secret || !account) return new Response(null, { status: 503 });
  if (!req.body || Number(req.headers.get("content-length")) > LIMIT) return new Response(null, { status: 413 });
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = req.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > LIMIT) { await reader.cancel(); return new Response(null, { status: 413 }); }
    chunks.push(value);
  }
  const raw = Buffer.concat(chunks);
  if (!validInstagramSignature(raw, req.headers.get("X-Hub-Signature-256"), secret)) return new Response(null, { status: 403 });
  let body: unknown;
  try { body = JSON.parse(raw.toString("utf8")); }
  catch { return new Response(null, { status: 400 }); }
  const events = instagramFunnelEvents(body, account, secret);
  try {
    for (let i = 0; i < events.length; i += 100) await recordAnalyticsEvents("instagram", events.slice(i,i+100));
  } catch { return new Response(null, { status: 503 }); }
  return new Response("OK");
}
