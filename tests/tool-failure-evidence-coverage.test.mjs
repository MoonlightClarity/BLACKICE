import test from 'node:test';
import assert from 'node:assert/strict';
import { toolResultEvent } from '../lib/tool-outcomes.mjs';
import { createToolFailureHistory, retainToolFailureHistory, projectToolFailureHistory, archivedToolFailureHistory,
  projectFailureEvidence, failureFingerprint, FAILURE_RECOVERY_MATCH_BASIS } from '../public/next/chat/tool-failure.mjs';
import { searchRunActivity, searchTaskFailures } from '../lib/run-activity-view.mjs';
import { projectTurnReceipts } from '../lib/turn-receipts.mjs';

const at='2026-11-28T11:00:00.000Z';
const call=(id='one',script='throw new TypeError(1)')=>({name:'relay_workspace',callId:id,arguments:{action:'run_js',script}});
const result=(extra={})=>({success:false,code:'WORKSPACE_COMMAND_EXIT_NONZERO',
  contentItems:[{type:'inputText',text:JSON.stringify({exitCode:1,error:'script failed'})}],...extra});
const event=(c,r)=>({runId:'run-a',nodeId:'agent',at,data:toolResultEvent(c,r)});
const run=history=>({id:'run-a',taskId:'task-a',nodes:{agent:{}},status:'completed',settled:true,
  updatedAt:at,events:[],eventRetention:{omittedEvents:2000},toolFailureHistory:history});
const archive=(reference='11111111-1111-4111-8111-111111111111')=>({version:1,status:'retained',
  source:'task-external-context',taskId:'task-a',reference,bytes:120,contentProjection:'redacted-text-only'});
const reload=value=>JSON.parse(JSON.stringify(value));

test('a modern zero-failure turn retains explicit coverage after persistence and event pruning',()=>{
  const success=event(call(),{success:true,contentItems:[{type:'inputText',text:'{}'}]});
  const initial=createToolFailureHistory();
  const saved=retainToolFailureHistory(initial,success);
  assert.notEqual(createToolFailureHistory().receipts,initial.receipts);
  assert.equal(saved.total,0);
  assert.deepEqual(saved.receipts,[]);
  assert.deepEqual(saved.distinctKinds,[]);
  assert.deepEqual(projectToolFailureHistory(reload(saved)),saved);
  assert.deepEqual(archivedToolFailureHistory(reload(saved)),saved);
  const value=run(saved);
  const task=searchTaskFailures({rootId:'task-a',runs:[value]},{distinct:true});
  assert.equal(task.coverage.recordedFailures,0);
  assert.equal(task.coverage.omittedFailures,0);
  assert.equal(task.groupCount,0);
  assert.doesNotMatch(task.coverage.details,/no saved failure history|legacy/i);
  const turn=projectTurnReceipts(value,{view:'failures'});
  assert.equal(turn.coverage.failureTotal,0);
  assert.equal(turn.coverage.omittedFailures,0);
  assert.equal(turn.actions.length,0);
});

test('absence and unknown outcomes do not manufacture zero-failure recording',()=>{
  assert.equal(projectToolFailureHistory(undefined),null);
  assert.equal(retainToolFailureHistory(undefined,event(call(),{success:true,contentItems:[]})),undefined);
  assert.equal(projectToolFailureHistory({version:1,total:0,receipts:[]}),null);
  assert.equal(retainToolFailureHistory(undefined,{nodeId:'agent',data:{type:'tool.result',tool:'relay_workspace'}}),undefined);
  assert.equal(retainToolFailureHistory(undefined,{nodeId:'agent',data:{type:'tool.result',tool:'relay_workspace',success:'true'}}),undefined);
  const task=searchTaskFailures({rootId:'task-a',runs:[run(undefined)]},{distinct:true});
  assert.match(task.coverage.details,/no saved failure history/);
  assert.doesNotMatch(task.coverage.details,/legacy/);
});

test('a resumed unrecorded history preserves unknown earlier coverage after new failures and exact success',()=>{
  let saved=retainToolFailureHistory(undefined,event(call('legacy-failure'),result()));
  assert.equal(saved.total,1);
  assert.equal(saved.unrecordedPrior,true);
  saved=retainToolFailureHistory(reload(saved),event(call('later-failure','different()'),result()));
  saved=retainToolFailureHistory(reload(saved),event(call('exact-success'),{success:true,contentItems:[]}));
  assert.equal(saved.total,2);
  assert.equal(saved.receipts[0].recovered,true);
  assert.equal(saved.unrecordedPrior,true);
  const projected=projectToolFailureHistory(reload(saved));
  assert.equal(projected.unrecordedPrior,true);
  assert.equal(archivedToolFailureHistory(reload(saved)).unrecordedPrior,true);
  const value=run(projected);
  const task=searchTaskFailures({rootId:'task-a',runs:[value]},{distinct:true});
  assert.equal(task.coverage.recordedFailures,2);
  assert.equal(task.coverage.unrecordedPriorTurns,1);
  assert.match(task.coverage.details,/unknown earlier coverage/);
  const activity=searchRunActivity(value,{view:'failures',distinct:true});
  assert.equal(activity.coverage.unrecordedPrior,true);
  assert.match(activity.coverage.details,/Earlier failure coverage is unknown/);
  const turn=projectTurnReceipts(value,{view:'failures'});
  assert.equal(turn.coverage.unrecordedPrior,true);
  assert.equal(turn.coverage.failureTotal,2);
  assert.match(turn.coverage.reason,/Earlier failure coverage is unknown/);
  const modern=retainToolFailureHistory(createToolFailureHistory(),event(call(),result()));
  assert.notEqual(modern.unrecordedPrior,true);
  assert.equal(searchRunActivity(run(modern),{view:'failures'}).coverage.unrecordedPrior,false);
});

test('known missing failure counts remain visible when every individual row is unavailable',()=>{
  const saved={version:1,total:4,omitted:4,receipts:[],distinctKinds:[],distinctOverflow:0};
  const task=searchTaskFailures({rootId:'task-a',runs:[run(reload(saved))]},{distinct:true});
  assert.equal(task.coverage.recordedFailures,4);
  assert.equal(task.coverage.omittedFailures,4);
  assert.equal(task.coverage.missingSummary,4);
  assert.equal(projectTurnReceipts(run(saved),{view:'failures'}).coverage.failureTotal,4);
});

test('an original failure stays failed after an exact later success in both inspectors',()=>{
  let saved=retainToolFailureHistory(undefined,event(call('failed'),result({actionDispatched:false})));
  const different=event(call('different','console.log(2)'),{success:true,contentItems:[{type:'inputText',text:'{}'}]});
  saved=retainToolFailureHistory(saved,different);
  assert.equal(saved.receipts[0].recovered,false);
  saved=retainToolFailureHistory(saved,event(call('retry'),{success:true,contentItems:[{type:'inputText',text:'{}'}]}));
  assert.equal(saved.total,1);
  assert.equal(saved.receipts[0].recovered,true);
  const activity=JSON.parse(searchRunActivity(run(saved),{view:'failures'}).items[0].text);
  const turn=projectTurnReceipts(run(saved),{view:'failures'}).actions[0];
  for(const value of [activity,turn]){
    assert.equal(value.state,'failed');
    assert.equal(value.outcome,'failure');
    assert.deepEqual(value.recovery,{matchBasis:FAILURE_RECOVERY_MATCH_BASIS,matchingSuccessRecorded:true});
    assert.equal(value.actionDispatched,false);
  }
  const group=JSON.parse(searchRunActivity(run(saved),{view:'failures',distinct:true}).items[0].text);
  assert.equal(group.count,1);
  assert.equal(group.followedByMatchingToolSuccess,1);
  assert.equal(group.recoveryMatchBasis,FAILURE_RECOVERY_MATCH_BASIS);
});

test('failure archive locators survive serialized history, both views and grouping without raw content',()=>{
  const failureArchive={...archive(),rawText:'DO NOT EXPOSE',path:'private-path',arguments:{password:'secret'}};
  const original=result({failureArchive,actionDispatched:false});
  const first=event(call(),original);
  assert.deepEqual(first.data.evidence.failureArchive,archive());
  const saved=reload(retainToolFailureHistory(undefined,first));
  for(const projected of [
    JSON.parse(searchRunActivity(run(saved),{view:'failures'}).items[0].text),
    projectTurnReceipts(run(saved),{view:'failures'}).actions[0],
    JSON.parse(searchRunActivity(run(saved),{view:'failures',distinct:true}).items[0].text)
  ]) {
    assert.deepEqual(projected.evidence.failureArchive,archive());
    assert.doesNotMatch(JSON.stringify(projected),/DO NOT EXPOSE|private-path|secret/);
  }
  assert.equal(original.success,false);
  assert.equal(original.contentItems[0].text,JSON.stringify({exitCode:1,error:'script failed'}));
});

test('archive unavailability and explicit sensitive omission remain visible without altering the original failure',()=>{
  for(const failureArchive of [
    {version:1,status:'unavailable',source:'task-external-context',code:'EACCES'},
    {version:1,status:'omitted',source:'task-external-context',reason:'sensitive-tool'}
  ]) {
    const e=event(call(),result({failureArchive}));
    assert.equal(e.data.success,false);
    assert.equal(e.data.code,'WORKSPACE_COMMAND_EXIT_NONZERO');
    assert.deepEqual(projectFailureEvidence(e.data.evidence).failureArchive,failureArchive);
  }
});

test('malformed archive metadata cannot become a saved locator',()=>{
  for(const failureArchive of [
    {...archive(),reference:'../../private'}, {...archive(),taskId:'../task-a'},
    {...archive(),bytes:-1}, {...archive(),bytes:1.2}, {...archive(),source:'untrusted'},
    {...archive(),contentProjection:'raw-passwords'},
    {version:1,status:'unavailable',source:'task-external-context',code:'SECRET_VALUE'},
    {version:1,status:'omitted',source:'task-external-context',reason:'arbitrary'},
    {get version(){throw new Error('untrusted getter');}}
  ]) assert.equal(projectFailureEvidence({failureArchive})?.failureArchive,undefined);
});

test('archive identities never split a cause and sample evidence survives receipt rollover',()=>{
  let saved;
  for(let n=1;n<=130;n++){
    const reference=String(n).padStart(8,'0')+'-1111-4111-8111-111111111111';
    saved=retainToolFailureHistory(saved,event(call('call-'+n),result({failureArchive:archive(reference)})));
  }
  assert.equal(saved.total,130);
  assert.equal(saved.receipts.length,128);
  assert.equal(saved.omitted,2);
  assert.equal(saved.distinctKinds.length,1);
  assert.equal(saved.distinctKinds[0].count,130);
  assert.equal(saved.distinctKinds[0].evidence.failureArchive.reference,'00000001-1111-4111-8111-111111111111');
  const a={tool:'relay_workspace',action:'run_js',code:'WORKSPACE_COMMAND_EXIT_NONZERO',evidence:{failureArchive:archive()}};
  const b={...a,evidence:{failureArchive:archive('22222222-2222-4222-8222-222222222222')}};
  assert.equal(failureFingerprint(a),failureFingerprint(b));
  const grouped=searchRunActivity(run(reload(saved)),{view:'failures',distinct:true});
  assert.equal(grouped.groupCount,1);
  assert.equal(grouped.occurrenceTotal,130);
});
