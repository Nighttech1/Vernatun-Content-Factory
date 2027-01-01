import { createHash, randomUUID } from 'node:crypto'
import { rolledProgress, weekFromDays, yearlyProgressFromMonths } from './club-types'
import type { Sphere, PlanChange, ClubPlan } from './club-types'

export class PlanError extends Error {
  constructor(public status: number, public code: string) { super(code) }
}
const invalid = (): never => { throw new PlanError(400, 'invalid') }
const conflict = (): never => { throw new PlanError(409, 'changed') }
const unavailable = (): never => { throw new PlanError(503, 'unavailable') }

function single<T extends {id:string}>(items: T[], id?: string): T {
  const matches = items.filter(x => x.id === id)
  return matches.length === 1 && id ? matches[0] : conflict()
}
function clean(value: unknown, max = 250) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) return invalid()
  return value.trim()
}
function date(value: unknown) {
  const day = clean(value,10)
  if (!/^20\d\d-\d\d-\d\d$/.test(day) || !Number.isFinite(Date.parse(day)) ||
      new Date(day).toISOString().slice(0,10) !== day) return invalid()
  return day
}
function apply(s: Sphere, change: PlanChange) {
  const {kind, period, id, yearId, goalId, weekId} = change
  if (typeof period !== 'string' || !/^20\d\d-(0[1-9]|1[012])$/.test(period)) invalid()
  if (id !== undefined && (typeof id !== 'string' || !id)) invalid()
  const year = period.slice(0,4)
  const years = s.yearlyGoalsArray[year] ??= []
  const uid = randomUUID()
  const title = () => clean(change.text)
  if (kind === 'note') {
    if (id) invalid()
    ;(s.tacticalLog ??= []).push({id:uid, text:clean(change.text, 4000), date:date(change.date),
      createdAt:new Date().toISOString(), author:'alik'})
    return
  }
  if (kind === 'year') {
    if (id) single(years,id).text = title()
    else years.push({id:'yg-'+uid, text:title(), progress:0})
    return
  }
  const link = single(years,yearId)
  const goals = (s.months[period] ??= {goals:[]}).goals ??= []
  if (kind === 'month' && !id) {
    goals.push({id:'g-'+uid, yearlyGoalId:link.id, text:title(), progress:0, weeks:[]})
  } else {
    const goal = single(goals,kind === 'month' ? id : goalId)
    if (goal.yearlyGoalId !== link.id) conflict()
    goal.weeks ??= []
    if (kind === 'month') goal.text = title()
    else if (kind === 'week') {
      if (id) single(goal.weeks,id).label = title()
      else goal.weeks.push({id:'w-'+uid, label:title(), progress:0, days:[]})
    } else {
      const week = single(goal.weeks,weekId)
      week.days ??= []
      if (kind === 'done' && typeof change.done === 'boolean') {
        const task = single(week.days,id)
        task.done = change.done
        if (task.completed !== undefined) task.completed = change.done
      } else if (kind === 'day') {
        const day = date(change.date)
        if (!day.startsWith(period)) invalid()
        if (id) Object.assign(single(week.days,id),{text:title(), date:day})
        else week.days.push({id:'d-'+uid, text:title(), date:day, done:false})
      } else invalid()
      week.progress = weekFromDays(week)
    }
    goal.progress = rolledProgress(goal)
  }
  link.progress = yearlyProgressFromMonths(s, Number(year),link.id)
}

// Return only fields needed by the board. Never serialize the upstream dump.
function project(s: Sphere): Sphere {
  const years: Sphere['yearlyGoalsArray'] = {}
  const months: Sphere['months'] = {}
  for (const [key,list] of Object.entries(s.yearlyGoalsArray)) {
    if (/^20\d\d$/.test(key)) years[key] = list.map(({id,text,progress})=>({id,text,progress}))
  }
  for (const [key,m] of Object.entries(s.months)) {
    if (!/^20\d\d-\d\d$/.test(key)) continue
    months[key] = {goals:(m.goals ?? []).map(({id,text,progress,yearlyGoalId,weeks})=>({
      id,text,progress,yearlyGoalId,weeks:(weeks ?? []).map(w=>({
        id:w.id,label:w.label ?? (w as {title?:string}).title ?? 'Неделя',progress:w.progress ?? 0,
        days:(w.days ?? []).map(d=>({id:d.id,text:d.text,done:d.done ?? d.completed ?? false,date:d.date}))
      }))
    }))}
  }
  return {id:'vernatun',name:'Вернатун',yearlyGoalsArray:years,months,
    tacticalLog:(s.tacticalLog ?? []).map(({id,date,text,createdAt,author})=>({id,date,text,createdAt,author}))}
}
type Snapshot = {success: boolean; spheres: Sphere[]; syncRevision:number; sectionVersions:{spheres:string}}
function select(data:Snapshot) {
  if (!data.success || !Number.isSafeInteger(data.syncRevision) || data.syncRevision < 0 ||
    !Array.isArray(data.spheres) || !data.spheres.length ||
    typeof data.sectionVersions?.spheres !== 'string' || !data.sectionVersions.spheres) unavailable()
  const found = data.spheres.filter(x => x.id === 'vernatun' || /^(вернатун|vernatun)$/iu.test(x.name?.trim()))
  if (found.length > 1 || (found.length && (!/^(вернатун|vernatun)$/iu.test(found[0].name.trim()) ||
    !found[0].id || data.spheres.filter(x=>x.id===found[0].id).length !== 1))) {
    throw new PlanError(409,'ambiguous')
  }
  const board: Sphere = found[0] ?? {id:'vernatun',name:'Вернатун',yearlyGoalsArray:{},months:{}}
  board.yearlyGoalsArray ??= {}
  board.months ??= {}
  const version = createHash('sha256').update(JSON.stringify(board)).digest('hex')
  return {board,version,exists:found.length===1}
}

export async function syncClub(input?:unknown, transport=fetch, env:Record<string,string|undefined>=process.env): Promise<ClubPlan> {
  // The legacy editor creates a standalone board. A scoped project must
  // never fall back to that editor, even with only a partial configuration.
  if (env.GROWTH_CLUB_SPHERE_ID || env.GROWTH_CLUB_YEAR_ID || env.GROWTH_CLUB_YEAR ||
      env.GROWTH_CLUB_SUMMARY_URL || env.GROWTH_CLUB_SUMMARY_TOKEN) {
    throw new PlanError(403, 'scoped')
  }
  const password = env.GROWTH_SPUTNIK_API_PASSWORD
  if (!password) throw new PlanError(503,'configuration')
  const writable = env.GROWTH_SPUTNIK_WRITE === '1'
  const request = async (body?:object) => {
    const r = await transport('https://sputnik.nighttech.ru/api/sync', {
      method:body?'PUT':'GET', cache:'no-store', redirect:'error', signal:AbortSignal.timeout(10000),
      headers:{'x-api-password':password, 'Content-Type':'application/json',Accept:'application/json'},
      body:body ? JSON.stringify(body) : undefined
    })
    if (r.status===409) conflict()
    if (!r.ok) unavailable()
    return r.json()
  }
  const data:Snapshot = await request()
  const source = select(data)
  const view = project(source.board)
  if (input === undefined) return {board:view,version:source.version,writable}
  if (!writable) throw new PlanError(403,'readonly')
  if (!input || typeof input !== 'object' || !('version' in input) || !('change' in input)
    || !input.change || typeof input.change !== 'object') return invalid()
  if (input.version !== source.version) conflict()
  const change = input.change as PlanChange
  if (!source.exists && change.kind !== 'year') return invalid()
  apply(source.board,change)
  if (!source.exists) data.spheres.push(source.board)
  const expected = project(source.board)
  const ack = await request({baseRevision:data.syncRevision,
    baseSectionVersions:{spheres:data.sectionVersions.spheres},spheres:data.spheres})
  if (!ack.success || !Number.isSafeInteger(ack.syncRevision) || ack.syncRevision<=data.syncRevision) unavailable()
  const fresh:Snapshot = await request()
  const verified = select(fresh)
  const board = project(verified.board)
  if (fresh.syncRevision < ack.syncRevision || JSON.stringify(expected)!==JSON.stringify(board)) conflict()
  return {board,version:verified.version,writable}
}
