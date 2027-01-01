import { createHash } from 'node:crypto'
import { getWorkspaceAuth } from '@/lib/growth-center/workspace-auth'
import { readClubSummary, SummaryError, type ClubSummary } from '@/lib/growth-center/club-summary'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie' }
const fail = (error: string, status: number) => Response.json({ error }, { status, headers })

// Coalesce simultaneous page opens. Only the allowlisted view survives an
// outage, in process memory and only until restart or a change of binding.
type Snapshot = { signature: string; last?: ClubSummary; pending?: Promise<ClubSummary> }
let snapshot: Snapshot | undefined

async function current(year: string) {
  const env = process.env
  if (year !== env.GROWTH_CLUB_YEAR) return readClubSummary(year)
  const signature = createHash('sha256').update(JSON.stringify([
    env.GROWTH_CLUB_SUMMARY_URL, env.GROWTH_CLUB_SUMMARY_TOKEN, env.GROWTH_CLUB_SPHERE_ID,
    env.GROWTH_CLUB_YEAR_ID, year, env.VERNATUN_PUBLIC_DEVELOPMENT,
  ])).digest('hex')
  if (snapshot?.signature !== signature) snapshot = { signature }
  const entry = snapshot
  entry.pending ??= readClubSummary(year).finally(() => { entry.pending = undefined })
  try {
    entry.last = await entry.pending
    return entry.last
  } catch (error) {
    if (error instanceof SummaryError && error.code !== 'unavailable') entry.last = undefined
    if (entry.last) return { ...entry.last, stale: true }
    throw error
  }
}

export async function GET(request: Request) {
  try {
    if (process.env.VERNATUN_PUBLIC_DEVELOPMENT !== '1' && !(await getWorkspaceAuth(request)).authenticated) {
      return fail('private', 401)
    }
    const query = new URL(request.url).searchParams
    const year = query.get('year')
    if (query.size !== 1 || !year || !/^20\d\d$/.test(year)) return fail('invalid', 400)
    return Response.json(await current(year), { headers })
  } catch (error) {
    const code = error instanceof SummaryError ? error.code : 'unavailable'
    return fail(code, code === 'period' ? 404 : 503)
  }
}
