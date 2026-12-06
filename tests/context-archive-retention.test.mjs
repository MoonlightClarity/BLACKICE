import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { ContextArchiveRetention } from '../lib/context-archive-retention.mjs';
import { createArchiveReferenceReader, runArchiveReferences } from '../lib/context-archive-references.mjs';
import { withContinuityArchiveAccess } from '../lib/continuity-archive-access.mjs';
import { createHarnessServer } from '../server.mjs';

const hash = text => createHash('sha256').update(text).digest('hex');
const now=Date.parse('2026-12-06T20:00:00Z');
const cutoff={beforeDate:'2026-12-06',timezoneOffsetMinutes:300};
const old='2026-12-06T04:59:58Z', midnight='2026-12-06T05:00:00Z';
async function fixture(t) {
  const data=await fs.mkdtemp(path.join(os.tmpdir(),'blackice-context-before-'));
  t.after(()=>fs.rm(data,{recursive:true,force:true}));
  const dir=path.join(data,'context-archives');await fs.mkdir(dir);
  const pinned=new Set();
  const manager=new ContextArchiveRetention({dataDir:data,now:()=>now,getProtectedNames:()=>pinned,
    allocations:async ()=>new Map((await fs.readdir(dir)).map(n=>[n,128]))});
  async function file(text,when=old,name=hash(text)+'.txt') {
    const f=path.join(dir,name);await fs.writeFile(f,text);await fs.utimes(f,new Date(when),new Date(when));return name;
  }
  const manifest=async(text,part,when)=>file(JSON.stringify({format:'blackice-continuity-v1',sha256:hash(text),
    bytes:text.length,parts:[{file:part,bytes:text.length}]}),when,hash(text)+'.manifest.json');
  return {data,dir,pinned,manager,file,manifest};
}

test('exclusive local midnight only selects old extra context, preserving chat and unsupported names',async t=>{
  const {data,dir,pinned,manager,file}=await fixture(t);
  const removed=await file('old'), protectedName=await file('keep');pinned.add(protectedName);
  const boundary=await file('boundary',midnight);await file('random',old,'owner-note.txt');
  await fs.writeFile(path.join(data,'knowledge.json'),'saved knowledge');
  const p=await manager.preview(cutoff);
  assert.equal(p.cutoffAt,'2026-12-06T05:00:00.000Z');
  assert.deepEqual([p.eligibleCount,p.eligibleBytes,p.recoverableBytes,p.protectedCount],[1,3,128,1]);
  const result=await manager.apply({previewId:p.previewId});
  assert.deepEqual(result,{deletedCount:1,deletedBytes:3,recoveredBytes:128,protectedCount:1});
  assert.deepEqual(await manager.apply({previewId:p.previewId}),result);
  await assert.rejects(fs.access(path.join(dir,removed)),{code:'ENOENT'});
  for(const n of [protectedName,boundary,'owner-note.txt']) await fs.access(path.join(dir,n));
  assert.equal(await fs.readFile(path.join(data,'knowledge.json'),'utf8'),'saved knowledge');
});

test('tomorrow includes through the review instant, with invalid dates and supplied directories rejected',async t=>{
  const {manager,file}=await fixture(t);
  await file('earlier today','2026-12-06T10:00:00Z');await file('future','2026-12-06T21:00:00Z');
  assert.equal((await manager.preview({...cutoff,beforeDate:'2026-12-07'})).eligibleCount,1);
  for(const input of [{...cutoff,beforeDate:'2026-12-08'},{...cutoff,beforeDate:'2026-02-30'},{...cutoff,timezoneOffsetMinutes:841},{...cutoff,directory:'elsewhere'}])
    await assert.rejects(manager.preview(input),{status:400});
  await assert.rejects(manager.apply({previewId:'foo',path:'outside'}),{status:400});
});

test('changed content, newly protected items and replaced directories invalidate the selection',async t=>{
  const {data,dir,pinned,manager,file}=await fixture(t);
  const n=await file('a'), stable=await file('stable');
  let p=await manager.preview(cutoff);await fs.appendFile(path.join(dir,n),'different');
  await assert.rejects(manager.apply({previewId:p.previewId}),{status:409});await fs.access(path.join(dir,stable));
  p=await manager.preview(cutoff);pinned.add(stable);
  await assert.rejects(manager.apply({previewId:p.previewId}),{status:409});await fs.access(path.join(dir,stable));
  pinned.clear();p=await manager.preview(cutoff);await fs.rename(dir,path.join(data,'original'));await fs.mkdir(dir);
  await assert.rejects(manager.apply({previewId:p.previewId}),{status:409});
});

test('directory links and an unselected hard link never expose another target or count its space',async t=>{
  const {data,dir,manager,file}=await fixture(t);
  const n=await file('linked'),keep=path.join(data,'user-file');
  await fs.link(path.join(dir,n),keep);
  await fs.symlink(data,path.join(dir,hash('dir')+'.txt'),'junction');
  let p=await manager.preview(cutoff);
  assert.deepEqual([p.eligibleCount,p.recoverableBytes],[1,0]);
  assert.equal((await manager.apply({previewId:p.previewId})).recoveredBytes,0);
  assert.equal(await fs.readFile(keep,'utf8'),'linked');
  const actual=path.join(data,'renamed');await fs.rename(dir,actual);await fs.symlink(actual,dir,'junction');
  await assert.rejects(manager.preview(cutoff),{status:409});
});

test('shared chunks survive newer, pinned and unreviewed manifests',async t=>{
  const {dir,pinned,manager,file,manifest}=await fixture(t);
  const n=await file('shared');
  const kept=await manifest('shared',n,midnight);const loose=await file('unreferenced');
  let p=await manager.preview(cutoff);assert.equal(p.eligibleCount,1);assert.equal(p.protectedCount,1);
  await manager.apply({previewId:p.previewId});await fs.access(path.join(dir,n));await fs.access(path.join(dir,kept));
  await assert.rejects(fs.access(path.join(dir,loose)),{code:'ENOENT'});
  await fs.utimes(path.join(dir,kept),new Date(old),new Date(old));pinned.add(kept);
  p=await manager.preview(cutoff);assert.deepEqual([p.eligibleCount,p.protectedCount],[0,2]);
  pinned.clear();p=await manager.preview(cutoff);assert.equal(p.eligibleCount,2);
  // A newer archive may reuse chunks that were unreferenced when reviewed.
  const extra=await file('!',midnight);
  await file(JSON.stringify({format:'blackice-continuity-v1',sha256:hash('shared!'),bytes:7,
    parts:[{file:n,bytes:6},{file:extra,bytes:1}]}),midnight,hash('shared!')+'.manifest.json');
  await assert.rejects(manager.apply({previewId:p.previewId}),{status:409});await fs.access(path.join(dir,n));
});

test('incomplete or foreign manifests are rejected before anything is removed',async t=>{
  const {dir,manager,file}=await fixture(t);
  const loose=await file('other');await file('{"parts":[]}',old,hash('wrong')+'.manifest.json');
  await assert.rejects(manager.preview(cutoff),{status:409});await fs.access(path.join(dir,loose));
});

test('ongoing model archive work finishes before cleanup, while ordinary readers can overlap',async t=>{
  const {dir,manager,file}=await fixture(t);
  const n=await file('old');const preview=await manager.preview(cutoff);
  let leave;const release=new Promise(r=>{leave=r;});
  let entered=0;const use=()=>withContinuityArchiveAccess(dir,async()=>{entered++;await release;});
  const a=use(),b=use();await yieldTurn();assert.equal(entered,2);
  let done=false;const deleting=manager.apply({previewId:preview.previewId}).then(()=>{done=true;});
  await yieldTurn();assert.equal(done,false);await fs.access(path.join(dir,n));
  leave();await Promise.all([a,b,deleting]);await assert.rejects(fs.access(path.join(dir,n)),{code:'ENOENT'});
});

test('reference lookup keeps active/latest, paused goals and their live parents while terminal archived history can expire',()=>{
  const directory=path.resolve('context-archives'),ref=id=>hash(id)+'.txt',file=id=>path.join(directory,ref(id));
  const info=id=>({id,taskId:'root',updatedAt:'2026-12-0'+id,status:'completed',settled:true});
  const entries=new Map(['1','2','3'].map(id=>[id,info(id)]));
  entries.set('old',{...info('1'),id:'old',taskId:'archived'});
  const conversations={entries,states:{root:{state:'active',goal:{status:'paused',currentRunId:'1'}},archived:{state:'archived'}},metadataRevision:1,
    contextArchiveRevision:1,contextArchiveRefs:new Map([...entries.keys()].map(id=>[id,[ref(id)]]))};
  const engine={runs:new Map([['s',{id:'s',parentRunId:'2',status:'running',nodes:{a:{continuity:{transcriptPath:file('s')}}}}]])};
  assert.deepEqual([...createArchiveReferenceReader(conversations,engine,directory)()].sort(),['1','2','3','s'].map(ref).sort());
  assert.deepEqual(runArchiveReferences({modelHandoff:{archivePath:file('a')},nodeHandoffs:{x:{checkpointPath:file('b')}},nodes:{x:{continuity:{transcriptPath:path.resolve('somewhere-else',ref('c'))}}}},directory).sort(),['a','b'].map(ref).sort());
});

test('a partial apply resumes the reviewed remainder and repeated completion reports the original counts',async t=>{
  const {manager,file}=await fixture(t);
  const names=new Set();
  for(let i=0;i<40;i++)names.add(await file('part '+i));
  const preview=await manager.preview(cutoff);
  let scans=0;
  manager.getProtectedNames=()=>++scans>2?names:[];
  await assert.rejects(manager.apply({previewId:preview.previewId}),{status:409});
  const removed=manager.previews.get(preview.previewId).deleted.size;
  assert.ok(removed>0 && removed<40);
  manager.getProtectedNames=()=>[];
  const result=await manager.apply({previewId:preview.previewId});
  assert.equal(result.deletedCount,40);
  assert.equal(result.deletedBytes,preview.eligibleBytes);
  assert.deepEqual(await manager.apply({previewId:preview.previewId}),result);
});

class FixtureRuntime extends EventEmitter {
  status(){return {connected:true,authenticated:true,defaultModel:'fixture',activeTurns:0};}
  async start(){return this.status();}
  async runAgent(){throw Error('This storage fixture must not launch a model.');}
  async close(){}
}

test('local storage HTTP preview and apply use a valid session and reject remote management',async t=>{
  const {data,dir,file}=await fixture(t);
  const n=await file('demo','2020-01-01T00:00:00Z');
  const app=await createHarnessServer({dataDir:data,defaultCwd:path.join(data,'workspace'),runtime:new FixtureRuntime(),remoteAccess:false,port:0,autoAttachDesktop:false});
  try{
    const url=await app.listen(),home=await fetch(url),cookie=home.headers.get('set-cookie').split(';')[0];
    const post=(name,body,extra={})=>fetch(new URL('/api/storage/context-retention/'+name,url),{method:'POST',headers:{Cookie:cookie,'Content-Type':'application/json',...extra},body:JSON.stringify(body)});
    assert.equal((await post('preview',cutoff,{'x-blackice-remote':'1'})).status,403);
    const response=await post('preview',{beforeDate:'2020-06-01',timezoneOffsetMinutes:0});assert.equal(response.status,200);
    const preview=await response.json();assert.equal(preview.eligibleCount,1);
    assert.equal((await post('apply',{previewId:preview.previewId},{'x-blackice-remote':'1'})).status,403);
    const applied=await post('apply',{previewId:preview.previewId});assert.equal(applied.status,200);assert.equal((await applied.json()).deletedBytes,4);
    await assert.rejects(fs.access(path.join(dir,n)),{code:'ENOENT'});
  }finally{await app.close();}
});
