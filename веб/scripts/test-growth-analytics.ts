import { strict as assert } from "node:assert";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { analyticsReport, archiveClosedAnalyticsMonths, saveMonthlyFact, recordAnalyticsEvents, authorizedEventSource, AnalyticsError } from "../lib/growth-center/analytics-store";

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
    assert.equal(empty.days.length,30);
    assert.equal((await analyticsReport("2024-02", directory)).days.at(-1)?.key,"2024-02-29");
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
    assert.equal(report.days[0].key,"2026-11-01");
    assert.equal(report.days[0].counts.registration,1); // 21:00 UTC begins the next Moscow day
    assert.equal(report.days[0].reach.instagram,null); // the monthly total is not a daily measurement
    assert.equal(report.days[3].counts.return,1);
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
    const firstMedia = {id:"first-media", kind:"mediaSnapshot", contentId:"clip-code", at:"2026-11-24T12:00:00Z",
      publishedDay:"2026-11-23", observedFormat:"custom-reels", metrics:{views:100, shares:0, saves:3}};
    const firstDec = { ...firstMedia, id:"next-snapshot", at:"2026-12-01T10:00:00Z", metrics:{views:130,shares:5} };
    await recordAnalyticsEvents("instagram", [firstMedia, firstDec], directory, clock);
    assert.equal((await recordAnalyticsEvents("instagram",[firstDec],directory,clock)).replayed,1);
    const mediaFormats = {...formats, "clip-code":"custom-clips-to-reels", clip:"custom-clips-to-reels", yt:"youtube", yt2:"youtube", short:"youtube-shorts", telegram:"tg-articles", article:"site-articles"};
    const aliases = {"clip-code":"clip"};
    const old = await analyticsReport("2026-11",directory,"custom-reels",mediaFormats,aliases);
    assert.equal(old.metrics?.views,100);
    assert.equal(old.metrics?.shares,0);
    assert.equal(old.weeks.find(w=>w.key==="2026-11-23")?.metrics?.views,100);
    const next = await analyticsReport("2026-12",directory,"custom-clips-to-reels",mediaFormats,aliases);
    assert.equal(next.module,"custom-reels");
    assert.deepEqual(next.metrics,{views:30,likes:null,shares:5,saves:null,comments:null,averageWatchSeconds:null});
    assert.equal(next.impactMetrics?.clip.views,30);
    const native = {id:"ig-dec",kind:"mediaPeriod",contentId:"clip",period:"month",key:"2026-12",at:"2026-12-02T12:00:00Z",metrics:{views:41, shares:11}};
    await recordAnalyticsEvents("instagram",[native,{...native,id:"ig-late-arrival",at:"2026-12-01T12:00:00Z",metrics:{views:13,shares:2}}], directory,clock);
    const corrected = await analyticsReport("2026-12",directory,"custom-reels",mediaFormats,aliases);
    assert.equal(corrected.metrics?.views,41); // same publication under two IDs, native bucket wins
    assert.equal(corrected.weeks.find(w=>w.key==="2026-11-30")?.metrics?.views,30); // independent week
    const yt = {...native,contentId:"yt",id:"long-form",metrics:{views:10,likes:2,comments:1,watchSeconds:600,watchedViews:10}};
    await recordAnalyticsEvents("youtube",[yt, {...yt,id:"second",contentId:"yt2",metrics:{views:30, watchSeconds:300, watchedViews:30}},
      {...yt,id:"short-form",contentId:"short",metrics:{views:21,shares:4}},
      {...yt,id:"wrong-channel",contentId:"clip",metrics:{views:999999}}],directory,clock);
    assert.equal((await analyticsReport("2026-12",directory,"youtube",mediaFormats,aliases)).metrics?.averageWatchSeconds,22.5);
    assert.equal((await analyticsReport("2026-12",directory,"youtube-shorts",mediaFormats,aliases)).metrics?.views,21);
    await recordAnalyticsEvents("telegram",[{...native,id:"tg-post",contentId:"telegram",metrics:{views:31}}],directory,clock);
    await recordAnalyticsEvents("site",["pv-a","pv-b"].map(id=>({...registered,id,kind:"visit",at:"2026-12-01T12:00:00Z",contentId:"article"})),directory,clock);
    const general = await analyticsReport("2026-12",directory,"all",mediaFormats,aliases);
    assert.equal(general.metrics?.views,41+40+21+31+2);
    assert.equal(general.counts.awareness,1); // known people independent of total views
    await assert.rejects(recordAnalyticsEvents("site",[native],directory,clock),errorCode("invalid_source_event"));
    await assert.rejects(recordAnalyticsEvents("youtube",[{...yt,metrics:{watchSeconds:20}}],directory,clock),errorCode("invalid_events"));
    const unknownBaseline = {...firstMedia,contentId:"discovered-older",publishedDay:"2025-02-01",id:"older-ig",metrics:{views:12000}};
    await recordAnalyticsEvents("instagram",[unknownBaseline],directory,clock);
    assert.equal((await analyticsReport("2026-11",directory,"custom-reels",mediaFormats,aliases)).metrics?.views,100);
    await recordAnalyticsEvents("instagram",[{...unknownBaseline,id:"older-ig-again",at:firstDec.at,metrics:{views:12004}}],directory,clock);
    assert.equal((await analyticsReport("2026-12",directory,"custom-reels",mediaFormats,aliases)).metrics?.views,45);

    const day = { ...native, id:"daily-native",kind:"mediaPeriod",period:"day",key:"2026-12-01",contentId:"short2",metrics:{views:0, shares:2}};
    const shortFormats = {...mediaFormats,short2:"youtube-shorts"};
    await recordAnalyticsEvents("youtube",[day], directory,clock);
    const shortReport = await analyticsReport("2026-12",directory,"youtube-shorts",shortFormats,aliases);
    assert.equal(shortReport.days[0].metrics?.views,0);
    assert.equal(shortReport.days[0].metrics?.shares,2);
    assert.equal(shortReport.days[1].metrics?.shares,null);
    assert.equal(shortReport.metrics?.views,21); // monthly result of another video + observed daily zero
    assert.equal(shortReport.metrics?.shares,6);
    assert.equal(shortReport.weeks[0].metrics?.shares,2);
    await assert.rejects(recordAnalyticsEvents("instagram",[{...reach,period:"day",key:"2026-11-31"}],directory,clock),errorCode("invalid_reach_period"));
    const submitted = { month: "2026-11", expectedRevision: 0, counts: {
      awareness: 52, desire: 11, registration: 6, attendance: 3, return: 2, membership: 0,
    } };
    const beforeMonthly = await analyticsReport(submitted.month, directory);
    const repeat = await Promise.all([1, 2].map(() => saveMonthlyFact(submitted, directory, clock)));
    assert.deepEqual(repeat[0], repeat[1]);
    assert.equal(repeat[0].revision, 1);
    const monthly = await analyticsReport(submitted.month, directory);
    assert.deepEqual(monthly.counts, submitted.counts);
    assert.deepEqual(monthly.reportedFact, repeat[0]);
    assert.deepEqual(monthly.weeks, beforeMonthly.weeks);
    assert.deepEqual(monthly.days, beforeMonthly.days);
    assert.deepEqual(monthly.impact, beforeMonthly.impact);
    assert.deepEqual(monthly.reach, beforeMonthly.reach);
    const following = await analyticsReport("2026-12", directory);
    assert.deepEqual(following.months.at(-2)?.counts, submitted.counts);
    assert.equal(following.reportedFact, null);
    assert.equal((await analyticsReport(submitted.month, directory, "custom-reels", mediaFormats)).reportedFact, null);
    const correctedMonth = { ...submitted, counts: { ...submitted.counts, awareness: 65 } };
    await assert.rejects(saveMonthlyFact(correctedMonth, directory, clock), errorCode("monthly_revision_conflict"));
    assert.equal((await saveMonthlyFact({ ...correctedMonth, expectedRevision: 1 }, directory, clock)).revision, 2);
    await assert.rejects(saveMonthlyFact({ ...submitted, month: "2027-12" }, directory, clock), errorCode("invalid_monthly_fact"));
    // Freeze a month on Moscow midnight, catch up after downtime, accept late events,
    // and keep the owner's independent correction. December data must never enter January.
    const isolated = path.join(directory, "rollover");
    const beforeClose = new Date("2026-12-31T20:59:59Z");
    const afterClose = new Date("2026-12-31T21:00:00Z");
    const entry = { kind: "registration", id: "rollover-reg", personId: "guest", at: beforeClose.toISOString() };
    await recordAnalyticsEvents("bot", [entry], isolated, beforeClose);
    assert.equal((await archiveClosedAnalyticsMonths(isolated, beforeClose)).changed, 0);
    assert.equal((await archiveClosedAnalyticsMonths(isolated, afterClose)).changed, 1);
    assert.equal((await archiveClosedAnalyticsMonths(isolated, new Date("2027-04-15T10:00Z"))).changed, 0);
    const january = await analyticsReport("2027-01", isolated);
    assert.equal(january.previousAvailableMonth, "2026-12");
    assert.equal(january.counts.registration, null);
    assert.equal(january.months.at(-2)?.counts.registration, 1);
    const correctedCounts = { ...submitted.counts, registration: 12 };
    await saveMonthlyFact({ month: "2026-12", counts: correctedCounts, expectedRevision: 0 }, isolated, afterClose);
    await recordAnalyticsEvents("bot", [{ ...entry, id: "late", personId: "other" }], isolated, afterClose);
    assert.equal((await analyticsReport("2026-12", isolated)).counts.registration, 12);
    assert.equal((await archiveClosedAnalyticsMonths(isolated, afterClose)).changed, 0);
    assert.equal((await analyticsReport("2028-02", isolated)).previousAvailableMonth, "2026-12");
    console.log("Growth analytics: retries, concurrent writes, atomic conflicts, Moscow periods, lifetime backfill, reach snapshots, attribution, auth and unknowns passed");
  } finally { await rm(directory, {recursive:true, force:true}); }
}
test().catch(error => { console.error(error); process.exitCode = 1; });
