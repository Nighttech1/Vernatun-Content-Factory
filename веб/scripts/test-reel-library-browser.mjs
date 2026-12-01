import assert from "node:assert/strict";

// The application, owner session, prototype database and queue are real. Embeds
// are replaced locally so this acceptance run never sends test data to a provider.
export async function acceptReelLibrary({ browser, origin, secret }) {
  const ctx = await browser.newContext({ignoreHTTPSErrors:true, viewport:{width:1366,height:900}});
  const page = await ctx.newPage();
  try {
    await ctx.route(/^https:\/\/(www\.instagram\.com|drive\.google\.com)\//, route =>
      route.fulfill({status:200, contentType:"text/html", body:"<body>Player fixture</body>"}));
    await page.goto(origin + "/studio");
    const first = page.getByTestId("module-card").first();
    await first.waitFor();
    assert.equal(await first.getAttribute("href"), "/studio/custom-reels");
    await first.click();
    const library = page.getByRole("region",{name:"Рилсы-прототипы"});
    await library.waitFor();
    assert.equal((await page.request.get(origin+"/api/studio-production/prototypes")).status(),401);
    await page.getByTestId("production-secret").fill(secret);
    await page.getByTestId("production-signin").click();
    await library.getByRole("button",{name:"Добавить рилс"}).click();
    const name = "Проверка прототипа и чата";
    await library.locator('input[type="url"]').fill("https://www.instagram.com/reel/VernatunTest1/?igsh=qa");
    await library.getByLabel("Название",{exact:true}).fill(name);
    await library.getByLabel("Теги через запятую").fill("монтаж, язык");
    await library.getByRole("button",{name:"Сохранить",exact:true}).click();
    const dialog = page.getByRole("dialog",{name});
    await dialog.waitFor();
    assert.equal(await dialog.locator("iframe").getAttribute("src"),"https://www.instagram.com/reel/VernatunTest1/embed/");
    await dialog.getByRole("button",{name:"Разобрать в чате"}).click();
    const chat=dialog.getByRole("region",{name:"Чат о рилсе"});
    await chat.getByRole("button",{name:"Разобрать рилс"}).click();
    await chat.getByText(/Разбери хук/).first().waitFor();
    await dialog.getByRole("button",{name:"Закрыть прототип"}).click();
    await page.reload();
    await library.getByLabel("Тег",{exact:true}).selectOption("язык");
    await library.getByLabel("Сортировка").selectOption("tags");
    await library.getByRole("button",{name:new RegExp(name)}).click();
    await dialog.getByRole("button",{name:"Разобрать в чате"}).click();
    await chat.getByText(/Разбери хук/).first().waitFor();
    await dialog.getByRole("button",{name:"Сделать свой Reels"}).click();
    await page.getByRole("heading",{name:"По мотивам «"+name+"»",exact:true}).waitFor();
    await page.goto(origin+"/studio/custom-reels");
    await library.getByRole("button",{name:"Хранение"}).click();
    assert.equal(await library.getByLabel("Хранить подборку").inputValue(),"30");
    await library.getByLabel("Хранить подборку").selectOption("60");
    await page.waitForFunction(() => document.querySelector('select option[value="60"]:checked') !== null);
    await page.reload();
    await library.getByRole("button",{name:"Хранение"}).click();
    await page.waitForFunction(() => document.querySelector('select option[value="60"]:checked') !== null);
    await library.getByRole("button",{name:new RegExp(name)}).click();
    await dialog.getByRole("button",{name:"Удалить",exact:true}).click();
    await dialog.getByRole("button",{name:"Да, удалить"}).click();
    await dialog.waitFor({state:"detached"});
    await page.reload();
    await library.getByRole("button",{name:"Добавить рилс"}).click();
    assert.equal(await library.getByRole("button",{name:new RegExp(name)}).count(),0);
    const driveTitle = "Проверка видео с Диска";
    const driveId = "aBcDefg1234567890";
    await library.locator('input[type="url"]').fill("https://drive.google.com/file/d/"+driveId+"/view?usp=sharing");
    await library.getByLabel("Название",{exact:true}).fill(driveTitle);
    await library.getByRole("button",{name:"Сохранить",exact:true}).click();
    const driveDialog = page.getByRole("dialog",{name:driveTitle});
    await driveDialog.waitFor();
    assert.equal(await driveDialog.locator("iframe").getAttribute("src"),"https://drive.google.com/file/d/"+driveId+"/preview");
    await driveDialog.getByRole("button",{name:"Закрыть прототип"}).click();
    await page.setViewportSize({width:390,height:844});
    await page.goto(origin+"/growth");
    await page.getByTestId("growth-center-funnel").waitFor();
    assert.equal(await page.locator('[data-testid^="growth-column-"]').count(),0);
    await page.getByRole("link",{name:"План",exact:true}).filter({visible:true}).first().click();
    await page.getByRole("heading",{name:"План",exact:true}).waitFor();
    await page.locator('[data-testid^="growth-column-"]').first().waitFor();
    assert.equal(new URL(page.url()).pathname,"/plan");
    return {prototypeLibrary:true, perPrototypeConversation:true, retention:true, planAndStudioNavigation:true};
  } catch (error) {
    const panels = page.getByTestId("reel-prototypes");
    console.error("QA prototype controls:", await panels.locator("button,select,label").allTextContents());
    throw error;
  } finally { await ctx.close(); }
}
