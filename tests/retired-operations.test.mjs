import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { OperationsStore } from '../lib/operations.mjs';
import { newOutbound } from '../lib/cron-outbound.mjs';
import { createOperationsService, isRetiredCronRoute } from '../lib/retired-operations.mjs';

const workflow={id:'saved-workflow',name:'Saved worker',nodes:[
  {id:'input',type:'input'},{id:'agent',type:'agent',prompt:'Read the saved fixture.',model:'fixture'},
  {id:'output',type:'output'}],edges:[{source:'input',target:'agent'},{source:'agent',target:'output'}],settings:{maxParallel:1}};
async function fixture(t,{missing=false}={}) {
  const directory=await mkdtemp(path.join(tmpdir(),'blackice-retired-operations-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const calls=[],engine=new EventEmitter(),inbox=new EventEmitter();
  engine.runtime=new EventEmitter();engine.listRuns=()=>[];
  engine.startRun=()=>{calls.push('engine');throw Error('Unexpected execution');};
  inbox.runNow=()=>{calls.push('inbox');throw Error('Unexpected admission');};
  inbox.reconcile=()=>{calls.push('reconcile');};inbox.getByEnqueueKey=()=>null;
  inbox.status=()=>({paused:false});
  const dataDir=missing?path.join(directory,'absent'):directory;
  const options={dataDir,engine,inbox,clock:()=>1796120000000,pollMs:1,
    outboundTransport:()=>{calls.push('outbound');throw Error('Unexpected outbound delivery');}};
  return{directory,dataDir,options,engine,inbox,calls,file:path.join(dataDir,'operations.json')};
}
function savedState(options) {
  const parser=new OperationsStore(options),at='2026-12-01T00:00:00.000Z';
  const definition=parser.definition({input:'Saved task',cwd:options.dataDir,workflow,
    enabled:true,trigger:{type:'interval',everySeconds:60}});
  const deployment={...definition,id:'saved-schedule',name:'Saved schedule',revision:1,
    webhookToken:'a'.repeat(64),createdAt:at,updatedAt:at,nextAt:1};
  const jobs=['queued','running','retry_wait','completed'].map((status,index)=>({
    id:'saved-job-'+index,deploymentId:deployment.id,deploymentName:deployment.name,
    deploymentRevision:1,keyHash:String(index),status,definition:structuredClone(definition),
    createdAt:at,updatedAt:at,attempts:index?[{number:1,status,runId:'saved-run-'+index}]:[],
  }));
  jobs[3].outbound={...newOutbound(jobs[3].id,{type:'webhook',url:'https://example.test/saved-destination'},0),
    state:'queued',nextAttemptAt:1};
  return{version:1,settings:{paused:false,pauseReason:null},deployments:[deployment],jobs};
}

test('retired archive preserves saved states and bytes without arming schedule, retry, or outbound execution',async t=>{
  const f=await fixture(t),saved=savedState(f.options),bytes=JSON.stringify(saved);
  await writeFile(f.file,bytes);
  const archive=await createOperationsService(f.options).init({preservePausedState:true});
  t.after(()=>archive.close());
  assert.equal(archive.timer,null);assert.equal(f.engine.listenerCount('event'),0);
  for(const name of ['restoreArchivedBlockedRuns','reconcileState','makeJob','withReadiness'])
    assert.equal(typeof archive[name],'undefined','legacy internal execution path is not inherited: '+name);
  assert.equal(f.inbox.listenerCount('updated'),0);assert.equal(f.engine.runtime.listenerCount('status'),0);
  f.engine.emit('event',{type:'run.updated',data:{settled:true}});f.inbox.emit('updated');
  f.engine.runtime.emit('status');archive.kick();archive.schedule();
  await archive.poll();await archive.pollImpl();await archive.pause('Maintenance');
  const value=archive.snapshot();
  assert.equal(value.retired,true);assert.equal(value.status.retired,true);
  assert.equal(value.status.enabled,0);assert.equal(value.status.queued,0);assert.equal(value.status.running,0);
  assert.equal(value.status.historical.enabled,1);assert.equal(value.status.historical.running,1);
  assert.equal(value.deployments[0].savedEnabled,true);assert.equal(value.deployments[0].enabled,false);
  assert.equal(value.deployments[0].savedNextAt,1);assert.equal(value.deployments[0].nextAt,null);
  assert.equal(archive.getJob('saved-job-1').status,'running');
  assert.equal(archive.getJob('saved-job-1').executionActive,false);
  assert.equal(archive.getJob('saved-job-1').attempts[0].runId,'saved-run-1');
  assert.equal(archive.hasPendingWork(),false);assert.equal(archive.nextDispatch(),null);
  assert.equal(JSON.stringify(value).includes('a'.repeat(64)),false,'saved webhook secret is not exposed');
  assert.deepEqual(f.calls,[]);
  assert.equal(await readFile(f.file,'utf8'),bytes);
  await archive.close();assert.equal(await readFile(f.file,'utf8'),bytes);
});

test('retired creation, edits, retries, webhook access and direct saves are rejected without changing history',async t=>{
  const f=await fixture(t),bytes=JSON.stringify(savedState(f.options));await writeFile(f.file,bytes);
  const archive=await createOperationsService(f.options).init();t.after(()=>archive.close());
  for(const [name,args] of [
    ['create',[{}]],['update',['saved-schedule',{}]],['remove',['saved-schedule',{}]],
    ['trigger',['saved-schedule',{}]],['resume',[{}]],['retryJob',['saved-job-3']],
    ['retryOutbound',['saved-job-3',{}]],['rotateWebhook',['saved-schedule']],
    ['getWebhook',['saved-schedule']],['previewSchedule',[{}]],['organizeSchedules',[{}]],
    ['acknowledgeResult',['saved-job-3',{}]],['save',[savedState(f.options)]],
    ['dispatch',['saved-job-0',0]],['startOutboundDue',[]],['deliverOutbound',['saved-job-3',new AbortController()]],
  ])await assert.rejects(Promise.resolve().then(()=>archive[name](...args)),
    error=>error.status===410&&error.code==='CRONJOBS_RETIRED'&&error.actionDispatched===false,name);
  assert.equal(archive.verifyWebhook('saved-schedule','a'.repeat(64)),false);
  assert.equal(await readFile(f.file,'utf8'),bytes);assert.deepEqual(f.calls,[]);
});

test('opening an absent archive creates no scheduler storage or parent directory',async t=>{
  const f=await fixture(t,{missing:true}),archive=await createOperationsService(f.options).init();
  assert.deepEqual(archive.snapshot().jobs,[]);assert.equal(archive.status().healthy,true);
  await archive.pause();await archive.close();
  await assert.rejects(stat(f.dataDir),error=>error.code==='ENOENT');assert.deepEqual(f.calls,[]);
});

test('damaged history remains unavailable and untouched even if an older backup exists',async t=>{
  const f=await fixture(t),bytes='{ invalid saved history';await writeFile(f.file,bytes);
  await writeFile(f.file+'.bak',JSON.stringify(savedState(f.options)));
  const archive=await createOperationsService(f.options).init();t.after(()=>archive.close());
  assert.equal(archive.status().healthy,false);assert.equal(archive.status().available,false);
  for(const read of [()=>archive.snapshot(),()=>archive.list(),()=>archive.getJob('saved-job-1')])
    assert.throws(read,error=>error.status===503&&error.code==='CRON_HISTORY_UNAVAILABLE');
  assert.equal(await readFile(f.file,'utf8'),bytes);assert.deepEqual(f.calls,[]);
});

test('production retirement route selection preserves archive reads and unrelated work',()=>{
  const operations={retired:true};
  for(const [url,method] of [['/api/operations','GET'],['/api/operations/jobs/a','GET'],
    ['/api/operations/deployments/a','GET'],['/api/conversations/a/goal','POST'],['/api/inbox','POST']])
    assert.equal(isRetiredCronRoute(operations,url,method),false,url);
  assert.equal(isRetiredCronRoute(operations,'/api/operations/deployments/a/webhook','GET'),true);
  assert.equal(isRetiredCronRoute(operations,'/hooks/a','POST'),true);
  assert.equal(isRetiredCronRoute({retired:false},'/api/operations/deployments','POST'),false);
});
