import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
function load(path, modules = {}) {
  const source = readFileSync(new URL('../../../'+path+'.ts',import.meta.url),'utf8')
  const out = ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}})
  const exports = {}
  new Function('exports','require',out.outputText)(exports, key=>modules[key]??require(key))
  return exports
}
const lib=load('lib/growth-center/club-sync',{'./club-types':load('lib/growth-center/club-types')})
const env={GROWTH_SPUTNIK_API_PASSWORD:'fixture',GROWTH_SPUTNIK_WRITE:'1'}
const period='2026-12'
function fixture(clubs=[]) {
  const other={id:'private',name:'private',extra:'hidden'}
  const data={success:true,syncRevision:9,sectionVersions:{spheres:'v9'},spheres:[structuredClone(other),...clubs]}
  const call=async(url,opts)=>{
    assert.equal(opts.redirect,'error')
    if (opts.method==='GET') return Response.json(data)
    const body=JSON.parse(opts.body)
    assert.deepEqual(Object.keys(body).sort(),['baseRevision','baseSectionVersions','spheres'])
    assert.equal(body.baseRevision,data.syncRevision)
    assert.deepEqual(body.baseSectionVersions,data.sectionVersions)
    assert.deepEqual(body.spheres[0],other)
    data.spheres=body.spheres
    data.sectionVersions.spheres='v'+(++data.syncRevision)
    return Response.json({success:true,syncRevision:data.syncRevision})
  }
  const read=()=>lib.syncClub(undefined,call,env)
  const send=async(change,version)=>lib.syncClub({version:version??(await read()).version,change:{period,...change}},call,env)
  return {data,read,send,call}
}
const club=()=>({id:'s',name:'Вернатун',months:{[period]:{}},yearlyGoalsArray:{2026:[{id:'y',text:'Год',progress:0}]}})
test('hierarchy survives re-read, edit, completion, reopening and notes',async()=>{
  const {read,send,data}=fixture()
  let view=await send({kind:'year',text:'Год'})
  const yearId=view.board.yearlyGoalsArray[2026][0].id
  const first=()=>view.board.months[period].goals[0]
  view=await send({kind:'month',yearId,text:'Месяц'})
  const goalId=first().id
  view=await send({kind:'week',yearId,goalId,text:'Неделя'})
  const weekId=first().weeks[0].id
  const path={yearId,goalId,weekId}
  view=await send({...path,kind:'day',text:'День',date:period+'-01'})
  const id=first().weeks[0].days[0].id
  for (const done of [true,false]) {
    await send({...path,id,kind:'done',done})
    view=await read()
    assert.equal(view.board.yearlyGoalsArray[2026][0].progress,done?100:0)
    assert.equal(first().weeks[0].progress,done?100:0)
  }
  await send({kind:'year',id:yearId,text:'Новое название'})
  await send({kind:'note',text:'Заметка',date:period+'-04'})
  assert.equal((await read()).board.tacticalLog[0].text,'Заметка')
  assert.equal(data.spheres[1].yearlyGoalsArray[2026][0].text,'Новое название')
  assert.ok(!JSON.stringify(await read()).includes('hidden'))
  await assert.rejects(send({...path,kind:'day',date:'2026-12-32',text:'День'}),{status:400})
})
test('reject stale write, external edits, wrong path, duplicate spheres and disabled writes',async()=>{
  const {read,send,data,call}=fixture([club()])
  const old=await read()
  data.spheres[1].yearlyGoalsArray[2026][0].text='Обновлено'
  await assert.rejects(send({kind:'year',text:'X'},old.version),{status:409})
  await assert.rejects(send({kind:'month',text:'X',yearId:'private'}),{status:409})
  await assert.rejects(lib.syncClub({},call,{...env,GROWTH_SPUTNIK_WRITE:'0'}),{status:403})
  data.spheres.push({...club(),id:'other'})
  await assert.rejects(read(),{code:'ambiguous'})
  assert.equal(data.syncRevision,9)
})
test('legacy days and sparse months',async()=>{
  const {send,data,read}=fixture([club()])
  const s=data.spheres[1]
  await send({kind:'month',yearId:'y',text:'Месяц'})
  assert.equal((await read()).board.months[period].goals.length,1)
  s.months[period].goals=[{yearlyGoalId:'y',id:'m',weeks:[{id:'w',title:'Старая',days:[{id:'a',completed:true},{id:'b',completed:false}]}]}]
  data.spheres[1]=s
  const reply=await send({kind:'done',yearId:'y',goalId:'m',weekId:'w',id:'b',done:true})
  assert.equal(reply.board.months[period].goals[0].weeks[0].progress,100)
})
test('private session and CSRF required before fetching any data',async()=>{
  class WorkspaceError extends Error {constructor(code,status){super(code);Object.assign(this,{code,status})}}
  const store={WorkspaceError,getWorkspaceStore:()=>({})}
  const auth=load('lib/growth-center/workspace-auth',{'./workspace-store':store})
  const origin='https://club.example'
  const settings={GROWTH_ADMIN_SECRET:'x'.repeat(40),GROWTH_ALLOWED_ORIGIN:origin,VERNATUN_PUBLIC_DEVELOPMENT:'1'}
  const r = new Request(origin,{headers:{origin}})
  const guest=await auth.openDevelopmentSession(r,settings)
  const owner=await auth.issueSession(r,settings.GROWTH_ADMIN_SECRET,settings,{addSession:async s=>store.findSession=async()=>s})
  let called=0
  const route=load('app/api/growth-workspace/goals/route',{
    '@/lib/growth-center/workspace-store':store,
    '@/lib/growth-center/workspace-auth':{...auth,getWorkspaceAuth:req=>auth.getWorkspaceAuth(req,settings,store),requireWorkspaceMutation:req=>auth.requireWorkspaceMutation(req,settings,store)},
    '@/lib/growth-center/club-sync':{...lib,syncClub:async()=>({called:++called})}
  })
  function request(session,csrf='') {
    return new Request(origin,{method:'POST',headers:{'Content-Type':'application/json',origin,cookie:session.cookie,'X-Growth-CSRF':csrf},body:'{}'})
  }
  assert.equal((await route.GET(r)).status,401)
  assert.equal((await route.GET(request(guest))).status,401)
  assert.equal((await route.POST(request(guest,guest.csrfToken))).status,401)
  assert.equal((await route.POST(request(owner))).status,403)
  assert.equal(called,0)
  const ok=await route.GET(request(owner))
  assert.equal(ok.status,200)
  assert.equal(ok.headers.get('Cache-Control'),'private, no-store')
  assert.equal((await route.POST(request(owner,owner.csrfToken))).status,200)
})
