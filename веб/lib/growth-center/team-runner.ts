import { agentDay, agentHistory, agentTransport } from './team-agents'
import * as fs from 'node:fs/promises'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { registry, revision, roster } from './team-registry'
import { moscowDay, work, type Inputs } from './team-work'
import type { TeamView } from './team-types'

type Receipt = { at:string; digest:string; entries:ReturnType<typeof work> }
const hour=3600000
const key=(now:Date)=>String(Math.floor(now.getTime()/hour)) + '.json'
function directory() {
  return path.join(process.env.GROWTH_WORKSPACE_DATA_DIR || path.join(process.cwd(),'data/local/growth-workspace'),'team-v1')
}
async function history(root:string) {
  try {
    return (await fs.readdir(root)).filter(f=>/^\d+\.json$/.test(f)).sort((a,b)=>parseInt(b)-parseInt(a))
  } catch(e) {
    if ((e as NodeJS.ErrnoException).code==='ENOENT') return []
    throw e
  }
}
async function receipt(root:string,file:string):Promise<Receipt> {
  const value=JSON.parse(await fs.readFile(path.join(root,file),'utf8'))
  if (!value.digest || !Array.isArray(value.entries) || key(new Date(value.at))!==file) throw Error('Invalid receipt')
  return value
}

// Read-only calculations may race across workers. Atomic link allows just one
// durable receipt per hour. A crash before commit leaves the hour retryable.
export async function runTeam(now:Date,load:()=>Promise<Inputs>,root=directory()) {
  const file=key(now)
  const files=await history(root)
  if (files.includes(file)) return false
  const input=await load()
  const day=moscowDay(now)
  const entries=work(input,now,day+'-'+String((now.getUTCHours()+3)%24).padStart(2,'0'))
  const digest=createHash('sha256').update(JSON.stringify([revision,day,
    entries.map(({event:e,detail})=>[e.to,e.status,e.result,e.evidence,detail])
  ])).digest('hex')
  const previous=files.length ? await receipt(root,files[0]).catch(()=>null) : null
  const value:Receipt={at:now.toISOString(),digest,entries:digest===previous?.digest ? [] : entries}
  await fs.mkdir(root,{recursive:true,mode:0o700})
  const tmp=path.join(root,'.'+randomUUID())
  const handle=await fs.open(tmp,'wx',0o600)
  try {
    try { await handle.writeFile(JSON.stringify(value)); await handle.sync() } finally { await handle.close() }
    try { await fs.link(tmp,path.join(root,file)) }
    catch(e) { if ((e as NodeJS.ErrnoException).code==='EEXIST') return false; throw e }
    return true
  } finally { await fs.unlink(tmp).catch(()=>undefined) }
}

let active=false
export function startAgentDay(now:Date) {
  if (active || (now.getUTCHours()+3)%24<10) return
  const ask=agentTransport()
  if (!ask) return
  const root=directory()
  active=true
  // No unredacted card details, owner data or raw source content go to the model.
  void receipt(root,key(now)).then(async current=>{
    if (!current.entries.length) {
      const files=await history(root)
      for (const f of files.slice(1,25)) {
        const previous=await receipt(root,f).catch(()=>null)
        if (previous?.entries.length && moscowDay(new Date(previous.at))===moscowDay(now)) {
          current=previous
          break
        }
      }
    }
    if (current.entries.length) await agentDay(root,now,current.entries.map(row=>row.event),ask)
  }).catch(()=>{ /* A claimed run remains visible and is never resubmitted. */ })
    .finally(()=>{active=false})
}

export async function teamView(owner:boolean,now=new Date(),root=directory()):Promise<TeamView> {
  const events:TeamView['events']=[]
  let lastRun:string|null=null
  let warning:string|null=null
  try {
    const files=await history(root)
    for (const file of files.slice(0,72)) {
      try {
        const run=await receipt(root,file)
        lastRun ??= run.at
        const rows=run.entries.map(({event,detail})=>owner && detail ? {...event,result:event.result+' · '+detail} : event)
        events.unshift(...rows)
        if (events.length>=180) break
      } catch { warning='Часть истории недоступна' }
    }
  } catch { warning='Журнал временно недоступен' }
  const scheduled=!!lastRun && now.getTime()-Date.parse(lastRun)<hour+5*60000
  if (lastRun && !scheduled) warning='Давно не было успешной проверки. Показана последняя история.'
  if (owner) {
    const drafts=await agentHistory(root,now)
    events.push(...drafts.events)
    if (drafts.interrupted) warning='Цикл ИИ прервался. Автоматический повтор в этот день исключён.'
  }
  return {agents:owner && scheduled && process.env.GROWTH_EDITORIAL_SYNC!=='0' && !!agentTransport(),members:roster(owner,scheduled),updated:registry.updated,version:registry.version+' · '+revision,
    privateView:owner,events,lastRun,scheduler:scheduled,stale:!!warning,warning}
}
