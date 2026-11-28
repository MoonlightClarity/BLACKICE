import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { TaskExternalContextStore } from '../lib/task-external-context.mjs';
import { toolResultEvent } from '../lib/tool-outcomes.mjs';
import { retainToolFailureHistory } from '../public/next/chat/tool-failure.mjs';
import { searchRunActivity, searchTaskFailures } from '../lib/run-activity-view.mjs';
import { projectTurnReceipts } from '../lib/turn-receipts.mjs';
import { recordConversationToolResult } from '../lib/conversation-tool-continuity.mjs';
import { attachWorkspaceCommandOutcome, readWorkspaceCommandOutcome } from '../lib/workspace-command-outcome.mjs';

const call={name:'relay_workspace',callId:'failure-call',arguments:{action:'run_js',script:'private call arguments are not delivered'}};
const result=(text,fields={})=>({success:false,code:'WORKSPACE_COMMAND_EXIT_NONZERO',actionDispatched:true,
  hostHandlerEntered:true,...fields,contentItems:[{type:'inputText',text}]});
async function fixture(t) {
  const dataDir=await mkdtemp(path.join(os.tmpdir(),'blackice-failure-context-'));
  t.after(()=>rm(dataDir,{recursive:true,force:true}));
  return {dataDir,store:new TaskExternalContextStore({dataDir,taskId:'failure-task'})};
}
async function complete(store,reference) {
  let offset=0,text='';
  for(let n=0;n<300;n++) {
    const page=await store.read({reference,offset,maxBytes:8192});
    text+=page.text;
    if(page.complete)return text;
    assert(page.nextOffset>offset);offset=page.nextOffset;
  }
  assert.fail('failure archive did not finish');
}
function assertOriginalFields(returned,original) {
  for(const key of Object.keys(original))assert.strictEqual(returned[key],original[key],key);
  assert.strictEqual(returned.contentItems,original.contentItems);
}

test('full failed text survives continuity eviction and reopening without changing delivered outcome',async t=>{
  const {dataDir,store}=await fixture(t);
  const text='TypeError: exact first failure\n'+'diagnostic 世界😀\n'.repeat(7000)+'LAST_DIAGNOSTIC';
  const original=result(text),before=structuredClone(original),beforeOutcome=toolResultEvent(call,original);
  const beforeKeys=Reflect.ownKeys(original),beforeDescriptors=Object.getOwnPropertyDescriptors(original);
  const returned=await store.archiveResult(call,original);
  assert.notStrictEqual(returned,original);
  assertOriginalFields(returned,original);
  assert.deepEqual(original,before);
  assert.deepEqual(Reflect.ownKeys(original),beforeKeys,'No hidden archive property may be attached to the source result.');
  assert.deepEqual(Object.getOwnPropertyDescriptors(original),beforeDescriptors);
  assert.deepEqual(JSON.parse(JSON.stringify(returned)).failureArchive,returned.failureArchive);
  assert.equal(Object.getOwnPropertyDescriptor(returned,'failureArchive').enumerable,true);
  assert.deepEqual(returned.failureArchive,{version:1,status:'retained',source:'task-external-context',
    taskId:'failure-task',reference:returned.failureArchive.reference,bytes:Buffer.byteLength(text),
    contentProjection:'redacted-text-only'});
  assert.equal(await readFile(store.file(returned.failureArchive.reference,'.txt'),'utf8'),text);
  const afterOutcome=toolResultEvent(call,returned);
  for(const key of ['operationKey','code','success','status','actionDispatched','hostHandlerEntered'])
    assert.deepEqual(afterOutcome[key],beforeOutcome[key],key);
  const run={id:'run',taskId:'failure-task',events:[]};
  recordConversationToolResult(run,'node',{call,result:returned});
  for(let i=0;i<40;i++)recordConversationToolResult(run,'node',{
    call:{name:'relay_workspace',callId:'later-'+i,arguments:{action:'read',path:'later-'+i}},
    result:{success:true,contentItems:[{type:'inputText',text:'later result '+i}]}});
  assert(run.toolContinuity.omittedRecords>0);
  assert(!run.toolContinuity.records.some(row=>row.callId===call.callId));
  const reopened=new TaskExternalContextStore({dataDir,taskId:'failure-task'});
  assert.equal(await complete(reopened,returned.failureArchive.reference),text);
  assert((await reopened.list()).items.some(row=>row.reference===returned.failureArchive.reference));
  assert(store.exposedReferences.has(returned.failureArchive.reference));
  const foreign=new TaskExternalContextStore({dataDir,taskId:'another-task'});
  await assert.rejects(foreign.read({reference:returned.failureArchive.reference}),{code:'CONTEXT_ARCHIVE_NOT_FOUND'});
});

for(const status of ['retained','omitted','unavailable']) {
  test('frozen failed result keeps serializable '+status+' archive metadata without hidden mutation',async t=>{
    const {store}=await fixture(t);
    const request=status==='omitted'?{name:'relay_credentials',arguments:{action:'read'}}:call;
    if(status==='unavailable')store.save=async()=>{throw Object.assign(Error('archive unavailable'),{code:'EACCES'});};
    const original=Object.freeze(result('TypeError: frozen failure diagnostic'));
    const beforeKeys=Reflect.ownKeys(original),beforeDescriptors=Object.getOwnPropertyDescriptors(original);
    const returned=await store.archiveResult(request,original);
    assert.notStrictEqual(returned,original,'Metadata requires an outer copy even when the source is frozen.');
    assertOriginalFields(returned,original);
    assert.deepEqual(Reflect.ownKeys(original),beforeKeys);
    assert.deepEqual(Object.getOwnPropertyDescriptors(original),beforeDescriptors);
    assert.equal(Object.hasOwn(original,'failureArchive'),false);
    assert.equal(returned.failureArchive.status,status);
    assert.equal(Object.getOwnPropertyDescriptor(returned,'failureArchive').enumerable,true);
    const serialized=JSON.parse(JSON.stringify(returned));
    assert.deepEqual(serialized.failureArchive,returned.failureArchive);
    assert.equal(serialized.success,false);assert.equal(serialized.code,original.code);
    assert.deepEqual(toolResultEvent(request,serialized).evidence.failureArchive,returned.failureArchive);
    if(status==='retained')assert.equal(await complete(store,returned.failureArchive.reference),original.contentItems[0].text);
    if(status==='unavailable')assert.equal(returned.failureArchive.code,'EACCES');
    if(status==='omitted')assert.equal(returned.failureArchive.reason,'sensitive-tool');
  });
}

test('semantic command failure keeps a true legacy wrapper true and every command byte intact',async t=>{
  const {store}=await fixture(t);
  const body={cwd:'C:\\work',exitCode:7,signal:null,timedOut:false,truncated:false,
    stdout:'original stdout '.repeat(3000),stderr:'TypeError: original failure',command:'node script.mjs'};
  const original=result(JSON.stringify(body),{success:true});
  assert.equal(toolResultEvent(call,original).success,false);
  const returned=await store.archiveResult(call,original);
  assertOriginalFields(returned,original);
  assert.equal(returned.success,true);
  assert.equal(returned.failureArchive.status,'retained');
  assert.equal(await complete(store,returned.failureArchive.reference),original.contentItems[0].text);
  assert.equal(toolResultEvent(call,returned).success,false);
  assert.equal(readWorkspaceCommandOutcome(call,returned),null,'No native execution provenance is invented.');
});

test('native command-close provenance remains bound to the exact first result and request',async t=>{
  const {store}=await fixture(t);
  const ran={cwd:'C:\\work',exitCode:1,signal:null,timedOut:false,truncated:false,
    stdout:'original stdout '.repeat(1500),stderr:'TypeError: close receipt'};
  const original=attachWorkspaceCommandOutcome(call,result(JSON.stringify(ran)),ran);
  const before=readWorkspaceCommandOutcome(call,original);
  assert(before);assert.equal(before.status,'exited');assert.equal(before.exitCode,1);
  const returned=await store.archiveResult(call,original);
  assertOriginalFields(returned,original);
  assert.strictEqual(returned.commandExecution,original.commandExecution);
  assert.deepEqual(readWorkspaceCommandOutcome(call,returned),before);
  assert.equal(await complete(store,returned.failureArchive.reference),original.contentItems[0].text);
});

test('sensitive failure tools are explicitly omitted before any storage call',async t=>{
  const {store}=await fixture(t);let saves=0;
  store.save=async()=>{saves++;throw Error('must not save sensitive text');};
  for(const name of ['relay_credentials','password_lookup','read_secret','relay_sign_in','relay_signin','relay_login','relay_otp']) {
    const original=result('private secret '+name);
    const returned=await store.archiveResult({name,arguments:{action:'read'}},original);
    assertOriginalFields(returned,original);
    assert.deepEqual(returned.failureArchive,{version:1,status:'omitted',source:'task-external-context',reason:'sensitive-tool'});
  }
  assert.equal(saves,0);assert.equal(store.exposedReferences.size,0);
});

test('nested browser observations are redacted before persistence and full original failure stays delivered',async t=>{
  const {store}=await fixture(t);
  const observation={tabId:'tab',documentId:'tab:9',url:'https://example.test',
    frames:[{frame:'main',elements:[
      {ref:'password',name:'Password',type:'password',value:'secret-password'},
      {ref:'otp',name:'One time verification code',type:'text',value:'secret-otp'},
      {ref:'name',name:'Name',type:'text',value:'ordinary-value'}]}]};
  const body={code:'BROWSER_TARGET_COVERED',inputDispatched:false,
    recovery:{observation},previousObservation:structuredClone(observation)};
  const raw=JSON.stringify(body),original=result(raw,{code:body.code,inputDispatched:false});
  const returned=await store.archiveResult({name:'relay_browser',arguments:{action:'click'}},original);
  assertOriginalFields(returned,original);
  const archived=await complete(store,returned.failureArchive.reference);
  assert(!archived.includes('secret-password'));assert(!archived.includes('secret-otp'));
  assert(archived.includes('ordinary-value'));
  const retained=JSON.parse(archived);
  assert.equal(retained.code,body.code);assert.equal(retained.inputDispatched,false);
  assert.equal(retained.recovery.observation.documentId,'tab:9');
  assert.equal(original.contentItems[0].text,raw);
});

test('only delivered redacted text is archived, without binary blocks or raw arguments',async t=>{
  const {store}=await fixture(t),original=result('FIRST\nembedded data:image/png;base64,QUJDRA== END');
  original.contentItems.push({type:'inputImage',imageUrl:'https://private.example/image'});
  original.contentItems.push({type:'inputText',text:'LAST'});
  const returned=await store.archiveResult(call,original);
  assertOriginalFields(returned,original);
  const archived=await complete(store,returned.failureArchive.reference);
  assert.equal(archived,'FIRST\nembedded [Binary data omitted] END\nLAST');
  assert(!archived.includes('private call arguments'));assert(!archived.includes('private.example'));
  assert.equal(returned.failureArchive.bytes,Buffer.byteLength(archived));
});

test('archive failures are visible metadata while original failure body and code remain authoritative',async t=>{
  const {store}=await fixture(t),original=result('original failed result');
  for(const [code,expected] of [['EIO','EIO'],['path-with-private-material','CONTEXT_ARCHIVE_UNAVAILABLE'],['PRIVATE_SECRET_CODE','CONTEXT_ARCHIVE_UNAVAILABLE'],[undefined,'CONTEXT_ARCHIVE_UNAVAILABLE']]) {
    store.save=async()=>{throw Object.assign(Error('private storage path'),{code});};
    const returned=await store.archiveResult(call,original);
    assertOriginalFields(returned,original);
    assert.deepEqual(returned.failureArchive,{version:1,status:'unavailable',source:'task-external-context',code:expected});
    assert(!JSON.stringify(returned.failureArchive).includes('private'));
  }
  assert.equal(store.exposedReferences.size,0);
});

test('malformed browser redaction fails closed without persisting unsafe diagnostic data',async t=>{
  const {store}=await fixture(t);let saves=0;
  store.save=async()=>{saves++;throw Error('must not reach storage');};
  const original=result(JSON.stringify({recovery:{observation:{frames:[{elements:{type:'password',value:'secret'}}]}}}));
  const returned=await store.archiveResult({name:'relay_browser',arguments:{action:'click'}},original);
  assertOriginalFields(returned,original);
  assert.equal(returned.failureArchive.status,'unavailable');
  assert.equal(returned.failureArchive.code,'CONTEXT_ARCHIVE_UNAVAILABLE');
  assert.equal(saves,0);
});

test('unknown wire outcomes and ordinary successful results are not reclassified as failed archives',async t=>{
  const {store}=await fixture(t);
  for(const success of [undefined,null,'false']) {
    const original=result('error-shaped text',{success,isError:true});
    assert.strictEqual(await store.archiveResult(call,original),original);
  }
  const successful={success:true,contentItems:[{type:'inputText',text:'A small successful result'}]};
  assert.strictEqual(await store.archiveResult({name:'relay_workspace',arguments:{action:'read'}},successful),successful);
  assert.equal((await store.list()).items.length,0);
});

test('an empty failed text result reports archive unavailability without changing the failure',async t=>{
  const {store}=await fixture(t),original=result('');
  const returned=await store.archiveResult(call,original);
  assertOriginalFields(returned,original);
  assert.equal(returned.failureArchive.status,'unavailable');
  assert.equal(returned.failureArchive.code,'CONTEXT_ARCHIVE_UNAVAILABLE');
  assert.equal((await store.list()).items.length,0);
});

test('actual retained failure text composes through persisted history and both receipt inspectors',async t=>{
  const {store}=await fixture(t),at='2026-11-28T11:00:00.000Z';
  const raw=JSON.stringify({exitCode:1,stdout:'PRIVATE_FULL_FAILURE_MARKER '.repeat(1500),stderr:'TypeError: exact diagnostic'});
  const original=result(raw),returned=await store.archiveResult(call,original),receipt=toolResultEvent(call,returned);
  assertOriginalFields(returned,original);
  assert.equal(receipt.success,false);assert.equal(receipt.code,original.code);
  assert.deepEqual(receipt.evidence.failureArchive,returned.failureArchive);
  const history=JSON.parse(JSON.stringify(retainToolFailureHistory(undefined,{
    runId:'retained-failure-run',nodeId:'agent',at,data:receipt})));
  const run={id:'retained-failure-run',taskId:store.taskId,nodes:{agent:{}},status:'completed',
    settled:true,updatedAt:at,events:[],eventRetention:{omittedEvents:2000},toolFailureHistory:history};
  const activity=JSON.parse(searchRunActivity(run,{view:'failures'}).items[0].text);
  const turn=projectTurnReceipts(run,{view:'failures'}).actions[0];
  const distinct=JSON.parse(searchRunActivity(run,{view:'failures',distinct:true}).items[0].text);
  const task=searchTaskFailures({rootId:store.taskId,runs:[run]},{distinct:true});
  const taskGroup=JSON.parse(task.items[0].text);
  for(const row of [activity,turn,distinct,taskGroup]) {
    assert.deepEqual(row.evidence.failureArchive,returned.failureArchive);
    assert(!JSON.stringify(row).includes('PRIVATE_FULL_FAILURE_MARKER'));
  }
  for(const row of [activity,turn]) {
    assert.equal(row.state,'failed');assert.equal(row.outcome,'failure');
    assert.equal(row.code,original.code);assert.equal(row.actionDispatched,true);
  }
  assert.equal(task.coverage.recordedFailures,1);
  assert.equal(task.occurrenceTotal,1);
  assert.equal(await complete(store,activity.evidence.failureArchive.reference),raw);
});
