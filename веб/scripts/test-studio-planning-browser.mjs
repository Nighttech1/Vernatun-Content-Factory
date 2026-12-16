import assert from "node:assert/strict";

// Exercise the same store and application endpoints as a signed-in studio.
// All drafts live in the temporary acceptance database for this run.
export async function acceptLivePlanning({page,origin,cardId,title}) {
  const api = origin + "/api/studio-production";
  const session = await (await page.request.get(api + "/session")).json();
  assert(session.authenticated && session.csrfToken);
  const catalog = await (await page.request.get(api + "/catalog")).json();
  const otherDrafts = [];
  for (const format of catalog.formats.filter(f => f.id !== "custom-reels")) {
    const response = await page.request.post(api + "/cards", {
      headers:{Origin:origin,"X-Growth-CSRF":session.csrfToken},
      data:{title:"QA контент-плана · " + format.label,format:format.id},
    });
    assert(response.ok(),format.id + " создание карточки");
    otherDrafts.push(await response.json());
  }
  assert(otherDrafts.some(card => card.format === "youtube-shorts"), "Черновик YouTube Shorts создан");
  for (const draft of otherDrafts) {
    const vertical = draft.format === "youtube-shorts";
    await page.goto(origin + "/studio/" + draft.format + (vertical ? "?edit=" + draft.id : ""));
    if (!vertical) await page.getByTestId("production-card-select").selectOption(draft.id);
    const tabs = vertical ? page.getByRole("group",{name:"Режим монитора"}) : page.getByLabel("Разделы карточки",{exact:true});
    await tabs.getByRole("button",{name:"Дизайн",exact:true}).waitFor();
    const labels = await tabs.getByRole("button").allTextContents();
    assert.deepEqual(labels.slice(labels.indexOf("Исходники"), labels.indexOf("Результат") + 1),
      ["Исходники","Дизайн","Результат"],draft.format + " порядок вкладок");
    await tabs.getByRole("button",{name:"Дизайн",exact:true}).click();
    await page.getByTestId("card-design-panel").waitFor();
  }
  const checkMenu = async () => {
    const control = page.locator('select:not([aria-hidden=true]):visible').first();
    if (await control.count()) assert.equal(await control.evaluate(el => getComputedStyle(el).colorScheme),"dark");
  };
  await page.goto(origin + "/settings");
  await page.getByTestId("settings-shell").waitFor();
  assert.equal(await page.getByTestId("settings-design-panel").count(),0);
  await checkMenu();

  await page.goto(origin + "/plan");
  const board = page.getByTestId("growth-kanban");
  for (const draft of otherDrafts) await board.getByTestId("growth-open-" + draft.id).waitFor();
  await board.getByTestId("growth-open-" + cardId).waitFor();
  await checkMenu();
  assert.equal(await page.getByRole("group",{name:"План или факт контента"}).count(),0);

  const releases = page.getByTestId("release-list");
  await releases.getByRole("heading",{name:"План выпуска",exact:true}).waitFor();
  const calendar = page.getByTestId("schedule-calendar");
  const samePlan = async () => {
    const listed = await releases.locator("[data-release-id]").evaluateAll(nodes=>nodes.map(n=>n.dataset.releaseId).sort());
    const onBoard = await board.locator("[data-card-id]").evaluateAll(nodes=>nodes.map(n=>n.dataset.cardId).sort());
    assert.deepEqual(onBoard,listed,"Общий набор карточек для плана и канбана");
    assert.equal(listed.length,new Set(listed).size);
    assert(!listed.some(id=>id.startsWith("announcement:")));
  };
  await samePlan();
  await page.getByTestId("plan-add-release").click();
  const close = page.getByRole("button", {name:"Закрыть выбор черновика и показать весь план"});
  await close.click();
  assert.equal(await releases.getByLabel("Период плана выпусков").inputValue(), "all");
  assert.equal(await close.count(), 0);
  const nav = page.getByRole("navigation", {name:"Разделы фабрики"});
  if (await nav.isVisible()) {
    const box = await nav.boundingBox();
    assert(Math.abs(box.y + box.height - page.viewportSize().height) < 2, "Меню закреплено снизу");
  }
  await page.getByTestId("plan-add-release").click();
  const drafts = page.getByTestId("plan-unscheduled-draft");
  await drafts.selectOption(cardId);
  const days = calendar.getByTestId("schedule-day-cell");
  const first = await days.nth(10).getAttribute("data-day");
  const later = await days.nth(12).getAttribute("data-day");
  const changed = () => page.waitForResponse(r => {
    if (r.url() !== origin + "/api/growth-workspace" || r.request().method() !== "POST") return false;
    const command = r.request().postDataJSON();
    return command.type === "update_card" && command.cardId === cardId;
  });
  const booking = changed();
  await days.nth(10).click();
  assert((await booking).ok());
  const release = releases.getByTestId("release-card-" + cardId);
  await release.locator('svg[data-studio-icon="custom-reels"]').waitFor();
  await days.nth(10).locator('svg[data-studio-icon="custom-reels"]').first().waitFor();
  const completion = releases.getByRole("checkbox",{name:"Выполнение: " + title,exact:true});
  const mark = async (completed) => {
    const response = page.waitForResponse(r => {
      if (r.url() !== origin + "/api/growth-workspace" || r.request().method() !== "POST") return false;
      const command = r.request().postDataJSON();
      return command.type === "set_release_completed" && command.releaseId === cardId && command.completed === completed;
    });
    await completion.scrollIntoViewIfNeeded();
    const geometry = () => completion.evaluate(input => {
      const row = input.closest("[data-release-timing]");
      return [window.scrollY,row.parentElement.scrollTop,row.getBoundingClientRect().y,row.getBoundingClientRect().height];
    });
    const before = await geometry();
    const endpoint = origin + "/api/growth-workspace";
    let releaseRequest;
    const gate = new Promise(resolve => { releaseRequest = resolve; });
    const holdSave = async route => {
      if (route.request().method() === "POST") await gate;
      await route.continue();
    };
    await page.route(endpoint,holdSave);
    try {
      await completion.click();
      assert.equal(await completion.isChecked(),completed,"Отметка видна до ответа API");
      assert.deepEqual(await geometry(),before,"При нажатии сохраняются прокрутка и размеры строки");
    } finally {
      releaseRequest();
      await page.unroute(endpoint,holdSave);
    }
    const saved = await response;
    assert(saved.ok(), "Выполнение сохраняется через API");
    const marks = (await saved.json()).releaseCompletions;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.deepEqual(await geometry(),before,"После сохранения карточка остаётся на месте");
    return marks[cardId];
  };
  const checkedAt = await mark(true);
  assert(Number.isFinite(Date.parse(checkedAt)));
  const row = releases.locator("[data-release-timing]").filter({has:page.getByTestId("release-card-" + cardId)});
  const expectedTiming = date => Date.parse(checkedAt) <= Date.parse(date + "T23:59:59.999+03:00") ? "on-time" : "late";
  await row.locator("input:checked").waitFor();
  assert.equal(await row.getAttribute("data-release-timing"), expectedTiming(first));
  await days.nth(10).click();
  await samePlan();
  assert.equal(await releases.getByLabel("Период плана выпусков").inputValue(),"day");
  await releases.getByLabel("Период плана выпусков").selectOption("all");
  await samePlan();
  await release.click();
  const dialog = page.getByTestId("growth-card-dialog");
  await dialog.getByRole("heading",{name:title,exact:true}).waitFor();
  await dialog.getByTestId("growth-card-edit").click();
  const date = dialog.getByTestId("growth-edit-planned-date");
  assert.equal(await date.inputValue(),first);
  await date.fill(later);
  const reschedule = changed();
  await dialog.getByTestId("growth-card-save").click();
  assert((await reschedule).ok());
  await page.reload();
  await board.getByTestId("growth-open-" + cardId).click();
  await dialog.getByTestId("growth-card-edit").click();
  assert.equal(await date.inputValue(),later);
  await dialog.getByRole("button",{name:"Закрыть окно"}).click();
  await releases.getByLabel("Период плана выпусков").selectOption("all");
  await row.locator("input:checked").waitFor();
  assert.equal(await row.getAttribute("data-release-timing"), expectedTiming(later));
  assert.equal(await mark(false), undefined);
  await row.locator("input:not(:checked)").waitFor();
}
