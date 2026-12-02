import assert from "node:assert/strict";

// Use a public-development fixture: examples and the montage request stay in
// isolated local storage. No worker, social publisher or model provider runs here.
export async function acceptMobileStudio({ browser, origin, original }) {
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
      ["/studio/custom-reels/mesh", "release-team-flowchart"], ["/studio/custom-reels/analytics", "analytics-shell"],
      ["/studio/cartoon-reels/edit/mobile-qa", "capcut-editor"], ["/studio/heygen-reels/edit/mobile-qa", "capcut-editor"],
      ["/studio/inspect/mobile-qa", "hitl-toolbar"],
    ]) {
      await visit(route, anchor);
      for (const width of [320, 360, 390]) {
        await page.setViewportSize({ width, height: 800 });
        await withinScreen(page.getByTestId(anchor).first(), route);
      }
    }

    await visit("/studio/custom-reels", "carousel-ours");
    const ours = page.getByTestId("carousel-ours");
    const references = page.getByTestId("reel-prototypes");
    const title = "QA монтаж в мобильной Студии";
    await page.getByTestId("production-card-title").fill(title);
    await page.getByTestId("production-create").tap();
    const desk = page.getByTestId("reel-edit-desk");
    const chat = desk.getByRole("region", {name: "Монтажный чат"});
    await chat.waitFor();
    for (const width of [320, 360, 390, 768, 1440]) {
      await page.setViewportSize({width, height: 880});
      const left = await withinScreen(ours, "Наши");
      const right = await withinScreen(references, "Референсы");
      assert(left.x + left.width <= right.x + 1 && Math.abs(left.y - right.y) < 5, "Ленты не стоят рядом при " + width);
      const chatBox = await withinScreen(chat, "Чат");
      const videoBox = await withinScreen(desk.getByTestId("reel-source-monitor"), "Монитор");
      assert(chatBox.x + chatBox.width <= videoBox.x + 1, "Монитор должен быть справа от чата при " + width);
    }
    await page.setViewportSize({width: 360, height: 800});
    await ours.getByRole("button", {name: "Черновики"}).tap();
    await ours.getByRole("button", {name: title, exact: true}).waitFor();
    const views = desk.getByRole("group", {name: "Вид монтажной"});
    await views.getByRole("button", {name: "Видео", exact: true}).tap();
    assert(await chat.isHidden());
    await views.getByRole("button", {name: "Вместе"}).tap();
    const source = desk.getByLabel("Видео в мониторе");
    const reference = source.locator('optgroup[label="Рилсы-прототипы"] option').first();
    await reference.waitFor({state: "attached"});
    await source.selectOption(await reference.getAttribute("value"));
    await desk.locator("iframe").waitFor();
    await desk.getByTestId("production-upload-footage").setInputFiles(original);
    const monitor = desk.getByTestId("reel-source-monitor");
    const timeline = monitor.getByTestId("reel-timeline");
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
    await chat.getByRole("button", {name: "Отправить"}).tap();
    await chat.getByText(text, {exact: false}).first().waitFor();
    await page.reload();
    await page.getByTestId("production-card-select").selectOption({label: title});
    await chat.getByText(text, {exact: false}).first().waitFor();
    assert.deepEqual(errors, [], "Необработанная ошибка мобильной Студии");
    return {mobileStudioScreens: true, reelsSideBySide: true, montageSourceTimelineAndChat: true};
  } finally {
    await context.close();
  }
}
