import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildProductionContext, catalog, validateProductionResult } from './worker-contract.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const job = (type, extra={}) => ({type,context:{formatId:'custom-reels'},assetIds:['camera-A'],...extra});
const r = (data,artifacts=[]) => ({data,artifacts});
const script = r({title:'Знакомство',hook:'Кого ты встретил?',script:'Два друга у клуба.',props:[],participants:['Друг'],caption:'Встречаемся в клубе'});
async function scratch(t) {
  const dir = await mkdtemp(join(tmpdir(),'studio-contract-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  await mkdir(join(dir,'output'));
  return dir;
}

test('covers every SDK and mesh route, new gateways, unique aliases and existing instructions', async () => {
  const src = await readFile(join(repo,'веб/lib/mesh-roles.ts'),'utf8');
  const ids = [...src.match(/MESH_PIPELINE_IDS = \[([\s\S]+?)\]/)[1].matchAll(/"([^"]+)"/g)].map(m=>m[1]);
  assert.deepEqual([...catalog.formats.map(f=>f.id)].sort(),[...ids,'youtube','youtube-shorts'].sort());
  const aliases = catalog.formats.flatMap(f=>f.moduleIds);
  assert.equal(new Set(aliases).size,aliases.length);
  assert.ok(['carousel-4-5','heygen-avatar','infographics'].every(a=>aliases.includes(a)));
  const paths = [...catalog.assets,...catalog.files,...Object.values(catalog.roles)];
  for (const f of catalog.formats) {
    const done = new Set();
    assert.ok(catalog.roles[f.lead]);
    paths.push(...f.files);
    for (const s of f.stages) {
      assert.ok(!done.has(s.id));
      assert.ok(s.requires.every(id => done.has(id)),s.id+' out-of-order dependency');
      assert.ok(s.outputs.length>0 && new Set(s.outputs.map(o=>o.key)).size === s.outputs.length);
      assert.ok(s.roles.every(role => catalog.roles[role]));
      paths.push(...s.skills,...(s.files||[]));
      done.add(s.id);
    }
    assert.ok(f.fullStages.length && f.fullStages.every(id => done.has(id)));
  }
  await Promise.all([...new Set(paths)].map(path => access(join(repo,path))));
  const reels = catalog.formats.find(f => f.id==='custom-reels');
  const shorts = catalog.formats.find(f => f.id === 'youtube-shorts');
  assert.deepEqual(shorts.stages, reels.stages);
  assert.deepEqual(shorts.fullStages, reels.fullStages);
  assert.deepEqual(catalog.archivedFormats.map(f => f.id).sort(), ['posters','word-cards']);
  assert.equal(reels.stages.length,11);
  assert.equal(reels.fullStages.includes('reel_revision'),false);
  assert.equal(reels.stages.find(s=>s.id==='reel_art_review').approval,true);
});

test('loads actual stage roles, skills, design and card context and honors format aliases', async () => {
  const {instructions} = await buildProductionContext(job('reel_art_review',{context:{formatId:'custom-reels',brief:'Белый хук',designGuide:{markdown:'СТАРЫЙ_ПРЕСЕТ'}}}));
  for (const expected of ['Файл projects/vernatun/brand/design.md','reel-art-director-final.md','Файл shared/skills/reel-final-art-direction/SKILL.md','Белый хук','10-point scorecard']) {
    assert.ok(instructions.includes(expected),expected);
  }
  assert.equal(instructions.includes('СТАРЫЙ_ПРЕСЕТ'),false);
  const alternate = await buildProductionContext(job('carousel_bake',{context:{moduleId:'carousel-4-5'}}));
  assert.match(alternate.instructions,/OPERATOR-RUNBOOK/);
  await assert.rejects(buildProductionContext(job('reel_render',{context:{formatId:'word-cards'}})));
  await assert.rejects(buildProductionContext(job('../../secrets')));
});

test('requires full structured script and rejects invented fields and file references',async () => {
  assert.deepEqual(await validateProductionResult(job('reel_script'),script),{ok:true});
  for (const bad of [r({...script.data,hook:' '}),r({...script.data,ownerApproved:true}),r(script.data,[{key:'master',path:'fake.mp4'}])]) {
    assert.equal((await validateProductionResult(job('reel_script'),bad)).ok,false);
  }
});

test('transcription must bind overlapping dialogue timing to an existing source and a real local JSON', async t => {
  const dir = await scratch(t);
  const p = join(dir,'output/transcript.json');
  const doc = {assets:[{assetId:'camera-A',segments:[{start:0,end:1,text:'Привет'}]}]};
  const result = r({},[{key:'transcript',path:'transcript.json'}]);
  const check = () => validateProductionResult(job('reel_transcription'),result,dir);
  await writeFile(p,JSON.stringify(doc)); assert.equal((await check()).ok,true);
  doc.assets[0].assetId='other-card'; await writeFile(p,JSON.stringify(doc)); assert.equal((await check()).ok,false);
  await rm(p); await writeFile(join(dir,'outside'),JSON.stringify(doc));
  await symlink(join(dir,'outside'),p); assert.equal((await check()).ok,false);
  result.artifacts[0].path='../outside'; assert.equal((await check()).ok,false);
});

test('rough cut needs actual playable MP4, selected clip IDs and matching file digest',async t => {
  const dir = await scratch(t);
  const path = join(dir,'output/master.mp4');
  execFileSync('ffmpeg',['-v','error','-nostdin','-f','lavfi','-i','color=c=black:s=32x32:r=25:d=0.08','-threads','1',path]);
  const masterSha256 = createHash('sha256').update(await readFile(path)).digest('hex');
  const data = {edit:{clips:[{assetId:'camera-A',start:0,end:0.08}]},masterSha256};
  const result = r(data,[{key:'master',path:'master.mp4'}]);
  const check = () => validateProductionResult(job('reel_rough_cut'),result,dir);
  assert.equal((await check()).ok,true);
  const first = data.edit.clips[0];
  first.mute = true; assert.equal((await check()).ok,true);
  first.mute = "yes"; assert.equal((await check()).ok,false);
  delete first.mute;
  data.edit.clips = [{...first,role:'intro'}, {...first,role:'main'}]; assert.equal((await check()).ok,true);
  data.edit.clips.reverse(); assert.equal((await check()).ok,false);
  data.edit.clips = [{...first,role:'intro'}]; assert.equal((await check()).ok,false);
  data.edit.clips = [first];
  data.masterSha256='1'.repeat(64); assert.equal((await check()).ok,false);
  data.masterSha256=masterSha256;data.edit.clips[0].assetId='unselected';assert.equal((await check()).ok,false);
  data.edit.clips[0].assetId='camera-A'; await writeFile(path,(await readFile(path)).subarray(0,40));assert.equal((await check()).ok,false);
});

test('final review requires the concrete master version, real 4K/60 and a closed scorecard',async t => {
  const dir=await scratch(t);
  const output=join(dir,'output');
  const master=join(output,'master.mp4');
  execFileSync('ffmpeg',['-v','error','-nostdin','-f','lavfi','-i','color=c=black:s=2160x3840:r=60:d=0.04',
    '-f','lavfi','-i','anullsrc=r=48000:cl=mono','-t','0.04','-c:v','libx264','-preset','ultrafast','-threads','1','-c:a','aac',master]);
  const sha256=createHash('sha256').update(await readFile(master)).digest('hex');
  const qa={sha256,decoded:true,status:'technical_checks_passed',width:2160,height:3840,fps:60,videoCodec:'h264',audioCodec:'aac',duration:.04};
  await writeFile(join(output,'qa.json'),JSON.stringify(qa));
  const result=r({masterSha256:sha256,renderJobId:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',artVerdict:'BLOCKED',editorVerdict:'BLOCKED',checklist:[],findings:[]});
  const check=()=>validateProductionResult(job('reel_art_review'),result,dir);
  assert.deepEqual(await check(),{ok:true});
  result.data.artVerdict=result.data.editorVerdict='ACCEPT'; assert.equal((await check()).ok,false);
  result.data.checklist=Array.from({length:10},(_,i)=>({criterion:String(i+1),observation:'Проверка на 00:00'}));
  assert.equal((await check()).ok,true);
  result.data.findings=[{timecode:'00:00',role:'reel-finisher',requirement:'Изменить стык'}];assert.equal((await check()).ok,false);
  result.data.artVerdict='REWORK';assert.equal((await check()).ok,true);
  result.data.masterSha256='a'.repeat(64);assert.equal((await check()).ok,false);
});

test('stdio bridge does not accept identifiers from a different format', () => {
  const command=join(repo,'shared/studio-production/worker-contract.mjs');
  const args=[command,'validate'];
  const invoke=input=>JSON.parse(execFileSync(process.execPath,args,{input:JSON.stringify(input),encoding:'utf8'}));
  assert.equal(invoke({job:job('reel_script'),result:script}).ok,true);
  assert.equal(invoke({job:job('seo_draft'),result:script}).ok,false);
});

test('reference statistics stay optional and must carry a verifiable value, date and source',async () => {
  const j=job('reel_reference_analysis');
  const data=Object.fromEntries(['joke','mechanism','hook','editing','sound','visuals','adaptation'].map(k=>[k,'Анализ']));
  assert.equal((await validateProductionResult(j,r(data))).ok,true);
  data.verifiedStats=[{metric:'views',value:0,source:'camera-A',observedAt:'2026-11-30'}];
  assert.equal((await validateProductionResult(j,r(data))).ok,true);
  data.verifiedStats[0].value='unknown'; assert.equal((await validateProductionResult(j,r(data))).ok,false);
});
