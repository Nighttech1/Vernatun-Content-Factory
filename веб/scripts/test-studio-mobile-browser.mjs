import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from "@zip.js/zip.js";
import { acceptLivePlanning } from "./test-studio-planning-browser.mjs";

// Use a public-development fixture: examples and the montage request stay in
// isolated local storage. No worker, social publisher or model provider runs here.
export async function acceptMobileStudio({ browser, origin, original, storage, eventSecret, mediaSecret }) {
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
    await context.grantPermissions(["microphone"],{origin});
    const page = await context.newPage();
    page.on("pageerror", error => errors.push([new URL(page.url()).pathname, error.message]));

    async function visit(route, testId) {
      assert((await page.goto(origin + route)).ok(), route);
      await page.getByTestId(testId).first().waitFor();
    }
    async function selectTheme(label) {
      const controls = await page.locator('select:not([aria-hidden=true]):visible').evaluateAll(nodes => nodes.map(node => {
        const css = getComputedStyle(node);
        return [css.colorScheme,parseFloat(css.borderRadius),css.backgroundColor];
      }));
      for (const [scheme,radius,surface] of controls)
        assert(scheme === "dark" && radius > 0 && surface !== "rgba(0, 0, 0, 0)",label + ": оформление списка");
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
    const mobileNav = page.getByRole("navigation",{name:"Разделы фабрики"});
    const navPalette = nav => nav.getByRole("link").evaluateAll(links => Object.fromEntries(links.map(link =>
      [link.getAttribute("href"), getComputedStyle(link).color])));
    const mobileColors = await navPalette(mobileNav);
    assert(mobileColors["/studio"] && mobileColors["/plan"]);
    await page.setViewportSize({width:1440,height:900});
    const desktopColors = await navPalette(page.getByRole("complementary",{name:"Главная навигация"}));
    for (const href of ["/studio","/plan","/growth"]) assert.equal(mobileColors[href],desktopColors[href],href + " цвет меню");
    await page.setViewportSize({width:360,height:800});
    const studioTiles = await page.getByTestId("module-card").evaluateAll(tiles => tiles.map(tile => ({
      href: tile.getAttribute("href"), id: tile.dataset.moduleId, label: tile.querySelector("strong")?.textContent.trim(),
      icon: tile.querySelector("svg[data-studio-icon]")?.getAttribute("data-studio-icon"),
    })));
    const modules = studioTiles.map(tile => tile.href);
    const renamed = {"aesthetic-graphics":"Инфографика","cartoon-reels":"Мульт-рилс","heygen-reels":"AI-аватар рилс",youtube:"Ютуб"};
    for (const [id,label] of Object.entries(renamed))
      assert.equal(studioTiles.find(tile => tile.id === id)?.label,label);
    for (const id of ["custom-reels","youtube-shorts","custom-clips-to-reels"]) assert(modules.includes("/studio/" + id),id);
    for (const id of ["posters","word-cards"]) assert(!modules.includes("/studio/" + id),id);
    for (const [route, anchor] of [
      ["/studio", "module-card"], ...modules.map(route => [route, "studio-module-page"]),
      ["/studio/custom-reels/mesh", "studio-module-page"], ["/admin/mesh", "module-card"],
      ["/studio/cartoon-reels/edit/mobile-qa", "capcut-editor"], ["/studio/heygen-reels/edit/mobile-qa", "capcut-editor"],
      ["/studio/inspect/mobile-qa", "hitl-toolbar"],
    ]) {
      await visit(route, anchor);
      await selectTheme(route);
      if (route.endsWith("/mesh")) assert.equal(new URL(page.url()).pathname,route === "/admin/mesh" ? "/studio" : "/studio/custom-reels");
      assert.equal(await page.locator('a[href$="/mesh"]').count(),0,route + ": вход в команду");
      assert.equal(await page.getByTestId("module-top-analytics").count(),0);
      for (const width of [320, 360, 390]) {
        await page.setViewportSize({ width, height: 800 });
        await withinScreen(page.getByTestId(anchor).first(), route);
      }
    }

    const view = await (await page.request.get(origin + "/api/growth-workspace")).json();
    const sourceCard = code => view.cards.find(card => new RegExp("^V-\\d{6}-" + code + "-").test(card.id)).id;
    const month = new Intl.DateTimeFormat("sv-SE", {timeZone:"Europe/Moscow",year:"numeric",month:"2-digit"}).format(new Date());
    const previous = new Date(month + "-01T12:00:00Z");
    previous.setUTCMonth(previous.getUTCMonth() - 1);
    const initialPage = await browser.newPage({javaScriptEnabled: false, ignoreHTTPSErrors: true});
    try {
      assert((await initialPage.goto(origin + "/growth?month=" + month)).ok());
      const initialModule = initialPage.locator('select[aria-label="Модуль статистики"]');
      assert(await initialModule.isDisabled(),"Список модулей до запуска интерфейса");
      for (const control of ["prev","label","next"]) {
        assert(await initialPage.getByTestId("growth-period-" + control).isDisabled(),"Переключатель месяца до запуска интерфейса");
      }
    } finally {
      await initialPage.close();
    }
    const historicVisit = await page.request.post(origin + "/api/growth-workspace/analytics/events", {
      headers:{Authorization:"Bearer " + eventSecret},
      data:{source:"site",events:[{kind:"visit",id:"qa-last-measured",personId:"qa-historical-reader",at:previous.toISOString()}]},
    });
    assert(historicVisit.ok());
    await visit("/growth", "growth-center-funnel");
    const awarenessCount = page.getByTestId("growth-stage-awareness").locator("strong");
    await awarenessCount.filter({hasText:/^1$/}).waitFor();
    assert.equal(new URL(page.url()).searchParams.get("month"), null);
    await page.getByTestId("growth-period-next").tap();
    await awarenessCount.filter({hasText:"Нет данных"}).waitFor();
    assert.equal(new URL(page.url()).searchParams.get("month"), month);
    await page.reload();
    await awarenessCount.filter({hasText:"Нет данных"}).waitFor();
    await page.goBack();
    await awarenessCount.filter({hasText:/^1$/}).waitFor();

    const ingest = await page.request.post(origin + "/api/growth-workspace/analytics/events",{
      headers:{Authorization:"Bearer " + eventSecret},
      data:{source:"site",events:[sourceCard("REL"),sourceCard("REL"),sourceCard("CAR")].map((contentId,i) =>
        ({kind:"visit",id:"qa-visit-" + i,personId:"qa-reader-" + i,at:new Date().toISOString(),contentId}))},
    });
    assert(ingest.ok(),"Загрузка показателей в изолированный ситцентр");
    const media = await page.request.post(origin + "/api/growth-workspace/analytics/events",{
      headers:{Authorization:"Bearer " + mediaSecret},
      data:{source:"instagram",events:[
        {id:"qa-reel-month",contentId:sourceCard("REL"),metrics:{views:111,shares:3}},
        {id:"qa-carousel-month",contentId:sourceCard("CAR"),metrics:{views:42,likes:14,shares:0,saves:2}},
      ].map(event => ({...event,kind:"mediaPeriod",period:"month",key:month,at:new Date().toISOString()}))},
    });
    assert(media.ok(),"Загрузка месячных метрик публикаций: " + media.status());
    await visit("/studio/custom-reels/analytics","growth-center-funnel");
    await page.waitForURL(url => url.pathname === "/growth" && url.searchParams.get("module") === "custom-reels");
    const formats = page.getByRole("combobox",{name:"Модуль статистики"});
    const moduleOptions = await formats.locator("option").evaluateAll(items => items.map(item => ({id:item.value,label:item.textContent})));
    assert.equal(moduleOptions.length,11);
    for (const id of ["posters","word-cards","custom-clips-to-reels"]) assert(!moduleOptions.some(option => option.id === id));
    assert.deepEqual(moduleOptions[0],{id:"all",label:"Общие"});
    for (const {id,label} of moduleOptions.slice(1)) {
      const tile = studioTiles.find(item => item.id === id);
      assert(tile?.icon && tile.label, "Отсутствует соответствующая плитка Студии: " + id);
      assert.equal(label,tile.label);
    }
    const moduleBox = await withinScreen(formats,"Список модулей");
    const periodBox = await withinScreen(page.getByTestId("growth-period-label"),"Месяц");
    assert(Math.abs(moduleBox.y - periodBox.y) < 3 && moduleBox.x + moduleBox.width < periodBox.x,"Модуль и месяц в одном ряду");
    for (const key of ["custom-reels","carousel-engine","site-articles","youtube","youtube-shorts","all"]) {
      if (key !== "custom-reels") {
        const loaded = page.waitForResponse(r => {
          const url = new URL(r.url());
          return url.pathname === "/api/growth-workspace/analytics" &&
            (url.searchParams.get("module") || "all") === key && url.searchParams.get("month") === month;
        });
        await formats.selectOption(key);
        const result = await loaded;
        assert(result.ok());
        if (key !== "all") assert.equal((await result.json()).module,key);
        assert.equal(new URL(page.url()).searchParams.get("month"),month);
      }
      assert.equal(await formats.inputValue(),key);
      const activeBox = await formats.boundingBox();
      assert(activeBox && Math.abs(activeBox.width - moduleBox.width) < 1 && Math.abs(activeBox.y - moduleBox.y) < 1,"Стабильная позиция модуля");
      if (key !== "all") assert.equal(await formats.locator("..").locator("svg[data-studio-icon]").getAttribute("data-studio-icon"),key);
      assert.equal(new URL(page.url()).searchParams.get("module") || "all",key);
      const awareness = page.getByTestId("growth-stage-awareness");
      const engagement = page.getByTestId("growth-stage-desire");
      const metric = async (group,id,text) => {
        const value = group.locator('[data-metric="' + id + '"]');
        await value.filter({hasText:text}).waitFor();
        assert.equal(await value.textContent(),text,key + ": " + id);
      };
      if (key === "custom-reels") {
        await metric(awareness,"views","111");
        await metric(engagement,"shares","3");
      } else if (key === "carousel-engine") {
        await metric(awareness,"views","42");
        await metric(awareness,"likes","14");
        await metric(engagement,"shares","0");
        await metric(engagement,"saves","2");
      } else if (key === "site-articles") {
        assert.equal(await engagement.count(),0);
        await page.getByTestId("growth-stage-registration").waitFor();
      } else if (key === "youtube") {
        await metric(awareness,"averageWatchSeconds","Нет данных");
        await metric(engagement,"comments","Нет данных");
      } else if (key === "youtube-shorts") {
        await metric(awareness,"views","Нет данных");
        await metric(engagement,"shares","Нет данных");
      } else {
        await awareness.getByText("Узнали о клубе",{exact:true}).waitFor();
      }
      await withinScreen(page.getByTestId("growth-center-funnel"),key + " воронка");
    }

    await selectTheme("Ситцентр");
    const dynamics = page.getByTestId("growth-dynamics");
    const reviews = page.getByTestId("growth-reviews");
    await reviews.waitFor();
    for (const title of ["Источники данных","Редакционный план","Публикации всех форматов за месяц","Вклад контента","Из каких форматов приходят впервые"]) {
      assert.equal(await page.getByRole("heading",{name:title,exact:true}).count(),0,title);
    }
    assert.equal(await page.locator("summary").filter({hasText:"Редакционный план"}).count(),0);
    await page.getByTestId("growth-stage-registration").tap();
    await page.waitForFunction(() => document.querySelector('[data-testid="growth-dynamics"]')?.dataset.stageId === "registration");
    for (const range of [3,6,12,1]) {
      const button = dynamics.getByTestId("growth-range-" + range);
      await button.tap();
      assert.equal(await button.getAttribute("aria-pressed"),"true");
      assert.equal(await dynamics.getAttribute("data-range"),String(range));
    }
    assert.equal(await dynamics.getByRole("combobox").count(),0);
    await page.getByTestId("growth-stage-awareness").tap();
    await dynamics.locator("summary").filter({hasText:"Таблица значений"}).tap();
    for (const range of [3,6,12]) {
      await dynamics.getByTestId("growth-range-" + range).tap();
      const table = dynamics.getByRole("table");
      await table.waitFor();
      assert.equal(await table.locator("tbody tr").count(),range);
      assert.equal(await table.locator("thead th").count(),2,"Только выбранный этап в обобщённой воронке");
    }
    for (const platform of ["Instagram","Telegram"]) {
      const link = reviews.getByRole("link",{name:platform,exact:true});
      await link.waitFor();
      assert.match(await link.getAttribute("href"),platform === "Instagram" ? /^https:\/\/(www\.)?instagram\.com\// : /^https:\/\/t\.me\//);
    }
    await reviews.getByText("Сбор ещё не подключён",{exact:false}).waitFor();

    // Provide enough active, topic-verified references for the independent scrolling scenario.
    const scoutFile = path.join(storage,"scout","reel-prototypes.json");
    const scoutItems = JSON.parse(await readFile(scoutFile,"utf8"));
    const seenAt = new Date(Date.now()-60_000).toISOString();
    const verified = Array.from({length:12},(_,j)=>{
      const code = "QATopicScroll"+j, url = "https://www.instagram.com/reel/"+code+"/";
      const excerpt = "An Armenian family joke about staying for another coffee.";
      return {title:"QA прокрутка "+j,url,tags:[],author:"fixture",discoveredAt:seenAt,metricSource:"live_web",
        intelligence:{platform:"instagram",platform_video_id:code,original_url:url,author:"fixture",last_checked_at:seenAt,
          virality_status:"confirmed_popular",video_analysis_method:"transcript",source_urls:[url],armenian_context_excerpt:excerpt,
          evidence:[{source_url:url,fact:"armenian_context",excerpt},{source_url:url,fact:"original_joke_mechanism",excerpt}]}};
    });
    await writeFile(scoutFile,JSON.stringify([...scoutItems,...verified]));
    const published = Array.from({length:12},(_,j) => j + 1).map(i => ({
      id:"own-qa-" + i, source:"ours", sourceMode:"live", mediaType:"VIDEO", username:"mosarmclub",
      title:"QA проверка обложки " + i, description:"Описание съёмки для QA " + i + (i % 2 ? " #Танцы" : " #Кухня"),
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
    assert.equal(await page.getByTestId("module-top-analytics").count(),0);
    await page.getByTestId("workspace-create-btn").tap();
    await page.waitForURL(url => Boolean(url.searchParams.get("edit")) && url.searchParams.get("edit") !== "new");
    assert.equal(await page.getByTestId("production-create").count(),0);
    const desk = page.getByTestId("reel-edit-desk");
    const chat = desk.getByRole("region", {name: "Монтажный чат"});
    await chat.waitFor();
    assert.equal(await chat.getByRole("combobox",{name:"Вопрос руководителю"}).count(),0);
    const beforeRename = await chat.getByRole("textbox",{name:"Сообщение"}).boundingBox();
    await page.getByTestId("reel-rename").tap();
    const name = page.getByTestId("reel-title-input");
    assert.equal(await name.inputValue(),"Новый рилс");
    const titleInput = await withinScreen(name,"Поле названия рилса");
    for (const id of ["reel-save-title","reel-cancel-title"]) {
      const box = await withinScreen(page.getByTestId(id),id);
      assert(box.x >= titleInput.x + titleInput.width && Math.abs(box.y-titleInput.y)<4,"Редактирование названия в одну строку");
    }
    const editingMessage = await chat.getByRole("textbox",{name:"Сообщение"}).boundingBox();
    assert(Math.abs(editingMessage.y-beforeRename.y)<4,"Переименование не должно сдвигать чат");
    await name.fill("Не сохранять");
    await page.getByTestId("reel-cancel-title").tap();
    await page.getByTestId("reel-rename").tap();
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

    const navigationStart = await page.evaluate(()=>performance.timeOrigin);
    await page.getByRole("link",{name:/К рилсам/}).tap();
    await ours.waitFor();
    assert.equal(await page.evaluate(()=>performance.timeOrigin), navigationStart);
    assert.equal(page.url(),origin+"/studio/custom-reels");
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
      const createBox = await ours.getByTestId("workspace-create-btn").boundingBox();
      const headingBox = await ours.getByRole("heading",{name:"Наши"}).boundingBox();
      assert(createBox && headingBox && createBox.x >= headingBox.x + headingBox.width - 1 && Math.abs(createBox.y - headingBox.y)<20, "Плюс в заголовке Наши");
      const right = await withinScreen(references, "Референсы");
      const tab = label => ours.getByRole("button",{name:label,exact:true});
      for (const label of ["Опубликовано","Черновики"]) {
        assert.equal((await tab(label).textContent()).trim(),"");
        await tab(label).locator("svg").waitFor();
        const box = await tab(label).boundingBox();
        assert(box.x >= left.x && box.x + box.width <= left.x + left.width + 1);
      }
      if (width===1440) {
        const publishedBox=await tab("Опубликовано").boundingBox();
        assert(publishedBox.x - (createBox.x+createBox.width)<14, "Плюс рядом с опубликованными");
      }
      const publishedPosition = await ours.evaluate(el => {el.scrollTop = 120; return el.scrollTop;});
      const outerPosition = await page.evaluate(() => window.scrollY);
      const tabPosition = await tab("Черновики").boundingBox();
      await tab("Черновики").tap();
      await tab("Опубликовано").tap();
      assert.equal(await ours.evaluate(el => el.scrollTop),publishedPosition);
      assert.deepEqual(await tab("Черновики").boundingBox(),tabPosition);
      assert.equal(await page.evaluate(() => window.scrollY),outerPosition);
      await ours.evaluate(el => {el.scrollTop=0;});
      assert(left.x + left.width <= right.x + 1 && Math.abs(left.y - right.y) < 5, "Ленты не стоят рядом при " + width);
      for (const label of ["Добавить рилс","Создать тег"]) {
        const action = await references.getByRole("button",{name:label}).boundingBox();
        assert(action && Math.abs(action.width - action.height) <= 1 && action.x >= right.x &&
          action.x + action.width <= right.x + right.width + 1,label + " не помещается в заголовок");
      }
      for (const [moving,stationary] of [[ours,references],[references,ours]]) {
        const fixed = moving.locator("[data-reel-toolbar]");
        const fixedY = (await fixed.boundingBox()).y;
        const start = await stationary.evaluate(el => el.scrollTop);
        const outer = await page.evaluate(() => window.scrollY);
        const delta = await moving.evaluate(el => {
          const before = el.scrollTop;
          el.scrollTop = before ? 0 : 120;
          return Math.abs(el.scrollTop - before);
        });
        assert(delta > 4,"Колонка не прокручивается при " + width);
        assert(Math.abs((await fixed.boundingBox()).y-fixedY)<2,"Фильтры двигаются при прокрутке колонки");
        const panelTop = await moving.evaluate(el => el.getBoundingClientRect().top + el.clientTop);
        assert(Math.abs((await fixed.boundingBox()).y-panelTop)<2,"Над закреплёнными фильтрами видны карточки");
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
    const ourSearch = ours.getByRole("searchbox", {name:"Поиск наших рилсов"});
    await ourSearch.fill("съёмки для QA 7");
    assert.equal(await posts.count(),1);
    await posts.first().getByText(published[6].title,{exact:true}).waitFor();
    await ourSearch.fill("");
    const ourTag = ours.getByLabel("Тег наших рилсов");
    await ourTag.selectOption("Танцы");
    await ours.getByLabel("Сортировка наших рилсов").selectOption("likes");
    await posts.first().getByText(published[10].title,{exact:true}).waitFor();
    await ourTag.selectOption("");
    const refSearch = references.getByRole("searchbox",{name:"Поиск референсов"});
    await refSearch.fill("Проверка видео с Диска");
    assert.equal(await picks.count(),1);
    await refSearch.fill("");
    await ours.getByRole("button",{name:"Черновики",exact:true}).tap();
    const draftLink = ours.getByRole("link", {name:title,exact:true});
    assert.equal(new URL(await draftLink.getAttribute("href"), page.url()).href, editorUrl);
    const draftPage = url => url.pathname === "/studio/custom-reels" && url.searchParams.get("edit") === cardId;
    await page.route(draftPage,route => route.abort("connectionfailed"));
    try {
      await Promise.all([page.waitForURL(editorUrl, {waitUntil:"domcontentloaded"}), draftLink.tap()]);
      await chat.waitFor();
    } finally { await page.unroute(draftPage); }
    const modes = desk.getByRole("group",{name:"Режим монитора"});
    const tab = name => modes.getByRole("button",{name,exact:true}).tap();
    for (const width of [320,360,390,768,1440]) {
      await page.setViewportSize({width,height:800});
      const chatBox = await withinScreen(chat, "Чат");
      const messageField = chat.getByRole("textbox",{name:"Сообщение"});
      const inputBox = await messageField.boundingBox();
      assert(inputBox.height >= 90 && inputBox.y+inputBox.height > chatBox.y+chatBox.height-100, "Большое поле сообщения внизу чата");
      assert.equal(await chat.locator("form details").count(),0);
      await messageField.focus();
      const margins = await messageField.evaluate(el => {
        const box = el.getBoundingClientRect(), pane = el.closest("form").getBoundingClientRect();
        return [box.left-pane.left,pane.right-box.right];
      });
      assert(margins.every(gap => gap >= 2),"Рамка поля сообщения обрезана при ширине " + width);
      if (width < 768) {
        const deskBox = await withinScreen(desk,"Монтажная");
        const tabsBox = await withinScreen(modes,"Вкладки");
        assert(chatBox.width >= deskBox.width - 28,"Чат должен занимать ширину монтажной");
        assert(tabsBox.y + tabsBox.height <= chatBox.y + 1 && deskBox.x + deskBox.width - tabsBox.x - tabsBox.width <= 12,
          "Вкладки должны быть справа вверху");
        assert.equal(await desk.getByTestId("reel-source-monitor").isVisible(),false);
        assert.equal(await modes.getByRole("button",{name:"Чат"}).getAttribute("aria-pressed"),"true");
      } else {
        const videoBox = await withinScreen(desk.getByTestId("reel-edit-uploads"), "Загрузка");
        assert.equal(await desk.getByTestId("reel-source-monitor").count(),0);
        assert(chatBox.x + chatBox.width <= videoBox.x + 1,"Монитор должен быть справа от чата");
      }
    }
    await page.setViewportSize({width: 360, height: 800});
    assert.deepEqual(await modes.getByRole("button").allTextContents(),["Чат","Сценарий","Исходники","Дизайн","Результат"]);
    const composer = chat.getByRole("textbox",{name:"Сообщение"});
    await composer.fill("Черновик указаний для титров");
    await tab("Дизайн");
    const design = desk.getByTestId("card-design-panel");
    await page.setViewportSize({width:320,height:800});
    const font = design.getByTestId("design-font-heading");
    const animation = design.getByTestId("design-animation-heading");
    await design.getByRole("heading",{name:"Шрифт",exact:true}).waitFor();
    await design.getByRole("heading",{name:"Хук",exact:true}).waitFor();
    assert.equal(await design.getByText("Оформление материала",{exact:false}).count(),0);
    assert.equal(await design.getByRole("heading",{name:"Типографика",exact:true}).count(),0);
    const size = design.getByTestId("design-size-heading");
    const color = design.getByTestId("design-color-heading");
    const hookDuration = design.getByTestId("design-hook-duration");
    const hookAnimation = design.getByTestId("design-hook-animation");
    const noIntro = design.getByTestId("design-hook-no-intro");
    const options = select => select.locator("option").evaluateAll(entries => entries.map(entry=>entry.value));
    const effects = await options(animation);
    const legacy = ["none","fade","slide","pop"];
    assert.equal(new Set(effects).size,15);
    for (const value of legacy) assert(effects.includes(value),value);
    const newEffects = ["slide-down","slide-left","slide-right","zoom-out","bounce","pulse","rotate-left","rotate-right","stretch","blur","typewriter"];
    assert.deepEqual(new Set(effects),new Set([...legacy,...newEffects]));
    assert.deepEqual(new Set(await options(hookAnimation)),new Set(["inherit",...effects]));
    for (const role of ["title","heading","body"]) {
      for (const key of ["font","animation","size","color"])
        await withinScreen(design.getByTestId("design-"+key+"-"+role),role+" "+key);
      assert.deepEqual(await options(design.getByTestId("design-animation-"+role)),effects);
    }
    for (const field of [hookDuration,hookAnimation,noIntro]) await withinScreen(field,"Хук · 320 px");
    const change = async task => {
      const [saved] = await Promise.all([
        page.waitForResponse(res => res.url().endsWith("/cards/" + cardId) && res.request().method() === "PATCH"),
        task(),
      ]);
      assert(saved.ok(),"Дизайн карточки сохранён");
    };
    const setNumber = (field,value) => change(async () => {await field.fill(String(value)); await field.press("Tab");});
    assert.equal(await font.evaluate(el => getComputedStyle(el).colorScheme),"dark");
    const nextFont = (await font.inputValue()) === "glanz" ? "mv-weekend" : "glanz";
    const nextAnimation = "typewriter", nextHook = newEffects[1];
    await change(()=>font.selectOption(nextFont));
    await change(()=>animation.selectOption(nextAnimation));
    const nextSize = (await size.inputValue()) === "87" ? 70 : 87;
    const nextColor = (await color.inputValue()).toLowerCase() === "#cf3e48" ? "#d8b95c" : "#cf3e48";
    await setNumber(size,nextSize);
    await change(()=>color.fill(nextColor));
    if (await noIntro.isChecked()) await change(()=>noIntro.tap());
    await change(()=>hookAnimation.selectOption(nextHook));
    const nextDuration = (await hookDuration.inputValue()) === "1.75" ? 2.25 : 1.75;
    await setNumber(hookDuration,nextDuration);
    await change(()=>noIntro.tap());
    await design.locator('[data-testid="design-hook-no-intro"]:checked').waitFor();
    await tab("Чат");
    assert.equal(await composer.inputValue(),"Черновик указаний для титров");
    await page.reload();
    await tab("Дизайн");
    await design.waitFor();
    assert.equal(await font.inputValue(),nextFont);
    assert.equal(await animation.inputValue(),nextAnimation);
    assert.equal(Number(await size.inputValue()),nextSize);
    assert.equal((await color.inputValue()).toLowerCase(),nextColor);
    assert(await noIntro.isChecked());
    assert.equal(await hookAnimation.inputValue(),nextHook);
    assert.equal(Number(await hookDuration.inputValue()),nextDuration);
    const headingSample = design.getByRole("group",{name:"Заглавный"}).getByRole("img",{name:/Образец шрифта/});
    assert.match(await headingSample.getAttribute("aria-label"),new RegExp(nextSize+".*"+nextColor,"i"));
    await headingSample.locator('[data-animation="'+nextAnimation+'"]').waitFor();
    const hookSample = design.getByRole("img",{name:/Образец шрифта/}).filter({has:page.locator('[data-animation="'+nextHook+'"]')});
    assert.equal(await hookSample.evaluate(node => getComputedStyle(node).getPropertyValue("--sample-duration").trim()),nextDuration+"s");
    await page.setViewportSize({width:360,height:800});
    await modes.getByRole("button",{name:"Сценарий"}).tap();
    const plan = desk.getByTestId("reel-storyboard");
    assert.equal(await plan.locator("textarea,input:not([type=checkbox]),[contenteditable=true]").count(),0);
    assert.equal(await desk.getByTestId("reel-edit-uploads").isVisible(),false);
    await tab("Чат");
    const ask = "Напиши сценарий встречи и покадровый план";
    await chat.getByRole("textbox",{name:"Сообщение"}).fill(ask);
    const [created] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith("/edit-chat") && r.request().method() === "POST"),
      chat.getByRole("button",{name:"Отправить"}).tap(),
    ]);
    assert(created.ok());
    const scriptTurn = (await created.json()).turns.at(-1);
    const scriptJob = JSON.parse(await readFile(path.join(storage,"queue",scriptTurn.id+".json"),"utf8"));
    assert.deepEqual(scriptJob.context.design.heading,{font:nextFont,animation:nextAnimation,size:nextSize,color:nextColor.toUpperCase()});
    assert.deepEqual(scriptJob.context.design.hook,{intro:false,animation:nextHook,duration:nextDuration});
    assert(!("designGuide" in scriptJob.context));
    const scenario = {script:[
      "## Вступление", "Ведущий задаёт **вопрос о клубе**.", "- [ ] Снять диалог\n- [x] Выбрать место",
      "> Привет, բարեւ", "| Герой | Реплика |\n| --- | --- |\n| Алик | Привет |",
      "[Сайт](https://vernatunspeakclub.com/) · [неактивная ссылка](data:text/plain,test)",
      "![Текст вместо загрузки](https://markdown-fixture.invalid/tracker)",
      "<button data-raw-markdown>Сырая разметка</button>",
    ].join("\n\n"),shots:[
      {scene:"Встреча",timing:"0:00–0:03",text:"Ведущий смотрит в камеру"},
    ]};
    const writeTerminal = async (turn, data, artifacts = []) => {
      const output = path.join(storage,"results",turn.id + ".json");
      await mkdir(path.dirname(output),{recursive:true});
      await writeFile(output + ".tmp",JSON.stringify({jobId:turn.id,cardId,type:"reel_edit_chat",
        status:"succeeded",finishedAt:new Date().toISOString(),artifacts,result:{data}}));
      await rename(output + ".tmp",output);
    };
    await writeTerminal(scriptTurn,{reply:"Обновила вступление и первый кадр.",evidence:"history",shootingPlan:scenario});
    await tab("Сценарий");
    const markdown = plan.getByTestId("reel-script-markdown");
    await markdown.getByRole("heading",{name:"Вступление",exact:true}).waitFor();
    await markdown.getByText("вопрос о клубе",{exact:true}).waitFor();
    const reading = markdown.locator("[data-markdown-reading]").first();
    assert.equal(await reading.getByRole("checkbox").count(),2);
    assert.equal(await reading.getByRole("checkbox",{name:"Выполнено",exact:true}).isChecked(),true);
    assert.equal(await reading.getByRole("checkbox",{name:"Не выполнено",exact:true}).isDisabled(),true);
    await reading.getByRole("cell",{name:"Алик"}).waitFor();
    assert.equal(await reading.locator("blockquote").innerText(),"Привет, բարեւ");
    assert.equal(await reading.getByRole("link",{name:"Сайт"}).getAttribute("href"),"https://vernatunspeakclub.com/");
    assert.equal(await reading.locator("[data-raw-markdown],img,a[href^='data:']").count(),0);
    await withinScreen(reading,"Сценарий Markdown");
    await plan.getByText("Ведущий смотрит в камеру",{exact:false}).first().waitFor();
    const [persisted] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith("/shoot-plan") && r.request().method() === "PATCH"),
      plan.getByRole("checkbox",{name:"Кадр 1 снят"}).tap(),
    ]);
    assert(persisted.ok());
    await page.reload();
    await modes.getByRole("button",{name:"Сценарий"}).tap();
    await markdown.getByRole("heading",{name:"Вступление",exact:true}).waitFor();
    await plan.getByText("Ведущий смотрит в камеру",{exact:false}).first().waitFor();
    assert(await plan.getByRole("checkbox",{name:"Кадр 1 снят"}).isChecked());
    const download = await page.request.get(new URL(await markdown.getByRole("link",{name:"Сценарий.md"}).getAttribute("href"),origin).href);
    assert(download.ok() && download.headers()["content-type"]?.includes("text/markdown"));
    const markdownText = await download.text();
    assert(markdownText.includes(scenario.script) && markdownText.includes("[x]") && markdownText.includes(scenario.shots[0].text));
    await modes.getByRole("button",{name:"Исходники"}).tap();
    const uploads = desk.getByTestId("reel-edit-uploads");
    await withinScreen(uploads,"Добавление исходников");
    assert.equal(await chat.isVisible(),false);
    await uploads.click();
    await desk.getByTestId("reel-folder-import").waitFor();
    await desk.getByTestId("drive-once-footage").click();
    await desk.getByTestId("production-drive-url-footage").waitFor();
    await tab("Чат");
    const mic = chat.getByTestId("reel-dictation");
    // Force the Studio worker path, including on Chromium builds exposing on-device speech.
    await page.evaluate(() => { window.SpeechRecognition = undefined; window.webkitSpeechRecognition = undefined; });
    // Older browsers report a MediaRecorder stream without an AudioWorklet. Its previews must be replaced by the full utterance.
    await page.route("**/audio/reel-dictation-pcm.js",route => route.abort());
    await page.route("**/live-speech/*",route => route.abort());
    const firstPhrase = page.waitForResponse(r => r.url().includes("/dictation/") && r.request().method() === "POST");
    await mic.tap();
    await chat.getByRole("button",{name:"Остановить диктовку"}).waitFor();
    async function finishDictation(audio, spoken) {
      assert(audio.ok(), "Запись микрофона: HTTP " + audio.status());
      const recordingId = new URL(audio.url()).pathname.split("/").pop();
      const queued = JSON.parse(await readFile(path.join(storage,"queue",recordingId + ".json"),"utf8"));
      assert(Buffer.from(queued.context.audio,"base64").length > 100);
      const resultPath = path.join(storage,"results",recordingId + ".json");
      await mkdir(path.dirname(resultPath),{recursive:true});
      await writeFile(resultPath + ".tmp",JSON.stringify({jobId:recordingId,cardId,type:"reel_dictation",
        status:"succeeded",result:{data:{text:spoken}},artifacts:[]}));
      await rename(resultPath + ".tmp",resultPath);
    }
    const spoken = "Сделай титр крупнее";
    await finishDictation(await firstPhrase, spoken);
    await page.waitForFunction(text => document.querySelector('textarea[id^="ref-message-"]').value === text, spoken);
    assert(await chat.getByRole("button",{name:"Остановить диктовку"}).isVisible(), "Фраза появилась во время записи");
    const lastPhrase = page.waitForResponse(r => r.url().includes("/dictation/") && r.request().method() === "POST");
    await mic.tap();
    const submitVoice = chat.getByRole("button",{name:"Отправить",exact:true});
    assert(await submitVoice.isEnabled(), "Видимые слова можно отправить до ответа сервера");
    assert(await composer.isEditable());
    await finishDictation(await lastPhrase, spoken + " пожалуйста");
    await chat.getByLabel("Прослушать свою запись").waitFor();
    await chat.getByText("Расшифровка добавлена в сообщение").waitFor();
    assert.equal(await composer.inputValue(), spoken + " пожалуйста");
    await page.unroute("**/audio/reel-dictation-pcm.js");
    await page.unroute("**/live-speech/*");
    // On-device interim hypotheses replace one another without duplicating the typed prefix.
    await page.evaluate(() => {
      window.SpeechRecognition = class {
        processLocally = false;
        start() { if (!this.processLocally) throw Error("network recognition disabled"); window.studioSpeechTest = this; }
        stop() { this.onend(); }
        abort() {}
      };
    });
    await mic.tap();
    await chat.getByRole("button",{name:"Остановить диктовку"}).waitFor();
    await page.waitForFunction(() => typeof window.studioSpeechTest?.onresult === "function");
    for (const [phrase, final] of [["ещё",false],["ещё чуть",false],["ещё чуть выше",true]]) {
      await page.evaluate(([text, isFinal]) => window.studioSpeechTest.onresult({results:[Object.assign([{transcript:text}],{isFinal})]}), [phrase, final]);
      assert.equal(await composer.inputValue(), spoken + " пожалуйста " + phrase);
    }
    await mic.tap();
    await chat.getByText("Расшифровка добавлена в сообщение").waitFor();
    assert.equal(await composer.inputValue(), spoken + " пожалуйста ещё чуть выше");
    // Android may end recognition between phrases without a final result.
    await mic.tap();
    await page.waitForFunction(()=>window.studioSpeechTest?.onresult);
    await page.evaluate(()=>{
      const rec=window.studioSpeechTest;
      rec.onresult({results:[Object.assign([{transcript:"и"}],{isFinal:false})]});
      window.oldSpeech = rec;
      rec.onend();
    });
    await page.waitForFunction(()=>window.oldSpeech!==window.studioSpeechTest);
    await page.evaluate(()=>{
      const rec=window.studioSpeechTest;
      rec.onresult({results:[Object.assign([{transcript:"левее"}],{isFinal:false})]});
      rec.stop=()=>{};
    });
    await mic.tap();
    assert(await submitVoice.isEnabled());
    assert.equal(await composer.inputValue(), spoken + " пожалуйста ещё чуть выше и левее");
    await composer.fill("Исправлено вручную");
    await page.waitForTimeout(400);
    assert.equal(await composer.inputValue(),"Исправлено вручную");
    await composer.fill(spoken + " пожалуйста ещё чуть выше");
    await tab("Исходники");
    for (const width of [320,390,1440]) {
      await page.setViewportSize({width,height:840});
      assert.equal(await desk.getByLabel("Исходник в мониторе").count(),0);
      assert.equal(await desk.locator("iframe").count(),0);
      await selectTheme("Исходники");
    }
    await page.setViewportSize({width:360,height:800});
    await desk.getByTestId("production-upload-footage").setInputFiles(original);
    const monitor = desk.getByTestId("reel-source-monitor");
    const timeline = monitor.getByTestId("reel-timeline");
    const monitorMode = desk.getByRole("group",{name:"Режим монитора"});
    await monitorMode.getByRole("button",{name:"Результат"}).tap();
    await monitor.getByText("Готовой версии пока нет",{exact:false}).waitFor();
    assert.equal(await desk.getByTestId("reel-edit-uploads").isVisible(),false);
    await monitorMode.getByRole("button",{name:"Исходники"}).tap();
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
    await tab("Чат");
    const text = "Поставь титр в выбранный момент ролика";
    await chat.getByRole("textbox", {name: "Сообщение"}).fill(text);
    assert(await chat.getByRole("button", {name: "Отправить"}).isDisabled(), "Незагруженный файл не должен попадать в задание");
    await tab("Исходники");
    await desk.getByTestId("production-send-footage").tap();
    await tab("Чат");
    assert.equal(await chat.getByRole("textbox",{name:"Сообщение"}).inputValue(),text);
    const submitted = page.waitForResponse(r => r.url().endsWith("/edit-chat") && r.request().method() === "POST");
    await chat.getByRole("button", {name: "Отправить"}).tap();
    const turn = (await (await submitted).json()).turns.at(-1);
    assert.equal(turn.message, text);
    await chat.getByText(text, {exact: false}).first().waitFor();
    const reply = "Монтажная проверка: " + "Подрежем паузу перед репликой и добавим титр. ".repeat(55);
    await writeTerminal(turn,{reply,evidence:"history"});
    await page.reload();
    assert.equal(page.url(),editorUrl);
    const replyText = chat.getByText(reply,{exact:true});
    await replyText.waitFor();
    for (const textNode of [replyText, chat.getByText(text,{exact:false}).first()]) {
      const color = await textNode.evaluate(el => getComputedStyle(el).color);
      assert(color.match(/\d+/g)?.slice(0,3).every(value => Number(value) >= 235),"Цвет переписки: " + color);
    }
    assert.equal(await chat.getByRole("button",{name:"В задание на монтаж"}).count(),0);
    const history = chat.locator("ol");
    assert(await history.evaluate(el => el.scrollHeight > el.clientHeight + 1), "Длинный ответ должен прокручиваться внутри чата");
    const before = await composer.boundingBox();
    await history.evaluate(el => {el.scrollTop=0;});
    const after = await composer.boundingBox();
    assert(before && after && Math.abs(before.y - after.y) < 1, "Поле ввода должно оставаться на месте");
    await chat.getByText(text, {exact: false}).first().waitFor();
    const insertRequest = "Найди смешную вставку про долгое прощание и добавь в исходники";
    await composer.fill(insertRequest);
    const [queuedInsert] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith("/edit-chat") && r.request().method() === "POST"),
      chat.getByRole("button",{name:"Отправить"}).tap(),
    ]);
    assert(queuedInsert.ok());
    const insertTurn = (await queuedInsert.json()).turns.at(-1);
    const insertDir = path.join(storage,"jobs",insertTurn.id,"output");
    await mkdir(insertDir,{recursive:true});
    const file = path.join(insertDir,"insert.mp4");
    // A VP9 MP4 has working native playback in Chromium builds without proprietary decoders.
    execFileSync("ffmpeg",["-nostdin","-loglevel","error","-i",original,"-c:v","copy","-movflags","+faststart",file]);
    const binary = await readFile(file);
    await writeTerminal(insertTurn,{reply:"Вставка готова к просмотру",evidence:"history",insertMaterial:{
      title:"Долгое прощание",provider:"Студия",license:"Оригинальная вставка",sha256:createHash("sha256").update(binary).digest("hex"),
      bytes:binary.length,metadata:{duration:2,width:160,height:284},
    }},[{name:"insert.mp4",mimeType:"video/mp4"}]);
    await tab("Исходники");
    const insertList = desk.getByTestId("reel-inserts");
    const insert = insertList.getByRole("button",{name:/Долгое прощание/});
    await insert.waitFor();
    await insert.tap();
    const insertedPlayer = monitor.locator("video");
    await page.waitForFunction(() => {
      const player = document.querySelector('[data-testid="reel-source-monitor"] video');
      return player?.readyState >= 2 && player.duration > 0 && !player.currentSrc.startsWith("blob:");
    });
    await monitor.getByRole("button",{name:"Воспроизвести"}).tap();
    await page.waitForFunction(() => document.querySelector('[data-testid="reel-source-monitor"] video')?.currentTime > .1);
    await monitor.getByRole("button",{name:"Стоп"}).tap();
    assert(await insertedPlayer.evaluate(el => el.paused));
    await page.reload();
    await tab("Исходники");
    await insert.waitFor();
    await desk.getByTestId("reel-edit-uploads").click();
    const zip = new ZipWriter(new Uint8ArrayWriter(), {useWebWorkers:false});
    await zip.add("Съёмка/архивный-дубль.mp4", new Uint8ArrayReader(await readFile(file)), {level:0});
    await zip.add("readme.txt", new Uint8ArrayReader(Buffer.from("Skip this file")), {level:0});
    await desk.getByTestId("production-upload-footage").setInputFiles({name:"source.zip",mimeType:"application/zip",buffer:Buffer.from(await zip.close())});
    await desk.getByTestId("production-send-footage").click();
    await desk.getByText("Исходники из ZIP загружены. Файлов: 1.").waitFor();
    const afterArchive = await page.request.get(origin + "/api/studio-production/cards/" + cardId);
    assert(afterArchive.ok());
    const sources = (await afterArchive.json()).assets;
    assert.equal(sources.find(asset=>asset.name==="архивный-дубль.mp4")?.sha256,createHash("sha256").update(binary).digest("hex"));
    assert(!sources.some(asset=>asset.name==="readme.txt"));
    if (!await desk.getByTestId("production-drive-url-footage").isVisible()) await desk.getByTestId("drive-once-footage").click();
    await desk.getByTestId("production-drive-url-footage").fill("https://drive.google.com/drive/folders/qa_video_source_folder");
    const [scan] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith("/drive-assets") && r.request().method() === "POST"),
      desk.getByTestId("production-drive-add-footage").click(),
    ]);
    assert(scan.ok(),"Прикрепление папки Drive: HTTP " + scan.status());
    const scanId = scan.request().postDataJSON().requestId;
    await desk.getByText("Импорт папки в очереди.").waitFor();
    const running = path.join(storage,"running",scanId + ".json");
    await mkdir(path.dirname(running),{recursive:true});
    const problem = "Google Диск студии не подключён. После подключения проверка продолжится автоматически.";
    await writeFile(running + ".tmp",JSON.stringify({jobId:scanId,cardId,type:"drive_folder_scan",status:"retrying",attempt:2,
      retryAfter:Date.now()/1000+600,error:{code:"drive_not_connected",message:problem}}));
    await rename(running+".tmp",running);
    await desk.getByText(/Google Диск студии не подключён.*Следующая проверка/).waitFor();
    assert.equal(await desk.getByText("Ссылка добавлена в очередь проверки").count(),0);
    const scanFile = path.join(storage,"results",scanId + ".json");
    await writeFile(scanFile + ".tmp",JSON.stringify({jobId:scanId,cardId,type:"drive_folder_scan",status:"succeeded",
      result:{data:{files:[{id:"qa_clip_from_folder",name:"Кадр из папки.mp4"}]}}}));
    await rename(scanFile + ".tmp",scanFile);
    await page.reload();
    await tab("Исходники");
    await desk.getByText(/Импортировано файлов: 0 из 1/).waitFor();
    await acceptLivePlanning({page,origin,cardId,title});
    assert.deepEqual(errors, [], "Необработанная ошибка мобильной Студии");
    return {stageRangeAndReviews:true, reelDesignPersistence:true, liveCrossFormatPlanning:true, scopedGrowthFunnels:true, mobileStudioScreens: true, reelsSideBySide: true, montageSourceTimelineAndChat: true};
  } finally {
    await context.close();
  }
}
