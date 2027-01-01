import assert from 'node:assert/strict'
import test from 'node:test'
import * as api from '../app/api/growth-workspace/club-summary/route'
import { readClubSummary, projectClubSummary } from '../lib/growth-center/club-summary'
import { actionWeeks } from '../lib/growth-center/club-action-weeks'
import { syncClub } from '../lib/growth-center/club-sync'

const binding = { year: 2027, sphereId: 'fixture-sphere', annualId: 'fixture-goal' }
const env = {
  GROWTH_CLUB_SUMMARY_TOKEN: 'fixture-token',
  GROWTH_CLUB_SUMMARY_URL: 'https://sputnik.nighttech.ru/api/fixture',
  GROWTH_CLUB_YEAR: String(binding.year),
  GROWTH_CLUB_YEAR_ID: binding.annualId,
  GROWTH_CLUB_SPHERE_ID: binding.sphereId,
}
const monthly = {
  id: 'fixture-month', period: '2027-01', text: 'Январь', yearlyGoalId: binding.annualId,
  progress: 0, weeks: [] as { progress: number }[],
}
const action = {
  monthGoalId: monthly.id, text: 'Проверить задание', criterion: 'Получен отчёт',
  responsible: 'Директор', period: '2027-01-04', approved: true,
}
const sample = {
  year: binding.year, sphereId: binding.sphereId, annual: { id: binding.annualId, text: 'Цель года' },
  months: [monthly, { ...monthly, id: 'other', yearlyGoalId: 'neighbor', text: 'private', progress: 99 }],
  clubActions: [action, { ...action, text: 'private', approved: false },
    { ...action, responsible: 'private' },
    { ...action, text: 'private', monthGoalId: 'other' }, { ...action, text: 'private', period: '2027-02-01' },
    { ...action, text: 'private', period: '2027-01-32' }],
}

test('isolated progress, sparse months, genuine zero, approved actions only', () => {
  const data = structuredClone(sample)
  const view = () => projectClubSummary(data, binding)
  assert.equal(view().months.length, 12)
  assert.equal(view().months[1].progress, null)
  assert.equal(view().actions.length, 1)
  assert.doesNotMatch(JSON.stringify(view()), /fixture|private|neighbor|yearlyGoalId|approved|weeks/)
  for (const [a, b, expected] of [[0, 0, 0], [0, 100, 50], [100, 100, 100], [0, 0, 0]]) {
    data.months[0].weeks = [{progress:a},{progress:b}]
    assert.equal(view().months[0].progress, expected)
    assert.equal(view().progress, expected)
  }
  data.months.push({ ...monthly, id: 'december', period: '2027-12', progress: 75 })
  assert.equal(view().progress, 38)
  data.months = []
  assert.equal(view().progress, null)
  assert.equal(view().actions.length, 0)
})

test('reject ambiguous lineage, full sync, bad periods and missing measurements', () => {
  for (const mismatch of [
    { year: 2026 }, { sphereId: 'other' }, { annual: { id: 'other', text: 'private' } },
    { spheres: [] }, { annual: [sample.annual, sample.annual] },
    { months: [monthly, { ...monthly, id: 'second' }] },
    { months: [monthly, { ...monthly, period: '2027-02' }] },
    { months: [{ ...monthly, period: '2026-01' }] }, { months: [{ ...monthly, progress: 101 }] },
    { months: [{ ...monthly, progress: undefined }] },
  ]) assert.throws(() => projectClubSummary({ ...sample, ...mismatch }, binding))
})

test('no owner credentials, unsafe URLs, extra years or legacy writes', async () => {
  const reject = async (): Promise<Response> => assert.fail('unexpected network request')
  for (const invalid of [
    { GROWTH_CLUB_SUMMARY_TOKEN: '' },
    { GROWTH_SPUTNIK_API_PASSWORD: env.GROWTH_CLUB_SUMMARY_TOKEN },
    { GROWTH_CLUB_SUMMARY_URL: 'https://sputnik.nighttech.ru/api/sync' },
    { GROWTH_CLUB_SUMMARY_URL: 'https://example.org' },
    { NODE_ENV: 'production', GROWTH_CLUB_SUMMARY_URL: 'http://127.0.0.1:1234' },
  ]) await assert.rejects(readClubSummary('2027', { ...env, ...invalid }, reject), { code:'configuration' })
  await assert.rejects(readClubSummary('2028', env, reject), {code:'period'})
  await assert.rejects(readClubSummary('2027', env, async()=>new Response(null,{status:503})), {code:'unavailable'})
  for (const key of Object.keys(env)) {
    const legacy = { [key]: 'partial', GROWTH_SPUTNIK_API_PASSWORD: 'fixture', GROWTH_SPUTNIK_WRITE: '1' }
    await assert.rejects(syncClub({ change: { kind: 'year' } }, reject, legacy), { code:'scoped' })
  }
})

test('GET only, private by default, no-store, no user-controlled request propagation', async t => {
  const old = process.env
  const originalFetch = global.fetch
  t.after(()=> { process.env = old; global.fetch = originalFetch })
  process.env = { ...old, ...env, VERNATUN_PUBLIC_DEVELOPMENT: '0' }
  let calls = 0
  global.fetch = async (url, request) => {
    calls++
    assert.equal(String(url), env.GROWTH_CLUB_SUMMARY_URL)
    assert.equal(request?.method, 'GET')
    assert.equal(request?.cache, 'no-store')
    assert.equal(request?.redirect, 'error')
    assert.equal(request?.credentials, 'omit')
    assert.equal(new Headers(request?.headers).get('Authorization'), 'Bearer fixture-token')
    return Response.json(sample)
  }
  const get = (query='year=2027') => api.GET(new Request('https://club.test/?'+query))
  assert.equal('POST' in api, false)
  assert.equal((await get()).status, 401)
  process.env.VERNATUN_PUBLIC_DEVELOPMENT = '1'
  assert.equal((await get('year=2027&year=2028')).status, 400)
  assert.equal((await get('year=2027&scope=other')).status, 400)
  assert.equal((await get('year=2028')).status, 404)
  assert.equal(calls, 0)
  const [res, concurrent] = await Promise.all([get(),get()])
  assert.equal(concurrent.status, 200)
  assert.equal(res.status, 200)
  assert.equal(calls, 1)
  assert.equal(res.headers.get('Cache-Control'), 'private, no-store')
  const initial = await res.json()
  assert.doesNotMatch(JSON.stringify(initial), /fixture|private|neighbor|yearlyGoalId|approved|weeks/)
  global.fetch = async () => { throw new Error('private') }
  assert.deepEqual(await (await get()).json(), { ...initial, stale: true })
  global.fetch = async () => Response.json({ ...sample, months:[{...monthly,progress:50}] })
  const recovered = await (await get()).json()
  assert.equal(recovered.progress, 50)
  assert.equal(recovered.stale, undefined)
  global.fetch = async () => new Response(null, {status:403})
  assert.deepEqual(await (await get()).json(), {error:'revoked'})
  global.fetch = async () => { throw new Error('private') }
  assert.deepEqual(await (await get()).json(), {error:'unavailable'})
})


test('monthly, partial Monday–Sunday weeks and day actions across a month boundary', () => {
  const rows = ['2027-01', '2026-12-31', '2027-01-03', '2027-01-01', '2027-01-04',
    '2027-04-30', '2027-05-01', '2027-05-02', '2027-05-03'].map(period => ({ ...action, period }))
  const january = actionWeeks('2027-01', rows)
  assert.equal(january.monthly.length, 1)
  assert.deepEqual(january.weeks.map(w => [w.start,w.end]), [[1,3],[4,10]])
  assert.deepEqual(january.weeks[0].days.map(d => d.period), ['2027-01-01','2027-01-03'])
  assert.deepEqual(actionWeeks('2027-04',rows).weeks.map(w => [w.start,w.end,w.days.length]), [[26,30,1]])
  assert.deepEqual(actionWeeks('2027-05',rows).weeks.map(w => [w.start,w.end,w.days.length]), [[1,2,2],[3,9,1]])
})
