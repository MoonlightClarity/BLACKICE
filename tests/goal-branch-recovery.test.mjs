import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import {goalBranchRecovery,goalBranchAttemptOutcome} from '../lib/goal-branch-recovery.mjs';
import {observeGoalToolOutcome} from '../lib/goal-recovery-policy.mjs';
import {recordConversationToolResult} from '../lib/conversation-tool-continuity.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const target = 'https://example.test/tasks/408?view=entry';

function settledTurn(n,{url=target,state='unchanged',action='fill',code='GOAL_EFFECT_RECORDED_OCCURRED',
    repeats=1,after=[],readOnly=false,node='agent',generation=1,goalId='g',task='family',tab='tab-1',
    ref='current-ref-'+n}={}) {
  const id = 'run-'+n, at = new Date(Date.UTC(2026,0,1,0,0,n)).toISOString();
  const base = {runId:id,taskId:task,nodeId:node,tool:'relay_browser',at,target:tab,
    source:'delivered-text',delivery:'provider-request-accepted-not-provider-consumption'};
  const text = JSON.stringify({observationReceipt:'obs-'+n,tabId:tab,documentId:tab+':1',url});
  const summary = text.slice(0,90), sig = hash('snapshot'+tab);
  const resultTextSha256 = hash(text);
  const snapshot = {...base,callId:'read-'+n,action:'snapshot',kind:'observation',success:true,text,operationKey:sig,resultTextSha256,
    sourcePage:{address:new URL(url).origin+new URL(url).pathname,urlKey:hash(url),resultTextSha256}};
  const refusal = {...base,callId:'refusal-'+n,action,code,kind:'recoverable_no_dispatch',success:false,actionDispatched:false,
    operationKey:hash(action+ref),text:'GOAL RECOVERY: an earlier operation was refused'};
  return {id,taskId:task,settled:true,goal:{id:goalId,generation},toolContinuity:{records:[snapshot,
    ...Array.from({length:readOnly?0:repeats},(_,j)=>({...refusal,callId:refusal.callId+'-'+j})),
    ...after.map(row=>({...base,...row}))]},
    // Host-level pre-dispatch refusals are absent here, as in the real incident.
    goalEvidence:[{action:'snapshot',tool:'relay_browser',kind:'observation',success:true,at,signature:sig,
      observationDigest:hash(state),summary}]};
}

test('repeated refusals on one unchanged target survive ref changes and surface only after distinct turns',()=>{
  const turns=[settledTurn(1,{repeats:3}),settledTurn(2),settledTurn(3)];
  assert.equal(goalBranchRecovery(turns.slice(0,2),'agent'),null);
  const result=goalBranchRecovery(turns,'agent');
  assert.deepEqual(result,{source:'host-observed-branch-recovery',authority:'none',
    target:{address:'https://example.test/tasks/408',urlKey:hash(target)},stateDigest:hash('unchanged'),
    stateBasis:'capture:'+hash(JSON.stringify(['tab-1','snapshot'])),turns:3,attempts:5,
    methods:['fill'],obstacle:{code:'GOAL_EFFECT_RECORDED_OCCURRED',requiresReconciliation:false},
    firstRunId:'run-1',lastRunId:'run-3',lastAt:turns[2].toolContinuity.records[0].at});
});

test('independent targets and changed queries, observed state or method break the repeated attempt',()=>{
  const prior=[settledTurn(1),settledTurn(2)];
  for (const change of [
    {url:'https://example.test/tasks/409'},{url:target.replace('entry','summary')},
    {state:'selection accepted'},{action:'select'},{code:'BROWSER_REF_STALE'},
  ]) assert.equal(goalBranchRecovery([...prior,settledTurn(3,change)],'agent'),null);
});

test('a progressing multi-step form and a changed result after the last refusal do not acquire a branch diagnosis',()=>{
  const productive=Array.from({length:15},(_,i)=>settledTurn(i,{state:'step-'+i,after:[{
    action:'select',kind:'tool_executed_unverified',success:true,actionDispatched:true}]}));
  assert.equal(goalBranchRecovery(productive,'agent'),null);
  const prior=[settledTurn(21),settledTurn(22),settledTurn(23)];
  assert.ok(goalBranchRecovery(prior,'agent'));
  assert.equal(goalBranchRecovery([...prior,settledTurn(24,{after:[{
    action:'fill',kind:'tool_executed_unverified',success:true,actionDispatched:true}]})],'agent'),null);
  assert.equal(goalBranchRecovery([...prior,settledTurn(24,{state:'updated fields',readOnly:true})],'agent'),null);
});

test('matching whole observations survive reinspection, without claiming a new input attempt',()=>{
  const runs=[settledTurn(1),settledTurn(2),settledTurn(3),settledTurn(4,{readOnly:true})];
  const recovery=goalBranchRecovery(runs,'agent');
  assert.equal(recovery.attempts,3);
  assert.equal(recovery.lastAt,runs[2].toolContinuity.records[0].at);
  assert.equal(recovery.obstacle.code,'GOAL_EFFECT_RECORDED_OCCURRED');
  assert.equal(goalBranchRecovery(runs.slice(0,2).concat(settledTurn(3,{readOnly:true})),'agent'),null);
});

test('a repeated unchanged observation is advisory for a fixed target and supplies no other target or completion claim',()=>{
  const runs=[1,2,3].map(n=>settledTurn(n,{readOnly:true}));
  for(const run of runs)run.goal.objective='Monitor this exact page for an update';
  const recovery=goalBranchRecovery(runs,'agent');
  assert.equal(recovery.obstacle.code,'UNCHANGED_BROWSER_OBSERVATION');
  assert.equal(recovery.authority,'none');
  assert.deepEqual(recovery.target,{address:'https://example.test/tasks/408',urlKey:hash(target)});
  assert.equal(recovery.nextTarget,undefined);
  assert.equal(goalBranchRecovery([...runs,settledTurn(4,{state:'new result',readOnly:true})],'agent'),null);
});

test('the host guard can advise reconciliation, but unknown commits never establish a failed or completed effect',()=>{
  const turns=[1,2,3].map(n=>settledTurn(n,{code:'GOAL_EFFECT_UNRESOLVED'}));
  assert.equal(goalBranchRecovery(turns,'agent').obstacle.requiresReconciliation,true);
  const unknown={action:'click',kind:'uncertain_external_effect',success:false,effectStatus:'UNKNOWN',code:'BROWSER_TIMEOUT'};
  assert.equal(goalBranchRecovery([...turns,settledTurn(4,{after:[unknown]})],'agent'),null);
  const failedNotGuarded=[1,2,3].map(n=>settledTurn(n,{readOnly:true,after:[unknown]}));
  assert.equal(goalBranchRecovery(failedNotGuarded,'agent'),null);
});

test('only the same settled goal generation, task and worker can contribute attributable native browser receipts',()=>{
  const runs=[settledTurn(1),settledTurn(2)];
  for(const change of [{goalId:'other'},{generation:2},{task:'another'},{node:'foreign'}])
    assert.equal(goalBranchRecovery([...runs,settledTurn(3,change)],'agent'),null);
  for(const fault of [
    turn=>{turn.settled=false;},
    turn=>{turn.toolContinuity.records[0].sourcePage.resultTextSha256=hash('wrong');},
    turn=>{turn.toolContinuity.records[0].sourcePage.address='https://u:p@example.test/tasks/408';},
    turn=>{turn.toolContinuity.records[1].target='foreign-tab';},
    turn=>{turn.toolContinuity.records[1].sensitiveContentOmitted=true;},
    turn=>{turn.toolContinuity.records=[];turn.output='The same attempt failed again';},
    turn=>{turn.toolContinuity.records.push({...turn.toolContinuity.records[0],tool:'relay_workspace',action:'write'});},
  ]){
    const last=settledTurn(3);fault(last);assert.equal(goalBranchRecovery([...runs,last],'agent'),null);
  }
});

test('a digest from another operation or an ambiguous native summary does not equate changed observations',()=>{
  for (const tamper of [
    turn=>{turn.goalEvidence[0].signature=hash('unrelated');},
    turn=>{turn.goalEvidence[0].summary='not the delivered result';},
    turn=>{turn.goalEvidence.push({...turn.goalEvidence[0],observationDigest:hash('different observation')});}
  ]) {
    const turns=[1,2,3].map(n=>settledTurn(n));turns.forEach(tamper);
    assert.equal(goalBranchRecovery(turns,'agent'),null);
  }
});

test('a repeated local setup can precede the same refusal when the native page observation is unchanged',()=>{
  const turns=[1,2,3].map(n=>{
    const turn=settledTurn(n,{action:'click',code:'BROWSER_REF_STALE'});
    const [read,blocked]=turn.toolContinuity.records;
    turn.toolContinuity.records=[read,{...read,action:'fill',kind:'tool_executed_unverified'},read,blocked];
    return turn;
  });
  assert.deepEqual(goalBranchRecovery(turns,'agent').methods,['fill','click']);
  turns.at(-1).toolContinuity.records[1].action='select';
  assert.equal(goalBranchRecovery(turns,'agent'),null);
});

test('a certified different field value is a retryable field obstacle and an unbound legacy UNKNOWN is not',()=>{
  const turns=[1,2,3].map(n=>{
    const turn=settledTurn(n,{code:'BROWSER_FIELD_VALUE_DIFFERENT'});
    Object.assign(turn.toolContinuity.records.at(-1),{kind:'observed_field_value_different',actionDispatched:true});
    return turn;
  });
  assert.equal(goalBranchRecovery(turns,'agent').obstacle.code,'BROWSER_FIELD_VALUE_DIFFERENT');
  for(const turn of turns)Object.assign(turn.toolContinuity.records.at(-1),{kind:'uncertain_external_effect',effectStatus:'UNKNOWN'});
  assert.equal(goalBranchRecovery(turns,'agent'),null);
});


// Drive both native receipt producers used by the real runtime. Reopening changes the browser tab,
// document version, frame label, tool observation receipt, control refs and the close-call locator.
function nativeTurn(n,{tab='a',value='unchanged',name='City',fieldId='city',url=target,owner='worker',action='fill',blocked=true}={}) {
  const run={id:'native-'+n,taskId:'family',settled:true,goal:{id:'g',generation:1},goalEvidence:[]};
  const documentId=tab+':'+n,ref='ref-'+n,stamp='2026-01-01T00:00:00.000Z';
  const native={tabId:tab,documentId,browser:'relay',url,title:'Example task',
    observationReceipt:'obs-ffccbbaa-0000-0000-1111-'+String(n).padStart(12,'0'),
    frames:[{frame:'45-'+n,url,readyState:'complete',text:'Edit details',
      elements:[{ref,tag:'input',name,type:'text',id:fieldId,value,focused:true}],
      interactionContext:{scope:'frame-local',focusedRef:ref,regions:[]}}],
    pageCleanup:{closeCall:{action:'close',browser:'relay',tabId:tab}},
    tabs:[{tabId:tab,documentId,url,canGoBack:tab==='a',protection:{ready:true},
      owner:{taskId:'family',nodeId:owner,runId:run.id}}]};
  const call={name:'relay_browser',callId:'read-'+n,arguments:{action:'snapshot',tabId:tab}};
  const response={success:true,contentItems:[{type:'inputText',text:JSON.stringify(native)}]};
  run.goalEvidence.push({...observeGoalToolOutcome(call,response),at:stamp,summary:response.contentItems[0].text.slice(0,1400)});
  recordConversationToolResult(run,'worker',{call,result:response});
  const input={name:'relay_browser',callId:'input-'+n,arguments:{action,tabId:tab,ref,text:'a'}};
  const result=blocked ? {success:false,code:'GOAL_EFFECT_RECORDED_OCCURRED',actionDispatched:false,
    contentItems:[{type:'inputText',text:'GOAL RECOVERY: effect retained.'}]}
    : {success:true,actionDispatched:true,contentItems:[{type:'inputText',text:'{"actionDispatched":true,"inputDispatched":true}'}]};
  recordConversationToolResult(run,'worker',{call:input,result});
  return run;
}

test('native reopened document compares equivalent fields across tab lifetimes and retains security, field identities and values',()=>{
  const a=nativeTurn(1),b=nativeTurn(2),reopened=nativeTurn(3,{tab:'b'});
  assert.notEqual(a.goalEvidence[0].observationDigest,reopened.goalEvidence[0].observationDigest);
  assert.ok(a.goalEvidence[0].branchDocumentDigest);
  assert.equal(a.goalEvidence[0].branchDocumentDigest,reopened.goalEvidence[0].branchDocumentDigest);
  const branch=goalBranchRecovery([a,b,reopened],'worker');
  assert.equal(branch.stateDigest,a.goalEvidence[0].branchDocumentDigest);
  assert.equal(branch.stateBasis,'native-document');
  for(const change of [{value:'accepted'},{name:'Other field'},{fieldId:'other-city'},{owner:'another worker'},
    {url:target.replace('entry','other')}]) {
    const other=nativeTurn(4,{tab:'b',...change});
    assert.notEqual(a.goalEvidence[0].branchDocumentDigest,other.goalEvidence[0].branchDocumentDigest);
    assert.equal(goalBranchRecovery([a,b,other],'worker'),null);
  }
});

test('the addressed next-work assignment observes an exact recorded alternative, a different discovery destination, or a deviation',()=>{
  const prior=[1,2,3].map(n=>nativeTurn(n));
  const branch=goalBranchRecovery(prior,'worker'),next='https://example.test/tasks/409?view=entry';
  const assign={decision:'continue-recorded-item',target:{urlKey:hash(next)},originalTarget:branch.target,branch,
    stateDigest:branch.stateDigest,methods:branch.methods};
  assert.equal(goalBranchAttemptOutcome(nativeTurn(4,{tab:'b'}),'worker',assign).state,'same-target');
  assert.equal(goalBranchAttemptOutcome(nativeTurn(5,{url:next}),'worker',assign).state,'attempted');
  assert.equal(goalBranchAttemptOutcome(nativeTurn(6,{url:next+'2'}),'worker',assign).state,'unobserved');
  const discovery={...assign,decision:'discover-independent-work',target:null};
  assert.equal(goalBranchAttemptOutcome(nativeTurn(7,{url:next}),'worker',discovery).state,'attempted');
  assert.equal(goalBranchAttemptOutcome(nativeTurn(8,{url:target+'2'}),'worker',discovery).state,'unobserved');
  assert.equal(goalBranchAttemptOutcome(nativeTurn(9,{url:next}),'other',discovery).state,'unobserved');
  const rotated={...discovery,earlierStalls:[{urlKey:hash(next),at:'2026-01-01T10:00:00Z'}]};
  assert.equal(goalBranchAttemptOutcome(nativeTurn(10,{url:next}),'worker',rotated).state,'unobserved');
  assert.equal(goalBranchAttemptOutcome(nativeTurn(11,{url:'https://example.test/tasks/501'}),'worker',rotated).state,'attempted');
});

test('fixed-target work requires actual changed observed state or a dispatched new method and ignores plans/refusals',()=>{
  const prior=[1,2,3].map(n=>nativeTurn(n));
  const branch=goalBranchRecovery(prior,'worker');
  const assignment={decision:'change-method-on-current-target',originalTarget:branch.target,methods:branch.methods,
    stateDigest:branch.stateDigest,branch};
  const again=nativeTurn(4,{tab:'b'});again.goalProgress={nextAction:'Use a different method'};
  assert.equal(goalBranchAttemptOutcome(again,'worker',assignment).state,'same-target');
  assert.equal(goalBranchAttemptOutcome(nativeTurn(5,{tab:'b',value:'accepted'}),'worker',assignment).evidence,'changed-observation');
  assert.equal(goalBranchAttemptOutcome(nativeTurn(6,{action:'select',blocked:false}),'worker',assignment).evidence,'different-method-dispatched');
  assert.equal(goalBranchAttemptOutcome(nativeTurn(7,{action:'select'}),'worker',assignment).state,'same-target');
  assert.equal(goalBranchAttemptOutcome(nativeTurn(8,{action:'select',blocked:false}),'worker',
    {...assignment,decision:'reconcile-current-target'}).state,'same-target');
});

test('receipt reconciliation feedback requires the identified receipt and an actual accepted non-replayed resolution',()=>{
  const base=settledTurn(1,{code:'GOAL_EFFECT_UNRESOLVED'}),record=base.toolContinuity.records.at(-1);
  const assignment={decision:'reconcile-current-target',originalTarget:base.toolContinuity.records[0].sourcePage,
    obstacle:{operationKey:record.operationKey},methods:['fill']};
  const confirm=(signature,replayed=false)=>{
    const text=JSON.stringify({receipt:{signature,resolution:{outcome:'occurred'}},replayed});
    return {...base,toolContinuity:{records:[{...record,tool:'relay_goal',action:'reconcile',success:true,
      resultTextSha256:hash(text),text}]}};
  };
  assert.equal(goalBranchAttemptOutcome(confirm(record.operationKey),'agent',assignment).evidence,'recorded-reconciliation');
  assert.equal(goalBranchAttemptOutcome(confirm(hash('different receipt')),'agent',assignment).state,'unobserved');
  assert.equal(goalBranchAttemptOutcome(confirm(record.operationKey,true),'agent',assignment).state,'unobserved');
});
