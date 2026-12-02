import { strict as assert } from "node:assert";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { analyticsReport, recordAnalyticsEvents, authorizedEventSource, AnalyticsError } from "../lib/growth-center/analytics-store";

async function test() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "growth-analytics-"));
  const clock = new Date("2026-12-10T15:30:00Z");
  const errorCode = (code: string) => (error: unknown) => error instanceof AnalyticsError && error.code === code;
  try {
    const token = "a".repeat(32);
    assert.equal(authorizedEventSource("Bearer " + token, { GROWTH_SITE_EVENT_SECRET: token }), "site");
    assert.throws(() => authorizedEventSource("Bearer " + token, { GROWTH_SITE_EVENT_SECRET: token, GROWTH_BOT_EVENT_SECRET: token }), errorCode("invalid_credentials"));
    const empty = await analyticsReport("2026-11", directory);
    assert.equal(empty.counts.desire, null);
    assert.equal(empty.months.length, 12);
    assert.equal(empty.weeks[0].key, "2026-10-26");

    const registered = { id: "b1", kind: "registration", at: "2026-10-31T21:00:00Z", personId: "member:p1", contentId: "V-202611-REL-03" };
    const calls = await Promise.all([1, 2, 3].map(() => recordAnalyticsEvents("bot", [registered], directory, clock)));
    assert.equal(calls.reduce((sum, r) => sum + r.accepted, 0), 1);
    await recordAnalyticsEvents("instagram", [{ ...registered, id: "ig1", kind: "inquiry" }], directory, clock);
    await recordAnalyticsEvents("site", [{ ...registered, id: "site1", kind: "visit" }], directory, clock);

    const attend = { id: "a", kind: "attendance", at: "2026-11-04T16:00:00Z", personId: "person" };
    await recordAnalyticsEvents("bot", [attend, { ...attend, id: "a2", at: "2026-11-11T16:00:00Z" }], directory, clock);
    await recordAnalyticsEvents("bot", [{ ...attend, id: "a0", at: "2026-10-04T16:00:00Z" }], directory, clock);
    const reach = { kind: "reach", period: "month", key: "2026-11", id: "ig-first", value: 0, at: "2026-11-10T00:00:00Z" };
    await recordAnalyticsEvents("instagram", [reach, { ...reach, id: "ig-last", value: 44, at: "2026-12-01T05:00:00Z" }], directory, clock);
    await assert.rejects(recordAnalyticsEvents("bot", [{ ...registered, id: "partial", personId: "other" }, { ...registered, personId: "wrong-person" }], directory, clock), errorCode("idempotency_conflict"));
    await assert.rejects(recordAnalyticsEvents("site", [registered], directory, clock), errorCode("invalid_source_event"));
    await assert.rejects(recordAnalyticsEvents("instagram", [{ ...reach, period: "week", key: "2026-11-01" }], directory, clock), errorCode("invalid_reach_period"));
    const report = await analyticsReport("2026-11", directory);
    assert.deepEqual(report.counts, {awareness:45, desire:1, registration:1, attendance:null, return:1, membership:1});
    assert.deepEqual(report.reach, { site:1, instagram:44 });
    assert.equal(report.impact["V-202611-REL-03"].desire, 1);
    assert.equal(report.weeks[0].counts.registration, 1);
    assert.equal(report.weeks[0].reach.instagram, null);
    assert.equal(report.months.at(-2)?.counts.attendance, 1);

    await recordAnalyticsEvents("bot", [{ ...attend, id:"h3", visitNumber: 3, personId: "new", at:"2026-10-01T17:00:00Z" },{ ...attend, id:"h4", personId: "new" }], directory, clock);
    assert.equal((await analyticsReport("2026-11",directory)).counts.membership, 2);
    const dm = { id:"dm", kind:"inquiry", at:"2026-11-02T12:00:00Z", personId:"ig-anon" };
    const referral = { id:"click", kind:"referral", at:"2026-10-30T12:00:00Z", personId:dm.personId, contentId:"rel" };
    await recordAnalyticsEvents("instagram", [dm], directory, clock);
    await recordAnalyticsEvents("instagram", [
      referral,
      { ...referral, id:"too-late", at:"2026-11-03T12:00:00Z", contentId:"late" },
      { ...dm, id:"old-ref", at:"2026-11-25T12:00:00Z" },
      { ...dm, id:"own-tag", at:"2026-11-04T12:00:00Z", contentId:"explicit" },
      { ...referral, id:"click2", personId:"other-visitor", contentId:"referral-only" },
    ], directory, clock);
    const attributed = await analyticsReport("2026-11", directory);
    assert.equal(attributed.counts.desire, 2);
    assert.equal(attributed.impact.rel.desire, 1);
    assert.equal(attributed.impact.explicit.desire, 1);
    assert(!attributed.impact.late && !attributed.impact["referral-only"]);
    assert.equal((await analyticsReport("2026-10", directory)).counts.desire, null);
    await recordAnalyticsEvents("site", [{ ...registered, id: "site2", kind: "visit", contentId: "second-reel" }], directory, clock);
    await recordAnalyticsEvents("bot", [{ ...registered, id: "joined", kind: "attendance", contentId: undefined, at: "2026-11-01T19:00:00Z" }], directory, clock);
    const formats = { "V-202611-REL-03": "custom-reels", "second-reel": "custom-reels", explicit: "site-articles" };
    const reels = await analyticsReport("2026-11", directory, "custom-reels", formats);
    assert.deepEqual(reels.counts, {awareness: 1, desire: 1, registration: 1, attendance: 1, return: null, membership: null});
    assert.equal(reels.reach.instagram, null);
    assert.equal(reels.weeks[0].counts.attendance, 1);
    assert.equal(reels.comparison?.["site-articles"].desire, 1);
    assert.equal(reels.comparison?.["custom-reels"].awareness, 1);
    assert(!reels.impact.explicit);
    console.log("Growth analytics: retries, concurrent writes, atomic conflicts, Moscow periods, lifetime backfill, reach snapshots, attribution, auth and unknowns passed");
  } finally { await rm(directory, {recursive:true, force:true}); }
}
test().catch(error => { console.error(error); process.exitCode = 1; });
