// Shared acceptance scenarios run only behind the local TLS fixture.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const stages = ['awareness', 'desire', 'registration', 'attendance', 'return', 'membership'];

export async function checkDashboardOrder(page) {
  const labels = ['Узнали о клубе', 'Интересуются', 'Записались на встречу', 'Пришли впервые', 'Пришли во 2-й раз', 'Пришли на 3+ встречи'];
  const funnel = page.getByTestId('growth-center-funnel');
  for (const [index, id] of stages.entries()) {
    assert((await funnel.getByTestId('growth-stage-' + id).innerText()).includes(labels[index]));
  }
  const sequence = await page.locator([
    '[data-testid="growth-center-funnel"]',
    '[data-testid="growth-dynamics"]',
    '[data-testid="growth-kanban"]',
    '[data-testid="growth-publication-calendar"]',
  ].join(',')).evaluateAll(nodes => nodes.map(node => node.dataset.testid));
  assert.deepEqual(sequence, ['growth-center-funnel', 'growth-dynamics']);
  assert.equal(await page.getByTestId('growth-weekly-chart').count(), 0);
}

export async function checkPlanColumns(page) {
  await page.getByTestId('growth-kanban').waitFor();
  assert.equal(await page.getByTestId('growth-dynamics').count(), 0);
  const columns = await page.getByTestId('growth-kanban').locator('section[data-testid^="growth-column-"]').evaluateAll(
    nodes => nodes.map(node => node.dataset.testid.replace('growth-column-', '')),
  );
  assert.deepEqual(columns, ['task', 'shooting', 'development', 'approval', 'release', 'result']);
}

export async function seedMeasuredPeriods(context, origin, contentId) {
  assert.equal(new URL(origin).hostname, 'localhost');
  const firstMonth = '2025-11', secondMonth = '2025-12';
  const at = firstMonth + '-30T20:45:00Z';
  const stamp = secondMonth + '-01T09:00:00Z';
  const cases = [
    ['site', [
      { id: 'qa-visit-1', kind: 'visit', personId: 'qa-site-reader', at, contentId },
      { id: 'qa-visit-2', kind: 'visit', personId: 'qa-site-reader', at, contentId },
    ]],
    ['instagram', [
      { id: 'qa-ig-inquiry', kind: 'inquiry', personId: 'qa-ig-reader', at, contentId },
      { id: 'qa-ig-monthly-reach', kind: 'reach', period: 'month', key: firstMonth, value: 12, at },
    ]],
    ['bot', [
      { id: 'qa-reg-a', kind: 'registration', personId: 'qa-guest-a', at, contentId },
      { id: 'qa-reg-b', kind: 'registration', personId: 'qa-guest-b', at, contentId },
      { id: 'qa-visit-first', kind: 'attendance', personId: 'qa-guest-a', visitNumber: 1, at, contentId },
      { id: 'qa-visit-second', kind: 'attendance', personId: 'qa-guest-a', visitNumber: 2, at: stamp, contentId },
    ]],
  ];
  for (const [source, events] of cases) {
    const secret = process.env['GROWTH_' + source.toUpperCase() + '_EVENT_SECRET'];
    assert(secret, 'Missing isolated event key for ' + source);
    const request = {
      headers: { Authorization: 'Bearer ' + secret },
      data: { source, events },
    };
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await context.request.post(origin + '/api/growth-workspace/analytics/events', request);
      assert(response.ok(), 'Isolated event ingestion failed: HTTP ' + response.status());
    }
  }
  return { firstMonth, secondMonth, contentId };
}

export async function selectMonth(page, month) {
  const input = page.getByTestId('growth-period-input');
  await page.getByTestId('growth-period-label').click();
  await input.fill(month);
  if (await input.isVisible()) await input.press('Escape');
}

async function expectCount(page, stage, value) {
  await page.waitForFunction(({ stage, value }) => {
    const node = document.querySelector('[data-testid="growth-stage-' + stage + '"] strong');
    return node?.textContent?.trim() === String(value);
  }, { stage, value });
}

export async function checkPeriodNavigation(page, { firstMonth, secondMonth, contentId }) {
  const current = new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 7);
  await selectMonth(page, firstMonth);
  await expectCount(page, 'registration', 2);
  await expectCount(page, 'desire', 3);
  await expectCount(page, 'attendance', 1);
  await expectCount(page, 'awareness', 13);
  const header = await page.request.get(new URL('/api/growth-workspace', page.url()).href);
  const card = (await header.json()).cards.find(row => row.id === contentId);
  await page.getByTestId('growth-stage-registration').click();
  const impact = page.getByRole('region', { name: 'Вклад контента' }).getByRole('listitem').filter({ hasText: card.title });
  assert.equal(await impact.locator('strong').innerText(), '2');
  await page.getByTestId('growth-stage-awareness').click();
  await page.getByTestId('growth-period-next').click();
  await expectCount(page, 'return', 1);
  const snapshot = await page.request.get(new URL('/api/growth-workspace/analytics?month=' + secondMonth, page.url()).href);
  assert(snapshot.ok());
  assert.equal((await snapshot.json()).counts.return, 1);
  await page.getByTestId('growth-period-prev').click();
  await expectCount(page, 'registration', 2);
  const chart = page.getByTestId('growth-dynamics');
  const table = chart.getByRole('table');
  await chart.getByText('Таблица значений', { exact: true }).click();
  assert.equal(await table.locator('tbody tr').count(), 12);
  assert.deepEqual(await table.locator('tbody tr').last().locator('td').allTextContents(), ['13','3','2','1','—','—']);
  await page.getByTestId('growth-period-weeks').click();
  await page.waitForFunction(() => document.querySelector('[data-testid="growth-dynamics"]')?.dataset.period === 'week');
  assert.equal(await chart.count(), 1);
  const week = table.getByRole('row').filter({ hasText: 'Неделя с 24.11' });
  assert.deepEqual(await week.locator('td').allTextContents(), ['1','3','2','1','—','—']);
  await chart.getByText('Таблица значений', { exact: true }).click();
  await page.getByTestId('growth-period-months').click();
  await page.waitForFunction(() => document.querySelector('[data-testid="growth-dynamics"]')?.dataset.period === 'month');
  await selectMonth(page, current);
}

export async function checkArchive(page, corrected) {
  const chart = page.getByTestId('growth-dynamics');
  await page.getByTestId('growth-period-weeks').click();
  await selectMonth(page, corrected.weekKey.slice(0, 7));
  const archiveButton = page.getByTestId('growth-archive');
  if (await archiveButton.getAttribute('aria-pressed') !== 'true') await archiveButton.click();
  const table = chart.locator('table');
  await chart.getByText('Таблица значений', { exact: true }).click();
  const date = corrected.weekKey.slice(8,10) + '.' + corrected.weekKey.slice(5,7);
  const row = table.getByRole('row').filter({ hasText: 'Неделя с ' + date });
  assert.deepEqual(await row.locator('td').allTextContents(), stages.map(stage =>
    corrected.counts[stage] === null ? '—' : String(corrected.counts[stage])));
  const lastStage = await chart.locator('thead th').last().textContent();
  assert.notEqual(lastStage, 'Пришли на 3+ встречи');
  await chart.getByText('Таблица значений', { exact: true }).click();
  const keyIndex = await table.locator('tbody tr').evaluateAll((rows, key) =>
    rows.findIndex(row => row.querySelector('th')?.textContent.includes(key)), date);
  const dot = chart.locator('.recharts-line-dots').first().locator('circle').nth(keyIndex);
  await dot.hover({ force: true });
  await chart.getByText(corrected.source, { exact: true }).waitFor();
  await chart.getByText('Исправленный снимок · версия ' + corrected.version, { exact: true }).waitFor();
  return chart;
}

export async function checkHistoricalRows(view) {
  const corrected = view.snapshots.find(row => row.kind === 'correction' && row.version === 2);
  assert(corrected, 'Fixture must contain an amended weekly count');
  assert.equal(corrected.counts.awareness, 10);
  assert.match(corrected.source, /QA/);
  assert(stages.some(stage => view.snapshots.some(row => row.counts[stage] === null)));
  return corrected;
}

export async function checkMetricSettings(page, origin) {
  await page.goto(origin + '/settings#settings-insights', { waitUntil: 'networkidle' });
  const select = page.getByTestId('growth-insights-frequency');
  const previous = await select.inputValue();
  assert.deepEqual(await select.locator('option').evaluateAll(nodes => nodes.map(node => node.value)), ['15','60','360','1440']);
  const next = previous === '360' ? '60' : '360';
  for (const value of [next, previous]) {
    await select.selectOption(value);
    await page.getByText('Частота обновления сохранена.', { exact: true }).waitFor();
    await page.reload({ waitUntil: 'networkidle' });
    assert.equal(await select.inputValue(), value);
  }
}

export async function checkMissingMetrics(page, id) {
  const card = page.getByTestId('growth-result-' + id);
  await card.waitFor();
  assert.deepEqual(await card.locator('dt').allTextContents(), ['Лайки','Просмотры','Репосты','Сохранения']);
  assert.deepEqual(await card.locator('dd').allTextContents(), ['—','—','—','—']);
}

export async function checkLiveRefresh(page, origin) {
  const month = '2025-08';
  await page.goto(origin + '/growth', { waitUntil: 'networkidle' });
  await selectMonth(page, month);
  const api = await page.request.get(origin + '/api/growth-workspace/analytics?month=' + month);
  const { counts } = await api.json();
  await expectCount(page, 'registration', counts.registration ?? 'Нет данных');
  const personId = randomUUID();
  const result = await page.request.post(origin + '/api/growth-workspace/analytics/events', {
    headers: { Authorization: 'Bearer ' + process.env.GROWTH_BOT_EVENT_SECRET },
    data: { source: 'bot', events: [{ kind: 'registration', id: personId, personId, at: month + '-02T12:00:00Z' }] },
  });
  assert(result.ok());
  const expected = String((counts.registration ?? 0) + 1);
  await page.waitForFunction(value => document.querySelector('[data-testid="growth-stage-registration"] strong')?.textContent === value,
    expected, { timeout: 45000 });
}

// The collector is covered with provider-response fixtures in the server suite.
// This browser scenario verifies how a known snapshot renders beside missing metrics.
export async function checkSampleMetrics(page, id) {
  const endpoint = '**/api/growth-workspace/insights';
  const sample = { likes: 0, views: 82, reposts: null, saves: 7, measuredAt: '2025-11-30T12:00:00Z' };
  const proxy = async route => {
    const response = await route.fetch();
    const original = await response.json();
    await route.fulfill({ response, json: { ...original, status: 'ready', records: { VernatunQAPublication: sample } } });
  };
  await page.route(endpoint, proxy);
  try {
    await page.reload({ waitUntil: 'networkidle' });
    const card = page.getByTestId('growth-result-' + id);
    await card.getByText('82', { exact: true }).waitFor();
    assert.deepEqual(await card.locator('dd').allTextContents(), ['0','82','—','7']);
    assert((await card.innerText()).includes('МСК'));
  } finally {
    await page.unroute(endpoint, proxy);
  }
}
