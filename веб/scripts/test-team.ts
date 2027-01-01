import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registry, roster, validateTeam } from '../lib/growth-center/team-registry'
import { work, type Inputs } from '../lib/growth-center/team-work'
import { runTeam, teamView } from '../lib/growth-center/team-runner'
import { teamPlan } from '../lib/growth-center/team-plan'
import { workspaceCardSchema } from '../lib/growth-center/workspace-model'

const now=new Date('2027-01-06T21:15:00Z')
const day='2027-01-06'
const card=workspaceCardSchema.parse({
  id:'sample',title:'private-marker',format:'Reels',channels:[],stageIds:[],column:'task',order:1,briefPath:'',
  scheduleSlot:{ruleId:'slot',date:day,time:'11:00'},plannedDate:day,
  origin:{url:'https://example.org/sample',evidence:'verified',observedAt:day,note:'verified'},
  script:'private-script',shots:[{order:1,visual:'A',spoken:'B',onScreen:'C'}],
  departmentDecision:{status:'approved',note:'',at:day},publication:null,
})
const data:Inputs={cards:[card],calendar:null,publications:{asOf:day,posts:[]}}

test('registry topology, valid role links and verified repository documents', async()=>{
  assert.deepEqual(registry,JSON.parse(await readFile("../projects/vernatun/departments/team.json","utf8")),"Refresh the reviewed build asset with node scripts/bundle-team.mjs")
  const members=roster(false,false)
  assert.equal(members.length,12)
  assert.equal(members.filter(m=>m.kind==='service').length,1)
  assert.doesNotMatch(JSON.stringify(members),/\.claude|TEAM\.md/)
  for(const path of new Set([registry.rules,...registry.members.flatMap(m=>[m.profile,...m.skills])]))
    assert.ok((await readFile(join('..',path))).length,path)
  for(const managerId of ['unbound','scout']){
    const src=structuredClone(registry)
    src.members.find(m=>m.id==='scout')!.managerId=managerId
    assert.throws(()=>validateTeam(src))
  }
})
test('same plan as UI, no archived, completed or cleared date restored',()=>{
  const cards=[{...card,plannedDate:null},{...card,id:'archived'},{...card,id:'closed'}]
  const plan=teamPlan({cards,activeCardIds:['sample','closed'],releaseCompletions:{closed:now.toISOString()},preparedDetails:{}})
  assert.deepEqual(plan.map(c=>[c.id,c.plannedDate]),[['sample',null]])
})
test('chain advances on evidence, no publication permission or confidential details',()=>{
  const events=work(data,now,'T').map(row=>row.event)
  assert.deepEqual(events.filter(e=>e.status==='accepted').map(e=>e.to),['scout','analyst','research-lead','reel-lead','content-director'])
  for(const m of registry.members.filter(m=>m.managerId)) {
    const rows=events.filter(e=>e.to===m.id)
    assert.equal(rows[0].from,m.managerId)
    assert.deepEqual(rows.map(r=>r.status),rows.at(-1)?.status==='blocked'?['assigned','started','blocked']:['assigned','started','submitted','accepted'])
  }
  assert.doesNotMatch(JSON.stringify(events),/private-|example.org/)
  assert.ok(events.some(e=>e.to==='telegram-bot' && e.status==='blocked'))
  assert.ok(work({...data,cards:[]},now,'T').some(({event:e})=>e.to==='research-lead' && e.status==='blocked'))
})
test('duplicate rows or unmatched attendance cannot confirm a meeting',()=>{
  const row={date:day,direction:'conversation',title:'Test',registrations:12,meetings:1}
  const fact={date:day,direction:row.direction,title:'Test',attended:4,source:'owner' as const,reportedOn:day}
  for(const rows of [[row],[row,row],[],[{...row,direction:'dance'}]]){
    const calendar={month:'2027-01',generatedAt:now.toISOString(),stale:false,attendance:[fact],rows}
    const result=work({...data,calendar},now,'T').filter(r=>r.event.to==='meeting-lead').at(-1)!
    assert.equal(result.event.status,rows.length===1 && rows[0]===row?'accepted':'blocked')
  }
})
test('one durable receipt, role redaction, no duplicate work, recovery after damage',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'team-test-'))
  try {
    const load=async()=>data
    assert.equal((await Promise.all([runTeam(now,load,dir),runTeam(now,load,dir)])).filter(Boolean).length,1)
    assert.equal(await runTeam(now,async()=>{throw Error('unexpected execution')},dir),false)
    const owner=await teamView(true,now,dir)
    assert.match(JSON.stringify(owner),/private-marker/)
    const publicView=await teamView(false,now,dir)
    assert.doesNotMatch(JSON.stringify(publicView),/private-marker|private-script/)
    assert.equal(publicView.events[0].taskId,'2027-01-07-00')
    const later=new Date(+now+3600000)
    await runTeam(later,load,dir)
    assert.equal((await teamView(false,later,dir)).events.length,owner.events.length)
    await writeFile(join(dir,(await readdir(dir)).sort().at(-1)!),'bad')
    const retry=new Date(+later+3600000)
    assert.equal(await runTeam(retry,load,dir),true)
    const restored=await teamView(false,retry,dir)
    assert.ok(restored.warning)
    assert.equal(restored.lastRun,retry.toISOString())
  } finally { await rm(dir,{recursive:true,force:true}) }
})

test('agent handoffs are explicitly opted in, private, bounded and never mark drafts as accepted',async()=>{
  const {agentDay,agentTransport,agentHistory}=await import('../lib/growth-center/team-agents')
  const dir=await mkdtemp(join(tmpdir(),'team-agent-test-'))
  try {
    assert.equal(agentTransport({AGGREGATOR_API_KEY:'fixture'}),undefined)
    const checks=work(data,now,'T').map(r=>r.event)
    const prompts:string[]=[]
    const ask=agentTransport({GROWTH_TEAM_DAILY_RUN:'approved',GROWTH_TEAM_AGENT_TOKEN:'fake',
      GROWTH_TEAM_AGENT_MODEL:'fixture',AGGREGATOR_BASE_URL:'https://example.org/v1'},async (_,init)=>{
      assert.equal(init?.redirect,'error')
      prompts.push(String(init!.body))
      return Response.json({choices:[{message:{content:JSON.stringify({
        result:'private-draft-'+prompts.length,criterion:'Проверить по реестру',
      })}}]})
    })!
    await Promise.all([agentDay(dir,now,checks,ask,()=>now),agentDay(dir,now,checks,ask,()=>now)])
    assert.equal(prompts.length,12)
    assert.match(prompts[7],/private-draft-7/)
    assert.match(prompts[8],/private-draft-8/)
    assert.doesNotMatch(prompts.join(''),/private-marker|private-script|example.org|fake/)
    const history=await agentHistory(dir,now)
    assert.equal(history.events.filter(e=>e.status==='submitted').length,12)
    assert.equal(history.events.filter(e=>e.status==='accepted'||e.to==='telegram-bot').length,0)
    assert.doesNotMatch(JSON.stringify(await teamView(false,now,dir)),/private-draft/)
    assert.match(JSON.stringify(await teamView(true,now,dir)),/private-draft/)
    const later=new Date(+now+86400000)
    await agentDay(dir,later,checks,async()=>'<invalid>',()=>later)
    assert.equal((await agentHistory(dir,later)).events.at(-1)?.status,'blocked')
  } finally { await rm(dir,{recursive:true,force:true}) }
})
