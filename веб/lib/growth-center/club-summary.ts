import { z } from 'zod'
import { registry } from './team-registry'
import { monthKey, rolledProgress, yearlyProgressFromMonths, type Sphere } from './club-types'

const id = z.string().min(1).max(160).regex(/^\S+$/)
const title = z.string().trim().min(1).max(500)
const progress = z.number().min(0).max(100)
const month = z.string().regex(/^20\d\d-(0[1-9]|1[012])$/)
const roles = new Map(registry.members.flatMap(member =>
  [[member.id, member.name], [member.name, member.name]] as [string, string][]
))
roles.set('Директор', 'Директор Вернатуна')
roles.set('Редактор', 'Редактор')

const publication = z.object({
  monthGoalId: id,
  period: z.union([month, z.iso.date()]),
  text: title,
  responsible: title.max(100),
  criterion: title,
  approved: z.literal(true),
})

// Contract with a dedicated read-only publisher. It must never supply a sync
// dump or personal tasks. Validate the binding again before any calculation.
const source = z.strictObject({
  sphereId: id,
  year: z.number().int().min(2000).max(2099),
  annual: z.object({ id, text: title }),
  months: z.array(z.object({
    period: month,
    id,
    yearlyGoalId: id,
    text: title,
    progress: progress.optional(),
    weeks: z.array(z.object({ progress })).max(8).default([]),
  })).max(128),
  clubActions: z.array(z.unknown()).max(366).default([]),
})

export class SummaryError extends Error {
  constructor(public code: 'configuration' | 'period' | 'ambiguous' | 'unavailable' | 'revoked') {
    super(code)
  }
}
type Binding = { sphereId: string; year: number; annualId: string }

export function projectClubSummary(raw: unknown, binding: Binding) {
  const data = source.safeParse(raw)
  if (!data.success) throw new SummaryError('unavailable')
  const { year, sphereId, annual, months, clubActions } = data.data
  if (sphereId !== binding.sphereId || year !== binding.year || annual.id !== binding.annualId) {
    throw new SummaryError('ambiguous')
  }

  // A month with no linked goal is missing, even if other projects have goals.
  const board: Sphere = { id: sphereId, name: '', yearlyGoalsArray: {}, months: {} }
  const byId = new Map<string, string>()
  for (const row of months) {
    if (row.yearlyGoalId !== annual.id) continue
    if (!row.period.startsWith(year + '-') || board.months[row.period] ||
        byId.has(row.id) || months.some(other => other !== row && other.id === row.id)) {
      throw new SummaryError('ambiguous')
    }
    if (row.progress == null && !row.weeks.length) throw new SummaryError('unavailable')
    byId.set(row.id, row.period)
    board.months[row.period] = { goals: [{
      id: row.id, text: row.text, yearlyGoalId: annual.id, progress: row.progress ?? 0,
      weeks: row.weeks.map((week, i) => ({ id: String(i), label: '', days: [], progress: week.progress })),
    }] }
  }
  const actions = clubActions.flatMap(rawAction => {
    const parsed = publication.safeParse(rawAction)
    if (!parsed.success) return []
    const { monthGoalId, period, text, responsible, criterion } = parsed.data
    const role = roles.get(responsible)
    if (!role || byId.get(monthGoalId) !== period.slice(0, 7)) return []
    return [{ period, text, responsible: role, criterion }]
  })
  return {
    year,
    text: annual.text,
    progress: byId.size ? yearlyProgressFromMonths(board, year, annual.id) : null,
    months: Array.from({ length: 12 }, (_, index) => {
      const period = monthKey(year, index + 1)
      const goal = board.months[period]?.goals[0]
      return { period, text: goal?.text ?? null, progress: goal ? rolledProgress(goal) : null }
    }),
    actions,
    readAt: new Date().toISOString(),
  }
}
export type ClubSummary = ReturnType<typeof projectClubSummary>

type Env = Record<string, string | undefined>
export async function readClubSummary(year: string, env: Env = process.env, transport = fetch) {
  const { GROWTH_CLUB_SUMMARY_URL: address, GROWTH_CLUB_SUMMARY_TOKEN: token,
    GROWTH_CLUB_YEAR: authorizedYear, GROWTH_CLUB_YEAR_ID: annualId,
    GROWTH_CLUB_SPHERE_ID: sphereId } = env
  if (!address || !token?.trim() || !annualId || !sphereId || !authorizedYear ||
      !/^20\d\d$/.test(authorizedYear) || token === env.GROWTH_SPUTNIK_API_PASSWORD) {
    throw new SummaryError('configuration')
  }
  if (year !== authorizedYear) throw new SummaryError('period')
  const url = new URL(address)
  const test = env.NODE_ENV !== 'production' && url.protocol === 'http:' && url.hostname === '127.0.0.1'
  if ((!test && (url.protocol !== 'https:' || url.host !== 'sputnik.nighttech.ru')) ||
      url.search || url.hash || url.username || url.password || /^\/api\/sync(?:\/|$)/i.test(url.pathname)) {
    throw new SummaryError('configuration')
  }
  const response = await transport(url, {
    method: 'GET', cache: 'no-store', redirect: 'error', credentials: 'omit',
    signal: AbortSignal.timeout(8000),
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' },
  })
  if ([401,403,404,410].includes(response.status)) throw new SummaryError('revoked')
  if (!response.ok || !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
    throw new SummaryError('unavailable')
  }
  return projectClubSummary(await response.json(), { sphereId, annualId, year: Number(year) })
}
