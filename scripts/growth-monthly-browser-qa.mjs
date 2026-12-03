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

export async function checkPeriodNavigation(page, { firstMonth, secondMonth }) {
  const current = new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 7);
  await selectMonth(page, firstMonth);
  await expectCount(page, 'registration', 2);
  await expectCount(page, 'desire', 3);
  await expectCount(page, 'attendance', 1);
  await expectCount(page, 'awareness', 13);
  await page.getByTestId('growth-stage-registration').click();
  await page.getByTestId('growth-dynamics').locator('summary').click();
  const chart = page.getByTestId('growth-dynamics');
  const table = chart.getByRole('table');
  assert.equal(await table.locator('thead th').count(), 2);
  assert.equal(await table.locator('tbody tr').count(), 30);
  assert.deepEqual(await table.locator('tbody tr').last().locator('td').allTextContents(), ['2']);
  for (const months of [3,6,12]) {
    await chart.getByTestId('growth-range-' + months).click();
    await page.waitForFunction(n => document.querySelector('[data-testid="growth-dynamics"]')?.dataset.range === String(n), months);
    assert.equal(await table.locator('tbody tr').count(), months);
    assert.deepEqual(await table.locator('tbody tr').last().locator('td').allTextContents(), ['2']);
  }
  await chart.getByTestId('growth-range-1').click();
  await chart.locator('summary').click();
  await page.getByTestId('growth-period-next').click();
  await expectCount(page, 'return', 1);
  const snapshot = await page.request.get(new URL('/api/growth-workspace/analytics?month=' + secondMonth, page.url()).href);
  assert(snapshot.ok());
  assert.equal((await snapshot.json()).counts.return, 1);
  await page.getByTestId('growth-period-prev').click();
  await expectCount(page, 'registration', 2);
  await selectMonth(page, current);
}

export async function checkChartRange(page, month) {
  await selectMonth(page, month);
  const chart = page.getByTestId('growth-dynamics');
  await chart.getByTestId('growth-range-12').click();
  await page.waitForFunction(() => document.querySelector('[data-testid="growth-dynamics"]')?.dataset.range === '12');
  assert.equal(await chart.getByRole('button', {name:'Архив недельных замеров'}).count(), 0);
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
