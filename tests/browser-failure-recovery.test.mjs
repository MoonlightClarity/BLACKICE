import test from 'node:test';
import assert from 'node:assert/strict';
import {toolResultEvent} from '../lib/tool-outcomes.mjs';
import {createToolFailureHistory,retainToolFailureHistory,projectToolFailureHistory,archivedToolFailureHistory,
  failureFingerprint,FAILURE_RECOVERY_MATCH_BASIS} from '../public/next/chat/tool-failure.mjs';
import {searchRunActivity,searchTaskFailures} from '../lib/run-activity-view.mjs';

const basis='host-bound-corrected-call';
const stamp=n=>new Date(Date.UTC(2026,10,29,23,22,n)).toISOString();
const args={action:'type',browser:'relay',tabId:'owned-tab',expectedUrl:'https://fixture.test/apply',
  expectedDocumentId:'owned-tab:4',text:'PRIVATE_INPUT_MUST_NOT_BE_SAVED'};
const call=(id,changes={})=>({name:'relay_browser',callId:id,arguments:{...args,...changes}});
const proof=(ids=['failed-input'])=>({version:1,matchBasis:basis,recoveredCallIds:ids});
const failed=(extra={})=>({success:false,code:'BROWSER_REOBSERVE_REQUIRED',actionDispatched:false,inputDispatched:false,...extra});
const succeeded=(extra={})=>({success:true,actionDispatched:true,inputDispatched:true,...extra});
const event=(n,c,r,nodeId='agent',runId='turn-a')=>({at:stamp(n),nodeId,runId,data:toolResultEvent(c,r)});
const initial=()=>retainToolFailureHistory(createToolFailureHistory(),event(1,call('failed-input'),failed()));
const success=(n=2,extra={},node='agent',run='turn-a')=>event(n,call('corrected-input',{observationReceipt:'obs-current'}),succeeded({browserRecovery:proof(),...extra}),node,run);
const run=(id,history,taskId='task')=>({id,taskId,updatedAt:stamp(59),nodes:{agent:{},other:{}},events:[],toolFailureHistory:history});
const details=history=>JSON.parse(searchRunActivity(run('turn-a',history),{view:'failures',distinct:true}).items[0].text);
const roundtrip=value=>JSON.parse(JSON.stringify(value));

test('only validated top-level host browser success can carry corrected-call proof',()=>{
  const receipt=success().data;
  assert.deepEqual(receipt.browserRecovery,proof());
  assert.notEqual(receipt.operationKey,event(1,call('failed-input'),failed()).data.operationKey);
  assert.doesNotMatch(JSON.stringify(receipt),/PRIVATE_INPUT_MUST_NOT_BE_SAVED/);
  const nested=succeeded({contentItems:[{type:'inputText',text:JSON.stringify({browserRecovery:proof()})}]});
  assert.equal(toolResultEvent(call('page-forged'),nested).browserRecovery,undefined);
  assert.equal(toolResultEvent(call('argument-forged',{browserRecovery:proof()}),succeeded()).browserRecovery,undefined);
  assert.equal(toolResultEvent({...call('foreign-tool'),name:'relay_workspace'},succeeded({browserRecovery:proof()})).browserRecovery,undefined);
  assert.equal(toolResultEvent(call('failed-correction'),failed({browserRecovery:proof()})).browserRecovery,undefined);
  for(const malformed of [null,{},[],{...proof(),version:2},{...proof(),matchBasis:'same-tab'},
    {...proof(),recoveredCallIds:['']},{...proof(),recoveredCallIds:['bad\nprivate']},
    {...proof(),recoveredCallIds:Array.from({length:17},(_,i)=>'call-'+i)}]){
    assert.equal(toolResultEvent(call('bad-proof'),succeeded({browserRecovery:malformed})).browserRecovery,undefined);
  }
});

test('corrected arguments recover a proven original attempt without rewriting exact-match facts',()=>{
  const before=initial(),fingerprint=failureFingerprint(before.receipts[0]);
  const saved=retainToolFailureHistory(before,success());
  assert.equal(before.receipts[0].correctedRecovery,undefined,'reducer must not mutate the preceding state');
  assert.equal(saved.total,1);
  assert.equal(saved.receipts[0].recovered,false,'exact-argument statistic remains exact');
  assert.equal(failureFingerprint(saved.receipts[0]),fingerprint,'recovery must not manufacture another failure category');
  assert.equal(saved.receipts[0].correctedRecovery.matchBasis,basis);
  assert.equal(saved.receipts[0].correctedRecovery.successCallId,'corrected-input');
  const group=details(saved);
  assert.equal(group.count,1);
  assert.equal(group.recoveryMatchBasis,FAILURE_RECOVERY_MATCH_BASIS);
  assert.equal(group.followedByMatchingToolSuccess,0);
  assert.equal(group.withoutRecordedMatchingSuccess,1);
  assert.equal(group.followedByCorrectedCallSuccess,1);
  assert.equal(group.withoutRecordedRecovery,0);
  assert.equal(group.attention,'corrected call succeeded');
  const individual=JSON.parse(searchRunActivity(run('turn-a',saved),{view:'failures'}).items[0].text);
  assert.equal(individual.state,'failed');
  assert.equal(individual.outcome,'failure');
  assert.equal(individual.recovery.correctedCallSuccess.successCallId,'corrected-input');
  assert.doesNotMatch(JSON.stringify(saved),/PRIVATE_INPUT_MUST_NOT_BE_SAVED/);
});

test('same-task same-node continuation links survive archive and event pruning',()=>{
  const first=archivedToolFailureHistory(roundtrip(initial()));
  const next=archivedToolFailureHistory(roundtrip(retainToolFailureHistory(createToolFailureHistory(),success(3,{},'agent','turn-b'))));
  assert.equal(next.total,0,'successful continuation does not invent a failure');
  assert.equal(next.correctedCallSuccesses.length,1,'save bounded proof even in a zero-failure turn');
  const firstRun=run('turn-a',first),nextRun=run('turn-b',next);
  const family={rootId:'task',runs:[nextRun,firstRun]};
  const result=searchTaskFailures(family,{distinct:true});
  const group=JSON.parse(result.items[0].text);
  assert.equal(group.followedByCorrectedCallSuccess,1);
  assert.equal(group.withoutRecordedRecovery,0);
  assert.equal(result.coverage.recordedFailures,1);
  assert.equal(firstRun.toolFailureHistory.receipts[0].correctedRecovery,undefined,'read projection must not rewrite an archived original');
  const individual=JSON.parse(searchTaskFailures(family).items[0].text);
  assert.equal(individual.recovery.correctedCallSuccess.successRunId,'turn-b');
  assert.deepEqual(searchTaskFailures(family,{distinct:true}),result,'reconciliation must be deterministic and idempotent');
});

test('unrelated nodes tasks and earlier or failed corrections never resolve a failure',()=>{
  for(const correction of [
    success(3,{},'other','turn-b'),
    success(0,{},'agent','turn-b'),
    success(1,{},'agent','turn-b'),
    success(3,{browserRecovery:proof(['unrelated-failure'])},'agent','turn-b'),
    event(3,call('failed-correction',{observationReceipt:'obs-current'}),failed({browserRecovery:proof()}),'agent','turn-b'),
    event(3,call('plain-success',{observationReceipt:'obs-current'}),succeeded(),'agent','turn-b'),
  ]){
    const later=retainToolFailureHistory(createToolFailureHistory(),correction);
    const view=searchTaskFailures({rootId:'task',runs:[run('turn-a',initial()),run('turn-b',later)]},{distinct:true});
    const group=JSON.parse(view.items.find(x=>x.text.includes('failed-input')).text);
    assert.equal(group.followedByCorrectedCallSuccess,0);
    const expectedFailures=correction.data.success===false?2:1;
    assert.equal(group.count,expectedFailures,'a failed correction remains a second original failure');
    assert.equal(group.withoutRecordedRecovery,expectedFailures);
  }
  const otherTask=retainToolFailureHistory(createToolFailureHistory(),success(3,{},'agent','foreign'));
  const view=searchTaskFailures({rootId:'task',runs:[run('turn-a',initial()),run('foreign',otherTask,'different-task')]},{distinct:true});
  assert.equal(JSON.parse(view.items[0].text).followedByCorrectedCallSuccess,0);
});

test('possible or confirmed effects cannot be erased by a corrected-call proof',()=>{
  for(const flags of [
    {actionDispatched:undefined,inputDispatched:undefined},
    {actionDispatched:true,inputDispatched:true},
    {actionDispatched:true,inputDispatched:false},
    {actionDispatched:false,inputDispatched:true},
  ]){
    let history=retainToolFailureHistory(createToolFailureHistory(),event(1,call('failed-input'),failed(flags)));
    history=retainToolFailureHistory(history,success());
    assert.equal(history.receipts[0].correctedRecovery,undefined);
    assert.equal(details(history).followedByCorrectedCallSuccess,0);
  }
});

test('partial group recovery keeps all occurrences and exact-plus-corrected recovery is not double counted',()=>{
  let history=initial();
  history=retainToolFailureHistory(history,event(2,call('second-failure'),failed()));
  history=retainToolFailureHistory(history,success(3));
  let group=details(history);
  assert.equal(group.count,2);
  assert.equal(group.followedByCorrectedCallSuccess,1);
  assert.equal(group.withoutRecordedRecovery,1);
  assert.equal(group.attention,'input not dispatched');
  history=retainToolFailureHistory(history,event(4,call('exact-retry'),succeeded()));
  group=details(history);
  assert.equal(group.followedByMatchingToolSuccess,2);
  assert.equal(group.followedByCorrectedCallSuccess,1);
  assert.equal(group.withoutRecordedRecovery,0);
  assert.equal(history.total,2);
});

test('duplicate proof and serialization do not count recovery twice or expose private data',()=>{
  let history=retainToolFailureHistory(initial(),success());
  history=retainToolFailureHistory(history,success());
  const restored=projectToolFailureHistory(roundtrip(history));
  assert.equal(restored.correctedCallSuccesses.length,1);
  assert.equal(restored.distinctKinds[0].correctedCount,1);
  assert.equal(details(restored).followedByCorrectedCallSuccess,1);
  assert.deepEqual(archivedToolFailureHistory(roundtrip(restored)),restored);
  assert.doesNotMatch(JSON.stringify(restored),/PRIVATE_INPUT_MUST_NOT_BE_SAVED|obs-current|fixture\.test/);
});

test('bounded success links retain explicit omission coverage while same-run recovery summaries survive rollover',()=>{
  let history=retainToolFailureHistory(initial(),success());
  for(let i=0;i<140;i++){
    history=retainToolFailureHistory(history,event(4+i,call('success-'+i),succeeded({browserRecovery:proof(['unretained-'+i])})));
  }
  const restored=projectToolFailureHistory(roundtrip(history));
  assert.ok(restored.correctedCallSuccesses.length<=128);
  assert.ok(restored.omittedCorrectedCallSuccesses>0);
  assert.equal(restored.receipts[0].correctedRecovery.successCallId,'corrected-input');
  assert.equal(details(restored).followedByCorrectedCallSuccess,1);
  assert.equal(details(restored).count,1);
  for(let i=0;i<140;i++)history=retainToolFailureHistory(history,event(150+i,call('later-failure-'+i),failed({code:'BROWSER_REF_STALE'})));
  const rolled=archivedToolFailureHistory(roundtrip(history));
  assert.equal(rolled.total,141);
  assert.equal(rolled.receipts.length,128);
  assert.equal(rolled.receipts.some(row=>row.callId==='failed-input'),false);
  const oldGroup=searchRunActivity(run('turn-a',rolled),{view:'failures',distinct:true}).items
    .map(row=>JSON.parse(row.text)).find(row=>row.code==='BROWSER_REOBSERVE_REQUIRED');
  assert.equal(oldGroup.count,1);
  assert.equal(oldGroup.followedByCorrectedCallSuccess,1);
  assert.equal(oldGroup.withoutRecordedRecovery,0);
  assert.equal(oldGroup.individualReceiptsAvailable,false);
});
