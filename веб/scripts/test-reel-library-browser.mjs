import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

// The application, owner session, prototype database and queue are real. Embeds
// are replaced locally so this acceptance run never sends test data to a provider.
export async function acceptReelLibrary({ browser, origin, secret, storage, publicDevelopment = false }) {
  const ctx = await browser.newContext({ignoreHTTPSErrors:true, viewport:{width:1366,height:900}});
  const page = await ctx.newPage();
  try {
    await ctx.route(/^https:\/\/(www\.instagram\.com|drive\.google\.com|www\.youtube-nocookie\.com)\//, route =>
      route.fulfill({status:200, contentType:"text/html", body:"<body>Player fixture</body>"}));
    const scout = path.join(storage, "scout");
    const seen = new Date(Date.now() - 60_000).toISOString();
    const sample = [1, 2, 3].map(i => ({
      title: "QA · армянский рилс " + i, author: "fixture", url: `https://www.instagram.com/reel/QASchedule${i}/`,
      tags: ["Юмор"], likes: 500 + i, views: 1000 + i, comments: 0,
      comparison: {version:1,author:"fixture",sampleSize:8,medianViews:100,medianLikes:200},
      metricSource:"picmany", metricSourceUrl:"https://picmany.com/fixture", discoveredAt:seen, metricsObservedAt:seen, publishedAt:seen,
    }));
    const rejected = [
      {...sample[0],title:"Непроверенная подборка QA",comparison:undefined,url:"https://www.instagram.com/reel/QAUnscored/"},
      {...sample[0],title:"Только просмотры QA",likes:399,url:"https://www.instagram.com/reel/QANearMiss/"},
    ];
    await mkdir(scout, {recursive:true});
    await writeFile(path.join(scout,"reel-prototypes.json"), JSON.stringify([...sample,...rejected]));
    await writeFile(path.join(scout,"status.json"), JSON.stringify({status:"ready", deliveredCount:3, slotAt:seen,
      lastSuccessAt:seen, nextRunAt:new Date(Date.now() + 86400_000).toISOString()}));
    if (publicDevelopment) {
      await page.goto(origin + "/studio/custom-reels");
    } else {
      await page.goto(origin + "/studio");
      const first = page.getByTestId("module-card").first();
      await first.waitFor();
      assert.equal(await first.getAttribute("href"), "/studio/custom-reels");
      await first.click();
    }
    const library = page.getByRole("region",{name:"Рилсы-прототипы"});
    await library.waitFor();
    if (!publicDevelopment) {
      assert.equal((await page.request.get(origin+"/api/studio-production/prototypes")).status(),401);
      const publicLogin = await ctx.request.post(origin + "/api/studio-production/session", {
        headers: {Origin: origin}, data: {publicDevelopment:true},
      });
      assert.equal(publicLogin.status(), 401, "closing development access disables new public sessions");
      await page.getByTestId("production-secret").fill(secret);
      await page.getByTestId("production-signin").click();
    }
    const sync = library.getByRole("button", {name:"Обновить подборку"});
    await sync.waitFor();
    await library.locator('time[datetime="' + seen + '"]').waitFor();
    const refreshing = page.waitForResponse(r => r.url().endsWith("/api/studio-production/intelligence/runs") && r.request().method() === "POST");
    await sync.click();
    const queued=await refreshing;
    assert(queued.ok());
    const receipt=await queued.json();
    assert.equal(receipt.state,"queued");
    await library.getByText("Поиск поставлен в очередь",{exact:true}).waitFor();
    assert(await sync.isDisabled());
    const checked=new Date().toISOString(), url="https://www.instagram.com/reel/QAVideoTest/", title="QA · новый Instagram Reel из разведки";
    const fresh={title,url,author:"fixture",tags:["Юмор"],discoveredAt:checked,metricSource:"live_web",
      intelligence:{armenian_context_excerpt:"Шутка про армянское застолье",platform:"instagram", platform_video_id:"QAVideoTest",original_url:url,author:"fixture",last_checked_at:checked,
        virality_status:"ranked",video_analysis_method:"third_party_description",source_urls:[url,"https://publisher.example/reel-review"],evidence:[{source_url:"https://publisher.example/reel-review",fact:"armenian_context",excerpt:"Издатель описал шутку из этого рилса"},{source_url:url,fact:"armenian_context",excerpt:"Шутка про армянское застолье"},{source_url:url,fact:"original_joke_mechanism",excerpt:"Гость берёт ещё одну долму после третьего прощания"}],
        metrics_source_url:url,views:234567,likes:null,metrics_measured_at:null,is_daily_favorite:true}};
    const result={...receipt,runId:receipt.requestId,status:"partial",reason:"Подтверждён один оригинал",deliveredCount:1,targetCount:5,lastAttemptAt:checked,lastSuccessAt:checked};
    await writeFile(path.join(scout,"reel-prototypes.json"),JSON.stringify([fresh,...sample,...rejected]));
    await writeFile(path.join(scout,"intelligence-runs.json"),JSON.stringify([result]));
    await writeFile(path.join(scout,"status.json"),JSON.stringify(result));
    await library.getByRole("button",{name:title,exact:true}).waitFor();
    assert.equal(await library.getByText(/Частичная подборка · Новых/).count(),0);
    assert.equal(await library.locator("article button").first().getAttribute("aria-label"),title);
    await library.getByRole("button",{name:title,exact:true}).locator("..").getByRole("button",{name:"Сведения о референсе"}).click();
    const proof=page.getByRole("dialog",{name:title});
    const publication = proof.getByRole("link",{name:"Источник · publisher.example"});
    await publication.waitFor();
    assert.equal(await publication.getAttribute("href"),"https://publisher.example/reel-review");
    assert.equal(await proof.getByText("Издатель описал шутку из этого рилса",{exact:true}).count(),0);
    assert.equal(await proof.getByText("Проверка оригинала",{exact:true}).count(),0);
    await proof.getByRole("button",{name:"Теги",exact:true}).click();
    await proof.getByLabel("Теги через запятую").waitFor();
    await proof.getByRole("button",{name:"Отмена"}).click();
    assert.equal(await proof.getByRole("link",{name:"Открыть в Instagram"}).getAttribute("href"),url);
    await proof.getByText("Фаворит подборки",{exact:false}).waitFor();
    await proof.getByRole("button",{name:"Отложить"}).click();
    await proof.waitFor({state:"detached"});
    assert.equal(await library.getByRole("button",{name:title,exact:true}).count(),0);
    await library.getByRole("button",{name:"Найти Reels",exact:true}).click();
    const searchPanel=page.getByRole("dialog",{name:"Найти Reels"});
    await searchPanel.getByRole("button", {name:"Найти ещё 5 рилсов"}).waitFor();
    assert.equal(await searchPanel.getByRole("spinbutton").count(),0);
    await searchPanel.getByRole("button",{name:"Закрыть поиск"}).click();
    const ink = await library.getByRole("button",{name:"Добавить рилс"}).locator("svg").evaluate(el => getComputedStyle(el).color);
    assert(ink.match(/\d+/g)?.slice(0,3).every(value => Number(value) < 50),"Плюс должен быть тёмным: " + ink);
    assert.equal(await library.getByRole("button",{name:/QA · армянский рилс/}).count(),0);
    assert.equal(await library.getByText("Параметры референсов",{exact:true}).count(),0);
    for (const label of ["Поиск референсов","Тег","Сортировка"]) await library.getByLabel(label,{exact:true}).waitFor();
    const api = origin + "/api/studio-production";
    const session = await (await ctx.request.get(api + "/session")).json();
    const catalog = await (await ctx.request.get(api + "/prototypes")).json();
    const legacy = catalog.items.filter(item => sample.some(row => row.url === item.url));
    assert.equal(legacy.length,3);
    for (const item of legacy) assert.equal(item.decision,"unverified");
    const pinned = legacy.find(item => item.title === sample[2].title);
    const pin = await ctx.request.patch(api + "/prototypes/" + pinned.id, {
      headers:{Origin:origin,"X-Growth-CSRF":session.csrfToken}, data:{pinned:true},
    });
    assert(pin.ok());
    await page.reload();
    await library.getByRole("button",{name:pinned.title,exact:true}).waitFor();
    if (publicDevelopment) {
      assert.equal(await page.getByTestId("production-secret").count(), 0);
      assert.equal(await page.getByRole("button", { name: "Выйти", exact: true }).count(), 0);
      const blocked = await ctx.request.post(origin + "/api/studio-production/cards", {
        headers: {Origin: origin}, data: {id:"qa-forged", format:"custom-reels", title:"QA CSRF"},
      });
      assert.equal(blocked.status(), 403, "public editing still requires a same-session CSRF token");
    }
    const found = library.getByRole("button",{name:/QA · армянский рилс/});
    assert.equal(await found.count(),1);
    for (const row of rejected) assert.equal(await library.getByText(row.title).count(),0);
    await library.getByLabel("Сортировка").selectOption("likes");
    await found.first().locator("..").getByRole("button",{name:"Сведения о референсе"}).click();
    const statsDialog = page.getByRole("dialog",{name:sample[2].title});
    const stats = statsDialog.getByRole("region",{name:"Показатели рилса"});
    assert.equal(await stats.getByRole("link",{name:"PicMany"}).getAttribute("href"),"https://picmany.com/fixture");
    await stats.getByText("Просмотры ×10 · лайки ×2,5",{exact:true}).waitFor();
    await stats.getByText(/Медиана по 8 предыдущим рилсам автора/).waitFor();
    await stats.getByText("503",{exact:true}).waitFor();
    await stats.getByText("0",{exact:true}).waitFor();
    assert.equal(await stats.getByText("Нет данных",{exact:true}).count(),2);
    await statsDialog.getByRole("button",{name:"Закрыть прототип"}).click();
    const exclusions = path.join(storage,"cards",".prototype-exclusions.json");
    assert.deepEqual(JSON.parse(await readFile(exclusions, "utf8")).filter(code => code.startsWith("QASchedule")),
      ["QASchedule1","QASchedule2","QASchedule3"]);
    assert.equal(await library.getByRole("button",{name:"Хранение"}).count(),0);
    assert.equal(await library.getByRole("button",{name:"Лента и доски"}).count(),0);
    await library.getByRole("button",{name:"Создать тег"}).click();
    await library.getByLabel("Новый тег").fill("QA-жанр");
    await library.getByRole("button",{name:"Сохранить тег"}).click();
    await library.getByText(/QA-жанр.*доступен/).waitFor();
    await library.getByRole("button",{name:"Добавить рилс"}).click();
    const name = "Проверка прототипа и чата";
    await library.locator('input[type="url"]').fill("https://www.instagram.com/reel/VernatunTest1/?igsh=qa");
    await library.getByLabel("Название",{exact:true}).fill(name);
    await library.getByLabel("Теги через запятую").fill("монтаж, язык");
    await library.getByLabel("Добавить тег из списка").selectOption("QA-жанр");
    assert.match(await library.getByLabel("Теги через запятую").inputValue(), /QA-жанр/);
    await library.getByRole("button",{name:"Сохранить",exact:true}).click();
    const dialog = page.getByRole("dialog",{name});
    await dialog.waitFor();
    for (const width of [390,1366]) {
      await page.setViewportSize({width,height:850});
      const original = dialog.getByRole("link",{name:"Открыть в Instagram"});
      assert.equal(await original.getAttribute("href"),"https://www.instagram.com/reel/VernatunTest1/");
      assert.equal(await dialog.locator("iframe").count(),0);
      const box = await original.boundingBox();
      assert(box && box.x >= 0 && box.x + box.width <= width && box.y >= 0 && box.y < 850);
    }
    await dialog.getByRole("button",{name:"Показать плеер Instagram"}).click();
    assert.equal(await dialog.locator("iframe").getAttribute("src"),"https://www.instagram.com/reel/VernatunTest1/embed/");
    await dialog.getByRole("link",{name:"Открыть в Instagram"}).waitFor();
    const desk = page.getByTestId("reel-edit-desk");
    const chat = desk.getByRole("region",{name:"Монтажный чат"});
    // Opening a saved reference stays functional even if the page router is offline.
    const editorFlight = url => url.pathname === "/studio/custom-reels" && url.searchParams.get("edit")?.startsWith("prototype-");
    await page.route(editorFlight, route => route.abort("connectionfailed"));
    try {
      const saved = page.waitForResponse(r => r.request().method() === "POST" && /\/prototypes\/[^/]+\/draft$/.test(r.url()));
      await dialog.getByRole("button",{name:"Разобрать в чате"}).click();
      assert((await saved).ok());
      await chat.waitFor();
    } finally { await page.unroute(editorFlight); }
    const editing = new URL(page.url());
    assert.match(editing.searchParams.get("edit") || "",/^prototype-/);
    assert.equal(editing.searchParams.get("monitor"),"source");
    const modes = desk.getByRole("group",{name:"Режим монитора"});
    assert.equal(await modes.getByRole("button",{name:"Исходники"}).getAttribute("aria-pressed"),"true");
    await desk.locator('iframe[src="https://www.instagram.com/reel/VernatunTest1/embed/"]').waitFor();
    assert.equal(await desk.getByLabel("Исходник в мониторе").count(),0);
    assert.equal(await desk.getByText(sample[2].title,{exact:true}).count(),0);
    await modes.getByRole("button",{name:"Результат"}).click();
    await desk.getByText("Готовой версии пока нет",{exact:false}).waitFor();
    assert.equal(await desk.locator("iframe").count(),0);
    await modes.getByRole("button",{name:"Исходники"}).click();
    await chat.getByRole("button",{name:"Разобрать рилс"}).click();
    await chat.getByText(/Разбери хук/).first().waitFor();
    await page.goto(origin+"/studio/custom-reels");
    const galleryUrl = page.url();
    assert.equal(await library.getByRole("button",{name:"Мои",exact:true}).count(),0);
    await library.getByLabel("Поиск референсов").fill(name);
    assert.equal(page.url(),galleryUrl);
    assert.equal(await library.getByRole("button",{name:/QA · армянский рилс/}).count(),0);
    await library.getByLabel("Тег",{exact:true}).selectOption("QA-жанр");
    await library.getByLabel("Сортировка").selectOption("tags");
    await library.getByRole("button",{name:new RegExp(name)}).locator("..").getByRole("button",{name:"Сведения о референсе"}).click();
    await dialog.getByRole("button",{name:"Разобрать в чате"}).click();
    await chat.getByText(/Разбери хук/).first().waitFor();
    assert.equal(new URL(page.url()).searchParams.get("edit"),editing.searchParams.get("edit"));
    assert.equal(await library.count(), 0);
    await page.goto(origin+"/settings#settings-reels");
    const retention = page.getByLabel("Хранить подборку");
    await page.waitForFunction(() => document.querySelector('[data-testid="settings-reel-retention"]')?.value === "30");
    const intelligence = page.getByTestId("settings-reels-intelligence");
    await intelligence.getByLabel("Рилсов за запуск по расписанию").fill("4");
    const promptField = intelligence.getByLabel("Промпт поиска Instagram Reels");
    const tunedPrompt = (await promptField.inputValue()) + "\nПроверяй прямую ссылку на Instagram Reel.";
    await promptField.fill(tunedPrompt);
    assert.equal(await intelligence.getByText("Поисковые профили", {exact:true}).count(),0);
    await intelligence.getByRole("button", {name:"Сохранить настройки"}).click();
    await intelligence.getByText("Настройки сохранены", {exact:true}).waitFor();
    const tagsPanel = page.getByTestId("settings-reel-tags");
    await tagsPanel.getByLabel("Название нового тега").fill("QA новый тег");
    await tagsPanel.getByRole("button",{name:"Создать тег",exact:true}).click();
    await tagsPanel.getByRole("button",{name:"Удалить тег «QA новый тег»"}).click();
    await tagsPanel.getByRole("button",{name:"Удалить",exact:true}).click();
    await tagsPanel.getByText("Тег удалён",{exact:true}).waitFor();
    await tagsPanel.getByRole("button",{name:"Переименовать тег «QA-жанр»"}).click();
    await tagsPanel.getByLabel("Новое название тега").fill("QA кино");
    await tagsPanel.getByRole("button",{name:"Сохранить название"}).click();
    await tagsPanel.getByRole("button",{name:"Переименовать тег «QA кино»"}).waitFor();
    const savedDraft = await (await ctx.request.get(origin+"/api/studio-production/cards/"+editing.searchParams.get("edit"))).json();
    assert(savedDraft.tags.includes("QA кино") && !savedDraft.tags.includes("QA-жанр"));
    const updated = page.waitForResponse(r => r.url().endsWith("/api/studio-production/prototypes") && r.request().method() === "PATCH");
    await retention.selectOption("60");
    assert((await updated).ok());
    await page.reload();
    await page.waitForFunction(() => document.querySelector('[data-testid="settings-reel-retention"]')?.value === "60");
    await intelligence.getByLabel("Рилсов за запуск по расписанию").waitFor();
    assert.equal(await intelligence.getByLabel("Рилсов за запуск по расписанию").inputValue(), "4");
    assert.equal(await promptField.inputValue(), tunedPrompt);
    await page.goto(origin+"/studio/custom-reels");
    const referenceCard = library.locator("article").filter({has:page.getByRole("button",{name,exact:true})});
    page.once("dialog", prompt => prompt.accept());
    await referenceCard.getByRole("button",{name:"Удалить из галереи"}).click();
    await referenceCard.waitFor({state:"detached"});
    await page.reload();
    await library.getByRole("button",{name:"Добавить рилс"}).click();
    assert.equal(await library.getByRole("button",{name,exact:true}).count(),0);
    await library.locator('input[type="url"]').fill("https://www.youtube.com/shorts/QAVideoTest");
    await library.getByRole("button",{name:"Сохранить",exact:true}).click();
    await library.getByRole("alert").filter({hasText:"Instagram Reel"}).waitFor();
    const driveTitle = "Проверка видео с Диска";
    const driveId = "aBcDefg1234567890";
    await library.locator('input[type="url"]').fill("https://drive.google.com/file/d/"+driveId+"/view?usp=sharing");
    await library.getByLabel("Название",{exact:true}).fill(driveTitle);
    await library.getByRole("button",{name:"Сохранить",exact:true}).click();
    const driveDialog = page.getByRole("dialog",{name:driveTitle});
    await driveDialog.waitFor();
    assert.equal(await driveDialog.locator("iframe").getAttribute("src"),"https://drive.google.com/file/d/"+driveId+"/preview");
    await driveDialog.getByRole("button",{name:"Закрыть прототип"}).click();
    const ours = page.getByTestId("carousel-ours");
    await ours.getByRole("button",{name:"Черновики"}).click();
    const draft = ours.locator("article").filter({has:page.getByRole("link",{name:savedDraft.title,exact:true})});
    page.once("dialog", prompt => prompt.dismiss());
    await draft.getByRole("button",{name:"Удалить из галереи"}).click();
    await draft.waitFor();
    page.once("dialog", prompt => prompt.accept());
    await draft.getByRole("button",{name:"Удалить из галереи"}).click();
    await draft.waitFor({state:"detached"});
    assert(!(await (await page.request.get(api+"/cards?format=custom-reels")).json()).cards.some(c=>c.id===savedDraft.id));
    await page.setViewportSize({width:390,height:844});
    await page.goto(origin+"/growth");
    await page.getByTestId("growth-center-funnel").waitFor();
    assert.equal(await page.locator('[data-testid^="growth-column-"]').count(),0);
    await page.getByRole("link",{name:"Контент-план",exact:true}).filter({visible:true}).first().click();
    await page.getByRole("heading",{name:"Контент-план",exact:true}).waitFor();
    await page.locator('[data-testid^="growth-column-"]').first().waitFor();
    assert.equal(new URL(page.url()).pathname,"/plan");
    await page.goto(origin + "/schedule");
    await page.waitForURL(url => url.pathname === "/plan");
    const layout = page.getByTestId("plan-release-layout");
    const calendar = layout.getByTestId("schedule-calendar");
    const releases = layout.getByTestId("release-list");
    await calendar.waitFor();
    await releases.waitFor();
    await page.setViewportSize({width:1366,height:900});
    const [left,right,board] = await Promise.all([calendar.boundingBox(),releases.boundingBox(),page.getByTestId("growth-kanban").boundingBox()]);
    assert(left.x + left.width <= right.x + 1 && left.y < board.y && right.y < board.y);
    return {scheduledReelsMetrics:true, prototypeLibrary:true, perPrototypeConversation:true, retention:true, planAndStudioNavigation:true};
  } catch (error) {
    const panels = page.getByTestId("reel-prototypes");
    console.error("QA prototype controls:", page.url(), await panels.locator("button,select,label").allTextContents().catch(() => []));
    throw error;
  } finally { await ctx.close(); }
}
