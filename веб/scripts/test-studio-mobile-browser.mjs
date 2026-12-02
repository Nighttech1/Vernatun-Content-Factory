import assert from "node:assert/strict";
import { mkdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";

// Use a public-development fixture: examples and the montage request stay in
// isolated local storage. No worker, social publisher or model provider runs here.
export async function acceptMobileStudio({ browser, origin, original, storage }) {
  const context = await browser.newContext({
    viewport: { width: 360, height: 800 }, deviceScaleFactor: 1,
    hasTouch: true, isMobile: true, reducedMotion: "reduce", ignoreHTTPSErrors: true,
  });
  const errors = [];
  try {
    await context.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin === origin || url.protocol === "blob:") return route.continue();
      if (route.request().resourceType() === "document") return route.fulfill({ contentType: "text/html", body: "Embedded player fixture" });
      return route.abort();
    });
    const page = await context.newPage();
    page.on("pageerror", error => errors.push([new URL(page.url()).pathname, error.message]));

    async function visit(route, testId) {
      assert((await page.goto(origin + route)).ok(), route);
      await page.getByTestId(testId).first().waitFor();
    }
    async function withinScreen(locator, label) {
      const box = await locator.boundingBox();
      const width = page.viewportSize().width;
      assert(box && box.width > 0 && box.x >= -1 && box.x + box.width <= width + 1,
        label + " outside viewport " + width + ": " + JSON.stringify(box));
      assert(await page.evaluate(w => document.documentElement.scrollWidth <= w + 1, width),
        label + " document overflows " + width);
      return box;
    }

    await visit("/studio", "module-card");
    const modules = await page.getByTestId("module-card").evaluateAll(tiles => tiles.map(tile => tile.getAttribute("href")));
    assert(modules.includes("/studio/custom-reels"));
    for (const [route, anchor] of [
      ["/studio", "module-card"], ...modules.map(route => [route, "studio-module-page"]),
      ["/studio/custom-reels/mesh", "studio-module-page"], ["/admin/mesh", "module-card"],
      ["/studio/cartoon-reels/edit/mobile-qa", "capcut-editor"], ["/studio/heygen-reels/edit/mobile-qa", "capcut-editor"],
      ["/studio/inspect/mobile-qa", "hitl-toolbar"],
    ]) {
      await visit(route, anchor);
      if (route.endsWith("/mesh")) assert.equal(new URL(page.url()).pathname,route === "/admin/mesh" ? "/studio" : "/studio/custom-reels");
      assert.equal(await page.locator('a[href$="/mesh"]').count(),0,route + ": вход в команду");
      for (const width of [320, 360, 390]) {
        await page.setViewportSize({ width, height: 800 });
        await withinScreen(page.getByTestId(anchor).first(), route);
      }
    }

    for (const moduleId of ["custom-reels", "carousel-engine"]) {
      await visit("/studio/" + moduleId, "studio-module-page");
      const url = "/studio/" + moduleId + "/analytics";
      const link = page.getByTestId("module-top-analytics");
      assert.equal(await link.getAttribute("href"),url);
      await link.tap();
      await page.waitForURL(url => url.pathname === "/studio/" + moduleId + "/analytics");
      const dashboard = page.getByTestId("analytics-dashboard");
      await dashboard.getByRole("heading",{name:"Запуск этапов"}).waitFor();
      assert.equal(await dashboard.getAttribute("data-module-id"),moduleId);
      const analytics = await page.request.get(origin + "/api/studio-production/analytics/" + moduleId);
      assert(analytics.ok(), moduleId + ": ошибка загрузки аналитики");
      const snapshot = await analytics.json();
      assert.deepEqual(await dashboard.locator("dd").allTextContents(),[String(snapshot.cards),String(snapshot.assets)]);
      await withinScreen(dashboard,moduleId + " аналитика");
    }

    const published = Array.from({length:12},(_,j) => j + 1).map(i => ({
      id:"own-qa-" + i, source:"ours", sourceMode:"live", mediaType:"VIDEO", username:"mosarmclub",
      title:"QA проверка обложки " + i, description:"Описание съёмки для QA " + i,
      thumbUrl:origin + "/qa-mobile-cover.png", metrics:{likes:i,views:1_200},
      reelMetrics:{likes:i, views:1_200, sends:i === 1 ? 0 : null},
      permalink:"https://www.instagram.com/reel/QAMobile" + i + "/",
    }));
    await page.route("**/qa-mobile-cover.png",route => route.fulfill({contentType:"image/png",
      body:Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j9gAAAABJRU5ErkJggg==","base64")}));
    await page.route("**/api/studio/custom-reels/feed*",route => route.fulfill({json:{ours:published,competitors:[],sourceMode:"live"}}));
    await visit("/studio/custom-reels", "carousel-ours");
    const ours = page.getByTestId("carousel-ours");
    const references = page.getByTestId("reel-prototypes");
    const title = "QA монтаж в мобильной Студии";
    await references.getByRole("button",{name:"Добавить рилс"}).waitFor();
    assert.equal(await page.getByTestId("reel-edit-desk").count(), 0);
    assert.equal(await page.getByTestId("module-top-analytics").getAttribute("href"),"/studio/custom-reels/analytics");
    await page.getByTestId("workspace-create-btn").tap();
    await page.waitForURL(url => Boolean(url.searchParams.get("edit")) && url.searchParams.get("edit") !== "new");
    assert.equal(await page.getByTestId("production-create").count(),0);
    const desk = page.getByTestId("reel-edit-desk");
    const chat = desk.getByRole("region", {name: "Монтажный чат"});
    await chat.waitFor();
    await page.getByTestId("reel-rename").tap();
    const name = page.getByTestId("reel-title-input");
    assert.equal(await name.inputValue(),"Новый рилс");
    await name.fill(title);
    const savedTitle = page.waitForResponse(r => r.url().includes("/api/studio-production/cards/") && r.request().method() === "PATCH");
    await page.getByTestId("reel-save-title").tap();
    assert((await savedTitle).ok());
    const editorUrl = page.url();
    const cardId = new URL(editorUrl).searchParams.get("edit");
    assert(cardId && cardId !== "new");
    assert.equal(await ours.count(),0);
    assert.equal(await references.count(),0);

    await page.goto(origin + "/studio/custom-reels");
    await ours.getByRole("button", {name:"Опубликовано"}).tap();
    const posts = ours.locator("article");
    const picks = references.locator("article");
    await posts.nth(1).waitFor();
    const firstPost = posts.first();
    await firstPost.getByText(published[0].description).waitFor();
    assert.equal(await firstPost.locator("img").getAttribute("src"),published[0].thumbUrl);
    for (const metric of ["Лайки","Просмотры","Отправки"]) await firstPost.getByText(metric,{exact:true}).waitFor({state:"attached"});
    assert.equal(await firstPost.locator("dd").last().textContent(),"0");
    assert.equal(await posts.nth(1).locator("dd").last().textContent(),"—");
    await picks.nth(1).waitFor();
    for (const width of [320, 360, 390, 1440]) {
      await page.setViewportSize({width, height: 880});
      const left = await withinScreen(ours, "Наши");
      const right = await withinScreen(references, "Референсы");
      assert(left.x + left.width <= right.x + 1 && Math.abs(left.y - right.y) < 5, "Ленты не стоят рядом при " + width);
      for (const label of ["Добавить рилс","Создать тег"]) {
        const action = await references.getByRole("button",{name:label}).boundingBox();
        assert(action && Math.abs(action.width - action.height) <= 1 && action.x >= right.x &&
          action.x + action.width <= right.x + right.width + 1,label + " не помещается в заголовок");
      }
      for (const [moving,stationary] of [[ours,references],[references,ours]]) {
        const start = await stationary.evaluate(el => el.scrollTop);
        const outer = await page.evaluate(() => window.scrollY);
        const delta = await moving.evaluate(el => {
          const before = el.scrollTop;
          el.scrollTop = before ? 0 : 120;
          return Math.abs(el.scrollTop - before);
        });
        assert(delta > 4,"Колонка не прокручивается при " + width);
        assert.equal(await stationary.evaluate(el => el.scrollTop),start);
        assert.equal(await page.evaluate(() => window.scrollY),outer);
        await moving.evaluate(el => {el.scrollTop=0;});
      }
      for (const cards of [posts,picks]) {
        const [first, second] = await Promise.all([cards.first().boundingBox(), cards.nth(1).boundingBox()]);
        if (width === 1440) assert(first.x + first.width <= second.x + 1 && Math.abs(first.y - second.y) < 2,
          "Две карточки в строке на большом экране");
        else assert(Math.abs(first.x - second.x) < 2 && first.y + first.height <= second.y + 1,
          "Одна карточка на строку при " + width);
      }
    }
    await ours.getByRole("button",{name:"Черновики",exact:true}).tap();
    const draftLink = ours.getByRole("link", {name:title,exact:true});
    assert.equal(new URL(await draftLink.getAttribute("href"), page.url()).href, editorUrl);
    await Promise.all([page.waitForURL(editorUrl, {waitUntil:"domcontentloaded"}), draftLink.tap()]);
    await chat.waitFor();
    for (const width of [320,360,390,768,1440]) {
      await page.setViewportSize({width,height:800});
      const chatBox = await withinScreen(chat, "Чат");
      const videoBox = await withinScreen(desk.getByTestId("reel-source-monitor"), "Монитор");
      assert(chatBox.x + chatBox.width <= videoBox.x + 1, "Монитор должен быть справа от чата при " + width);
    }
    await page.setViewportSize({width: 360, height: 800});
    await desk.getByTestId("reel-edit-uploads").click();
    const source = desk.getByLabel("Видео в мониторе");
    const reference = source.locator('optgroup[label="Рилсы-прототипы"] option').first();
    await reference.waitFor({state: "attached"});
    await source.selectOption(await reference.getAttribute("value"));
    await desk.locator("iframe").waitFor();
    await desk.getByTestId("production-upload-footage").setInputFiles(original);
    const monitor = desk.getByTestId("reel-source-monitor");
    const timeline = monitor.getByTestId("reel-timeline");
    const monitorMode = desk.getByRole("group",{name:"Режим монитора"});
    await monitorMode.getByRole("button",{name:"Результат"}).tap();
    await monitor.getByText("Готовой версии пока нет",{exact:false}).waitFor();
    await monitorMode.getByRole("button",{name:"Исходник"}).tap();
    await monitor.getByRole("button", {name: "Воспроизвести"}).tap();
    await monitor.getByRole("button", {name: "Стоп"}).tap();
    const video = monitor.locator("video");
    assert(await video.evaluate(el => el.paused && el.currentTime < 0.05));
    await monitor.getByRole("button", {name: "Вперёд на 5 секунд"}).tap();
    assert(await video.evaluate(el => el.currentTime > 0));
    await monitor.getByRole("button", {name: "Назад на 5 секунд"}).tap();
    assert(await video.evaluate(el => el.currentTime < 0.05));
    await timeline.focus();
    await timeline.press("ArrowRight");
    assert(await video.evaluate(el => el.currentTime > 0));
    const text = "Поставь титр в выбранный момент ролика";
    await chat.getByRole("textbox", {name: "Сообщение"}).fill(text);
    assert(await chat.getByRole("button", {name: "Отправить"}).isDisabled(), "Незагруженный файл не должен попадать в задание");
    await desk.getByTestId("production-send-footage").tap();
    const submitted = page.waitForResponse(r => r.url().endsWith("/edit-chat") && r.request().method() === "POST");
    await chat.getByRole("button", {name: "Отправить"}).tap();
    const turn = (await (await submitted).json()).turns.at(-1);
    assert.equal(turn.message, text);
    await chat.getByText(text, {exact: false}).first().waitFor();
    const reply = "Монтажная проверка: " + "Подрежем паузу перед репликой и добавим титр. ".repeat(55);
    const fixture = path.join(storage, "results",turn.id + ".json");
    await mkdir(path.dirname(fixture),{recursive:true});
    await writeFile(fixture + ".tmp",JSON.stringify({jobId:turn.id,cardId,type:"reel_edit_chat",
      status:"succeeded",finishedAt:new Date().toISOString(),result:{data:{reply,evidence:"history"}}}));
    await rename(fixture + ".tmp",fixture);
    await page.reload();
    assert.equal(page.url(),editorUrl);
    await chat.getByText(reply,{exact:true}).waitFor();
    const history = chat.locator("ol");
    assert(await history.evaluate(el => el.scrollHeight > el.clientHeight + 1), "Длинный ответ должен прокручиваться внутри чата");
    const composer = chat.getByRole("textbox",{name:"Сообщение"});
    const before = await composer.boundingBox();
    await history.evaluate(el => {el.scrollTop=0;});
    const after = await composer.boundingBox();
    assert(before && after && Math.abs(before.y - after.y) < 1, "Поле ввода должно оставаться на месте");
    await chat.getByText(text, {exact: false}).first().waitFor();
    assert.deepEqual(errors, [], "Необработанная ошибка мобильной Студии");
    return {mobileStudioScreens: true, reelsSideBySide: true, montageSourceTimelineAndChat: true};
  } finally {
    await context.close();
  }
}
