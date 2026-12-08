import assert from "node:assert/strict";

export async function acceptMeetingRegistrations({browser, origin, secret}) {
  const context = await browser.newContext({ignoreHTTPSErrors: true, viewport: {width: 1440, height: 900}});
  try {
    const page = await context.newPage();
    await page.goto(origin + "/growth");
    const widget = page.getByTestId("growth-meeting-registrations");
    const input = widget.getByLabel("Код владельца");
    await input.waitFor();
    const month = new Intl.DateTimeFormat("sv-SE", {
      year: "numeric", month: "2-digit", timeZone: "Europe/Moscow",
    }).format(new Date());
    const endpoint = origin + "/api/growth-workspace/meeting-registrations?month=" + month;
    assert.equal((await context.request.get(endpoint)).status(), 401);
    await input.fill(secret);
    await widget.getByRole("button", {name: "Открыть календарь"}).click();
    const calendar = widget.getByLabel("Календарь встреч", {exact: true});
    await calendar.getByRole("button", {name: /8 .+, записей: 7/}).waitFor();
    const response = await context.request.get(endpoint);
    assert.equal(response.headers()["cache-control"], "private, no-store");
    assert.equal((await response.json()).rows.length, 3);

    for (const width of [1440, 390, 360]) {
      await page.setViewportSize({width, height: 900});
      await calendar.getByRole("button", {name: /8 .+, записей: 7/}).click();
      const detail = widget.locator("[aria-live=polite]");
      assert.match(await detail.innerText(), /Разговорный клуб\s*5\s*Танцы\s*2/);
      await calendar.getByRole("button", {name: /9 .+, записей: 0/}).click();
      assert.match(await detail.innerText(), /Падел\s*0/);
      assert(await widget.evaluate(element => element.scrollWidth <= element.clientWidth + 1));
    }

    await widget.getByTestId("meeting-registrations-period-prev").click();
    await widget.getByText("В этом месяце встреч в афише нет.").waitFor();
    await widget.getByTestId("meeting-registrations-period-next").click();
    await calendar.getByRole("button", {name: /8 .+, записей: 7/}).waitFor();
    return { meetingRegistrationCalendar: true };
  } finally {
    await context.close();
  }
}
