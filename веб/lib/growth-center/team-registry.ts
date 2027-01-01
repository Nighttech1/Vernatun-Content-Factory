import { createHash } from 'node:crypto'
import { z } from 'zod'
import source from '../../data/growth/team.generated.json'
import type { TeamMember } from './team-types'

const slug = z.string().regex(/^[a-z][a-z0-9-]{1,63}$/)
const line = z.string().trim().min(1).max(750)
const list = z.array(line).max(32)
const schema = z.object({
  project: z.literal('vernatun'), updated: z.iso.date(), version: z.number().int().positive(),
  rules: z.literal('projects/vernatun/departments/TEAM.md'),
  members: z.array(z.object({
    id: slug, managerId: slug.nullable(), kind: z.enum(['role','service']),
    name: line, mission: line, input: line, output: line, rule: line,
    tools: list, plugins: list, mcp: list, connectionStatus: z.literal('unverified'),
    skills: z.array(z.string().regex(/^shared\/skills\/[a-z0-9-]+\/SKILL\.md$/)).max(32),
    profile: z.string().regex(/^projects\/vernatun\/\.claude\/agents\/[a-z0-9-]+\.md$/),
  })).length(12),
})
export function validateTeam(raw: unknown) {
  const data = schema.parse(raw)
  const nodes = new Map(data.members.map(m => [m.id,m]))
  const children = (id:string|null) => data.members.filter(m => m.managerId === id).length
  if (nodes.size !== 12 || nodes.get('vernatun-director')?.managerId !== null ||
    children(null)!==1 || children('vernatun-director')!==4 || children('content-director')!==5 ||
    children('research-lead')!==2) throw Error('team topology')
  for (const m of data.members) {
    if (m.profile !== 'projects/vernatun/.claude/agents/'+m.id+'.md' ||
        (m.kind==='service') !== (m.id==='telegram-bot')) throw Error('team profile')
    let parent = m.managerId
    const path = new Set([m.id])
    while (parent) {
      const node = nodes.get(parent)
      if (!node || path.has(parent)) throw Error('team hierarchy')
      path.add(parent)
      parent = node.managerId
    }
  }
  return data
}

// The reviewed registry is bundled by the web build. No raw online prompts,
// profiles or arbitrary strings from a future main revision enter the view.
export const registry = validateTeam(source)
export const revision = createHash('sha256').update(JSON.stringify(registry)).digest('hex').slice(0,12)
const base = 'https://github.com/Nighttech1/Vernatun-Content-Factory/blob/main/'
export function roster(owner:boolean, scheduled:boolean):TeamMember[] {
  return registry.members.map(({skills,profile,...m}) => ({
    ...m,
    documents: [
      ...(owner ? [{title:'Регламент команды',url:base+registry.rules},{title:'Инструкция роли',url:base+profile}] : []),
      ...skills.map(path => ({title:path.split('/')[2],url:base+path})),
    ],
    schedule: scheduled ? 'Автопроверка раз в час по Москве' +
      (m.id==='content-director' ? ' · редакционный сбор по понедельникам в 11:00' : '') : null,
  }))
}
