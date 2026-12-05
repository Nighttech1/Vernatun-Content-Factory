import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createHash, randomUUID } from "node:crypto";
import { access, copyFile, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

async function json(response, label) {
  if (!response.ok()) throw Error(label + " returned " + response.status() + " " + (await response.text()).slice(0, 220));
  return response.json();
}

async function selectTab(page, name) {
  const mode = page.getByRole("group",{name:"Режим монитора"}).getByRole("button",{name,exact:true});
  await mode.waitFor();
  if (await mode.getAttribute("aria-pressed") !== "true") await mode.click();
}
async function revealUploads(page, role = "Наша съёмка") {
  await selectTab(page, "Исходники");
  const disclosure = page.getByTestId("reel-edit-uploads");
  if (!await disclosure.evaluate(summary => summary.parentElement.open)) await disclosure.click();
  const tab = page.getByRole("button",{name:role,exact:true});
  if (await tab.getAttribute("aria-pressed") !== "true") await tab.click();
}
async function cardFromUi(page, origin, title) {
  await page.getByTestId("production-card-title").fill(title);
  const created = page.waitForResponse(res => res.url() === origin + "/api/studio-production/cards" && res.request().method() === "POST");
  await page.getByTestId("production-create").click();
  const row = await (await created).json();
  assert.equal(row.title, title);
  await page.waitForFunction(id => document.querySelector('[data-testid="production-card-select"]')?.value === id, row.id);
  return row;
}

async function nameOpenReel(page, origin, title) {
  await page.waitForURL(url => Boolean(url.searchParams.get("edit")) && url.searchParams.get("edit") !== "new");
  const id = new URL(page.url()).searchParams.get("edit");
  const desk = page.getByTestId("reel-edit-desk");
  await desk.getByRole("region",{name:"Монтажный чат"}).waitFor();
  await desk.getByTestId("reel-source-monitor").waitFor();
  assert.equal(await page.getByTestId("production-create").count(),0);
  await page.getByTestId("reel-rename").click();
  const input = page.getByTestId("reel-title-input");
  assert.equal(await input.inputValue(),"Новый рилс");
  await input.fill(title);
  const cardUrl = origin + "/api/studio-production/cards/" + id;
  const saving = page.waitForResponse(r => r.url() === cardUrl && r.request().method() === "PATCH");
  await page.getByTestId("reel-save-title").click();
  assert((await saving).ok());
  const row = await json(await page.request.get(cardUrl), "saved draft title");
  assert.equal(row.title,title);
  return row;
}

async function testInterruptedUpload(page, source, cardBase) {
  await revealUploads(page);
  const upload = page.getByTestId("production-upload-footage");
  const seen = [];
  let waiting = true;
  const interruptOnce = async route => {
    const request = route.request();
    if (request.method() !== "PATCH") return route.continue();
    const offset = Number(request.headers()["upload-offset"]);
    seen.push(offset);
    if (offset > 0 && waiting) {
      waiting = false;
      return route.abort("connectionreset");
    }
    return route.continue();
  };
  const pattern = cardBase + "/uploads/*";
  await page.route(pattern, interruptOnce);
  try {
    await upload.setInputFiles(source);
    await page.getByTestId("production-send-footage").click();
    await page.waitForFunction(() => {
      const button = document.querySelector('[data-testid="production-send-footage"]');
      return button?.textContent.includes("Продолжить") && !button.disabled;
    });
    const partial = await json(await page.request.get(cardBase), "partial card");
    assert.equal(partial.assets.length, 0);
    assert.equal(partial.uploads.length, 1);
    const interrupted = partial.uploads[0];
    assert(interrupted.offset > 0 && interrupted.offset < interrupted.size);
    await page.reload({ waitUntil: "domcontentloaded" });
    assert.equal(new URL(page.url()).searchParams.get("edit"), partial.id);
    await revealUploads(page);
    await page.getByTestId("production-upload-footage").setInputFiles(source);
    const complete = page.waitForResponse(async res => {
      if (res.request().method() !== "PATCH" || !res.url().startsWith(cardBase + "/uploads/") || !res.ok()) return false;
      return (await res.json()).complete === true;
    });
    await page.getByTestId("production-send-footage").click();
    await complete;
    assert.equal(seen.filter(offset => offset === 0).length, 1, "resume restarted the original");
    const full = await json(await page.request.get(cardBase), "uploaded card");
    assert.equal(full.assets.length, 1);
    assert.equal(full.assets[0].sha256, sha256(await readFile(source)));
    assert.equal(full.assets[0].metadata.width, 240);
    assert.equal(full.assets[0].metadata.height, 426);
    assert.equal(full.assets[0].metadata.fps, 24);
    assert.equal(full.assets[0].metadata.videoCodec, "h264");
    assert.equal(full.assets[0].metadata.audioCodec, "aac");
    assert(full.assets[0].metadata.duration >= 1 && full.assets[0].metadata.duration < 1.2);
    return full.assets[0];
  } finally { await page.unroute(pattern, interruptOnce); }
}

// Open the actual anchor using the browser, but terminate the Google request in the
// test context. No credentials, identifiers or test cards leave the machine.
async function verifyDriveCover(page, url, { touch = false } = {}) {
  const tile = page.locator("a").filter({ has: page.locator("img") }).and(page.locator(`a[href="${url}"]`)).first();
  await tile.waitFor();
  const image = tile.locator("img");
  await image.scrollIntoViewIfNeeded();
  await image.evaluate(img => img.decode());
  assert(await image.evaluate(img => img.naturalWidth > 0 && img.naturalHeight > 0));
  const cover = await image.evaluate(img => img.currentSrc);
  assert.equal(new URL(cover).origin, new URL(page.url()).origin);
  const context = page.context();
  const requests = [];
  const intercept = async route => {
    requests.push(route.request().url());
    await route.fulfill({ status: 200, contentType: "text/html", body: "<title>Drive test file</title>" });
  };
  await context.route(url, intercept);
  try {
    const popup = context.waitForEvent("page");
    if (touch) await tile.tap(); else await tile.click();
    const driveTab = await popup;
    await driveTab.waitForLoadState("domcontentloaded");
    assert.equal(driveTab.url(), url);
    assert.deepEqual(requests, [url]);
    assert.equal(await driveTab.evaluate(() => window.opener), null);
    await driveTab.close();
  } finally { await context.unroute(url, intercept); }
  return cover;
}

async function archiveOriginal({ page, cardBase, otherBase, storage, cardId, asset, source, visitor, headers }) {
  await revealUploads(page);
  const original = path.join(storage, "cards", cardId, "assets", asset.id, "original");
  const expected = sha256(await readFile(source));
  assert.equal(sha256(await readFile(original)), expected, "lost original before Drive verification");
  const pending = [];
  for (const name of await readdir(path.join(storage, "queue"))) {
    const job = JSON.parse(await readFile(path.join(storage, "queue", name), "utf8"));
    if (job.cardId === cardId && job.type === "drive_asset_archive" && job.assetIds.includes(asset.id)) pending.push(job);
  }
  assert.equal(pending.length, 1, "each completed video needs one archival job");
  const job = pending[0];
  const helper = fileURLToPath(new URL("./test-studio-production-drive-fixture.py", import.meta.url));
  execFileSync("python3", ["-B", helper, storage, job.jobId, "corrupt-readback"], { timeout: 30_000 });
  await json(await page.request.get(cardBase), "archive retry state");
  assert.equal(sha256(await readFile(original)), expected, "failed verification discarded the staged source");
  const retry = JSON.parse(await readFile(path.join(storage, "running", job.jobId + ".json"), "utf8"));
  assert.equal(retry.status, "retrying");
  assert.equal(retry.error?.code, "drive_unavailable");
  execFileSync("python3", ["-B", helper, storage, job.jobId, "recover"], { timeout: 30_000 });
  const report = JSON.parse(await readFile(path.join(storage, "results", job.jobId + ".json"), "utf8"));
  const receipt = report.result.data.driveVideo;
  assert.equal(receipt.sha256, expected);
  assert.equal(sha256(await readFile(path.join(storage, "..", "stub-drive", receipt.fileName))), expected);
  const card = await json(await page.request.get(cardBase), "synchronize Drive receipt");
  assert.equal(card.assets[0].sha256, expected);
  await assert.rejects(access(original), { code: "ENOENT" });
  // A final PATCH acknowledgement may be retried after the source has already left the VPS.
  const chunks = await json(await page.request.get(cardBase + "/uploads/" + asset.id), "finished upload");
  const lastStart = Math.floor((asset.size - 1) / chunks.chunkSize) * chunks.chunkSize;
  const last = (await readFile(source)).subarray(lastStart);
  const sendLast = data => page.request.patch(cardBase + "/uploads/" + asset.id, {
    headers:{...headers,"Upload-Offset":String(lastStart),"Content-Type":"application/octet-stream"}, data,
  });
  assert.equal((await sendLast(last)).status(), 200);
  const changed = Buffer.from(last); changed[0] ^= 1;
  assert.equal((await sendLast(changed)).status(), 409);
  assert.equal((await page.request.get(cardBase + "/assets/" + asset.id)).status(), 404);
  const cover = await verifyDriveCover(page, receipt.driveUrl);
  const privateCover = new URL(cover);
  assert(privateCover.href.startsWith(cardBase + "/"), "cover must be scoped to this card");
  const response = await page.request.get(cover);
  assert.equal(response.status(), 200);
  assert.match(response.headers()["content-type"], /^image\/jpeg/);
  assert.equal((await visitor.request.get(cover)).status(), 401);
  assert.equal((await page.request.get(cover.replace(cardBase, otherBase))).status(), 404);
  assert.equal(await page.locator(`video[src*="${asset.id}"], video source[src*="${asset.id}"]`).count(), 0);
  await page.reload({waitUntil:"domcontentloaded"});
  assert.equal(new URL(page.url()).searchParams.get("edit"), cardId);
  await revealUploads(page);
  await verifyDriveCover(page, receipt.driveUrl);
  return receipt;
}

async function importDriveSource({page, base, cardId, storage, original}) {
  await revealUploads(page);
  // The source lives only in the private test transport, outside the Studio data root.
  await copyFile(original, path.join(storage, "..", "stub-drive", "incoming-fixture.mp4"));
  await page.getByTestId("production-drive-url-footage").fill("https://drive.google.com/file/d/import_fixture_01/view");
  const request = page.waitForResponse(res => res.url() === base + "/drive-assets" && res.request().method() === "POST");
  await page.getByTestId("production-drive-add-footage").click();
  await json(await request, "attach existing Drive file");
  const requests = await Promise.all((await readdir(path.join(storage, "queue"))).map(async name =>
    JSON.parse(await readFile(path.join(storage, "queue", name), "utf8"))));
  const imported = requests.filter(job => job.cardId === cardId && job.type === "drive_asset_import");
  assert.equal(imported.length, 1);
  const uid = imported[0].jobId;
  const staged = path.join(storage, "cards", cardId, "assets", uid, "original");
  await assert.rejects(access(staged), {code:"ENOENT"});
  const helper = fileURLToPath(new URL("./test-studio-production-drive-fixture.py", import.meta.url));
  execFileSync("python3", ["-B", helper, storage, uid], {timeout:30000});
  const receipt = JSON.parse(await readFile(path.join(storage, "results", uid + ".json"), "utf8")).result.data.driveVideo;
  assert.equal(receipt.sha256, sha256(await readFile(original)));
  const card = await json(await page.request.get(base), "imported private asset");
  assert(card.assets.some(asset => asset.id === uid && asset.sha256 === receipt.sha256));
  await verifyDriveCover(page, receipt.driveUrl);
  await assert.rejects(access(staged), {code:"ENOENT"});
}

// This private fixture simulates worker terminal reports. All job submissions, owner actions,
// gate decisions, file reads and browser downloads go through the real website and server.
async function checkQueueAndMaster({ page, headers, base, cardId, source, storage, visitor, assetId }) {
  const jobsUrl = base + "/jobs";
  const form = async (endpoint, data) => page.request.post(endpoint, { headers, data });
  const action = (id, name, fields = {}) => form(jobsUrl + "/" + id, { action: name, notes: "", requestId: randomUUID(), ...fields });
  const start = async type => {
    const res = await form(jobsUrl, { type, notes: "Локальная проверка", requestId: randomUUID() });
    const job = await json(res, "queue " + type);
    return job.id;
  };
  const end = async (id, type, { data = {}, artifacts = [], state = "succeeded" } = {}) => {
    const file = id + ".json";
    const queued = JSON.parse(await readFile(path.join(storage, "queue", file), "utf8"));
    assert.equal(queued.cardId, cardId);
    assert.equal(queued.type, type);
    const resultFolder = path.join(storage, state === "succeeded" ? "results" : "failed");
    await mkdir(resultFolder, { recursive: true });
    const temp = path.join(resultFolder, file + ".tmp");
    await writeFile(temp, JSON.stringify({ jobId: id, cardId, type, status: state, result: { data }, artifacts, finishedAt: new Date().toISOString() }));
    await rename(temp, path.join(resultFolder, file));
    await rm(path.join(storage, "queue", file));
  };
  const entered = await start("reel_script");
  await json(await action(entered, "cancel"), "request cancellation");
  const cancel = JSON.parse(await readFile(path.join(storage, "cancel", entered + ".json"), "utf8"));
  assert.equal(cancel.jobId, entered);
  await end(entered, "reel_script", { state: "cancelled" });
  const script = (await json(await action(entered,"retry"),"owner retry")).id;
  assert.notEqual(script, entered);
  const duplicateKey = { type: "reel_meme_search", requestId: randomUUID() };
  assert.equal((await form(jobsUrl, duplicateKey)).status(), 409);
  await end(script, "reel_script", { data: { title: "Контрольный сценарий", hook: "Белый хук", script: "Вопрос и ответ", participants: ["Двое"], props: [] } });
  assert.equal((await form(jobsUrl, { type: "reel_storyboard", requestId: randomUUID() })).status(), 409);
  await selectTab(page,"Сценарий");
  await page.getByTestId("production-approve-script").click();
  await page.getByText("Согласование сохранено", { exact: true }).waitFor();
  const storyboard = await start("reel_storyboard");
  await end(storyboard, "reel_storyboard", { data: { storyboard: [{ timecode: "00:00", shot: "Общий план", dialogue: "Привет" }], geminiPrompt: "Контрольный промпт" } });
  const boardApproval = page.waitForResponse(r => r.url() === jobsUrl + "/" + storyboard && r.request().method() === "POST");
  await page.getByTestId("production-approve-reel_storyboard").click();
  await json(await boardApproval, "approve storyboard");
  const transcription = await start("reel_transcription");
  await end(transcription, "reel_transcription", { data: { transcript: [{ timecode: "00:00", dialogue: "Привет" }] } });
  for (const kind of ["reel_rough_cut", "reel_motion"]) await end(await start(kind), kind);
  async function master(kind, bytes) {
    const id = await start(kind), digest = sha256(bytes);
    const edit = {clips:[{assetId,start:0,end:1}],width:240,height:426,fps:24};
    const directory = path.join(storage, "jobs", id, "output");
    await mkdir(directory, { recursive: true });
    if (kind === "reel_render") {
      // A previous release left a local master. Its owner playback and approval gate must survive.
      await writeFile(path.join(directory, "master.mp4"), bytes);
      await end(id, kind, { data: { masterSha256: digest, qa: { verdict: "ACCEPT" } }, artifacts: [{ name: "master.mp4", sha256: digest }] });
      return { id, digest, url: base + "/jobs/" + id + "/artifacts/master.mp4" };
    }
    const coverName = "cover.jpg";
    const fixture = path.join(path.dirname(storage), "stub-drive", "revision-" + id + ".mp4");
    await writeFile(fixture, bytes);
    execFileSync("ffmpeg", ["-v", "error", "-nostdin", "-i", fixture, "-frames:v", "1", "-threads", "1", path.join(directory, coverName)]);
    const driveId = "fixture_master_" + id;
    const url = "https://drive.google.com/file/d/" + driveId + "/view";
    const receipt = { storage:"google-drive", driveId, driveUrl:url, fileName:`render-${id}-${digest}.mp4`, bytes:bytes.length, sha256:digest, downloadVerified:true };
    await end(id, kind, {data:{masterSha256:digest, edit, qa:{verdict:"ACCEPT"}}, artifacts:[
      {name:"master.mp4",mimeType:"video/mp4",driveVideo:receipt,coverName}, {name:coverName,mimeType:"image/jpeg"},
    ]});
    return { id, digest, url, receipt };

  }
  const originalBytes = await readFile(source);
  const initial = await master("reel_render", originalBytes);
  const movie = initial.url;
  await selectTab(page,"Результат");
  const program = page.getByTestId("reel-source-monitor");
  await program.locator("video").filter({visible:true}).waitFor();
  await page.waitForFunction(url => document.querySelector('[data-testid="reel-source-monitor"] video')?.currentSrc === url, movie);
  assert([403,404,409].includes((await page.request.get(movie + "?download=1")).status()), "master download available before acceptance");
  assert.equal(await page.getByTestId("production-download").count(), 0);
  const legacyOutput = path.join(storage,"jobs",initial.id,"output","master.mp4");
  const helper = fileURLToPath(new URL("./test-studio-production-drive-fixture.py", import.meta.url));
  execFileSync("python3", ["-B",helper,storage,initial.id,"migrate-corrupt"], {timeout:30000});
  assert.equal(sha256(await readFile(legacyOutput)), initial.digest, "corrupt Drive copy replaced the legacy master");
  execFileSync("python3", ["-B",helper,storage,initial.id,"migrate"], {timeout:30000});
  const index = JSON.parse(await readFile(path.join(storage,"jobs",initial.id,"drive-master.json"),"utf8"));
  assert.equal(index.sha256, initial.digest);
  await assert.rejects(access(legacyOutput), {code:"ENOENT"});
  await verifyDriveCover(page, index.driveVideo.driveUrl);
  const badReview = await start("reel_art_review");
  const review = { renderJobId: initial.id, masterSha256: initial.digest, artVerdict: "ACCEPT", editorVerdict: "ACCEPT", findings: [] };
  await end(badReview, "reel_art_review", { data: { ...review, artVerdict: "REWORK", findings: [{ timecode: "00:00", issue: "Текст обрезан" }] } });
  assert.equal((await action(badReview, "approveFinal")).status(), 409);
  // A second valid MP4 represents the corrected render. Version hashes must not be interchangeable.
  const revised = await master("reel_revision", Buffer.concat([originalBytes, Buffer.from([0,0,0,8,102,114,101,101])]));
  assert.notEqual(initial.digest, revised.digest);
  const reviewed = await start("reel_art_review");
  await end(reviewed, "reel_art_review", { data: { ...review, renderJobId: revised.id, masterSha256: revised.digest, requiresPlayback: true, modelArtVerdict: "ACCEPT", modelEditorVerdict: "ACCEPT", artVerdict: "BLOCKED", editorVerdict: "BLOCKED" } });
  assert.equal((await action(reviewed, "approveFinal")).status(), 409);
  const playback = page.getByRole("group", { name: "Приёмка воспроизведения" });
  await playback.waitFor();
  const boxes = playback.getByRole("checkbox");
  assert.equal(await boxes.count(), 2);
  await boxes.nth(0).check(); await boxes.nth(1).check();
  const confirm = page.waitForResponse(r => r.url() === jobsUrl + "/" + reviewed && r.request().method() === "POST");
  await playback.getByRole("button").click();
  await json(await confirm, "record separate human review of this master");
  const approved = page.waitForResponse(r => r.url() === jobsUrl + "/" + reviewed && r.request().method() === "POST");
  await page.getByTestId("production-approve-final").click();
  await json(await approved, "approve reviewed master");
  await verifyDriveCover(page, revised.url);
  await page.waitForFunction(url => document.querySelector('[data-testid="reel-source-monitor"] iframe')?.src === url.replace(/\/view$/, "/preview"), revised.url);
  const mode = page.getByRole("group", {name:"Режим монитора"});
  await mode.getByRole("button",{name:"Исходники"}).click();
  assert.equal(await mode.getByRole("button",{name:"Исходники"}).getAttribute("aria-pressed"), "true");
  await program.locator("video, iframe").first().waitFor();
  assert.notEqual(await program.locator("video, iframe").first().getAttribute("src"), revised.url.replace(/\/view$/, "/preview"));
  await mode.getByRole("button",{name:"Результат"}).click();
  await page.waitForFunction(url => document.querySelector('[data-testid="reel-source-monitor"] iframe')?.src === url.replace(/\/view$/, "/preview"), revised.url);
  assert.equal(await page.locator(`video[src*="${revised.id}"]`).count(), 0);
  assert([403,404,409].includes((await page.request.get(movie + "?download=1")).status()), "rejected version became downloadable");
  assert.equal((await visitor.request.get(movie)).status(), 401);
  const delivery = await start("reel_delivery");
  const intent = JSON.parse(await readFile(path.join(storage, "queue", delivery + ".json"), "utf8"));
  assert.equal(intent.context.approvedMasterSha256, revised.digest);
  assert.equal(intent.context.approvedRenderJobId, revised.id);
  const deliveredId = "fixture_final_" + delivery;
  const finalUrl = "https://drive.google.com/file/d/" + deliveredId + "/view";
  const finalReceipt = {...revised.receipt, driveId:deliveredId, driveUrl:finalUrl, cardId, versionId:revised.id};
  await end(delivery, "reel_delivery", {data:{masterSha256:revised.digest, delivery:finalReceipt}});
  const delivered = page.getByTestId("production-drive-master");
  await delivered.waitFor();
  await page.waitForFunction(url => document.querySelector('[data-testid="production-drive-master"]')?.href === url, finalUrl);
  await verifyDriveCover(page, finalUrl);
  assert.equal((await visitor.request.get(base)).status(), 401);
}

export async function acceptStudioProduction({ browser, origin, noOwnerOrigin, secret, original, png, music, storage }) {
  const base = origin + "/api/studio-production";
  const contexts = [];
  const pageErrors = [];
  async function visit(options, allowedOrigin = origin) {
    const context = await browser.newContext({ ignoreHTTPSErrors: true, ...options });
    contexts.push(context);
    // The legacy feed includes remote image URLs. Data and browser navigation stay local in QA.
    await context.route("**/*", route => new URL(route.request().url()).origin === allowedOrigin ? route.continue() : route.abort());
    const page = await context.newPage();
    page.on("pageerror", error => pageErrors.push({ path: new URL(page.url()).pathname, message: error.message }));
    return page;
  }
  const checks = {};
  try {
    const noOwner = await visit({ viewport: { width: 390, height: 844 } }, noOwnerOrigin);
    await noOwner.goto(noOwnerOrigin + "/studio/custom-reels");
    await noOwner.getByText("Доступ владельца ещё не настроен на сервере.", { exact: true }).waitFor();
    assert.equal(await noOwner.getByTestId("production-secret").count(), 0);
    assert.equal((await noOwner.request.get(noOwnerOrigin + "/api/studio-production/cards")).status(), 503);
    checks.unconfiguredAuth = true;
    const visitor = await visit({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: "reduce" });
    await visitor.goto(origin + "/studio/custom-reels");
    const panel = visitor.getByTestId("studio-production");
    await panel.getByTestId("production-secret").waitFor();
    assert.equal((await visitor.request.get(base + "/cards")).status(), 401);
    assert.equal(await panel.getByTestId("production-create").count(), 0);
    checks.anonymousPrivate = true;
    const owner = await visit({ viewport: { width: 1440, height: 1000 } });
    await owner.goto(origin + "/studio");
    await owner.getByRole("heading", { name: "Студия", exact: true }).waitFor();
    const tile = owner.locator('a[data-testid="module-card"][href="/studio/custom-reels"]');
    await tile.click();
    await owner.getByTestId("production-secret").fill(secret);
    await owner.getByTestId("production-signin").click();
    await owner.getByRole("region",{name:"Рилсы-прототипы"}).getByRole("button",{name:"Добавить рилс"}).waitFor();
    const session = await json(await owner.request.get(base + "/session"), "owner session");
    assert(session.authenticated && session.csrfToken);
    const cookie = (await owner.context().cookies()).find(item => item.path === "/api/studio-production");
    assert(cookie?.secure && cookie.httpOnly && cookie.sameSite === "Strict");
    const headers = { Origin: origin, "X-Growth-CSRF": session.csrfToken };
    // The server accepts the first save, then the client loses its response.
    // Retrying the same form must open the original card and leave one record.
    const cardsUrl = base + "/cards";
    let savedId;
    const loseResponse = async route => {
      if (route.request().method() !== "POST") return route.continue();
      const saved = await route.fetch();
      savedId = (await json(saved, "initial create")).id;
      return route.abort("connectionreset");
    };
    await owner.route(cardsUrl, loseResponse);
    try {
      await owner.getByTestId("workspace-create-btn").click();
      await owner.getByTestId("reel-create-retry").waitFor();
    } finally { await owner.unroute(cardsUrl, loseResponse); }
    assert.equal(new URL(owner.url()).searchParams.get("draft"),savedId);
    await owner.getByTestId("reel-create-retry").click();
    const first = await nameOpenReel(owner, origin, "Первый контрольный ролик");
    assert.equal(first.id, savedId);
    assert.equal((await json(await owner.request.get(cardsUrl), "list after retry")).cards.length, 1);
    checks.lostCreateResponseIsIdempotent = true;
    await owner.goto(origin + "/studio/custom-reels?edit=new");
    const second = await nameOpenReel(owner, origin, "Второй контрольный ролик");
    assert.notEqual(first.id,second.id);
    await owner.goto(origin + "/studio/custom-reels?edit=" + first.id);
    const editDesk = owner.getByTestId("reel-edit-desk");
    await editDesk.getByRole("region",{name:"Монтажный чат"}).waitFor();
    assert.equal(await owner.getByRole("button",{name:"Управление производством",exact:true}).count(),0);
    assert.equal(await owner.getByRole("navigation",{name:"Разделы карточки"}).count(),0);
    const cardBase = base + "/cards/" + first.id;
    const otherBase = base + "/cards/" + second.id;
    assert.equal((await owner.request.post(cardBase + "/jobs", { data: { type: "reel_script", requestId: randomUUID() }, headers: { Origin: origin } })).status(), 403);
    assert.equal((await visitor.request.get(cardBase)).status(), 401);
    await json(await owner.request.patch(cardBase, {headers, data:{
      brief:"Контрольный ролик про клуб. Белый хук, финал непрерывный.",
      links:[{url:"https://www.youtube.com/watch?v=local-qa",comment:"Контрольный референс для проверки формы"}],
    }}), "update creative brief");
    const edited = await json(await owner.request.get(cardBase), "saved creative brief");
    assert.equal(edited.links[0].comment, "Контрольный референс для проверки формы");
    assert.match(edited.brief, /финал непрерывный/);
    const premature = await owner.request.post(cardBase + "/jobs", { headers, data: { type: "reel_delivery", requestId: randomUUID() } });
    assert.equal(premature.status(), 409);
    assert.equal(await owner.getByTestId("production-download").count(), 0);
    checks.ownerAndGates = true;
    const asset = await testInterruptedUpload(owner, original, cardBase);
    const receipt = await archiveOriginal({page: owner, cardBase, otherBase, storage, cardId: first.id, asset, source: original, visitor, headers});
    const fileUrl = cardBase + "/assets/" + asset.id;
    assert.equal((await visitor.request.get(fileUrl)).status(), 401);
    assert.equal((await owner.request.get(otherBase + "/assets/" + asset.id)).status(), 404);
    const otherCard = await json(await owner.request.get(otherBase), "second card");
    assert.equal(otherCard.assets.length, 0);
    assert.equal(otherCard.jobs.length, 0);
    checks.originalUploadResumeAndIsolation = true;
    checks.privateDriveArchiveCoverClickAndRefresh = true;
    await checkQueueAndMaster({ page: owner, headers, base: cardBase, cardId: first.id, source: original, storage, visitor, assetId:asset.id });
    checks.workerContractLegacyGatesAndDeliveredDriveMaster = true;
    await revealUploads(owner,"Музыка");
    await owner.getByTestId("production-upload-music").setInputFiles(music);
    assert(await owner.getByTestId("production-send-music").isDisabled());
    await owner.getByRole("textbox", {name:"Права на музыку", exact:true}).fill("Контрольный синус сгенерирован специально для теста");
    await owner.getByTestId("production-send-music").click();
    await owner.getByRole("status").filter({hasText:"Файл сохранён"}).waitFor();
    await owner.locator("strong").and(owner.getByText(path.basename(music), { exact:true })).waitFor();
    const musicCard = await json(await owner.request.get(cardBase), "music on card");
    const savedMusic = musicCard.assets.find(asset => asset.role === "music");
    assert.equal(savedMusic.sha256, sha256(await readFile(music)));
    assert.match(savedMusic.rights, /сгенерирован специально для теста/);
    checks.musicRightsAndOriginal = true;
    await importDriveSource({page:owner, base:cardBase, cardId:first.id, storage, original});
    checks.privateDriveSourceByLink = true;
    const mobileBounds = await panel.boundingBox();
    assert(mobileBounds && mobileBounds.x >= 0 && mobileBounds.x + mobileBounds.width <= 391);
    await visitor.getByTestId("production-secret").fill(secret);
    await visitor.getByTestId("production-signin").tap();
    await visitor.getByRole("region",{name:"Рилсы-прототипы"}).getByRole("button",{name:"Добавить рилс"}).waitFor();
    await visitor.goto(origin + "/studio/custom-reels?edit=" + first.id);
    await revealUploads(visitor);
    assert.equal(await visitor.getByRole("button",{name:"Управление производством",exact:true}).count(),0);
    await visitor.locator("strong").and(visitor.getByText(path.basename(original), { exact: true })).waitFor();
    assert(await visitor.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await verifyDriveCover(visitor, receipt.driveUrl, {touch: true});
    checks.mobileDriveCoverAndOwner = true;
    const small = await visit({ viewport: { width: 360, height: 800 }, hasTouch: true, isMobile: true });
    await small.goto(origin + "/studio");
    await small.locator('a[data-testid="module-card"][href="/studio/custom-reels"]').tap();
    await small.getByTestId("production-secret").waitFor();
    assert(await small.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    checks.mobileCatalogNavigation = true;
    const legacy = await visit({ viewport: { width: 1440, height: 900 } });
    await legacy.goto(origin + "/studio/carousel-engine");
    await legacy.getByTestId("create-carousel-btn").waitFor();
    await legacy.getByTestId("workspace-dual-carousels").waitFor();
    checks.carouselIntact = true;
    const board = await owner.context().newPage();
    board.on("pageerror", error => pageErrors.push({ path: new URL(board.url()).pathname, message: error.message }));
    const sessionUrl = origin + "/api/studio-production/session";
    const delayGallerySession = route => new Promise(resolve => setTimeout(resolve, 300)).then(() => route.continue());
    await board.route(sessionUrl,delayGallerySession);
    await board.goto(origin + "/studio/youtube-shorts", {waitUntil:"domcontentloaded"});
    await board.getByRole("button", {name:"Создать Shorts"}).click();
    await board.waitForURL(url => url.pathname === "/studio/youtube-shorts" && url.searchParams.has("edit") && url.searchParams.get("edit") !== "new");
    const shortId = new URL(board.url()).searchParams.get("edit");
    await board.unroute(sessionUrl,delayGallerySession);
    await board.getByTestId("reel-edit-desk").waitFor();
    assert.equal((await json(await board.request.get(base + "/cards/" + shortId), "Shorts draft")).format,"youtube-shorts");
    await board.reload();
    await board.getByTestId("reel-edit-desk").getByRole("region",{name:"Монтажный чат"}).waitFor();
    checks.shortsCreationAndEditor = true;
    await board.goto(origin + "/studio/aesthetic-graphics");
    const graphic = await cardFromUi(board, origin, "Контрольная инфографика");
    await board.getByRole("button",{name:"Исходники",exact:true}).click();
    await board.getByTestId("production-upload-background").setInputFiles(png);
    await board.getByTestId("production-send-background").click();
    await board.getByRole("img", { name: path.basename(png), exact: true }).waitFor();
    const graphicView = await json(await board.request.get(base + "/cards/" + graphic.id), "PNG graphic");
    assert.equal(graphicView.assets[0].mime, "image/png");
    assert.equal(graphicView.assets[0].sha256, sha256(await readFile(png)));
    assert.deepEqual(graphicView.assets[0].metadata, { width: 720, height: 900 });
    await board.goto(origin + "/studio/heygen-reels");
    const avatar = await cardFromUi(board, origin, "Контрольный сценарий аватара");
    await board.getByRole("button",{name:"Результат",exact:true}).click();
    const unavailable = board.getByTestId("production-job-heygen_reels_produce");
    await unavailable.waitFor();
    assert(await unavailable.isDisabled());
    assert.equal(await board.getByTestId("production-job-full").count(), 0);
    const denied = await board.request.post(base + "/cards/" + avatar.id + "/jobs", {
      headers, data: { type: "heygen_reels_produce", requestId: randomUUID() },
    });
    assert.equal(denied.status(), 409);
    assert.equal((await denied.json()).error, "engine_unavailable");
    checks.graphicsPngAndPlanningOnly = true;
    await owner.getByTestId("studio-production").getByRole("button", { name: "Выйти" }).click();
    await owner.getByTestId("production-signin").waitFor();
    assert.equal((await owner.request.get(fileUrl)).status(), 401);
    assert.equal((await visitor.request.get(cardBase)).status(), 200);
    checks.logoutIsSessionScoped = true;
    assert.deepEqual(pageErrors, []);
    return { fixture: "Isolated HTTPS bundle, generated MP4, real archive worker with local Drive transport, controlled creative reports", checks };
  } catch (error) {
    const messages = [];
    for (const ctx of contexts) {
      for (const page of ctx.pages()) {
        const alerts = await page.locator('[data-testid="studio-production"] [role="alert"]').allTextContents().catch(() => []);
        messages.push({ route: new URL(page.url()).pathname, alerts });
      }
    }
    console.error(JSON.stringify({ passed: Object.keys(checks), messages, pageErrors }));
    throw error;
  } finally { await Promise.all(contexts.map(ctx => ctx.close())); }
}
