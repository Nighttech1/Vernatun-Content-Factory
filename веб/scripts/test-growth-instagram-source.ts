import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { instagramFunnelEvents, reachWindows, validInstagramSignature } from "../lib/growth-center/instagram-source";

const account = "1001";
const sample = {
  sender: { id: "18" }, recipient: { id: account }, timestamp: Date.UTC(2026,0,1),
  message: { mid: "mid1", text: "Когда встреча?" }, referral: { ref: "gc_V-202601-CAR-01" },
};
const envelope = { object: "instagram", entry: [{ id: account, messaging: [
  sample, { ...sample, sender:{id:account} }, { ...sample, message:{ ...sample.message,is_echo:true } },
  { ...sample, message:{ mid:"reaction" } }, { ...sample, recipient:{id:"222"} },
] }] };
const raw = Buffer.from(JSON.stringify(envelope));
const secret = "fixture";
const header = "sha256=" + createHmac("sha256",secret).update(raw).digest("hex");
assert(validInstagramSignature(raw,header,secret));
assert(!validInstagramSignature(Buffer.from("{}"),header,secret));
const result = instagramFunnelEvents(envelope,account,secret);
assert.equal(result.length,1);
assert.equal(result[0].contentId,"V-202601-CAR-01");
assert(!JSON.stringify(result).includes("Когда"));
assert.notEqual(result[0].personId,"18");
assert.deepEqual(instagramFunnelEvents(envelope,account,secret),result);
const before = reachWindows(new Date("2026-11-30T20:59:00Z"));
const after = reachWindows(new Date("2026-11-30T21:01:00Z"));
assert.equal(before[0].key,"2026-11");
assert.equal(after[0].key,"2026-12");
assert.equal(after[2].key,"2026-11-30");
assert.equal(after[1].until, after[0].since);
console.log("Instagram signatures, inbound DMs, privacy and Moscow reporting windows passed");

async function verifyDelivery() {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { GET, POST } = await import("../app/api/growth-workspace/instagram/route");
  const { analyticsReport } = await import("../lib/growth-center/analytics-store");
  const { syncInstagramReach } = await import("../lib/growth-center/instagram-reach");
  const dir = await mkdtemp(join(tmpdir(), "instagram-delivery-test-"));
  const realFetch = globalThis.fetch;
  Object.assign(process.env, {
    IG_USER_ID: account, IG_WEBHOOK_VERIFY_TOKEN: "fixture-token",
    IG_WEBHOOK_APP_SECRET: secret, INSTAGRAM_ACCESS_TOKEN: "test-token", GROWTH_WORKSPACE_DATA_DIR: dir,
    IG_GRAPH_VERSION: "v27.0", IG_GRAPH_HOST: "graph.instagram.com",
  });
  const endpoint = "https://example.test/api/growth-workspace/instagram";
  try {
    const verification = await GET(new Request(endpoint + "?hub.mode=subscribe&hub.verify_token=fixture-token&hub.challenge=challenge"));
    assert.equal(await verification.text(), "challenge");
    const deliver = (signature: string) => POST(new Request(endpoint, {
      method: "POST", headers: { "X-Hub-Signature-256": signature }, body: JSON.stringify(envelope),
    }));
    assert.equal((await deliver("invalid")).status, 403);
    assert.equal((await deliver(header)).status, 200);
    assert.equal((await deliver(header)).status, 200);
    const person = { sender: { id: "114" }, recipient: { id: account } };
    const changes = [
      { field: "messages", value: { ...person, timestamp: Date.UTC(2026, 0, 3), message: { mid: "ref-dm", text: "Привет" } } },
      { field: "messaging_referral", value: { ...person, timestamp: Date.UTC(2026, 0, 2), referral: { ref: "gc_Card-A" } } },
    ];
    for (const change of changes) {
      const body = JSON.stringify({ object: "instagram", entry: [{ id: account, changes: [change] }] });
      const signature = "sha256=" + createHmac("sha256", secret).update(body).digest("hex");
      const response = await POST(new Request(endpoint, { method: "POST", headers: { "X-Hub-Signature-256": signature }, body }));
      assert.equal(response.status, 200);
    }
    let calls = 0;
    globalThis.fetch = async (input, init) => {
      const url = new URL(String(input));
      assert.equal(url.hostname, "graph.instagram.com");
      assert.equal(url.searchParams.get("metric_type"), "total_value");
      assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer test-token");
      calls++;
      return Response.json({ data: [{ name: "reach", total_value: { value: 110 } }] });
    };
    await syncInstagramReach(new Date("2026-01-15T12:00:00Z"));
    assert.equal(calls, 6);
    const dashboard = await analyticsReport("2026-01", dir);
    assert.equal(dashboard.reach.instagram, 110);
    assert.equal(dashboard.days.find(row=>row.key==="2026-01-15")?.reach.instagram, 110);
    assert.equal(dashboard.impact["V-202601-CAR-01"].desire, 1);
    assert.equal(dashboard.impact["Card-A"].desire, 1);
    assert.equal(dashboard.counts.desire, 2);
    // A third-party error must leave the last verified snapshot intact.
    globalThis.fetch = async () => new Response(null, { status: 429 });
    await syncInstagramReach(new Date("2026-01-16T12:00:00Z"));
    assert.equal((await analyticsReport("2026-01", dir)).reach.instagram, 110);
  } finally {
    globalThis.fetch = realFetch;
    await rm(dir, { recursive: true, force: true });
  }
}
verifyDelivery().then(() => console.log("Webhook delivery, replay and range reach persist to SQLite")).catch(error => {
  console.error(error);
  process.exitCode = 1;
});
