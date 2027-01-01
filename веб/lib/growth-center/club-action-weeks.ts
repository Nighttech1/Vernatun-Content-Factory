import type { ClubSummary } from './club-summary'

type Actions = ClubSummary['actions']

/** The publisher supplies Moscow calendar dates. Keep month edges partial
 * instead of moving the last days of a week to a neighbouring goal. */
export function actionWeeks(period: string, actions: Actions) {
  const start = new Date(period + '-01T00:00:00Z')
  const offset = (start.getUTCDay() + 6) % 7
  const last = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0)).getUTCDate()
  const monthly = actions.filter(action => action.period === period)
  const days = actions.filter(action => action.period.startsWith(period + '-'))
    .sort((a,b) => a.period.localeCompare(b.period))
  const weeks: { start: number; end: number; days: Actions }[] = []
  for (let monday = 1 - offset; monday <= last; monday += 7) {
    const first = Math.max(1, monday)
    const end = Math.min(last, monday + 6)
    const rows = days.filter(action => {
      const date = Number(action.period.slice(8))
      return date >= first && date <= end
    })
    if (rows.length) weeks.push({ start: first, end, days: rows })
  }
  return { monthly, weeks }
}
