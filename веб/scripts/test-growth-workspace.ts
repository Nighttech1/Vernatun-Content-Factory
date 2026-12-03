import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { createWorkspaceStore, WorkspaceError, workspaceView } from "../lib/growth-center/workspace-store";
import { releaseDeadline, releaseTiming } from "../lib/schedule/release-deadline";
import { isLegacyPlanFixture } from "../lib/growth-center/studio-plan-drafts";
import type { DraftApi } from "../lib/db/sprint8-mappers";
import { emptyCounts, getWeeklySeries, moscowWeekKey, validateWorkspaceCommand, weekCutoff, type WorkspaceCapabilities, type WorkspaceCommand } from "../lib/growth-center/workspace-model";
import { getWorkspaceAuth, issueSession, readAuthConfig, requireWorkspaceMutation, revokeSession, SESSION_COOKIE, CSRF_HEADER } from "../lib/growth-center/workspace-auth";
import { deliverWorkspaceItem, flushWorkspaceGit, readGitConfig } from "../lib/growth-center/workspace-github";

let count = 0;
async function test(name: string, run: () => unknown | Promise<unknown>) { await run(); count++; console.log(`PASS workspace ${name}`); }
const reject = (promise: Promise<unknown>, code: string) => assert.rejects(promise, error => error instanceof WorkspaceError && error.code === code);
const caps: WorkspaceCapabilities = { authConfigured: true, authenticated: true, writeEnabled: true, gitConfigured: false, schedulerEnabled: false, csrfToken: null };
const gitEnv = { GROWTH_GITHUB_REPOSITORY: "test-owner/test-repo", GROWTH_GITHUB_BRANCH: "test-backup", GROWTH_SCOUT_BRANCH: "test-scout", GROWTH_GITHUB_TOKEN: "isolated-fixture-token-not-real" };
const authEnv = { GROWTH_ADMIN_SECRET: "fixture-only-owner-secret-at-least-32-characters", GROWTH_ALLOWED_ORIGIN: "https://localhost:3443", NODE_ENV: "production" };
async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "growth-workspace-tests-"));
  let now = new Date("2026-11-10T12:00:00Z");
  const store = createWorkspaceStore({ directory: path.join(root, "primary"), now: () => now });
  const mutate = async (command: Omit<WorkspaceCommand, "expectedRevision" | "requestId">, requestId = `request-${count}-${Date.now()}`) => store.mutate({ ...command, expectedRevision: (await store.read()).revision, requestId } as WorkspaceCommand);
  try {
    await test("seed preserves 24 production IDs and all counts unknown", async () => { const state = await store.read(); assert.equal(state.cards.length, 24); assert.equal(new Set(state.cards.map(card => card.id)).size, 24); assert.deepEqual(workspaceView(state, caps, now).counts, emptyCounts()); assert(state.cards.every(card => card.script === null && card.origin.evidence === "unverified" && card.publication === null)); });
    await test("monthly schedule follows Moscow rules across restarts and preserves manual releases", async () => {
      let instant = new Date("2026-12-31T20:59:00Z");
      const options = {directory:path.join(root, "rule-schedule"), now:() => instant};
      const a = createWorkspaceStore(options), b = createWorkspaceStore(options);
      const rules = [{id:"weekly", contentTypeId:"custom-reels", platformId:"ig-main",
        platformLabel:"Instagram", time:"19:30", frequency:"every_friday" as const, enabled:true}];
      const first = await a.mutate({type:"set_schedule_rules", rules, requestId:"rules",
        expectedRevision:(await a.read()).revision});
      const jan = first.state.cards.filter(c => c.scheduleSlot);
      assert.equal(jan.length, 5);
      assert.equal(jan[0].scheduleSlot?.date,"2027-01-01");
      assert.equal((await b.read()).revision,first.state.revision);
      await b.mutate({type:"update_card",cardId:jan[0].id,patch:{title:"Свой рилс", plannedDate:"2027-01-09"},
        expectedRevision:first.state.revision,requestId:"reschedule"});
      instant = new Date("2026-12-31T21:01:00Z");
      await b.refreshRuleSchedule();
      const persisted = JSON.parse(await fs.readFile(path.join(options.directory,"state.json"), "utf8"));
      assert(persisted.cards.some((card: {scheduleSlot?: {date:string}}) => card.scheduleSlot?.date === "2027-02-05"));
      const rolled = await b.read();
      assert.equal(rolled.cards.filter(c=>c.scheduleSlot).length,9);
      assert.equal((await a.read()).revision,rolled.revision);
      const adjusted = await a.mutate({type:"set_schedule_rules", rules:[], requestId:"clear-rules", expectedRevision:rolled.revision});
      const visible = workspaceView(await b.read(),caps).activeCardIds.filter(id => id.startsWith("rule-slot-"));
      assert.deepEqual(visible,[jan[0].id]);
      assert.equal(adjusted.state.cards.find(c=>c.id===jan[0].id)?.title,"Свой рилс");
      assert.equal(adjusted.state.cards.find(c=>c.id===jan[0].id)?.plannedDate,"2027-01-09");
    });
    await test("existing scheduled Reels fill the rule slot before generating an extra card", async () => {
      const now = () => new Date("2027-01-01T07:00:00Z");
      const drafts = [{id:"club-reel",title:"Рилс клуба",moduleId:"custom-reels",format:"Рилс",slotDate:"2027-01-01"}];
      const store = createWorkspaceStore({directory:path.join(root,"booked-rule"),now,
        studioDrafts:async()=>({drafts,incomplete:false})});
      const result = await store.mutate({type:"set_schedule_rules",expectedRevision:(await store.read()).revision,requestId:"booked",
        rules:[{id:"release",contentTypeId:"custom-reels",platformId:"ig-main",time:"19:00",frequency:"every_friday",enabled:true}]});
      assert(!result.state.cards.some(card=>card.scheduleSlot?.date==="2027-01-01"));
      assert(result.state.cards.some(card=>card.scheduleSlot?.date==="2027-01-08"));
    });
    await test("release deadlines use the scheduled Moscow minute or the end of its local day", () => {
      const timed = releaseDeadline("2026-12-03","10:00");
      const midnight = Date.parse("2026-12-03T21:00:00Z");
      const dayEnd = releaseDeadline("2026-12-03");
      assert.equal(timed, Date.parse("2026-12-03T07:00:00Z"));
      assert.equal(dayEnd, midnight - 1);
      assert.equal(releaseTiming(dayEnd, undefined, midnight - 1), "pending");
      assert.equal(releaseTiming(dayEnd, undefined, midnight), "overdue");
      assert.equal(releaseTiming(timed,"2026-12-03T07:00:00.000Z",midnight), "on-time");
      assert.equal(releaseTiming(timed,"2026-12-03T07:00:00.001Z",midnight), "late");
      assert.equal(releaseTiming(null, undefined, midnight), "pending");
      assert.equal(releaseTiming(null, now.toISOString(), midnight), "done-undated");
    });
    await test("release checkmarks retain the server time through retries, another device, and an edit", async () => {
      let instant = new Date("2026-12-03T06:59:57Z");
      const opts = {directory:path.join(root,"completions"), now:()=>instant, hasScheduledPost:async(id:string)=>id==="slot-only"};
      const a = createWorkspaceStore(opts), b = createWorkspaceStore(opts);
      const initial = await a.read(), id=initial.cards[0].id;
      const request = {type:"set_release_completed", releaseId:id, completed:true, expectedRevision:initial.revision, requestId:"done"} as const;
      const saved = await a.mutate(request);
      const checked = instant.toISOString();
      instant = new Date("2026-12-03T07:00:03Z");
      assert.equal((await b.mutate(request)).state.releaseCompletions?.[id], checked);
      await reject(b.mutate({...request,requestId:"stale",completed:false}), "revision_conflict");
      const again = await b.mutate({...request,requestId:"again",expectedRevision:saved.state.revision});
      assert.equal(again.state.releaseCompletions?.[id], checked);
      const edited = await a.mutate({type:"update_card", cardId:id, patch:{plannedDate:"2026-12-02"},
        requestId:"edit-date", expectedRevision:again.state.revision});
      assert.equal(edited.state.cards.find(c => c.id === id)?.publication,initial.cards[0].publication);
      const loaded = workspaceView(await b.read(), caps);
      assert.equal(loaded.releaseCompletions?.[id], checked);
      assert.equal(releaseTiming(releaseDeadline("2026-12-02"), loaded.releaseCompletions?.[id],instant.getTime()), "late");
      const clear = await a.mutate({...request,requestId:"clear",completed:false,expectedRevision:loaded.revision});
      assert.equal(clear.state.releaseCompletions?.[id], undefined);
      assert.equal(releaseTiming(releaseDeadline("2026-12-02"), undefined, instant.getTime()), "overdue");
      await reject(a.mutate({...request,requestId:"unknown",releaseId:"missing",expectedRevision:clear.state.revision}),"card_not_found");
      const slot = await a.mutate({...request,requestId:"slot",releaseId:"slot-only",expectedRevision:clear.state.revision});
      assert.equal(slot.state.releaseCompletions?.["slot-only"],instant.toISOString());
    });
    await test("only proven untouched historical demo outputs are hidden from the plan", async () => {
      const createdAt = "2026-10-16T12:00:00Z";
      const row: DraftApi = {id:"draft-s54-a", title:"Армянский алфавит", moduleId:"carousel-engine",
        status:"unpublished",createdAt,updatedAt:createdAt,slides:[{imageUrl:"/generated/carousel/s54-a-123/slide_01.png"}]};
      assert(isLegacyPlanFixture(row,false));
      assert(!isLegacyPlanFixture(row,true));
      assert(!isLegacyPlanFixture({...row,updatedAt:"2026-10-17T12:00:00Z"},false));
      assert(!isLegacyPlanFixture({...row,status:"scheduled"},false));
      assert(!isLegacyPlanFixture({...row,id:"real-task"},false));
      assert(!isLegacyPlanFixture({...row,slides:[{imageUrl:"/our/cover.png"}]},false));
      const smoke = {...row, id:"vernatun-smoke-3-A", sourceCompetitorId:"vernatun-smoke"};
      assert(isLegacyPlanFixture(smoke,false));
      assert(!isLegacyPlanFixture({...smoke,sourceCompetitorId:"real-reference"},false));
    });
    await test("real Studio drafts from multiple formats share durable dates, titles and kanban order", async () => {
      const drafts = [
        {id:"studio-reel-draft", title:"Рабочий рилс", moduleId:"custom-reels", format:"Рилс"},
        {id:"studio-article-draft", title:"Рабочая статья", moduleId:"site-articles", format:"Статья"},
      ];
      const options = {directory:path.join(root,"studio-plan"), studioDrafts:async () => ({drafts, incomplete:false})};
      const primary = createWorkspaceStore(options);
      const state = await primary.read();
      assert.deepEqual(workspaceView(state,caps).activeCardIds, drafts.map(row => row.id));
      const cardId = drafts[1].id;
      const edit = await primary.mutate({type:"update_card",cardId,expectedRevision:state.revision,requestId:"date",
        patch:{plannedDate:"2026-12-17",title:"Уточнённое название статьи"}});
      await primary.mutate({type:"move_card",cardId,column:"development",beforeCardId:null,
        expectedRevision:edit.state.revision,requestId:"move-draft"});
      drafts[1].title = "Новое название из студии";
      const reopened = createWorkspaceStore(options);
      const saved = await reopened.read();
      const card = saved.cards.find(row => row.id === cardId)!;
      assert.equal(card.plannedDate,"2026-12-17"); assert.equal(card.column,"development");
      assert.equal(card.title,"Уточнённое название статьи"); assert.equal(card.studioDraft?.sourceTitle,drafts[1].title);
      assert.equal(saved.cards.filter(row => row.id === cardId).length,1);
      assert.deepEqual((await reopened.read()).revision,saved.revision);
      await reopened.mutate({type:"update_card",cardId,patch:{plannedDate:null},requestId:"clear-date",expectedRevision:saved.revision});
      assert.equal((await createWorkspaceStore(options).read()).cards.find(row => row.id === cardId)?.plannedDate,null);
      assert(!validateWorkspaceCommand({type:"update_card",cardId,patch:{plannedDate:"2026-02-30"},requestId:"bad-date",expectedRevision:0}).ok);
    });
    const save: WorkspaceCommand = { type: "save_counts", counts: { ...emptyCounts(), awareness: 0, desire: 7 }, source: "Изолированный тест, не измерения клуба", expectedRevision: 0, requestId: "first-facts" };
    await test("durable save and second store see same facts with real zero distinct from null", async () => { await store.mutate(save); const second = createWorkspaceStore({ directory: path.join(root, "primary"), now: () => now }); assert.deepEqual(workspaceView(await second.read(), caps, now).counts, save.counts); const mode = (await fs.stat(path.join(root, "primary", "state.json"))).mode & 0o777; assert.equal(mode, 0o600); });
    await test("stale revision and reused key with changed payload fail", async () => { await reject(store.mutate({ ...save, requestId: "stale" }), "revision_conflict"); await reject(store.mutate({ ...save, source: "Changed" }), "idempotency_conflict"); });
    await test("all formats can move forwards backwards and arbitrary columns without publication", async () => { const card = (await store.read()).cards[0]; for (const column of ["release", "task", "approval", "shooting", "development"] as const) { await mutate({ type: "move_card", cardId: card.id, column, beforeCardId: null } as WorkspaceCommand); const changed = (await store.read()).cards.find(row => row.id === card.id)!; assert.equal(changed.column, column); assert.equal(changed.publication, null); } });
    await test("idempotent replay returns current state and original applied revision", async () => { const result = await store.mutate(save); assert(result.receipt.replayed); assert.equal(result.receipt.appliedRevision, 1); assert(result.state.revision > result.receipt.appliedRevision); });
    await test("concurrent stores permit one matching CAS and never lose a committed update", async () => { const a = createWorkspaceStore({ directory: path.join(root, "primary"), now: () => now }); const b = createWorkspaceStore({ directory: path.join(root, "primary"), now: () => now }); const revision = (await a.read()).revision; const commands = [a, b].map((s, i) => s.mutate({ type: "save_counts", counts: { ...emptyCounts(), registration: i }, source: "Concurrency fixture", expectedRevision: revision, requestId: `parallel-${i}` })); const results = await Promise.allSettled(commands); assert.equal(results.filter(result => result.status === "fulfilled").length, 1); assert.equal((await a.read()).revision, revision + 1); });
    await test("invalid strict commands and public-source boundaries rejected", async () => { assert(!validateWorkspaceCommand({ ...save, actor: "OWNER" }).ok); for (const url of ["javascript:alert(1)", "http://localhost/x", "http://127.0.0.1/x", "http://10.0.0.2/x", "https://user:password@example.org/x"]) assert(!validateWorkspaceCommand({ type: "update_card", cardId: "V-202611-REL-01", patch: { origin: { url, evidence: "verified", observedAt: "2026-11-09", note: "fixture" } }, expectedRevision: 0, requestId: "invalid-origin" }).ok); });
    await test("title script department and publication proof update without changing seed identity", async () => { const card = (await store.read()).cards[0]; await mutate({ type: "update_card", cardId: card.id, patch: { title: "Проверяемая новая тема", script: "Изолированный сценарий", publication: { url: "https://example.org/fixture-publication", publishedAt: "2026-11-10" } } } as WorkspaceCommand); const changed = (await store.read()).cards.find(row => row.id === card.id)!; assert.equal(changed.id, card.id); assert.equal(changed.briefPath, card.briefPath); assert.equal(changed.title, "Проверяемая новая тема"); assert.equal(changed.publication?.publishedAt, "2026-11-10"); await reject(mutate({ type: "update_card", cardId: card.id, patch: { publication: { url: "https://example.org/fixture", publishedAt: "2026-11-11" } } } as WorkspaceCommand), "future_evidence_date"); });
    await test("Scout request is server-generated manual queue and excludes sessions", async () => { const card = (await store.read()).cards[0]; const result = await mutate({ type: "request_scout", cardId: card.id } as WorkspaceCommand); const request = result.state.scoutRequests.at(-1)!; assert.equal(request.status, "queued"); assert(request.id.startsWith("scout-")); assert(request.gitPath.endsWith(`/${request.id}/00-request.json`)); const payload = JSON.parse(result.state.outbox.find(item => item.id === request.id)!.payload); assert.equal(payload.id, request.id); assert.equal(payload.cardId, card.id); assert.deepEqual(payload.card.channels, card.channels); assert(payload.manualTrigger.includes("обновляй инфу")); assert(!("sessions" in payload)); });
    await test("backup snapshot omits secrets sessions receipts outbox", async () => { await store.addSession({ id: "test-session", csrfToken: "fixture-csrf", expiresAt: "2026-11-11T00:00:00Z" }); await mutate({ type: "save_counts", counts: emptyCounts(), source: "Unknown fixture" } as WorkspaceCommand); const backup = (await store.read()).outbox.filter(item => item.kind === "backup").at(-1)!; const payload = JSON.parse(backup.payload); for (const field of ["sessions", "receipts", "outbox", "capabilities"]) assert(!(field in payload)); assert(!backup.payload.includes("fixture-csrf")); });
    await test("Sunday cutoff exact Moscow and closed one-minute gap", async () => { assert.equal(moscowWeekKey(new Date("2026-11-15T20:58:59Z")), "2026-11-09"); assert.equal(weekCutoff("2026-11-09"), "2026-11-15T20:59:00.000Z"); now = new Date("2026-11-15T20:58:59Z"); await mutate({ type: "save_counts", counts: { ...emptyCounts(), awareness: 9 }, source: "Last pre-cutoff fixture" } as WorkspaceCommand); now = new Date("2026-11-15T20:59:00Z"); await reject(mutate({ type: "save_counts", counts: { ...emptyCounts(), awareness: 100 }, source: "Late fixture" } as WorkspaceCommand), "week_closed"); const sealed = await store.sealDueWeeks(); assert.equal(sealed.snapshots[0].counts.awareness, 9); assert.equal(sealed.snapshots[0].capturedAt, now.toISOString()); const revision = sealed.revision; assert.equal((await store.sealDueWeeks()).revision, revision); });
    await test("new week starts unknown and late data does not backfill absent weeks", async () => { now = new Date("2026-11-30T10:00:00Z"); const before = workspaceView(await store.read(), caps, now); assert.deepEqual(before.counts, emptyCounts()); await mutate({ type: "save_counts", counts: { ...emptyCounts(), awareness: 77 }, source: "New week fixture" } as WorkspaceCommand); const snapshots = (await store.read()).snapshots; assert.equal(snapshots.length, 3); assert.equal(snapshots[0].counts.awareness, 9); assert.equal(snapshots[1].counts.awareness, null); assert.equal(snapshots[2].counts.awareness, null); assert(snapshots.every(snapshot => snapshot.capturedAt >= snapshot.cutoffAt)); });
    await test("corrections immutable versions and latest-only chart", async () => { const original = JSON.stringify((await store.read()).snapshots[0]); await mutate({ type: "correct_snapshot", weekKey: "2026-11-09", counts: { ...emptyCounts(), awareness: 11 }, source: "Correction fixture", reason: "Уточнение по проверенному учёту" } as WorkspaceCommand); const state = await store.read(); assert.equal(JSON.stringify(state.snapshots[0]), original); const correction = state.snapshots.at(-1)!; assert.equal(correction.version, 2); assert.equal(correction.supersedesVersion, 1); const series = getWeeklySeries(workspaceView(state, caps, now), "awareness"); assert.equal(series.length, 3); assert.equal(series[0].value, 11); assert.equal(series[0].kind, "correction"); assert.equal(series[1].value, null); });
    await test("missing auth config and forged OWNER do not authorize", async () => { assert(!readAuthConfig({}).configured); assert(!readAuthConfig({ ...authEnv, GROWTH_ALLOWED_ORIGIN: "http://localhost:3000" }).configured); const fake = new Request("https://localhost:3443/api/growth-workspace", { method: "POST", headers: { Origin: authEnv.GROWTH_ALLOWED_ORIGIN, "x-cf-user-id": "OWNER", Cookie: "cf_user_id=OWNER" } }); await reject(requireWorkspaceMutation(fake, {}, store), "workspace_auth_not_configured"); await reject(requireWorkspaceMutation(fake, authEnv, store), "authentication_required"); });
    now = new Date();
    let cookie = "", csrf = "";
    await test("signed owner session persistent nonce Secure HttpOnly and CSRF", async () => { const login = new Request("https://localhost:3443/api/growth-workspace/session", { method: "POST", headers: { Origin: authEnv.GROWTH_ALLOWED_ORIGIN } }); const issued = await issueSession(login, authEnv.GROWTH_ADMIN_SECRET, authEnv, store, now); cookie = issued.cookie.split(";")[0]; csrf = issued.csrfToken; assert(issued.cookie.includes("HttpOnly") && issued.cookie.includes("Secure") && issued.cookie.includes("SameSite=Strict")); const request = new Request("https://localhost:3443/api/growth-workspace", { method: "POST", headers: { Origin: authEnv.GROWTH_ALLOWED_ORIGIN, Cookie: cookie, [CSRF_HEADER]: csrf } }); assert((await requireWorkspaceMutation(request, authEnv, store)).authenticated); assert(!JSON.stringify((await store.read()).sessions).includes(authEnv.GROWTH_ADMIN_SECRET)); });
    await test("cross-origin missing CSRF forged cookie expired token denied", async () => { const req = (headers: Record<string, string>) => new Request("https://localhost:3443/api/growth-workspace", { method: "POST", headers }); await reject(requireWorkspaceMutation(req({ Origin: "https://other.example", Cookie: cookie, [CSRF_HEADER]: csrf }), authEnv, store), "origin_forbidden"); await reject(requireWorkspaceMutation(req({ Origin: authEnv.GROWTH_ALLOWED_ORIGIN, Cookie: cookie }), authEnv, store), "csrf_forbidden"); assert(!(await getWorkspaceAuth(req({ Cookie: `${SESSION_COOKIE}=forged.signature` }), authEnv, store)).authenticated); assert(!(await getWorkspaceAuth(req({ Cookie: cookie }), authEnv, store, new Date(now.getTime() + 9 * 3600000))).authenticated); });
    await test("logout revokes captured old cookie as well as deleting browser cookie", async () => { const request = new Request("https://localhost:3443/api/growth-workspace/session", { method: "DELETE", headers: { Origin: authEnv.GROWTH_ALLOWED_ORIGIN, Cookie: cookie, [CSRF_HEADER]: csrf } }); const removed = await revokeSession(request, authEnv, store); assert(removed.includes("Max-Age=0")); assert(!(await getWorkspaceAuth(request, authEnv, store)).authenticated); });
    await test("Git missing config leaves durable queue with honest server-only status", async () => { let calls = 0; await flushWorkspaceGit(store, {}, (async () => { calls++; throw new Error("must not call"); }) as typeof fetch); assert.equal(calls, 0); assert.equal(workspaceView(await store.read(), caps, now).git.state, "not_configured"); assert((await store.read()).outbox.some(item => item.state === "pending")); assert(!readGitConfig({ ...gitEnv, GROWTH_SCOUT_BRANCH: "test-backup" }).configured); });
    const item = (await store.read()).outbox.find(item => item.kind === "backup")!;
    await test("Git verifies actual commit and exact bytes; retries do not duplicate commits", async () => { let head = "a".repeat(40), body: string | null = null, commits = 0; const mock = async (input: string | URL | Request, init?: RequestInit) => { const route = String(input); if (route.includes("/git/ref/")) return Response.json({ object: { sha: head } }); if (route.includes("/contents/")) return body === null ? new Response("", { status: 404 }) : Response.json({ type: "file", encoding: "base64", content: Buffer.from(body).toString("base64"), sha: "b".repeat(40) }); if (route.endsWith("/git/blobs")) return Response.json({ sha: "b".repeat(40) }); if (route.endsWith("/git/trees")) return Response.json({ sha: "c".repeat(40) }); if (route.endsWith("/git/commits")) { commits++; return Response.json({ sha: "d".repeat(40) }); } if (route.includes("/git/commits/")) return Response.json({ tree: { sha: "c".repeat(40) } }); if (init?.method === "PATCH") { head = "d".repeat(40); body = item.payload; return Response.json({ object: { sha: head } }); } throw new Error("unexpected fixture endpoint"); }; const sha = await deliverWorkspaceItem(item, gitEnv, mock as typeof fetch); assert.equal(sha, "d".repeat(40)); assert.notEqual(sha, "b".repeat(40)); assert.equal(await deliverWorkspaceItem(item, gitEnv, mock as typeof fetch), sha); assert.equal(commits, 1); });
    await test("Git immutable path conflict does not overwrite; 429 preserves local data", async () => { let writes = 0; const different = async (input: string | URL | Request, init?: RequestInit) => { if (init?.method && init.method !== "GET") writes++; return String(input).includes("/git/ref/") ? Response.json({ object: { sha: "a".repeat(40) } }) : Response.json({ type: "file", encoding: "base64", content: Buffer.from("other instance").toString("base64") }); }; await assert.rejects(deliverWorkspaceItem(item, gitEnv, different as typeof fetch)); assert.equal(writes, 0); const before = (await store.read()).revision; await flushWorkspaceGit(store, gitEnv, (async () => new Response("", { status: 429 })) as typeof fetch, 1); assert.equal((await store.read()).revision, before); assert.equal((await store.read()).outbox.find(row => row.id === item.id)!.state, "error"); });
    await test("retry delivery does not create backup recursion or change business revision", async () => { const before = await store.read(); await store.mutate({ type: "retry_git", expectedRevision: before.revision, requestId: "retry-without-business-edit" }); const after = await store.read(); assert.equal(after.revision, before.revision); assert.equal(after.outbox.length, before.outbox.length); });
    await test("Scout delivery error stays retryable even when all backups are synced", async () => { const state = await store.read(); for (const row of state.outbox) await store.markDelivery(row.id, row.kind === "backup" ? { commitSha: "a".repeat(40), configured: true } : { error: "fixture-delivery-failure", configured: true }); const view = workspaceView(await store.read(), { ...caps, gitConfigured: true }, now); assert.equal(view.git.state, "error"); assert.equal(view.git.commitSha, null); assert(view.scoutRequests.some(request => request.status === "git_pending")); });
    await test("corrupt store fails closed and is never silently reset", async () => { const dir = path.join(root, "corrupt"); await fs.mkdir(dir); await fs.writeFile(path.join(dir, "state.json"), "not valid JSON"); const bad = createWorkspaceStore({ directory: dir, now: () => now }); await reject(bad.read(), "workspace_store_unreadable"); assert.equal(await fs.readFile(path.join(dir, "state.json"), "utf8"), "not valid JSON"); });
    await test("first scheduler activation persists tracking start for no-measurement catch-up", async () => { let clock = new Date("2026-11-10T00:00:00Z"); const scheduled = createWorkspaceStore({ directory: path.join(root, "scheduler-start"), now: () => clock }); const first = await scheduled.sealDueWeeks(); assert.equal(first.revision, 0); assert.equal(first.outbox.length, 0); clock = new Date("2026-11-30T00:00:00Z"); const later = await scheduled.sealDueWeeks(); assert.equal(later.snapshots.length, 3); assert(later.snapshots.every(snapshot => Object.values(snapshot.counts).every(value => value === null))); });
    console.log(`\n${count} workspace groups passed. Only isolated temporary files and mock HTTP were used.`);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
