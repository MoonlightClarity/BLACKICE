import test from 'node:test';
import assert from 'node:assert/strict';
import {createChatExecutionReview} from '../lib/chat-execution-review.mjs';

const input='Complete the current task within its existing limits.';
const candidate={output:'The task is still incomplete.',remainingSteps:10};
const assessment={decision:'continue',source:'fixture-assessor',summary:'A current task action remains.',remaining:['Complete the existing action'],nextAction:'Use the available authorized action.',verified:false};
const call=(callId,action='snapshot',extra={})=>({callId,name:'relay_browser',arguments:{action,...extra}});
const result=(data,extra={})=>({success:true,contentItems:[{type:'inputText',text:JSON.stringify(data)}],...extra});
function deliver(review,invocation,data,extra={}){
  review.started(invocation);
  const value=result(data,extra);
  review.observe({type:'tool.result',callId:invocation.callId,success:value.success,...(value.actionDispatched===undefined?{}:{actionDispatched:value.actionDispatched})});
  review.delivered({call:invocation,result:value,delivery:'fixture-local-delivery'});
}
const setup=(traces,options={})=>createChatExecutionReview({input,onTrace:event=>traces.push(event),...options});

test('stalled recovery traces the exact assessment and unchanged evidence comparison without changing the controller outcome',async()=>{
  const traces=[],decisions=[],review=setup(traces,{assessFirstCandidate:true,assessOutcome:async()=>structuredClone(assessment),onDecision:value=>decisions.push(value)});
  deliver(review,call('read-one'),{url:'https://fixture.invalid/form',text:'A form remains available.'});
  const first=await review.beforeFinal(candidate);
  assert.equal(first.continue,true);
  await assert.rejects(async()=>review.beforeFinal({...candidate,output:'Still incomplete.'}),{code:'CHAT_OUTCOME_STALLED'});
  const requests=traces.filter(x=>x.phase==='assessment-requested'),returns=traces.filter(x=>x.phase==='assessment-returned');
  assert.equal(requests.length,2);
  assert.equal(returns.length,2);
  assert.equal(requests[0].request.input,input);
  assert.equal(requests[0].request.evidence.records[0].callId,'read-one');
  assert.deepEqual(returns[1].assessment,assessment);
  const selected=traces.find(x=>x.phase==='recovery-selected');
  assert.equal(selected.method,'review-guided');
  const rejected=traces.find(x=>x.phase==='terminal-rejection'&&x.code==='CHAT_OUTCOME_STALLED');
  assert.ok(rejected);
  assert.equal(rejected.priorRecovery,'review-guided');
  assert.equal(rejected.evidence.evidenceFingerprint,requests[0].request.evidenceFingerprint);
  assert.equal(rejected.state.evidenceFingerprint,selected.after.evidenceFingerprint);
  assert.equal(rejected.state.evidenceRevision,selected.after.evidenceRevision);
  assert.equal(decisions.at(-1).reason,'task-outcome-stalled');
  assert.equal(decisions.at(-1).reviewDecision,'stopped');
  assert.ok(traces.every(x=>x.type==='chat.execution-review.trace'));
  assert.doesNotMatch(first.prompt,/chat.execution-review.trace|canonicalizationRules|outcomeRecordCount/);
});

test('duplicate canonical browser observations disclose why capture-only changes do not count as new work',()=>{
  const traces=[],review=setup(traces);
  deliver(review,call('one','snapshot',{tabId:'tab-one',documentId:'doc-one'}),{url:'https://fixture.invalid',text:'same page',documentId:'doc-one',elements:[{ref:'old-ref',name:'Apply'}]});
  deliver(review,call('two','snapshot',{tabId:'tab-two',documentId:'doc-two'}),{url:'https://fixture.invalid',text:'same page',documentId:'doc-two',elements:[{ref:'new-ref',name:'Apply'}]});
  const classified=traces.filter(x=>x.phase==='evidence-classified');
  assert.equal(classified.length,2);
  assert.equal(classified[0].accepted,true);
  assert.equal(classified[1].accepted,false);
  assert.equal(classified[1].reason,'duplicate-canonical-evidence');
  assert.equal(classified[0].contentFingerprint,classified[1].contentFingerprint);
  assert.equal(classified[1].before.evidenceRevision,classified[1].after.evidenceRevision);
  assert.equal(classified[1].source.callId,'two');
  assert.ok(classified[1].canonicalizationRules.browserCaptureFields.includes('documentId'));
});

test('pending, uncertain and explicit no-dispatch settlements retain before and after counts',()=>{
  const traces=[],review=setup(traces),invocation=call('effect','click',{ref:'button'});
  review.started(invocation);
  const started=traces.find(x=>x.phase==='call-classified');
  assert.equal(started.after.pendingToolCount,1);
  review.observe({type:'tool.result',callId:'effect',success:false});
  const settled=traces.find(x=>x.phase==='tool-settlement');
  assert.equal(settled.before.pendingToolCount,1);
  assert.equal(settled.after.pendingToolCount,0);
  assert.equal(settled.after.uncertainToolCount,1);
  review.delivered({call:invocation,result:result({actionDispatched:false},{success:false,actionDispatched:false})});
  const delivered=traces.find(x=>x.phase==='delivery-classified'&&x.callId==='effect');
  assert.equal(delivered.before.uncertainToolCount,1);
  assert.equal(delivered.after.uncertainToolCount,0);
  assert.equal(delivered.actionDispatched,false);
});

test('excluded coordination, feedback retrieval and historical deliveries expose their actual classification',()=>{
  const traces=[],review=setup(traces,{directoryCoordinationInOutline:true,feedbackTransport:'tool-result',assessOutcome:async()=>assessment});
  deliver(review,{callId:'claim',name:'relay_goal',arguments:{action:'progress'}},{claim:'A claim is not an effect.'});
  const claim=traces.find(x=>x.phase==='delivery-classified'&&x.callId==='claim');
  assert.equal(claim.reason,'successful-goal-claim-not-progress');
  assert.equal(claim.after.evidenceRevision,claim.before.evidenceRevision);
  deliver(review,{callId:'outline',name:'relay_directory_action',arguments:{action:'read'}},{revision:2});
  const outline=traces.find(x=>x.phase==='delivery-classified'&&x.callId==='outline');
  assert.equal(outline.reason,'directory-coordination-in-outline');
  assert.equal(outline.outcomeEvidenceIncluded,false);
  assert.equal(outline.after.outcomeRecordCount,0);
  review.delivered({call:call('historical'),result:result({text:'Old delivery'})});
  assert.equal(traces.find(x=>x.phase==='delivery-classified'&&x.callId==='historical').reason,'call-not-admitted-in-controller');
  review.delivered({call:{callId:'feedback',name:'relay_outcome_feedback',arguments:{action:'read'}},result:result({})});
  assert.equal(traces.find(x=>x.phase==='delivery-classified'&&x.callId==='feedback').reason,'feedback-retrieval-not-progress');
});

test('a stale assessment preserves the changed evidence boundary and is not mistaken for a current result',async()=>{
  const traces=[];let assessments=0,review;
  review=setup(traces,{assessFirstCandidate:true,assessOutcome:async()=>{
    if(++assessments===1){deliver(review,call('during-review'),{text:'Material new evidence'});return assessment;}
    return{decision:'respond',source:'fixture-assessor',summary:'Now supported.'};
  }});
  assert.equal(await review.beforeFinal(candidate),null);
  assert.equal(assessments,2);
  const discarded=traces.find(x=>x.phase==='assessment-discarded');
  assert.equal(discarded.reason,'evidence-changed');
  assert.notEqual(discarded.requestedState,discarded.current.evidenceFingerprint);
  assert.equal(discarded.current.evidenceRevision,1);
});

test('rejected feedback retrieval is recorded without manufacturing an evidence read or progress',()=>{
  const traces=[],review=setup(traces,{feedbackTransport:'tool-result'});
  const response=review.readOutcomeFeedback({callId:'missing-feedback',name:'relay_outcome_feedback',arguments:{action:'read'}});
  assert.equal(response.code,'OUTCOME_FEEDBACK_UNAVAILABLE');
  const rejected=traces.find(x=>x.phase==='feedback-read-rejected');
  assert.equal(rejected.code,response.code);
  assert.equal(rejected.callId,'missing-feedback');
  assert.equal(rejected.state.evidenceRevision,0);
});

test('absent, throwing, rejected and mutating trace callbacks cannot change prompts, decisions or errors',async()=>{
  async function scenario(onTrace){
    const decisions=[],review=createChatExecutionReview({input,onTrace,assessFirstCandidate:true,assessOutcome:async()=>structuredClone(assessment),onDecision:value=>decisions.push(value)});
    deliver(review,call('same'),{text:'same observed evidence'});
    const continuation=await review.beforeFinal(candidate);
    let terminal;try{await review.beforeFinal(candidate);}catch(error){terminal={code:error.code,message:error.message};}
    await new Promise(resolve=>setTimeout(resolve,0));
    return{continuation,decisions,terminal,evidence:review.evidenceSnapshot()};
  }
  const baseline=await scenario();
  for(const callback of [()=>{throw Error('fixture trace failure');},()=>Promise.reject(Error('fixture async trace failure')),event=>{event.phase='mutated';if(event.assessment)event.assessment.decision='respond';if(event.request)event.request.evidence.records.length=0;}])
    assert.deepEqual(await scenario(callback),baseline);
});

test('assessor exceptions retain the requested evidence and propagate the identical error',async()=>{
  const traces=[],failure=Object.assign(Error('Fixture reviewer unavailable.'),{code:'FIXTURE_ASSESSOR_ERROR'});
  const review=setup(traces,{assessFirstCandidate:true,assessOutcome:async()=>{throw failure;}});
  deliver(review,call('before-failure'),{text:'Observed before the reviewer failed.'});
  await assert.rejects(async()=>review.beforeFinal(candidate),error=>error===failure);
  const requested=traces.find(x=>x.phase==='assessment-requested'),threw=traces.find(x=>x.phase==='assessment-threw');
  assert.ok(requested);
  assert.equal(threw.error.code,failure.code);
  assert.equal(threw.error.message,failure.message);
  assert.equal(threw.requestedState,requested.request.evidenceFingerprint);
  assert.equal(threw.before.evidenceRevision,threw.after.evidenceRevision);
});

test('retention diagnostics distinguish cloning from serialization and name only the fingerprint rules used',()=>{
  const traces=[],review=setup(traces,{assessOutcome:async()=>assessment,
    documentGrounding:{records:[{id:'attachment-fixture',fullResultSha256:'a'.repeat(64)}]}});
  review.recordDecisionAssessment({assessmentId:'retention',status:'supported',summary:1n},'receipt');
  const rejected=traces.find(x=>x.phase==='outcome-record-classified'&&x.accepted===false);
  assert.equal(rejected.reason,'outcome-record-retention-failed');
  assert.equal(rejected.stage,'serialize-record');
  assert.equal(rejected.state.omittedOutcomeRecords,1);
  review.acceptDocumentSource();
  const attachment=traces.find(x=>x.phase==='evidence-classified'&&x.source.source==='host-attachment-content');
  assert.equal(attachment.canonicalizationRules.method,'host-attachment-record-hash');
  assert.deepEqual(attachment.canonicalizationRules.transportFields,[]);
});
