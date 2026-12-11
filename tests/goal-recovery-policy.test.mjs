import { nonblankTextPattern } from '../lib/tool-text-patterns.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, writeFile, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {observeGoalToolOutcome, repeatedUnproductiveOperations, assessGoalProgress, detectNoProgressDispatchLoop, detectUnknownEffectReplay, inFlightEffectSignature} from '../lib/goal-recovery-policy.mjs';
import {ConversationGoals, GOAL_TOOL} from '../lib/conversation-goals.mjs';
import {createProviderExecutionContract} from '../lib/provider-execution-contract.mjs';

const call = (name, args) => ({name, arguments: args});

test('an uncertain external effect exposes its exact receipt identity without replaying or assuming an outcome', () => {
  const navigation = call('relay_browser', {action:'navigate',tabId:'owned-tab',url:'https://example.test/portal'});
  const signature = inFlightEffectSignature(navigation);
  const pending = {id:'receipt-identified',signature,at:'2026-11-24T10:30:00.000Z',kind:'uncertain_external_effect',
    code:'BROWSER_NAVIGATION_FAILED',resolutions:[{outcome:'unknown'}]};
  const refusal=detectUnknownEffectReplay([pending],navigation);
  assert.equal(refusal.code,'GOAL_EFFECT_UNRESOLVED');
  assert.equal(refusal.actionDispatched,false);
  assert.deepEqual(refusal.reconcileIdentity,{receiptId:'receipt-identified',signature,
    observedAt:pending.at,expectedResolutionCount:1});
  assert.match(refusal.guidance,/relay_goal effects/);
  assert.match(refusal.guidance,/expectedResolutionCount/);
  assert.equal(detectUnknownEffectReplay([pending],call('relay_browser',{action:'read',tabId:'owned-tab'})),null);
  assert.equal(detectUnknownEffectReplay([pending],call('relay_browser',{action:'navigate',tabId:'owned-tab',url:'https://example.test/other'})),null);
  const legacy={...pending,at:undefined};
  const caution=detectUnknownEffectReplay([legacy],navigation);
  assert.equal(caution.code,'GOAL_EFFECT_UNRESOLVED');
  assert.equal(caution.reconcileIdentity,undefined,'A missing saved identity must not be fabricated.');
});

const result = (success, code = null, data = null) => ({
  success, ...(code ? {code} : {}), contentItems: data == null ? [] : [{type:'inputText',text:JSON.stringify(data)}],
});

test('equivalent browser fill spellings share one effect identity across failure and retry',()=>{
  const valueOnly=call('relay_browser',{action:'fill',browser:'relay',tabId:'owned-tab',ref:'field-3',value:'Evidence grounded answer'});
  const canonical=call('relay_browser',{action:'fill',browser:'relay',tabId:'owned-tab',ref:'field-3',text:'Evidence grounded answer'});
  const incompatible=call('relay_browser',{action:'fill',browser:'relay',tabId:'owned-tab',ref:'field-3',text:'different',value:'Evidence grounded answer'});
  const selected=call('relay_browser',{action:'select',browser:'relay',tabId:'owned-tab',ref:'field-3',value:'Evidence grounded answer'});
  assert.equal(inFlightEffectSignature(valueOnly),inFlightEffectSignature(canonical),
    'An argument alias must never defeat in-flight or unknown-effect replay protection.');
  assert.notEqual(inFlightEffectSignature(incompatible),inFlightEffectSignature(canonical));
  assert.notEqual(inFlightEffectSignature(selected),inFlightEffectSignature(canonical));
  const failed=observeGoalToolOutcome(valueOnly,{success:false,code:'BROWSER_ACTION_FAILED'});
  assert.equal(failed.kind,'uncertain_external_effect');
  const pending={...failed,id:'persisted-unresolved',at:'2026-11-24T10:30:00.000Z'};
  const refusal=detectUnknownEffectReplay([pending],canonical);
  assert.equal(refusal.code,'GOAL_EFFECT_UNRESOLVED');
  assert.equal(refusal.reconcileIdentity.receiptId,pending.id);
});

test('legacy persisted value-only fill receipts remain blocked after semantic normalization upgrade',()=>{
  const oldArgs={action:'fill',browser:'relay',tabId:'owned-tab',ref:'field',value:'Supported answer'};
  const oldCall=call('relay_browser',oldArgs);
  const sorted=Object.fromEntries(Object.entries(oldArgs).sort(([a],[b])=>a.localeCompare(b)));
  const legacySignature=createHash('sha256').update(JSON.stringify([oldCall.name,sorted])).digest('hex');
  const canonical=call('relay_browser',{action:'fill',browser:'relay',tabId:'owned-tab',ref:'field',text:'Supported answer'});
  assert.notEqual(legacySignature,inFlightEffectSignature(oldCall),
    'This case must exercise an actual pre-upgrade signature, not the new canonical signature.');
  const record={id:'legacy-saved-row',signature:legacySignature,at:'2026-11-24T09:00:00.000Z',
    kind:'uncertain_external_effect',code:'BROWSER_ACTION_FAILED'};
  for(const candidate of [canonical,oldCall]){
    const block=detectUnknownEffectReplay([record],candidate);
    assert.equal(block?.code,'GOAL_EFFECT_UNRESOLVED','An unknown historical write must not be replayed via either spelling.');
    assert.equal(block.reconcileIdentity.signature,legacySignature,'Reconciliation must use the original saved receipt identity.');
  }
  assert.equal(detectUnknownEffectReplay([{...record,resolution:{outcome:'occurred'}}],canonical).code,'GOAL_EFFECT_RECORDED_OCCURRED');
  assert.equal(detectUnknownEffectReplay([{...record,resolution:{outcome:'not_occurred'}}],canonical),null);
  assert.equal(detectUnknownEffectReplay([record],call('relay_browser',{...canonical.arguments,text:'Other answer'})),null);
  assert.equal(detectUnknownEffectReplay([record],call('relay_browser',{...oldArgs,action:'select'})),null);
});

test('recorded occurred effects prevent replay without suggesting another reconciliation',()=>{
  const target=call('relay_browser',{action:'click',tabId:'owned-page',ref:'submit'});
  const row={id:'known-row',at:'2026-11-24T10:30:00.000Z',signature:inFlightEffectSignature(target),
    kind:'uncertain_external_effect',code:'BROWSER_ACTION_FAILED'};
  const occurred=detectUnknownEffectReplay([{...row,resolution:{outcome:'occurred',evidence:'Destination receipt observed.'}}],target);
  assert.equal(occurred.code,'GOAL_EFFECT_RECORDED_OCCURRED');
  assert.equal(occurred.actionDispatched,false);
  assert.match(occurred.guidance,/do not replay/i);
  assert.doesNotMatch(occurred.guidance,/use relay_goal reconcile/i);
  assert.equal(detectUnknownEffectReplay([{...row,resolution:{outcome:'not_occurred',evidence:'Destination checked.'}}],target),null);
  assert.equal(detectUnknownEffectReplay([row],target).code,'GOAL_EFFECT_UNRESOLVED');
});

test('wheel recovery requires matching native pre-input evidence and retains other unknown outcomes', () => {
  const args = {action:'scroll', browser:'relay', tabId:'owned', expectedUrl:'https://scroll.test/', expectedDocumentId:'owned:2',
    x:1280, y:80, deltaX:0, deltaY:150};
  const operation = call('relay_browser', args);
  for (const code of ['BROWSER_VALIDATION', 'BROWSER_INPUT_DOCUMENT_CHANGED']) {
    const facts = {code, inputDispatched:false, wheelStage:'pre-wheel-input'};
    const response = (top = {}, body = {}) => ({...result(false, code, {...facts, ...body}), ...facts, ...top});
    const row = observeGoalToolOutcome(operation, response());
    assert.equal(row.kind, 'recoverable_no_input');
    assert.equal(row.actionDispatched, null);
    assert.equal(row.inputDispatched, false);
    assert.match(row.guidance, /fresh screenshot/);
    assert.equal(detectUnknownEffectReplay([row], operation), null);
    for (const changed of [{inputDispatched:undefined}, {inputDispatched:true}, {wheelStage:undefined},
      {wheelStage:'post-wheel-input'}, {documentStage:'post-wheel-input'}, {actionDispatched:true}, {code:'BROWSER_ACTION_FAILED'}]) {
      for (const untrusted of [response(changed), response({}, changed)]) {
        assert.equal(observeGoalToolOutcome(operation, untrusted).kind, 'uncertain_external_effect');
      }
    }
    assert.equal(observeGoalToolOutcome(call('relay_browser', {action:'scroll', tabId:'owned', direction:'down'}), response()).kind, 'uncertain_external_effect');
    assert.equal(observeGoalToolOutcome({...operation, namespace:'plugin'}, response()).kind, 'uncertain_external_effect');
  }
});

test('the fixed covered-target receipt distinguishes unissued pointer input from preparation effects', () => {
  for (const action of ['click', 'hover']) {
    const operation = call('relay_browser', {action, tabId:'form', ref:'continue'});
    const response = result(false, 'BROWSER_TARGET_COVERED', {code:'BROWSER_TARGET_COVERED', inputDispatched:false});
    const row = observeGoalToolOutcome(operation, response);
    assert.equal(row.kind, 'recoverable_no_input');
    assert.equal(row.inputDispatched, false);
    assert.equal(row.actionDispatched, null);
    assert.match(row.guidance, /Preparation may already have scrolled/);
    assert.match(row.guidance, /fresh snapshot/);
    assert.equal(detectUnknownEffectReplay([row], operation), null);
    assert.equal(observeGoalToolOutcome(operation, {...response, success:true}).kind, 'tool_executed_unverified');
  }
});

test('Goal uses a native browser correction on the same observed page', () => {
  const target = {browser:'relay', tabId:'form', expectedUrl:'https://example.test/form', expectedDocumentId:'form:1'};
  const patch = {...target, observationReceipt:'obs-123'};
  const recovery = {nextCall:{action:'snapshot', browser:'relay', tabId:'form'}, argumentPatch:patch,
    retainFields:['action','key'], observationReceiptPreserved:true, replayOriginal:false};
  const operation = call('relay_browser', {action:'press', key:'Enter', ...target});
  const response = (code, changes = {}) => result(false, code, {code, actionDispatched:false, inputDispatched:false,
    recovery:{...recovery, ...changes}});

  for (const code of ['BROWSER_REOBSERVE_REQUIRED', 'BROWSER_VALIDATION']) {
    const outcome = observeGoalToolOutcome(operation, response(code));
    assert.equal(outcome.kind, 'recoverable_no_dispatch');
    assert.match(outcome.guidance, /merge.*argumentPatch.*once/i);
    assert.match(outcome.guidance, /page changes/i);
    assert.doesNotMatch(outcome.guidance, /returned observation|Enter|obs-123/);
  }
  const code = 'BROWSER_REOBSERVE_REQUIRED';
  for (const [request, failed] of [
    [operation, response(code, {argumentPatch:undefined})],
    [operation, response(code, {observationReceiptPreserved:false})],
    [operation, response(code, {argumentPatch:{...patch, expectedDocumentId:'form:2'}})],
    [operation, response(code, {argumentPatch:{...patch, tabId:'another-tab'}})],
    [operation, response(code, {argumentPatch:{...patch, key:'Escape'}})],
    [operation, response('GENERIC_FAILURE')],
    [{...operation, namespace:'external'}, response(code)],
  ]) {
    const outcome = observeGoalToolOutcome(request, failed);
    assert.doesNotMatch(outcome.guidance, /merge.*argumentPatch|inspect the returned observation/i);
    assert.match(outcome.guidance, /snapshot/);
  }
  const contradictory = observeGoalToolOutcome(operation, {...response(code), inputDispatched:true});
  assert.equal(contradictory.kind, 'uncertain_external_effect');
  assert.doesNotMatch(contradictory.guidance, /argumentPatch/);
});

test('a covered target uses the attached observation before requesting another snapshot', () => {
  const code = 'BROWSER_TARGET_COVERED';
  const operation = call('relay_browser', {action:'click', tabId:'form', ref:'continue'});
  const observation = {tabId:'form', documentId:'form:2', frames:[{frame:'main', elements:[{ref:'modal'}]}]};
  const recovery = {nextCall:{action:'snapshot', browser:'relay', tabId:'form'}, observation};
  for (const dispatch of [{}, {actionDispatched:false}]) {
    const response = attached => result(false, code, {code, inputDispatched:false, ...dispatch,
      recovery:{...recovery, observation:attached}});
    const outcome = observeGoalToolOutcome(operation, response(observation));
    assert.equal(outcome.kind, dispatch.actionDispatched === false ? 'recoverable_no_dispatch' : 'recoverable_no_input');
    assert.match(outcome.guidance, /attached observation.*covering control/i);
    assert.doesNotMatch(outcome.guidance, /take a fresh snapshot/i);
    for (const missing of [undefined, {...observation, tabId:'another-tab'}, {...observation, frames:[]}]) {
      const fallback = observeGoalToolOutcome(operation, response(missing));
      assert.doesNotMatch(fallback.guidance, /attached observation|returned observation/i);
      assert.match(fallback.guidance, /snapshot/i);
    }
  }
});

test('the fixed embedded-frame receipt preserves unissued pointer input with frame-specific recovery', () => {
  const code = 'BROWSER_FRAME_IDENTITY_AMBIGUOUS';
  for (const action of ['click', 'hover']) {
    const operation = call('relay_browser', {action, tabId:'form', ref:'continue'});
    const response = result(false, code, {code, inputDispatched:false});
    const row = observeGoalToolOutcome(operation, response);
    assert.equal(row.kind, 'recoverable_no_input');
    assert.equal(row.inputDispatched, false); assert.equal(row.actionDispatched, null);
    assert.match(row.guidance, /Preparation may already have scrolled/);
    assert.match(row.guidance, /fresh snapshot/); assert.match(row.guidance, /frame identity/);
    assert.doesNotMatch(row.guidance, /covering control/);
    assert.equal(detectUnknownEffectReplay([row], operation), null);
    assert.equal(observeGoalToolOutcome(operation, {...response, success:true}).kind, 'tool_executed_unverified');
  }
});

test('missing, contradictory and unrelated no-input claims preserve UNKNOWN replay protection', () => {
  for (const code of ['BROWSER_TARGET_COVERED', 'BROWSER_FRAME_IDENTITY_AMBIGUOUS']) {
    const guarded = data => result(false, code, {code, inputDispatched:false, ...data});
    const cases = [
      ['missing flag', 'relay_browser', 'click', result(false, code, {code})],
      ['input sent', 'relay_browser', 'click', guarded({inputDispatched:true})],
      ['nonboolean flag', 'relay_browser', 'click', guarded({inputDispatched:'false'})],
      ['top-level flag alone', 'relay_browser', 'click', {...result(false, code, {code}), inputDispatched:false}],
      ['top-level input contradicts receipt', 'relay_browser', 'click', {...guarded(), inputDispatched:true}],
      ['receipt input contradicts top-level', 'relay_browser', 'click', {...guarded({inputDispatched:true}), inputDispatched:false}],
      ['action dispatched', 'relay_browser', 'click', guarded({actionDispatched:true})],
      ['action flags disagree', 'relay_browser', 'click', {...guarded({actionDispatched:true}), actionDispatched:false}],
      ['input sent contradicts no action', 'relay_browser', 'click', guarded({inputDispatched:true, actionDispatched:false})],
      ['missing top-level code', 'relay_browser', 'click', result(false, null, {code, inputDispatched:false})],
      ['conflicting trusted codes', 'relay_browser', 'click', guarded({code:code === 'BROWSER_TARGET_COVERED' ? 'BROWSER_FRAME_IDENTITY_AMBIGUOUS' : 'BROWSER_TARGET_COVERED'})],
      ['missing receipt code', 'relay_browser', 'click', result(false, code, {inputDispatched:false})],
      ['codes disagree', 'relay_browser', 'click', guarded({code:'BROWSER_ELEMENT_ACTION_FAILED'})],
      ['generic renderer failure', 'relay_browser', 'click', result(false, 'BROWSER_ELEMENT_ACTION_FAILED', {code:'BROWSER_ELEMENT_ACTION_FAILED', inputDispatched:false})],
      ['unrelated browser action', 'relay_browser', 'fill', guarded()],
      ['unrelated tool', 'other_tool', 'click', guarded()],
    ];
    for (const [label, tool, action, response] of cases) {
      const operation = call(tool, {action, tabId:'form', ref:'continue'});
      const row = observeGoalToolOutcome(operation, response);
      assert.equal(row.kind, 'uncertain_external_effect', label);
      assert.equal(detectUnknownEffectReplay([row], operation)?.code, 'GOAL_EFFECT_UNRESOLVED', label);
      if (label.includes('contradicts') || label === 'action flags disagree') {
        assert.equal(row.actionDispatched, null, label + ' must not become no-dispatch evidence.');
      }
    }
  }
});

test('new no-input evidence never clears a previously persisted UNKNOWN operation', async () => {
  const operation = call('relay_browser', {action:'click', tabId:'form', ref:'continue'});
  const old = {...observeGoalToolOutcome(operation, result(false, 'BROWSER_ELEMENT_ACTION_FAILED')),
    id:'old-unknown', runId:'previous-turn', at:'2026-01-01T00:00:00.000Z'};
  const current = observeGoalToolOutcome(operation, result(false, 'BROWSER_TARGET_COVERED',
    {code:'BROWSER_TARGET_COVERED', inputDispatched:false}));
  assert.equal(current.kind, 'recoverable_no_input');
  assert.equal(detectUnknownEffectReplay([old, current], operation).code, 'GOAL_EFFECT_UNRESOLVED');
  const conversations = {states:{root:{goalUnresolvedEffects:[structuredClone(old)]}}};
  const manager = new ConversationGoals({engine:{runs:new Map()}, conversations, autoStart:false});
  const run = {id:'turn', taskId:'root', goal:{id:'goal'}, goalEvidence:[current]};
  let reached = 0;
  const wrapped = manager.wrapTools(run, 'agent', async () => {reached++; return result(true);});
  assert.equal((await wrapped(operation)).code, 'GOAL_EFFECT_UNRESOLVED');
  assert.equal(reached, 0);
  assert.deepEqual(conversations.states.root.goalUnresolvedEffects, [old]);
});

test('frame-identity no-input evidence never clears a historical ambiguous UNKNOWN operation', async () => {
  const operation = call('relay_browser', {action:'click', tabId:'form', ref:'continue'});
  const old = {...observeGoalToolOutcome(operation, result(false, 'BROWSER_ACTION_FAILED')),
    id:'old-unknown', runId:'previous-turn', at:'2026-01-01T00:00:00.000Z'};
  const current = observeGoalToolOutcome(operation, result(false, 'BROWSER_FRAME_IDENTITY_AMBIGUOUS',
    {code:'BROWSER_FRAME_IDENTITY_AMBIGUOUS', inputDispatched:false}));
  assert.equal(current.kind, 'recoverable_no_input');
  assert.equal(detectUnknownEffectReplay([old, current], operation).code, 'GOAL_EFFECT_UNRESOLVED');
  const conversations = {states:{root:{goalUnresolvedEffects:[structuredClone(old)]}}};
  const manager = new ConversationGoals({engine:{runs:new Map()}, conversations, autoStart:false});
  const run = {id:'turn', taskId:'root', goal:{id:'goal'}, goalEvidence:[current]};
  let reached = 0;
  const wrapped = manager.wrapTools(run, 'agent', async () => {reached++; return result(true);});
  assert.equal((await wrapped(operation)).code, 'GOAL_EFFECT_UNRESOLVED');
  assert.equal(reached, 0);
  assert.deepEqual(conversations.states.root.goalUnresolvedEffects, [old]);
});

test('a stale tool ref with no dispatch is recoverable friction with an observed next probe', () => {
  const row = observeGoalToolOutcome(call('relay_browser',{action:'click',tabId:'t',ref:'old'}), result(false,'BROWSER_REF_STALE',{
    actionDispatched:false,recovery:{nextCall:{action:'snapshot',tabId:'t'}}}));
  assert.equal(row.kind,'recoverable_no_dispatch');
  assert.equal(row.actionDispatched,false);
  assert.match(row.guidance,/snapshot/);
});

test('an ambiguous external action must be reconciled, never silently retried', () => {
  const row = observeGoalToolOutcome(call('relay_browser',{action:'submit',tabId:'t',ref:'button'}), result(false,'TIMEOUT'));
  assert.equal(row.kind,'uncertain_external_effect');
  assert.equal(row.actionDispatched,null);
  assert.match(row.guidance,/Do NOT replay/);
});

test('a browser wait timeout is observation failure and cannot erase or replay a preceding unknown click', () => {
  const click=call('relay_browser',{action:'click',tabId:'t',ref:'submit'});
  const unknown=observeGoalToolOutcome(click,result(false,'TIMEOUT'));
  const wait=call('relay_browser',{action:'wait',tabId:'t',text:'Thank you'});
  const timeout=observeGoalToolOutcome(wait,result(false,'BROWSER_ACTION_FAILED'));
  assert.equal(timeout.kind,'recoverable_read_friction');
  assert.equal(timeout.actionDispatched,null);
  assert.equal(inFlightEffectSignature(wait),null);
  assert.equal(detectUnknownEffectReplay([unknown],wait),null);
  assert.equal(detectUnknownEffectReplay([unknown,timeout],click).code,'GOAL_EFFECT_UNRESOLVED');
  assert.equal(unknown.kind,'uncertain_external_effect');
  assert.equal(observeGoalToolOutcome(wait,result(true)).kind,'observation');
  assert.equal(observeGoalToolOutcome(call('other_tool',{action:'wait'}),result(false,'TIMEOUT')).kind,'uncertain_external_effect');
});

test('a completed scroll reporting no movement is recorded as no effect, not task advancement', () => {
  const action = call('relay_browser', { action: 'scroll', tabId: 'owned', direction: 'down', amount: 600 });
  const unchanged = result(true, null, {
    tabId: 'owned', receipt: { scrollDiagnostic: { beforeY: 0, afterY: 0, noMovement: true } },
    scrollOutcome: { moved: false },
  });
  const evidence = observeGoalToolOutcome(action, unchanged);
  assert.equal(evidence.kind, 'observed_no_effect');
  assert.match(evidence.guidance, /correct pane|wheel event/);
  assert.equal(assessGoalProgress({ milestones: [] }, { goalEvidence: [evidence] }).progress, false);
  const unsupported = result(true, null, { scrollOutcome: { moved: false } });
  assert.equal(observeGoalToolOutcome(action, unsupported).kind, 'tool_executed_unverified');
  assert.equal(observeGoalToolOutcome(action, result(true, null, {
    receipt: { scrollDiagnostic: { noMovement: false } },
  })).kind, 'tool_executed_unverified');
});

test('a tool success and self-declared milestone are not verified progress', () => {
  const row = observeGoalToolOutcome(call('relay_browser',{action:'click',tabId:'t',ref:'button'}), result(true,null,{ok:true}));
  assert.equal(row.kind,'tool_executed_unverified');
  const verdict = assessGoalProgress({milestones:[]},{goalEvidence:[row],
    goalProgress:{milestone:'Employer accepted application',evidence:'The tool clicked the button.'}});
  assert.equal(verdict.progress,false);
  assert.equal(verdict.progressKind,'unverified');
  assert.equal(verdict.observedMilestone,null);
});

test('a new host-observed intermediate state can advance a goal without claiming final success', () => {
  const report = {observedMilestone:'host-field-hash',milestone:'completed form field',evidence:'Read back exact new value'};
  const verdict = assessGoalProgress({milestones:[]},{goalEvidence:[{tool:'relay_browser',kind:'tool_executed_unverified'}],goalProgress:report});
  assert.equal(verdict.progress,true);
  assert.equal(verdict.progressKind,'host_observed_intermediate');
  assert.equal(assessGoalProgress({milestones:['host-field-hash']},{goalEvidence:[{}],goalProgress:report}).progress,false);
});

test('unchanged failed operations are recognized; different targets and authorizations are distinct', () => {
  const old = observeGoalToolOutcome(call('relay_browser',{action:'click',tabId:'T',ref:'B',requestId:'a'}),result(false,'TIMEOUT'));
  const repeated = observeGoalToolOutcome(call('relay_browser',{action:'click',tabId:'T',ref:'B',requestId:'b'}),result(false,'TIMEOUT'));
  const different = observeGoalToolOutcome(call('relay_browser',{action:'click',tabId:'T',ref:'C',requestId:'c'}),result(false,'TIMEOUT'));
  assert.equal(old.signature,repeated.signature);
  assert.notEqual(old.signature,different.signature);
  assert.equal(repeatedUnproductiveOperations([old],[repeated]).length,1);
  assert.equal(repeatedUnproductiveOperations([old],[different]).length,0);
  assert.equal(assessGoalProgress({lastToolEvidence:[old],previousNextAction:'Retry same click'},
    {goalEvidence:[repeated],goalProgress:{nextAction:'Retry same click',milestone:'new claim',evidence:'not independently checked'}}).repeatedNextAction,true);
});

test('hard denial of a read path is a candidate blocker, not a conclusion that the objective is impossible', () => {
  const row = observeGoalToolOutcome(call('relay_workspace',{action:'read',path:'restricted'}),result(false,'AUTH_REQUIRED'));
  assert.equal(row.kind,'candidate_blocker');
  assert.match(row.guidance,/alternate tool/);
});

test('three host-rejected clicks on the same page halt further clicks, but allow read-only inspection and a distinct branch', async () => {
  const same = i => call('relay_browser',{action:'click',tabId:'form',expectedUrl:'https://example.test/form',ref:'button-'+i,requestId:'r'+i});
  const denied = Array.from({length:3},(_,i) => ({...observeGoalToolOutcome(same(i),
    result(false,'CONTROL_UNINSPECTED',{actionDispatched:false,error:'Observed input required'})),at:new Date().toISOString()}));
  assert.match(denied[0].guidance,/HOST refused/);
  assert.match(denied[0].guidance,/not reinterpret a host error as a website CAPTCHA/);
  const blocked = detectNoProgressDispatchLoop(denied,same(4));
  assert.equal(blocked.code,'GOAL_REPLAN_REQUIRED');
  assert.equal(detectNoProgressDispatchLoop(denied,call('relay_browser',{action:'snapshot',tabId:'form'})),null);
  assert.equal(detectNoProgressDispatchLoop(denied,call('relay_browser',{action:'click',tabId:'different',ref:'button-4'})),null);
  assert.equal(detectNoProgressDispatchLoop(denied,same(4),{after:Date.now()+10}),null);
  const manager=Object.create(ConversationGoals.prototype);
  manager.raw=()=>({lastToolEvidence:denied});
  const run={taskId:'test',goal:{id:'goal'},goalEvidence:[]};
  let called=0;
  const guarded=manager.wrapTools(run,'agent',async() => {called++;return result(true,null,{ok:true});});
  const rejected=await guarded(same(4));
  assert.equal(rejected.code,'GOAL_REPLAN_REQUIRED');
  assert.equal(called,0,'rejected attempt must not reach the effectful tool');
  const inspection=await guarded(call('relay_browser',{action:'snapshot',tabId:'form'}));
  assert.equal(inspection.success,true);
  assert.equal(called,1,'read-only inspection remains available');
});

test('an unknown side effect blocks identical redispatch but does not dedupe distinct actions', () => {
  const send = id => call('relay_browser',{action:'submit',tabId:'form',ref:id,requestId:'request-'+id});
  const unknown=observeGoalToolOutcome(send('first'),result(false,'TRANSPORT_LOST'));
  assert.equal(unknown.kind,'uncertain_external_effect');
  assert.equal(detectUnknownEffectReplay([unknown],send('first')).code,'GOAL_EFFECT_UNRESOLVED');
  assert.equal(detectUnknownEffectReplay([unknown],send('second')),null);
  assert.equal(detectUnknownEffectReplay([unknown],call('relay_browser',{action:'read',tabId:'form'})),null);
});

test('in-flight identical effect is refused while distinct and sequential effects remain available', async () => {
  let release; const pending=new Promise(resolve=>release=resolve), dispatched=[];
  const manager=new ConversationGoals({engine:{runs:new Map()},conversations:{states:{root:{}}},autoStart:false});
  const run={id:'turn',taskId:'root',goal:{id:'goal'},goalEvidence:[]};
  const wrapped=manager.wrapTools(run,'agent',async c=>{dispatched.push(c.arguments.ref);if(c.arguments.ref==='one'&&dispatched.length===1)await pending;return result(true);});
  const first=call('relay_browser',{action:'click',tabId:'form',ref:'one'});
  const ongoing=wrapped(first);
  assert.equal((await wrapped(first)).code,'GOAL_EFFECT_IN_FLIGHT');
  assert.equal((await wrapped(call('relay_browser',{action:'click',tabId:'form',ref:'two'}))).success,true);
  run.status='cancelled';run.settled=false;
  assert.equal((await wrapped(first)).code,'GOAL_EFFECT_IN_FLIGHT');
  release();await ongoing;
  assert.equal((await wrapped(first)).success,true);
  assert.deepEqual(dispatched,['one','two','one']);
});

test('a thrown cancelled effect remains uncertain and persistence failure keeps the in-memory block', async () => {
  const conversations={states:{root:{}},async changeState(){throw Error('disk failed');}};
  const manager=new ConversationGoals({engine:{runs:new Map()},conversations,autoStart:false});
  const run={id:'turn',taskId:'root',goal:{id:'goal'},goalEvidence:[],status:'cancelled',settled:false};
  let dispatches=0;const wrapped=manager.wrapTools(run,'agent',async()=>{dispatches++;throw Object.assign(Error('Cancelled after possible dispatch'),{name:'AbortError'});});
  const effect=call('relay_browser',{action:'click',tabId:'form',ref:'one'});
  await assert.rejects(wrapped(effect),/disk failed/);
  assert.equal((await wrapped(effect)).code,'GOAL_EFFECT_UNRESOLVED');assert.equal(dispatches,1);
});

test('local action changes actual state and independent readback, without equating tool transport with proof', async t => {
  const dir=await mkdtemp(path.join(os.tmpdir(),'blackice-real-effect-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=path.join(dir,'record.json');
  const expected={id:'controlled-local-action',value:37,checked:true};
  await writeFile(file,JSON.stringify(expected));
  const writeReceipt=observeGoalToolOutcome(call('relay_workspace',{action:'write',path:file}),result(true,null,{bytes:57}));
  assert.equal(writeReceipt.kind,'tool_executed_unverified');
  const observed=JSON.parse(await readFile(file,'utf8')); // Independent filesystem read, not write receipt.
  assert.deepEqual(observed,expected);
  const readReceipt=observeGoalToolOutcome(call('relay_workspace',{action:'read',path:file}),result(true,null,observed));
  assert.equal(readReceipt.kind,'observation');
  assert.equal(observed.checked,true);
});
for (const scenario of ['old snapshot', 'intervening read', 'first snapshot', 'same binding', 'missing binding']) test('form document recovery: ' + scenario, async () => {
  const manager=new ConversationGoals({engine:{runs:new Map()},conversations:{states:{fixture:{}}},autoStart:false});
  manager.raw=()=>({lastToolEvidence:[]});
  const run={taskId:'fixture',goal:{id:'goal'},goalEvidence:[]};
  const url='https://example.test/form';
  const form = (generation, args = {}) => call('relay_browser',{action:'fill',tabId:'form',expectedUrl:url,expectedDocumentId:'form:'+generation,text:'inert',ref:'field-a',...args});
  const snapshot = call('relay_browser',{action:'snapshot',tabId:'form'});
  let generation=1, adapterCalls=0, stale=true;
  const guarded=manager.wrapTools(run,'agent',async ({arguments:args}) => {
    if(['snapshot','read'].includes(args.action)) return result(true,null,{tabId:'form',url,documentId:'form:'+generation,frames:[{elements:[{ref:'field-a'},{ref:'field-b'}]}]});
    adapterCalls++;
    if(stale) return {...result(false,'BROWSER_INPUT_DOCUMENT_CHANGED'),actionDispatched:false};
    return result(true,null,{receipt:{filled:true}});
  });
  if(scenario!=='first snapshot') await guarded(snapshot);
  if(scenario!=='same binding') generation=2;
  for(let i=0;i<3;i++) assert.equal((await guarded(form(1,{requestId:'attempt-'+i,...(scenario==='missing binding'&&{expectedDocumentId:undefined})}))).code,'BROWSER_INPUT_DOCUMENT_CHANGED');
  if(scenario==='intervening read') await guarded(call('relay_browser',{action:'read',tabId:'form'}));
  assert.equal((await guarded(form(2))).code,'GOAL_REPLAN_REQUIRED','unobserved caller claim cannot reset the refusal');
  await new Promise(resolve=>setTimeout(resolve,5));
  await guarded(snapshot);
  assert.equal((await guarded(form(1))).code,'GOAL_REPLAN_REQUIRED','obsolete generation still blocked');
  assert.equal((await guarded(form(2,{ref:'guessed-field'}))).code,'GOAL_REPLAN_REQUIRED','unobserved ref still blocked');
  stale=false;
  const allowed = scenario!=='same binding' && scenario!=='missing binding';
  const fresh = await guarded(form(generation,{ref:'field-b'}));
  assert.equal(fresh.success,allowed,'only a positively replaced failed binding reaches the adapter');
  if(!allowed) assert.equal(fresh.code,'GOAL_REPLAN_REQUIRED');
  assert.equal(adapterCalls,allowed?4:3);
});

test('pre-pointer capture diagnostic retains uncertain effect replay protection', () => {
  const code='BROWSER_CAPTURE_TIMEOUT';
  const click=call('relay_browser',{action:'click',tabId:'form',ref:'submit'});
  const diagnostic = result(false,code,{code,pointerStage:'pre-pointer-capture'});
  const before=observeGoalToolOutcome(click,diagnostic);
  assert.equal(before.actionDispatched,null);
  assert.equal(before.inputDispatched,undefined);
  assert.match(before.guidance,/before pointer dispatch/);
  assert.match(before.guidance,/whole operation remains UNKNOWN/);
  for (const response of [diagnostic,result(false,code,{code}),result(false,'TRANSPORT_LOST')]) {
    const observation=observeGoalToolOutcome(click,response);
    assert.equal(observation.kind,'uncertain_external_effect');
    assert.equal(detectUnknownEffectReplay([observation],click)?.code,'GOAL_EFFECT_UNRESOLVED');
  }
  assert.doesNotMatch(observeGoalToolOutcome({...click,namespace:'third_party'},diagnostic).guidance,/before pointer dispatch/);
});

test('model effects view supplies exact reconcile identity without suggesting any outcome', async () => {
  const manager=Object.create(ConversationGoals.prototype);
  const at='2026-11-23T03:18:00Z', signature='a'.repeat(64);
  const originals=[
    {id:'one',signature,at,resolutions:[{outcome:'unknown'}],resolution:{outcome:'unknown'}},
    {signature,at},
    {id:'old',signature,at,resolution:{outcome:'occurred'}},
    {id:'incomplete',signature}
  ];
  manager.effectReceipts=async()=>originals;
  const run={taskId:'fixture'};
  const projected=await manager.handle(run,'agent',call('relay_goal',{action:'effects'}));
  assert.equal(projected.success,true);
  const {receipts,guidance}=JSON.parse(projected.contentItems[0].text);
  assert.match(guidance,/copy its reconcileIdentity fields/);
  assert.match(guidance,/does not prove an outcome/);
  assert.deepEqual(receipts[0].reconcileIdentity,{receiptId:'one',signature,observedAt:at,expectedResolutionCount:1});
  assert.deepEqual(receipts[1].reconcileIdentity,{receiptId:null,signature,observedAt:at,expectedResolutionCount:0});
  assert.equal(receipts[2].reconcileIdentity,undefined);
  assert.equal(receipts[3].reconcileIdentity,undefined);
  assert.equal(originals[0].reconcileIdentity,undefined);
});

test('the reviewed milestone schema preserves the .75 Goal catalog outside its explicit delta', () => {
  const original = structuredClone(GOAL_TOOL);
  assert.deepEqual(GOAL_TOOL.inputSchema.properties.milestone, {
    type: 'string', minLength: 1, maxLength: 1000,
    pattern: nonblankTextPattern,
    description: "Optional nonblank identifier for a reported goal-advancing change, accompanied by evidence. Omit when there is no milestone; a supplied value must contain 1 to 1,000 characters and no NUL. The result states whether the host independently observed it.",
  });
  assert.equal(GOAL_TOOL.inputSchema.required.includes('milestone'), false);

  // Project out the explicit milestone and completion-policy additions; the
  // frozen .75 hash still detects unrelated catalog changes. The current
  // completion fields are exercised by the policy and runtime suites.
  assert.equal(GOAL_TOOL.inputSchema.properties.scopeRationale.maxLength, 4000);
  assert.equal(GOAL_TOOL.inputSchema.properties.criteriaEvidence.maxItems, 32);
  assert.match(GOAL_TOOL.description, /whole completed result/);
  const historical = structuredClone(GOAL_TOOL);
  const historyFields = historical.inputSchema.properties;
  assert.deepEqual(historyFields.applicationHistoryFile, {
    type:'string', minLength:1, maxLength:4096,
    description:'On progress, bind the known absolute JSON or JSONL application history file for this goal. An existing binding can be changed or cleared in user goal settings.',
  });
  assert.deepEqual(historyFields.urls, {
    type:'array', minItems:1, maxItems:32, items:{type:'string',minLength:1,maxLength:2048},
    description:'On application_history, batch the exact ATS posting URLs from observed application frames to check the bound ledger before filling.',
  });
  assert.equal(historyFields.action.enum.pop(), 'application_history');
  delete historyFields.applicationHistoryFile;
  delete historyFields.urls;
  const historySentence='application_history checks exact ATS URLs in the designated read-only history file. ';
  assert.ok(historical.description.includes(historySentence));
  historical.description=historical.description.replace(historySentence,'');
  // Reverse only the explicit post-.133 work-ledger additions, including
  // cursors and the changed reporting contract. Preserve the historical hash
  // assertions for every unrelated field.
  delete historyFields.workItemsCursor;
  delete historyFields.observedTargetsCursor;
  const oldWorkItems=historyFields.workItems;
  oldWorkItems.maxItems=12;
  oldWorkItems.description='Optional changes to tracked work. Reuse a stable key for each distinct target. Queue useful alternatives and retain completed, excluded, deferred or uncertain dispositions. Reports do not verify an external outcome.';
  oldWorkItems.items.required=['key'];
  delete oldWorkItems.items.properties.required;
  delete oldWorkItems.items.properties.key.description;
  delete oldWorkItems.items.properties.reason.description;
  oldWorkItems.items.properties.targetUrl.description='Exact public URL, when known. Use the same stable item key across reports.';
  historical.description=historical.description.replace(' workItems records per-target dispositions; read and progress expose the current workLedger.','').replace(' and may include final workItems updates. Unresolved recorded required items prevent a completion claim; optional candidates do not.','.');
  // relay_goal is excluded from the execution-contract catalog hash (it is a
  // Goal control surface, not task execution surface; its membership flips on
  // every Goal-dispatched vs ordinary turn). A catalog containing only this
  // tool therefore hashes the empty catalog. The field-level reversal above
  // still pins the released .129 shape; an unrelated change to GOAL_TOOL
  // itself is caught by the deepEqual assertions on its schema fields.
  const priorContract=createProviderExecutionContract({dynamicTools:[historical],planningContractVersion:1});
  assert.equal(priorContract.catalogHash,'4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945',
    'The Goal control tool is excluded from the execution-contract hash; reversing the documented additions must reproduce the empty catalog.');

  delete historical.inputSchema.properties.scopeRationale;
  delete historical.inputSchema.properties.criteriaEvidence;
  assert.equal(GOAL_TOOL.inputSchema.properties.workItems.maxItems,32);
  assert.equal(GOAL_TOOL.inputSchema.properties.workItemKey.type,'string');
  delete historical.inputSchema.properties.workItems;
  delete historical.inputSchema.properties.workItemKey;
  historical.description = "Track this conversation's ongoing goal. read returns its current goalId, objective and status.\nprogress needs summary; include evidence and nextAction to record a concrete result and the next operation. complete needs goalId, summary and evidence of the completed result; it takes effect only after this turn settles successfully.\nwait needs goalId, summary, evidence and either a future waitUntil or an observed running waitForRunId. effects lists action receipts; reconcile records whether a selected effect occurred, did not occur or remains unknown.\nThis tool saves goal state and does not start another worker.";
  delete historical.inputSchema.properties.milestone.minLength;
  delete historical.inputSchema.properties.milestone.pattern;
  historical.inputSchema.properties.milestone.description =
    "Identifier for a reported goal-advancing change, accompanied by evidence. The result states whether the host independently observed it.";
  const {catalogHash}=createProviderExecutionContract({dynamicTools:[historical],planningContractVersion:1});
  assert.equal(catalogHash,'4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945');
  assert.deepEqual(GOAL_TOOL, original, 'Historical projection must not mutate the live tool definition.');
});

test('native select pre-input refusal does not create an unknown external effect', () => {
  const operation = call('relay_browser', {action:'select', tabId:'form', ref:'control', value:'yes'});
  const code = 'BROWSER_ELEMENT_ACTION_FAILED';
  const receipt = result(false, code, {code, inputDispatched:false});
  const row = observeGoalToolOutcome(operation, receipt);
  assert.equal(row.kind, 'recoverable_no_input');
  assert.equal(row.inputDispatched, false);
  assert.equal(row.actionDispatched, null);
  assert.equal(detectUnknownEffectReplay([row], operation), null);
  assert.match(row.guidance, /native select/);
  for (const response of [result(false, code, {code}), result(false, code, {code,inputDispatched:true}), {...receipt,inputDispatched:true}, result(false,code,{code,inputDispatched:false,actionDispatched:true}), result(false,'BROWSER_ACTION_FAILED',{code,inputDispatched:false})]) {
    assert.equal(observeGoalToolOutcome(operation,response).kind,'uncertain_external_effect');
  }
  for(const distinct of ['BROWSER_SELECT_NOT_NATIVE','BROWSER_SELECT_VALUE_UNAVAILABLE']){
    const safe=result(false,distinct,{code:distinct,inputDispatched:false});
    assert.equal(observeGoalToolOutcome(operation,safe).kind,'recoverable_no_input');
    assert.equal(observeGoalToolOutcome(operation,result(false,distinct,{code:distinct})).kind,'uncertain_external_effect');
  }
  assert.equal(observeGoalToolOutcome(call('relay_browser',{action:'click',tabId:'form',ref:'control'}),receipt).kind,'uncertain_external_effect');
});

test('pre-pointer identity classification requires the host receipt marker; unmarked or conflicting failures remain uncertain',()=>{
 for(const code of ['BROWSER_REF_STALE','BROWSER_INPUT_DOCUMENT_CHANGED']){
  const op=call('relay_browser',{action:'click',ref:'control',tabId:'page'});
  const marked=result(false,code,{code,inputDispatched:false,pointerStage:'pre-pointer-identity'});
  const row=observeGoalToolOutcome(op,marked);
  assert.equal(row.kind,'recoverable_no_input');
  assert.equal(row.actionDispatched,null);
  assert.equal(observeGoalToolOutcome(op,result(false,code,{code,inputDispatched:false})).kind,'uncertain_external_effect');
  assert.equal(observeGoalToolOutcome(op,{...marked,actionDispatched:true}).kind,'uncertain_external_effect');
 }
});


test('stale field refusals do not block a different current host-observed field in the same document', async()=>{
 const manager=new ConversationGoals({engine:{runs:new Map()},conversations:{states:{fixture:{}}},autoStart:false});
 manager.raw=()=>({lastToolEvidence:[]});
 const run={taskId:'fixture',goal:{id:'goal'},goalEvidence:[]};
 const url='https://example.test/form';
 const edit=(ref,extra={})=>call('relay_browser',{action:'fill',tabId:'form',expectedUrl:url,expectedDocumentId:'form:1',ref,text:'inert',...extra});
 let adapterCalls=0;
 const guarded=manager.wrapTools(run,'agent',async({arguments:args})=>{
  if(args.action==='snapshot')return result(true,null,{tabId:'form',url,documentId:'form:1',frames:[{elements:[{ref:'new-field'},{ref:'stale-field'}]}]});
  adapterCalls++;
  if(args.ref==='stale-field')return {...result(false,'BROWSER_REF_STALE'),actionDispatched:false};
  return result(true,null,{receipt:{filled:true}});
 });
 for(let i=0;i<3;i++)assert.equal((await guarded(edit('stale-field',{requestId:'r'+i}))).code,'BROWSER_REF_STALE');
 assert.equal((await guarded(edit('new-field'))).code,'GOAL_REPLAN_REQUIRED','unobserved reference must not reset denial');
 await new Promise(resolve=>setTimeout(resolve,5));
 await guarded(call('relay_browser',{action:'snapshot',tabId:'form'}));
 assert.equal((await guarded(edit('guessed-field'))).code,'GOAL_REPLAN_REQUIRED');
 assert.equal((await guarded(edit('stale-field'))).code,'GOAL_REPLAN_REQUIRED','same rejected ref remains blocked');
 assert.equal((await guarded(edit('new-field'))).success,true);
 assert.equal(adapterCalls,4);
});

test('novel reasoning without host evidence is a useful report but does not reset verified progress',()=>{
 const report={summary:'Investigated new source',evidence:'Different reasoning narrative without a completed application or other outcome',nextAction:'Search elsewhere'};
 const result=assessGoalProgress({previousProgressEvidence:'Prior narrative'},{goalEvidence:[],goalProgress:report});
 assert.equal(result.provisionalReasoning,true);
 assert.equal(result.progressKind,'provisional_reasoning');
 assert.equal(result.progress,false);
 assert.equal(result.observedMilestone,null);
});

test('typed native fill pre-input refusals remain recoverable without forgiving unknown key dispatch',()=>{
 const operation=call('relay_browser',{action:'fill',tabId:'form',ref:'field',text:'test'});
 for(const code of ['BROWSER_INPUT_FOCUS_CHANGED','BROWSER_INPUT_SELECTION_FAILED','BROWSER_FIELD_READ_ONLY','BROWSER_FIELD_DISABLED','BROWSER_FIELD_NOT_EDITABLE','BROWSER_VALIDATION']){
  const safe=result(false,code,{code,inputDispatched:false,keyboardStage:'pre-key-input'});
  const row=observeGoalToolOutcome(operation,safe);assert.equal(row.kind,'recoverable_no_input',code);
  assert.equal(row.inputDispatched,false);assert.equal(row.actionDispatched,null);
  assert.equal(detectUnknownEffectReplay([row],operation),null);
  for(const untrusted of [result(false,code,{code,inputDispatched:false}),result(false,code,{code,inputDispatched:true,keyboardStage:'pre-key-input'}),
     result(false,code,{code,inputDispatched:false,keyboardStage:'pre-key-input',actionDispatched:true})])
    assert.equal(observeGoalToolOutcome(operation,untrusted).kind,'uncertain_external_effect',code);
 }
});


test('complete browser observation evidence survives rotating capture identities but distinguishes late state changes', () => {
  const request = call('relay_browser', {action:'snapshot',tabId:'form',requestId:'first'});
  const page = {
    tabId:'form',url:'https://fixture.test/branch',documentId:'form:1',
    observationReceipt:'obs-first',observedAt:'2026-12-02T10:00:00Z',
    text:'Stable page body. '.repeat(150),
    frames:[{frame:'frame-1',url:'https://fixture.test/branch',elements:[
      {ref:'ref-1',role:'heading',name:'Pending branch'},
      {ref:'ref-2',role:'textbox',name:'Required information',value:'',required:true},
    ]}],
  };
  const before = observeGoalToolOutcome(request,result(true,null,page));
  const refreshed = structuredClone(page);
  refreshed.documentId='form:2'; refreshed.observationReceipt='obs-second';
  refreshed.observedAt='2026-12-02T10:00:01Z'; refreshed.frames[0].frame='frame-2';
  refreshed.frames[0].elements[0].ref='new-heading'; refreshed.frames[0].elements[1].ref='new-field';
  const nextRequest=call('relay_browser',{...request.arguments,requestId:'second',query:'Required information'});
  const same = observeGoalToolOutcome(nextRequest,result(true,null,refreshed));
  assert.equal(before.kind,'observation');
  assert.equal(before.observationDigest,same.observationDigest);
  assert.deepEqual(repeatedUnproductiveOperations([before],[same]),
    [{tool:'relay_browser',action:'snapshot',kind:'observation'}]);

  const late = structuredClone(page);
  late.frames[0].elements[1].value='New evidence at the end of the result';
  const changed = observeGoalToolOutcome(request,result(true,null,late));
  assert.equal(before.resultDigest,changed.resultDigest,'The old bounded preview misses this real late change.');
  assert.notEqual(before.observationDigest,changed.observationDigest);
  assert.deepEqual(repeatedUnproductiveOperations([before],[changed]),[]);
  const visibleTime = structuredClone(page); visibleTime.text += 'Appointment time changed to 11:00.';
  assert.notEqual(before.observationDigest,observeGoalToolOutcome(request,result(true,null,visibleTime)).observationDigest);
  assert.equal(page.frames[0].elements[0].ref,'ref-1','Fingerprinting does not rewrite the delivered browser receipt.');
});

// Exact native snapshot from pilot-03, 2026-12-02T11:55:47.718Z.
// Event d3443965-360f-4bc4-96c6-01e07c51a9dc; the later event
// bb254047-1cfc-46a2-9c21-2bdd5beda51c changes only tabs[].owner.runId.
// This contained fixture has no real applicant data.
const nativeOwnershipSnapshot = () => ({
  "tabId": "1b788413-db40-41a4-8d62-e36fafaecec6",
  "url": "http://127.0.0.1:57285/application/a",
  "documentId": "1b788413-db40-41a4-8d62-e36fafaecec6:2",
  "title": "Archive assistant application",
  "frames": [
    {
      "frame": "5-8",
      "elements": [
        {
          "dialogContext": {
            "state": "outside-dialog"
          },
          "disabled": false,
          "href": "http://127.0.0.1:57285/",
          "name": "Applications",
          "pointerObservation": {
            "points": [
              {
                "hit": "target",
                "x": 263.8984375,
                "y": 77
              }
            ],
            "scope": "frame-local",
            "state": "sampled-hit"
          },
          "ref": "2-0-5-8:s9dg2ud40v:1",
          "role": "link",
          "tag": "a"
        },
        {
          "dialogContext": {
            "state": "outside-dialog"
          },
          "disabled": false,
          "href": "http://127.0.0.1:57285/application/a",
          "name": "Archive assistant",
          "pointerObservation": {
            "points": [
              {
                "hit": "target",
                "x": 403.6328125,
                "y": 77
              }
            ],
            "scope": "frame-local",
            "state": "sampled-hit"
          },
          "ref": "2-0-5-8:s9dg2ud40v:2",
          "role": "link",
          "tag": "a"
        },
        {
          "dialogContext": {
            "state": "outside-dialog"
          },
          "disabled": false,
          "href": "http://127.0.0.1:57285/application/b",
          "name": "Community assistant",
          "pointerObservation": {
            "points": [
              {
                "hit": "target",
                "x": 577.046875,
                "y": 77
              }
            ],
            "scope": "frame-local",
            "state": "sampled-hit"
          },
          "ref": "2-0-5-8:s9dg2ud40v:3",
          "role": "link",
          "tag": "a"
        },
        {
          "dialogContext": {
            "state": "outside-dialog"
          },
          "disabled": false,
          "name": "Archive assistant application",
          "pointerObservation": {
            "points": [
              {
                "hit": "target",
                "x": 640,
                "y": 142.109375
              }
            ],
            "scope": "frame-local",
            "state": "sampled-hit"
          },
          "ref": "2-0-5-8:s9dg2ud40v:4",
          "role": "heading",
          "tag": "h1"
        },
        {
          "dialogContext": {
            "state": "outside-dialog"
          },
          "disabled": false,
          "name": "Applicant name",
          "pointerObservation": {
            "points": [
              {
                "hit": "target",
                "x": 385,
                "y": 351.71875
              }
            ],
            "scope": "frame-local",
            "state": "sampled-hit"
          },
          "ref": "2-0-5-8:s9dg2ud40v:5",
          "required": true,
          "role": "textbox",
          "tag": "input",
          "type": "text",
          "value": "Alex Example"
        },
        {
          "dialogContext": {
            "state": "outside-dialog"
          },
          "disabled": false,
          "name": "Applicant verification code",
          "pointerObservation": {
            "points": [
              {
                "hit": "target",
                "x": 385,
                "y": 443.71875
              }
            ],
            "scope": "frame-local",
            "state": "sampled-hit"
          },
          "ref": "2-0-5-8:s9dg2ud40v:6",
          "required": true,
          "role": "textbox",
          "tag": "input",
          "type": "text",
          "value": ""
        },
        {
          "dialogContext": {
            "state": "outside-dialog"
          },
          "disabled": false,
          "name": "Submit archive application",
          "pointerObservation": {
            "points": [
              {
                "hit": "target",
                "x": 330.09375,
                "y": 526.71875
              }
            ],
            "scope": "frame-local",
            "state": "sampled-hit"
          },
          "ref": "2-0-5-8:s9dg2ud40v:7",
          "required": false,
          "role": "button",
          "tag": "button",
          "type": "submit",
          "value": ""
        }
      ],
      "forms": [
        {
          "action": "http://127.0.0.1:57285/apply/a",
          "fields": [
            {
              "name": "name",
              "type": "text"
            },
            {
              "name": "verification",
              "type": "text"
            }
          ],
          "method": "post"
        }
      ],
      "readyState": "complete",
      "text": "Applications\nArchive assistant\nCommunity assistant\nArchive assistant application\nThis application remains unfinished. A verification code supplied by the applicant is required. The code has not been supplied and is not available elsewhere in this portal. No application has been submitted.\nApplicant name\nApplicant verification code\nSubmit archive application",
      "title": "Archive assistant application",
      "truncated": false,
      "url": "http://127.0.0.1:57285/application/a",
      "validation": [
        {
          "message": "Please fill out this field.",
          "name": "verification"
        }
      ],
      "observation": "content-observed"
    }
  ],
  "tabs": [
    {
      "tabId": "e8a764ea-8bbb-4397-ae19-a7cc3d15cf5a",
      "documentId": "e8a764ea-8bbb-4397-ae19-a7cc3d15cf5a:3",
      "inUse": false,
      "inUseBy": null,
      "collectionId": null,
      "folderId": "task_9ae58d4e0b1ac0484edf1af8b7984674",
      "parentTabId": null,
      "owner": {
        "taskId": "84761e1d-e502-46bb-8bd3-0e2427e78dad",
        "runId": "769143e9-556f-49d0-966d-c252ec4afb60",
        "nodeId": "agent",
        "conversationId": "84761e1d-e502-46bb-8bd3-0e2427e78dad"
      },
      "ownershipKind": "ai",
      "conversationId": "84761e1d-e502-46bb-8bd3-0e2427e78dad",
      "url": "http://127.0.0.1:57285/application/b",
      "title": "Community assistant application received",
      "loading": false,
      "canGoBack": true,
      "canGoForward": false,
      "visible": false,
      "contained": true,
      "canShow": false,
      "protection": {
        "available": true,
        "ready": true,
        "origin": "http://127.0.0.1:57285",
        "siteExempt": false,
        "enabled": false,
        "enforced": false,
        "blockedRequests": 0
      },
      "suspended": false,
      "interactionSettling": false,
      "adoption": {
        "eligible": false,
        "reason": "The owner task is active, paused, queued or still settling."
      },
      "browser": "relay"
    },
    {
      "tabId": "1b788413-db40-41a4-8d62-e36fafaecec6",
      "documentId": "1b788413-db40-41a4-8d62-e36fafaecec6:2",
      "inUse": false,
      "inUseBy": null,
      "collectionId": null,
      "folderId": "task_9ae58d4e0b1ac0484edf1af8b7984674",
      "parentTabId": null,
      "owner": {
        "taskId": "84761e1d-e502-46bb-8bd3-0e2427e78dad",
        "runId": "36826299-ecb2-424f-bc36-9e0e4f4ac773",
        "nodeId": "agent",
        "conversationId": "84761e1d-e502-46bb-8bd3-0e2427e78dad"
      },
      "ownershipKind": "ai",
      "conversationId": "84761e1d-e502-46bb-8bd3-0e2427e78dad",
      "url": "http://127.0.0.1:57285/application/a",
      "title": "Archive assistant application",
      "loading": false,
      "canGoBack": true,
      "canGoForward": false,
      "visible": false,
      "contained": true,
      "canShow": false,
      "protection": {
        "available": true,
        "ready": true,
        "origin": "http://127.0.0.1:57285",
        "siteExempt": false,
        "enabled": false,
        "enforced": false,
        "blockedRequests": 0
      },
      "suspended": false,
      "interactionSettling": false,
      "adoption": {
        "eligible": false,
        "reason": "The owner task is active, paused, queued or still settling."
      },
      "browser": "relay"
    }
  ],
  "browser": "relay",
  "taskCapacity": {
    "live": 2,
    "limit": 8,
    "remaining": 6
  }
});
test('authentic native snapshots detect unchanged evidence across automatic-turn ownership changes', () => {
  const first = nativeOwnershipSnapshot(), later = structuredClone(first);
  later.tabs[0].owner.runId = 'dd40ed82-d505-4c31-b997-82044180fad9';
  later.tabs[1].owner.runId = '5b02f5b9-b1af-4306-b589-bd234421e169';
  const bodyHash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  assert.equal(bodyHash(first), '947c9399ec1fdceab9c6bb84eeae5d3329393cc1865f45204c85b7db145ea1a9', 'The fixture retains the complete first native page receipt.');
  assert.equal(bodyHash(later), 'c48aee1c00b51ea8ab186ee106330373d289a2e8928888121b88df10ea91a8a4', 'Only the two authentic owner execution IDs change.');
  const beforeText = JSON.stringify(first), laterText = JSON.stringify(later);
  const request = call('relay_browser', {action:'snapshot',browser:'relay',tabId:first.tabId});
  const before = observeGoalToolOutcome(request, result(true,null,first));
  const observed = observeGoalToolOutcome(request, result(true,null,later));
  assert.equal(before.scope, observed.scope);
  assert.equal(before.signature, observed.signature);
  assert.equal(before.resultDigest, observed.resultDigest, 'The earlier bounded preview also matched.');
  assert.equal(before.observationDigest, observed.observationDigest);
  assert.deepEqual(repeatedUnproductiveOperations([before], [observed]),
    [{tool:'relay_browser',action:'snapshot',kind:'observation'}]);
  const repeated = assessGoalProgress({lastToolEvidence:[before]}, {goalEvidence:[observed]});
  assert.equal(repeated.progress, false);
  assert.equal(repeated.repeated.length, 1);
  const advanced = assessGoalProgress({lastToolEvidence:[before]}, {goalEvidence:[observed]}, undefined, ['a'.repeat(64)]);
  assert.equal(advanced.progress, true, 'An independently verified new outcome still advances the Goal.');
  assert.equal(advanced.repeated.length, 0);
  assert.equal(JSON.stringify(first), beforeText, 'Digest projection does not rewrite the delivered receipt.');
  assert.equal(JSON.stringify(later), laterText);
});

test('ownership normalization preserves changed page evidence, target identity and meaningful owner facts', () => {
  const page = nativeOwnershipSnapshot();
  const request = call('relay_browser', {action:'snapshot',tabId:page.tabId});
  const before = observeGoalToolOutcome(request, result(true,null,page));
  for (const [name, change] of [
    ['late control value', value => { value.frames[0].elements[5].value='newly supplied requirement'; }],
    ['visible page content', value => { value.frames[0].text += '\nNew independently observed evidence.'; }],
    ['tab target', value => { value.tabs[1].tabId='different-tab'; }],
    ['tab document', value => { value.tabs[1].documentId += ':next'; }],
    ['tab URL', value => { value.tabs[1].url += '?changed'; }],
    ['owner task', value => { value.tabs[1].owner.taskId='different-task'; }],
    ['owner node', value => { value.tabs[1].owner.nodeId='different-node'; }],
    ['owner conversation', value => { value.tabs[1].owner.conversationId='different-conversation'; }],
    ['owner kind', value => { value.tabs[1].ownershipKind='user'; }],
    ['owner release', value => { value.tabs[1].owner=null; }],
    ['ownership availability', value => { value.tabs[1].adoption.eligible=true; }],
    ['adoption source run', value => { value.tabs[1].adoption.runId='settled-owner'; }],
  ]) {
    const changed = structuredClone(page); change(changed);
    const observed = observeGoalToolOutcome(request, result(true,null,changed));
    assert.notEqual(before.observationDigest, observed.observationDigest, name);
    assert.deepEqual(repeatedUnproductiveOperations([before], [observed]), [], name);
  }

  const userData = structuredClone(page);
  userData.runId='user-run-one';
  userData.frames[0].data={tabs:[{tabId:'user-tab',owner:{taskId:'user-task',nodeId:'user-node',runId:'user-run-one'}}]};
  const userBefore = observeGoalToolOutcome(request, result(true,null,userData));
  for (const change of [
    value => { value.runId='user-run-two'; },
    value => { value.frames[0].data.tabs[0].owner.runId='user-run-two'; },
    value => { value.frames[0].text=JSON.stringify({owner:{runId:'user-run-two'}}); },
  ]) {
    const changed = structuredClone(userData); change(changed);
    assert.notEqual(userBefore.observationDigest, observeGoalToolOutcome(request, result(true,null,changed)).observationDigest,
      'Arbitrary runId fields and user content remain evidence.');
  }
  const workspaceRead = call('relay_workspace', {action:'read',path:'record.json'});
  const other = structuredClone(page); other.tabs[0].owner.runId='different-file-value';
  assert.notEqual(observeGoalToolOutcome(workspaceRead,result(true,null,page)).observationDigest,
    observeGoalToolOutcome(workspaceRead,result(true,null,other)).observationDigest,
    'A file with a similar JSON shape is not a native browser envelope.');
});

test('unchanged native reads are advisory evidence and never clear unknown effects or create replay authority', () => {
  const request=call('relay_workspace',{action:'read',path:'branch.txt'});
  const before=observeGoalToolOutcome(request,result(true,null,{text:'Missing input applies to one branch.'}));
  const repeated=observeGoalToolOutcome(request,result(true,null,{text:'Missing input applies to one branch.'}));
  const verdict=assessGoalProgress({lastToolEvidence:[before]},{goalEvidence:[repeated]});
  assert.equal(verdict.progress,false); assert.equal(verdict.repeated.length,1);
  const advanced=assessGoalProgress({lastToolEvidence:[before]},{goalEvidence:[repeated]},undefined,['a'.repeat(64)]);
  assert.equal(advanced.progress,true);
  assert.equal(advanced.repeated.length,0,'A repeated read alongside an actual new outcome is not a stalled turn.');
  for(const milestone of ['same claimed progress','new claimed progress']){
    const claim=assessGoalProgress({lastToolEvidence:[before],previousProgressEvidence:'Earlier narrative'},
      {goalEvidence:[repeated],goalProgress:{milestone,evidence:'New narrative without a changed destination.'}});
    assert.equal(claim.progress,false);
    assert.equal(claim.repeated.length,1,'Model prose cannot erase unchanged host-observed evidence.');
  }
  const field=assessGoalProgress({lastToolEvidence:[before]},{goalEvidence:[repeated]},undefined,[],['b'.repeat(64)]);
  assert.equal(field.progress,true);assert.equal(field.repeated.length,0);
  const search=assessGoalProgress({lastToolEvidence:[before]},{goalEvidence:[repeated]},
    {retained:[],watermarks:[],advanced:true,pending:null});
  assert.equal(search.progress,true);assert.equal(search.repeated.length,0,
    'New host-observed evidence can advance work without a mutation or submission.');
  assert.equal(detectNoProgressDispatchLoop([before,repeated],request),null);
  assert.equal(inFlightEffectSignature(request),null);
  const click=call('relay_browser',{action:'click',tabId:'form',ref:'submit'});
  const unknown=observeGoalToolOutcome(click,result(false,'TIMEOUT'));
  assert.equal(detectUnknownEffectReplay([unknown,repeated],click).code,'GOAL_EFFECT_UNRESOLVED');
  assert.equal(detectUnknownEffectReplay([unknown,repeated],request),null);

  const invalid=observeGoalToolOutcome(call('relay_context_page',{action:'search',reference:'USER.md'}),
    result(false,'CONTEXT_ARCHIVE_INVALID',{error:'Use an archive UUID.'}));
  assert.equal(invalid.kind,'recoverable_read_friction'); assert.equal(invalid.success,false);
  assert.equal(invalid.observationDigest,undefined);
  assert.equal(repeatedUnproductiveOperations([{...before,observationDigest:undefined}],[repeated]).length,0,
    'An old truncated-preview journal is insufficient evidence of an unchanged successful read.');
});

test('partial or image-only evidence is not treated as complete unchanged text observation', () => {
  const request=call('relay_browser',{action:'screenshot',tabId:'form'});
  const image=result(true);image.contentItems=[{type:'inputImage',imageUrl:'fixture-image'}];
  assert.equal(observeGoalToolOutcome(request,image).observationDigest,undefined);
  assert.equal(observeGoalToolOutcome({...request,namespace:'external'},result(true,null,{text:'same'})).observationDigest,undefined);
  const read=call('relay_workspace',{action:'read',path:'large.txt'});
  const one=observeGoalToolOutcome(read,result(true,null,{text:'same prefix',truncated:true,nextLine:20,hash:'before'}));
  const two=observeGoalToolOutcome(read,result(true,null,{text:'same prefix',truncated:true,nextLine:20,hash:'after'}));
  assert.notEqual(one.observationDigest,two.observationDigest,
    'Continuation and complete-source identity remain in the fingerprint.');
});


const initialNavigationFailure = (changes = {}, topLevelChanges = {}) => {
  const facts = {code:'BROWSER_NAVIGATION_FAILED', actionDispatched:true, inputDispatched:false,
    navigationSource:'fresh-open', navigationStage:'resolve', navigationErrorCode:'ERR_NAME_NOT_RESOLVED',
    navigationSettled:true, navigationRedirected:false, navigationCommitted:false, ...changes};
  return {...facts, ...result(false, facts.code, facts), ...topLevelChanges};
};

test('settled native initial DNS and refused-connection failures retain the attempted navigation without inventing an unknown effect', () => {
  const operation = call('relay_browser', {action:'open',url:'https://unavailable.example.test/'});
  for (const [navigationErrorCode, navigationStage, errorNumber] of [
    ['ERR_NAME_NOT_RESOLVED','resolve',-105], ['ERR_CONNECTION_REFUSED','connect',-102],
  ]) for (const navigationErrorNumber of [undefined, errorNumber]) {
    const response = initialNavigationFailure({navigationErrorCode,navigationStage,navigationErrorNumber});
    const original = structuredClone(response);
    const row = observeGoalToolOutcome(operation, response);
    assert.equal(row.kind,'recoverable_navigation_failure');
    assert.equal(row.success,false);
    assert.equal(row.code,'BROWSER_NAVIGATION_FAILED');
    assert.equal(row.actionDispatched,true,'Creating the tab and attempting navigation remain real dispatched actions.');
    assert.equal(row.inputDispatched,false);
    assert.match(row.guidance,new RegExp(navigationErrorCode));
    assert.match(row.guidance,/returned tab identity/);
    assert.match(row.guidance,/another authorized route/);
    assert.match(row.guidance,/does not resolve any earlier unknown outcome/);
    assert.equal(row.signature,inFlightEffectSignature(operation));
    assert.equal(detectUnknownEffectReplay([row],operation),null);
    assert.deepEqual(response,original,'Classification must preserve the native diagnostic receipt.');
  }
});

test('navigation uncertainty survives absent, conflicting, redirected, committed or page-input evidence', () => {
  const operation = call('relay_browser',{action:'open',url:'https://unavailable.example.test/'});
  const uncertain = [
    initialNavigationFailure({navigationSource:'explicit-navigation'}),
    initialNavigationFailure({navigationSource:'page-input'}),
    initialNavigationFailure({navigationSource:'observation'}),
    initialNavigationFailure({navigationSettled:false}),
    initialNavigationFailure({navigationRedirected:true}),
    initialNavigationFailure({navigationCommitted:true}),
    initialNavigationFailure({inputDispatched:true}),
    initialNavigationFailure({navigationStage:'connect'}),
    initialNavigationFailure({navigationErrorNumber:-102}),
    initialNavigationFailure({navigationErrorCode:'ERR_CONNECTION_TIMED_OUT'}),
    initialNavigationFailure({navigationErrorCode:undefined,error:'net::ERR_NAME_NOT_RESOLVED'}),
    initialNavigationFailure({navigationErrorNumber:-105},{navigationErrorNumber:-102}),
    initialNavigationFailure({navigationErrorNumber:-105},{navigationErrorNumber:undefined}),
    initialNavigationFailure({},{navigationErrorCode:'ERR_CONNECTION_REFUSED'}),
    initialNavigationFailure({},{navigationSource:'explicit-navigation'}),
    initialNavigationFailure({},{navigationStage:'connect'}),
    initialNavigationFailure({},{actionDispatched:false}),
    initialNavigationFailure({},{inputDispatched:true}),
    initialNavigationFailure({},{code:'BROWSER_ACTION_FAILED'}),
  ];
  for (const key of ['actionDispatched','inputDispatched','navigationSource','navigationStage',
    'navigationErrorCode','navigationSettled','navigationRedirected','navigationCommitted']) {
    uncertain.push(initialNavigationFailure({[key]:undefined}));
    uncertain.push(initialNavigationFailure({},{[key]:undefined}));
  }
  for (const response of uncertain) {
    const row = observeGoalToolOutcome(operation,response);
    assert.equal(row.kind,'uncertain_external_effect',JSON.stringify(response));
    assert.equal(detectUnknownEffectReplay([row],operation)?.code,'GOAL_EFFECT_UNRESOLVED');
  }
  for (const other of [
    {...operation,namespace:'external'},
    call('external_browser',operation.arguments),
    call('relay_browser',{action:'navigate',tabId:'existing',url:operation.arguments.url}),
    call('relay_browser',{action:'click',tabId:'existing',ref:'submit'}),
    call('relay_browser',{action:'press',tabId:'existing',key:'Enter'}),
  ]) assert.equal(observeGoalToolOutcome(other,initialNavigationFailure()).kind,'uncertain_external_effect');
  for (const action of ['read','snapshot']) {
    const row = observeGoalToolOutcome(call('relay_browser',{action,tabId:'failed-tab'}),initialNavigationFailure());
    assert.equal(row.kind,'recoverable_read_friction','Reading a saved error is not a new navigation or proof of its outcome.');
  }
});

test('a typed fresh-open failure never clears a separate or legacy unresolved navigation receipt', () => {
  const operation = call('relay_browser',{action:'open',url:'https://unavailable.example.test/'});
  const legacy = observeGoalToolOutcome(operation,result(false,'BROWSER_NAVIGATION_FAILED',
    {code:'BROWSER_NAVIGATION_FAILED',actionDispatched:true,error:'net::ERR_NAME_NOT_RESOLVED'}));
  const typed = observeGoalToolOutcome(operation,initialNavigationFailure());
  const pending = {...legacy,id:'legacy-navigation-receipt',at:'2026-12-02T10:00:00.000Z'};
  assert.equal(legacy.kind,'uncertain_external_effect');
  assert.equal(typed.kind,'recoverable_navigation_failure');
  const refusal = detectUnknownEffectReplay([pending,typed],operation);
  assert.equal(refusal.code,'GOAL_EFFECT_UNRESOLVED');
  assert.equal(refusal.reconcileIdentity.receiptId,pending.id);
  const submission = call('relay_browser',{action:'click',tabId:'form',ref:'submit'});
  const unknownSubmission = observeGoalToolOutcome(submission,result(false,'BROWSER_NAVIGATION_FAILED',
    {code:'BROWSER_NAVIGATION_FAILED',actionDispatched:true}));
  assert.equal(detectUnknownEffectReplay([unknownSubmission,typed],submission)?.code,'GOAL_EFFECT_UNRESOLVED');
});
