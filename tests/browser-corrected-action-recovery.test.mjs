import test from 'node:test';
import assert from 'node:assert/strict';
import {BrowserWorkspace,createBrowserToolHandler} from '../lib/browser.mjs';
import {toolResultEvent} from '../lib/tool-outcomes.mjs';
import {createToolFailureHistory,retainToolFailureHistory,archivedToolFailureHistory,
  projectToolFailureHistory} from '../public/next/chat/tool-failure.mjs';
import {searchTaskFailures} from '../lib/run-activity-view.mjs';

const owner={taskId:'composed-task',runId:'turn-a',nodeId:'agent'};
const url='https://example.test/form';
const privateText='COMPOSED_PRIVATE_INPUT_SENTINEL';
const body=result=>JSON.parse(result.contentItems[0].text);
const call=(id,extra={})=>({name:'relay_browser',callId:id,
  arguments:{action:'type',browser:'relay',tabId:'one',text:privateText,...extra}});
const stamp=n=>new Date(Date.UTC(2026,10,29,23,22,n)).toISOString();
const event=(n,c,result,runId)=>({at:stamp(n),nodeId:owner.nodeId,runId,
  data:toolResultEvent(c,result)});
const persisted=history=>archivedToolFailureHistory(JSON.parse(JSON.stringify(
  projectToolFailureHistory(history))));
const run=(id,history)=>({id,taskId:owner.taskId,updatedAt:stamp(59),
  nodes:{agent:{}},events:[],toolFailureHistory:persisted(history)});

function fixture(t){
  const calls=[],tab={tabId:'one',url,documentId:'one:1',contained:true,owner};
  const browser=new BrowserWorkspace({driver:{
    status:()=>({available:true,contained:true,activeTab:'one',tabs:[tab]}),
    perform:async args=>{
      calls.push(args);
      assert.equal(args.tabId,tab.tabId);
      if(args.action==='type'){
        assert.equal(args.expectedUrl,tab.url);
        assert.equal(args.expectedDocumentId,tab.documentId);
        return {tabId:tab.tabId,url:tab.url,documentId:tab.documentId,
          receipt:{typed:true,characters:args.text.length,input:'browser protocol'}};
      }
      return {tabId:tab.tabId,url:tab.url,documentId:tab.documentId,
        frames:[{frame:'main',observation:'content-observed',
          elements:[{ref:'name-field',tag:'input',type:'text',name:'Name'}]}]};
    }
  }});
  t.after(()=>browser.close());
  const handler=createBrowserToolHandler({browser,owner});
  return {browser,handler,calls,tab,
    continuation:()=>createBrowserToolHandler({browser,owner:{...owner,runId:'turn-b'}})};
}

async function selected(f){
  const selected=await f.handler({name:'relay_browser',callId:'select-field',
    arguments:{action:'click',browser:'relay',tabId:'one',ref:'name-field'}});
  assert.equal(selected.success,true);
  return body(selected).observationReceipt;
}
function projectPair(original,success){
  const before=retainToolFailureHistory(createToolFailureHistory(),original);
  const after=retainToolFailureHistory(createToolFailureHistory(),success);
  const first=run('turn-a',before),next=run('turn-b',after);
  const family={rootId:owner.taskId,runs:[next,first]};
  const grouped=searchTaskFailures(family,{distinct:true});
  return {before,after,first,next,family,grouped,
    group:JSON.parse(grouped.items[0].text),
    individual:JSON.parse(searchTaskFailures(family).items[0].text)};
}

test('real corrected browser input remains a failed attempt and records its successful continuation after persistence',async t=>{
  for(const missing of ['identity','receipt']){
    const f=fixture(t),token=await selected(f);
    const original=call('failed-'+missing,missing==='receipt'
      ?{expectedUrl:url,expectedDocumentId:f.tab.documentId}:{});
    const failure=await f.handler(original);
    assert.equal(failure.success,false);
    assert.equal(failure.code,missing==='receipt'?'BROWSER_REOBSERVE_REQUIRED':'BROWSER_VALIDATION');
    assert.equal(failure.actionDispatched,false);
    assert.equal(failure.inputDispatched,false);
    const recovery=body(failure).recovery;
    assert.equal(recovery.argumentPatch.observationReceipt,token);
    assert.equal(recovery.replayOriginal,false);
    assert.doesNotMatch(JSON.stringify(failure),/COMPOSED_PRIVATE_INPUT_SENTINEL/);

    const corrected={...original,callId:'corrected-'+missing,
      arguments:{...original.arguments,...recovery.argumentPatch}};
    const result=await f.continuation()(corrected);
    assert.equal(result.success,true);
    assert.deepEqual(result.browserRecovery,{version:1,matchBasis:'host-bound-corrected-call',
      recoveredCallIds:[original.callId]});
    assert.equal(body(result).browserRecovery,undefined);
    assert.equal(f.calls.filter(x=>x.action==='type').length,1,'exactly one physical input dispatch');
    const failedEvent=event(1,original,failure,'turn-a');
    const successEvent=event(2,corrected,result,'turn-b');
    assert.notEqual(failedEvent.data.operationKey,successEvent.data.operationKey);

    const p=projectPair(failedEvent,successEvent);
    assert.equal(p.grouped.coverage.recordedFailures,1);
    assert.equal(p.group.count,1);
    assert.equal(p.group.followedByMatchingToolSuccess,0);
    assert.equal(p.group.withoutRecordedMatchingSuccess,1);
    assert.equal(p.group.followedByCorrectedCallSuccess,1);
    assert.equal(p.group.withoutRecordedRecovery,0);
    assert.equal(p.individual.state,'failed');
    assert.equal(p.individual.outcome,'failure');
    assert.equal(p.individual.recovery.correctedCallSuccess.successCallId,corrected.callId);
    assert.equal(p.individual.recovery.correctedCallSuccess.successRunId,'turn-b');
    assert.equal(p.first.toolFailureHistory.receipts[0].correctedRecovery,undefined,
      'read reconciliation preserves the archived failed receipt');
    assert.equal(p.next.toolFailureHistory.total,0);
    assert.equal(p.next.toolFailureHistory.correctedCallSuccesses.length,1);
    assert.doesNotMatch(JSON.stringify([p.first,p.next,p.grouped]),
      /COMPOSED_PRIVATE_INPUT_SENTINEL|obs-[a-f0-9-]{36}/);
    assert.deepEqual(searchTaskFailures(p.family,{distinct:true}),p.grouped);
  }
});

test('successful different input cannot resolve a failed input through the composed reporting path',async t=>{
  const f=fixture(t);await selected(f);
  const original=call('failed-original');
  const failure=await f.handler(original);
  const corrected={...original,callId:'different-input',
    arguments:{...original.arguments,...body(failure).recovery.argumentPatch,text:'different value'}};
  const result=await f.continuation()(corrected);
  assert.equal(result.success,true);
  assert.equal(result.browserRecovery,undefined);
  const p=projectPair(event(1,original,failure,'turn-a'),event(2,corrected,result,'turn-b'));
  assert.equal(p.group.count,1);
  assert.equal(p.group.followedByCorrectedCallSuccess,0);
  assert.equal(p.group.withoutRecordedRecovery,1);
  assert.equal(p.individual.recovery.correctedCallSuccess,undefined);
});

test('a new document observation invalidates the old correction before successful input',async t=>{
  const f=fixture(t);await selected(f);
  const original=call('failed-old-page');
  const failure=await f.handler(original);
  f.tab.documentId='one:2';
  const handler=f.continuation();
  const observation=await handler({name:'relay_browser',callId:'observe-new-page',
    arguments:{action:'snapshot',browser:'relay',tabId:'one'}});
  assert.equal(observation.success,true);
  const corrected=call('new-page-input',{expectedUrl:url,expectedDocumentId:f.tab.documentId,
    observationReceipt:body(observation).observationReceipt});
  const result=await handler(corrected);
  assert.equal(result.success,true);
  assert.equal(result.browserRecovery,undefined);
  const p=projectPair(event(1,original,failure,'turn-a'),event(2,corrected,result,'turn-b'));
  assert.equal(p.group.followedByCorrectedCallSuccess,0);
  assert.equal(p.group.withoutRecordedRecovery,1);
});
