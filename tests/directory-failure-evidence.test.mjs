import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {TaskActionDirectoryStore} from '../lib/task-action-directory-store.mjs';
import {handleTaskActionDirectoryHttp} from '../lib/task-action-directory-http.mjs';
import {planningReceiptEvidence} from '../lib/chat-planning-receipts.mjs';
import {nativeReceiptOperationId} from '../lib/operational-receipts.mjs';

const taskId = 'dir-failed-delivery', auth = {runId:'worker-run', nodeId:'worker'};
const control = {name:'relay_browser', callId:'attempt-1', arguments:{action:'click', ref:'PRIVATE_CONTROL'}};
const packet = body => ({type:'inputText', text:JSON.stringify(body)});
const uncertain = (callId, note = {}) => ({success:false, code:'ABORT_ERR', actionDispatched:true,
  contentItems:[packet({code:'ABORT_ERR', actionDispatched:true, echo:'PRIVATE_FORM_VALUE'}),
    packet({type:'operational.effect', source:'generic', enforcement:'observational-only', operationId:nativeReceiptOperationId(taskId, auth.runId, auth.nodeId, callId), ...note})]});

async function setup(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'blackice-directory-failure-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const store = new TaskActionDirectoryStore(dir);
  const ledger = await store.get(taskId, 'Check the saved result.');
  const model = (action, data) => ledger.handleModelTool({action, ...data},
    {...auth, expectedActionRevision:ledger.read().actionRevision});
  await model('plan', {actions:[{id:'check', objective:'Check one result.', dependsOn:[]}]});
  await model('focus', {id:'check'});
  return {dir, store, ledger};
}

test('failed post-dispatch return remains visible to a reopened Directory and resumed planner without blocking explicit new calls', async t => {
  const {dir, store, ledger} = await setup(t);
  let calls = 0;
  const run = c => ledger.execute(c, async call => {calls++;return uncertain(call.callId);}, auth);
  const {receiptId} = await run(control);
  const operationId = nativeReceiptOperationId(taskId, auth.runId, auth.nodeId, control.callId);
  await run({...control, callId:'attempt-2'});
  assert.equal(calls, 2, 'an independent receipt never overrides explicit native retry semantics');
  const latestFailure = ledger.read().receipts.at(-1).id;
  for (let i=0;i<33;i++) {
    await ledger.execute({name:'relay_browser', arguments:{action:'read'}}, async () => ({success:true}), {...auth, observationOnly:true});
  }
  await store.close();
  const reopened = new TaskActionDirectoryStore(dir);
  const resumed = await reopened.get(taskId);
  const runId = auth.runId;
  let publicState;
  const http = await handleTaskActionDirectoryHttp({
    req:{method:'GET', url:'/api/conversations/'+runId+'/action-directory?taskId='+taskId},
    pathname:'/api/conversations/'+runId+'/action-directory', res:{}, engine:{
      runs:new Map([[runId,{id:runId, taskId, input:'Check the result.', directoryActions:'on'}]]), actionDirectories:reopened,
    },
    json:(_res, status, value)=>{assert.equal(status,200);publicState=value.state;},
  });
  assert.equal(http, true);
  const row = publicState.receipts.find(r => r.id === receiptId);
  assert.deepEqual({state:row.state, success:row.success, code:row.code, dispatched:row.actionDispatched, failure:row.failure},
    {state:'returned', success:false, code:'ABORT_ERR', dispatched:true, failure:{kind:'uncertain_external_effect', nativeOperationId:operationId}});
  assert.doesNotMatch(JSON.stringify(row), /PRIVATE/);
  const view = resumed.promptView();
  assert.equal(view.receipts.find(r => r.id === latestFailure).failure.kind, 'uncertain_external_effect');
  const planning = planningReceiptEvidence({...publicState, taskId});
  assert.deepEqual(planning.receipts.find(r => r.id === latestFailure).failure, view.receipts.find(r => r.id === latestFailure).failure);
  assert.deepEqual(resumed.finalStatus().unknown, [], 'snapshot delivery is settled and guidance never creates a permanent hold');
  await reopened.close();
});

test('phase evidence, known pre-dispatch failure and observation-only results stay distinct', async t => {
  const {store, ledger} = await setup(t);
  const capture = async (call, result, ctx=auth) => {
    const {receiptId} = await ledger.execute(call, async()=>result, ctx);
    return ledger.read().receipts.find(r=>r.id===receiptId);
  };
  const body = {code:'BROWSER_REF_STALE', inputDispatched:false, pointerStage:'pre-pointer-identity', private:'PRIVATE_FORM_VALUE'};
  const before = await capture(control, {success:false, code:body.code, contentItems:[packet(body)]});
  assert.deepEqual(before.failure, {kind:'recoverable_no_input', inputDispatched:false, pointerStage:'pre-pointer-identity'});
  assert.equal(before.actionDispatched, undefined, 'no pointer input does not establish that preparation had no effect');
  const denied = await capture(control, {success:false, code:'PRECONDITION_FAILED', actionDispatched:false, contentItems:[]});
  assert.equal(denied.actionDispatched,false);
  assert.equal(denied.failure.kind,'recoverable_no_dispatch');
  const fresh = await capture(control, uncertain('wrong-call-id'));
  assert.equal(fresh.failure.nativeOperationId,undefined);
  const remote = await capture({...control,namespace:'remote'}, {success:false,contentItems:[packet(body),packet({type:'operational.effect',operationId:'native:'+'0'.repeat(40)})]});
  assert.deepEqual(remote.failure,{kind:'uncertain_external_effect'});
  const read = await capture({name:'relay_context_page',arguments:{action:'form_fields'}}, {success:false, code:'CONTEXT_ARCHIVE_NOT_FOUND'}, {...auth,observationOnly:true});
  assert.equal(read.failure,undefined);
  await assert.rejects(ledger.execute(control, async()=>{throw Object.assign(Error('PRIVATE_FORM_VALUE'),{code:'BROWSER_REF_STALE', actionDispatched:false, inputDispatched:false, pointerStage:'pre-pointer-identity'});}, auth), {code:'BROWSER_REF_STALE'});
  assert.deepEqual(ledger.read().receipts.at(-1).failure,{kind:'recoverable_no_dispatch',inputDispatched:false,pointerStage:'pre-pointer-identity'});
  await assert.rejects(ledger.execute(control,async()=>{throw Object.assign(Error('PRIVATE_FORM_VALUE'),{code:'ABORT_ERR',actionDispatched:true});},auth),{code:'ABORT_ERR'});
  const interrupted=ledger.read().receipts.at(-1);
  assert.equal(interrupted.state,'unknown');
  assert.equal(interrupted.failure.kind,'uncertain_external_effect');
  assert.deepEqual(ledger.finalStatus().unknown,[interrupted.id]);
  assert.doesNotMatch(JSON.stringify(ledger.read().receipts),/PRIVATE/);
  await store.close();
});

test('ordinary Directory worker receives the native failed-edit facts when it reads its outline', async t => {
  const {EventEmitter} = await import('node:events');
  const {HarnessEngine} = await import('../lib/engine.mjs');
  const root = await mkdtemp(path.join(tmpdir(),'blackice-worker-failed-edit-'));
  const original = {tabId:'fixture-tab', documentId:'fixture-document', url:'https://example.test/form'};
  let tab, workerEvidence;
  const browser = {status:()=>({available:true, contained:true,tabs:tab?[tab]:[]}), async perform(args, {owner}) {
    if (args.action === 'open') return tab = {...original,owner};
    const page={...tab, frames:[{frameId:'main',elements:[{ref:'name',role:'textbox',name:'Example'}]}]};
    if (args.action === 'fill') return {...page, success:false,code:'BROWSER_FIELD_VALUE_DIFFERENT',fieldValueState:'different',actionDispatched:true,inputDispatched:true};
    return page;
  }};
  class Runtime extends EventEmitter {
    status(){return {connected:true,authenticated:true,models:[{id:'fixture',supportsTools:true}]};}
    async runAgent(options) {
      const call = (name,args,id) => options.onToolCall({name,arguments:args,callId:id});
      const dir = (action,data={}) => call('relay_directory_action',{action,...data},'directory-'+action);
      assert.equal((await dir('plan',{actions:[{id:'edit',objective:'Edit the fixture field',dependsOn:[]}]})).success,true);
      assert.equal((await dir('focus',{id:'edit'})).success,true);
      assert.equal((await call('relay_browser',{action:'open',url:original.url},'open')).success,true);
      const failed = await call('relay_browser',{action:'fill',tabId:original.tabId,expectedDocumentId:original.documentId,
        expectedUrl:original.url,ref:'name',text:'PRIVATE_ENTERED_TEXT'},'controlled-edit');
      assert.equal(failed.code,'BROWSER_FIELD_VALUE_DIFFERENT');
      const read = await dir('read');
      const state=JSON.parse(read.contentItems[0].text);
      workerEvidence=state.receipts.find(row=>row.code===failed.code);
      return {output:'The fixture did not retain the entered text.'};
    }
  }
  const engine=await new HarnessEngine({experimentalChatControllers:true,runtime:new Runtime(),dataDir:root,defaultCwd:root,browser}).init();
  t.after(async()=>{await engine.close();await rm(root,{recursive:true,force:true});});
  const workflow={name:'Directory receipt',nodes:[{id:'i',type:'input'},{id:'a',type:'agent',name:'Worker',model:'fixture',prompt:'Read the receipt.'},{id:'o',type:'output'}],
    edges:[{source:'i',target:'a'},{source:'a',target:'o'}],settings:{maxParallel:1,planningMode:'off'}};
  const run=engine.startRun({workflow,input:{task:'Edit the controlled fixture field',directoryActions:'on'}});
  await engine.executions.get(run.id);
  assert.ok(workerEvidence,engine.getRun(run.id).error);
  assert.equal(workerEvidence.state,'returned');
  assert.equal(workerEvidence.actionDispatched,true);
  assert.equal(workerEvidence.failure.inputDispatched,true);
  assert.equal(workerEvidence.failure.fieldValueState,'different');
  assert.doesNotMatch(JSON.stringify(workerEvidence),/PRIVATE_ENTERED_TEXT/);
});
