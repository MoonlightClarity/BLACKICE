import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createRetrievalToolHandler } from '../lib/retrieval-tools.mjs';
import { ConversationGoals } from '../lib/conversation-goals.mjs';
import { CodexRuntime } from '../lib/codex.mjs';
import { createGoalThreadContinuation } from '../lib/goal-thread-continuation.mjs';

function fixture(mode = 'manual') {
  const now = Date.parse('2026-12-05T12:00:00Z');
  const goal = { id: 'g', generation: 2, objective: 'Find current sources', status: 'active',
    completionMode: mode, currentRunId: 'r', maxTurns: null, maxMinutes: null, activatedAt: new Date(now).toISOString() };
  const run = { id: 'r', taskId: 't', status: 'running', settled: false, goal: { ...goal },
    goalEvidence: [], nodes: { agent: {} }, abortController: new AbortController() };
  const state = { state: 'active', goal };
  const goals = new ConversationGoals({ engine: { runs: new Map([['r', run]]) }, conversations: { states: { t: state } }, now: () => now });
  const bind = () => createGoalThreadContinuation({ run, nodeId: 'agent', goals, signal: run.abortController.signal });
  return { run, state, goals, goal, bind, now };
}

const progress = turnId => ({ turnId, output: 'The next useful step is to inspect the next source.' });

function observed(signature, changes = {}) {
  return { tool: 'relay_workspace', action: 'read', kind: 'observation', scope: signature,
    signature, observationDigest: signature, success: true, ...changes };
}

async function formFixture(changes = {}) {
  const f = fixture();
  const page = {browser:'relay', tabId:'tab-1', documentId:'doc-1', url:'https://forms.test/contact',
    observationReceipt:'obs-1', frames:[{frame:'frame-1', elements:[
      {formId:'contact',name:'Contact email',tag:'input',type:'email',role:'textbox',ref:'email-1',
        value:'',required:true,disabled:false,...changes}]}]};
  const status = {acceptingActions:true,tabs:[{tabId:page.tabId,documentId:page.documentId,url:page.url}]};
  f.goals.engine.browser = {status:() => status};
  f.goal.objective = f.run.goal.objective = 'Complete the contact form using the saved information.';
  const observe = (action = 'snapshot', body = page, name = 'relay_browser', args = {}) =>
    f.goals.wrapTools(f.run, 'agent', async () => ({success:true,
      contentItems:[{type:'inputText',text:JSON.stringify(body)}]}))(
      {name,arguments:{action,browser:'relay',tabId:page.tabId,...args}});
  await observe();
  // Seed the identical previous-run evidence: .121's normal distinct-evidence
  // branch would otherwise be enough to extend this final without the form path.
  f.goal.lastToolEvidence = [...f.run.goalEvidence];
  return {...f,page,status,observe};
}

const formFinal = {turnId:'first', output:'The next step is to fill the current form.'};

test('a bound native form preserves actionable input across skill and tab reads on the same thread', async () => {
  const f = await formFixture();
  await f.observe('read', {entry:{id:'active-skill'}}, 'relay_skills');
  await f.observe('tabs', f.status);
  const controller = f.bind();
  const decision = controller.beforeFinal(formFinal);
  assert.match(decision.prompt, /Continue the form action/);
  assert.match(decision.prompt, /email-1/);
  assert.equal(decision.isStillAdmitted(), true);

  const requests = [];
  const native = {threadId:'same-thread',turnId:'first',pendingDirections:[],toolController:new AbortController(),
    finalMessageEvents:[{type:'message',text:formFinal.output}],usage:{},completedReviewTurns:new Set(),
    messages:new Map(),contextPrompt:'Complete the contact form',turnOptions:{},onBeforeFinal:() => decision};
  await CodexRuntime.prototype._reviewFinal.call({_emitRun() {}, _finalOutput:() => formFinal.output,
    _flushPendingDirections:async () => {}, _request:async (operation,args) => {
      requests.push([operation,args.threadId]); return {turn:{id:'second'}};
    }}, native);
  assert.deepEqual(requests,[['turn/start','same-thread']]);
  assert.equal(controller.beforeFinal({...formFinal,turnId:'second'}), null);
  assert.equal(f.run.goalFormReviewKeys.length, 1);

  f.goals.conversations.changeState = async (_, patch) => Object.assign(f.state, patch);
  f.goals.publish = () => {};
  f.goals.schedule = () => {};
  Object.assign(f.run, {status:'completed',settled:true});
  await f.goals.settled('t', f.run);
  assert.deepEqual(f.state.goal.lastSettlementAssessment.formReviewKeys, f.run.goalFormReviewKeys);
  const next = await formFixture({ref:'rotated-ref'});
  next.goal.lastSettlementAssessment = f.state.goal.lastSettlementAssessment;
  assert.equal(next.bind().beforeFinal(formFinal), null);
});

test('an anonymous native form qualifies through its observed form owner while an unassociated input does not', async () => {
  const anonymous = await formFixture({formId:undefined,hasFormOwner:true});
  assert.match(anonymous.bind().beforeFinal(formFinal).prompt, /Continue the form action/);
  const unassociated = await formFixture({formId:undefined});
  assert.equal(unassociated.bind().beforeFinal(formFinal), null);
});

test('apply, registration and enrollment use native radio-group or checkbox validation without selecting an answer', async () => {
  const output='The application remains incomplete. A required question remains unanswered.';
  for (const [objective,type,missing,expected] of [
    ['apply to jobs','radio',true,true],['Register me for the workshop.','checkbox',true,true],
    ['Enroll in the workshop.','radio',true,true],['Inspect the registration form.','radio',true,false],
    ['apply to jobs','radio',false,false],['Register me for the workshop.','checkbox',false,false],
    ['apply to jobs','radio',undefined,false],
  ]) {
    const f=await formFixture({type,role:type,checked:false,valueMissing:missing,radioGroup:type==='radio'?'groupA':undefined});
    f.run.goal.objective=f.goal.objective=objective;
    const decision=f.bind().beforeFinal({turnId:'first',output});
    assert.equal(Boolean(decision),expected,objective+' '+type+' '+missing);
    if (decision) {
      assert.match(decision.prompt,/click the control for the intended answer and verify its checked state/);
      assert.doesNotMatch(decision.prompt,/(?:choose|select|check) (?:yes|no|the first)/i);
    }
  }
});

async function embeddedApplication({ objective='Apply to jobs.', submitFrame='application', submitDisabled=false } = {}) {
  const f=fixture('objective');
  f.goal.objective=f.run.goal.objective=objective;
  f.run.goal.automatic=true;
  f.run.goalDispatch={conversationId:'t',goalId:'g',generation:f.goal.generation,epoch:0};
  const control=(name,ref)=>({name,ref,tag:'input',type:'text',role:'textbox',required:true,disabled:false,value:''});
  const first=control('First field','ref-1'), second=control('Second field','ref-2');
  const submit={name:'Submit application',ref:'send',role:'button',tag:'button',type:'submit',disabled:submitDisabled};
  const page={browser:'relay',tabId:'t1',documentId:'d1',url:'https://forms.test/application',observationReceipt:'obs-1',
    frames:[{frame:'application',elements:[first,second,...(submitFrame==='application'?[submit]:[])]},
      {frame:'other',elements:submitFrame==='other'?[submit]:[]}]};
  const status={acceptingActions:true,tabs:[{tabId:page.tabId,documentId:page.documentId,url:page.url}]};
  f.goals.engine.browser={status:()=>status};
  const observe=async(action='snapshot',args={})=>f.goals.wrapTools(f.run,'agent',async()=>({success:true,
    contentItems:[{type:'inputText',text:JSON.stringify(page)}]}))({name:'relay_browser',arguments:{browser:'relay',tabId:page.tabId,action,...args}});
  await observe();
  f.goal.lastToolEvidence=[...f.run.goalEvidence];
  return {...f,first,second,observe,status};
}

test('an automatic objective continues a live embedded form across sequential edits and accepts unchanged or finished work',async()=>{
  const f=await embeddedApplication();
  const output='The application has not been submitted.';
  const review=f.bind();
  const first=review.beforeFinal({turnId:'one',output});
  assert.equal(first?.isStillAdmitted(),true);
  assert.match(first.prompt,/same frame/);
  assert.equal(review.beforeFinal({turnId:'duplicate-page',output}),null,'Repeated setup adds no new field opportunity');
  f.first.ref='rotated-1';f.second.ref='rotated-2';
  await f.observe();
  assert.equal(first.isStillAdmitted(),false,'A refreshed observation invalidates an old admission even on the same URL');
  assert.equal(review.beforeFinal({turnId:'rotated-page',output}),null,'Rotating refs are not new work');
  f.first.value='Example';
  await f.observe('fill',{ref:f.first.ref,text:'Example'});
  const second=review.beforeFinal({turnId:'two',output});
  assert.equal(second?.isStillAdmitted(),true,'The newest result now shows a different set of required fields');
  assert.equal(f.run.goalFormReviewKeys.length,2);
  f.second.value='Complete';
  await f.observe('fill',{ref:f.second.ref,text:'Complete'});
  assert.equal(second.isStillAdmitted(),false);
  const submitCheckpoint=review.beforeFinal({turnId:'done',output});
  assert.equal(submitCheckpoint?.isStillAdmitted(),true,'Final field edit is a checkpoint, not a reason to restart before submit');
  assert.match(submitCheckpoint.prompt,/checkpoint, not a handoff/);
  assert.equal(review.beforeFinal({turnId:'no-new-input',output}),null,'An unchanged form cannot cause unbounded retries');
});

test('embedded controls do not authorize input, bypass a handoff or imply ownership across frames', async()=>{
  for(const [options,output] of [
    [{objective:'Inspect the application form.'},'The application has not been submitted.'],
    [{objective:'Apply to jobs, but do not fill or submit forms.'},'The application has not been submitted.'],
    [{submitFrame:'other'},'The application has not been submitted.'],
    [{submitDisabled:true},'The application has not been submitted.'],
    [{},'The application has not been submitted. Please confirm before proceeding.'],
    [{},'The application has not been submitted. This is a read-only review.'],
    [{},'I am monitoring the application for a change.'],
  ]){
    const f=await embeddedApplication(options);
    assert.equal(f.bind().beforeFinal({turnId:'first',output}),null,JSON.stringify(options)+' '+output);
  }
  const f=await embeddedApplication();f.status.tabs[0].documentId='replaced';
  assert.equal(f.bind().beforeFinal({turnId:'changed-document',output:'The application has not been submitted.'}),null);
});

test('an objective Goal continues an unfinished form only with its own fresh nonterminal input proposal', async () => {
  const f = await formFixture();
  f.goal.completionMode = f.run.goal.completionMode = 'objective';
  const controller = f.bind();
  assert.equal(controller.beforeFinal(formFinal), null);
  f.run.goalProgress = {runId:f.run.id,nodeId:'agent',at:new Date().toISOString(),nextAction:'Inspect the form.'};
  assert.equal(controller.beforeFinal(formFinal), null);
  f.run.goalProgress.nextAction = 'Complete the form.';
  f.run.goalProgress.laterToolActivity = {count:1};
  assert.equal(controller.beforeFinal(formFinal), null);
  delete f.run.goalProgress.laterToolActivity;
  assert.match(controller.beforeFinal(formFinal).prompt, /Continue the form action/);
});

test('a current checkpoint cannot override a final limiting this form to inspection', async () => {
  const f = await formFixture();
  f.run.goalProgress = {runId:f.run.id,nodeId:'agent',at:new Date().toISOString(),nextAction:'Fill the current form.'};
  const decision = f.bind().beforeFinal({turnId:'first',output:'This is an inspection-only request. I will not fill this form.'});
  assert.equal(decision,null);
});

test('native navigation and a same-tab recording retain a form for an explicitly requested unfinished input', async () => {
  const output = 'The station intake form is open, but I haven’t filled or submitted it yet.';
  for (const [objective,recordTab,expected] of [
    ['Check the bulletin, and submit an intake request for the approved station.','tab-1',true],
    ['Check the bulletin, and submit an intake request for the approved station.','unrelated',false],
    ['Inspect the form and report missing fields.','tab-1',false],
  ]) {
    const f = await formFixture();
    f.run.goal.objective = f.goal.objective = objective;
    f.run.goalEvidence = [];
    await f.observe('navigate');
    await f.observe('recording',{action:'recording',operation:'start',recording:{tabId:recordTab}},'relay_browser',{operation:'start',tabId:recordTab});
    f.goal.lastToolEvidence = [...f.run.goalEvidence];
    assert.equal(Boolean(f.bind().beforeFinal({turnId:'first',output})),expected);
  }
});

test('a matching live screenshot and a current checkpoint survive later bookkeeping', async () => {
  const f = await formFixture();
  const {frames,...view} = f.page;
  await f.observe('screenshot', view);
  f.run.goalProgress = {runId:f.run.id,nodeId:'agent',at:new Date().toISOString(),
    nextAction:'Fill the remaining fields.',laterToolActivity:{count:2}};
  await f.observe('read', {entry:{id:'skill'}}, 'relay_skills');
  await f.observe('tabs', f.status);
  const decision = f.bind().beforeFinal({turnId:'first',output:'The current state is saved.'});
  assert.match(decision.prompt,/Use the current screenshot/);
  assert.doesNotMatch(decision.prompt,/email-1/);
  f.status.tabs[0].documentId = 'replacement';
  assert.equal(decision.isStillAdmitted(), false);
});

test('ordinary reads, owner handoffs, uncertain effects and inapplicable native fields preserve the prior final', async () => {
  for (const output of ['I will continue watching the form.', 'The shipment remains pending.',
    'The form contains an empty required field.', 'The next step is to fill this form if the owner approves.',
    'I will not complete the form.', 'The page says “I will complete the form.”',
    'The next step is to fill the current form. Please confirm first.']) {
    const f = await formFixture();
    assert.equal(f.bind().beforeFinal({turnId:'first',output}), null, output);
  }
  for (const field of [{readOnly:true},{disabled:true},{hidden:true},{value:'saved'},
    {required:false},{type:'password'},{type:'checkbox',checked:false},{type:'file',uploadOnly:true}]) {
    const f = await formFixture(field);
    assert.equal(f.bind().beforeFinal(formFinal), null, JSON.stringify(field));
  }
  for (const setup of [
    f => {f.run.goalProgress={blockedBranch:'User sign-in required'};},
    f => {f.run.viability={awaitingInput:true};},
    f => {f.run.browserSignIn={status:'awaiting-user'};},
    f => {f.status.tabs[0].documentId='replacement';},
    f => {f.status.acceptingActions=false;},
    f => {f.goals.engine.browser.status=() => { throw new Error('Browser disconnected'); };},
    f => {f.state.goalUnresolvedEffects=[{kind:'uncertain_external_effect',runId:'older',tool:'relay_browser',
      signature:'a'.repeat(64),target:'tab-1',resolution:{outcome:'unknown'}}];},
  ]) {
    const f = await formFixture();
    setup(f);
    assert.equal(f.bind().beforeFinal(formFinal), null);
  }
});

test('an unrelated screenshot, navigation or invalid capture cannot carry an older form into review', async () => {
  for (const [action,patch] of [['screenshot',{documentId:'other-doc'}],['navigate',{documentId:'other-doc',frames:[]}],
    ['snapshot',{protectedContent:true}],['snapshot',{navigationUnsettled:true}],['snapshot',{pendingInteraction:{kind:'dialog'}}]]) {
    const f = await formFixture();
    await f.observe(action, {...f.page,...patch});
    f.goal.lastToolEvidence = [...f.run.goalEvidence];
    assert.equal(f.bind().beforeFinal(formFinal), null, action);
  }
});

test('a manual Goal continues on distinct operational evidence, at most three times per durable run', () => {
  const { run, bind } = fixture();
  const controller = bind();
  run.goalEvidence.push(observed('a'));
  const proposed = controller.beforeFinal(progress('1'));
  assert.equal(proposed.continue, true);
  assert.equal(proposed.isStillAdmitted(), true);
  assert.match(proposed.prompt, /skill checks required on every Goal turn/);
  assert.equal(controller.beforeFinal(progress('1')), null);
  run.goalEvidence.push(observed('a'));
  assert.equal(controller.beforeFinal({ turnId: '2' }), null);
  for (const id of ['b', 'c', 'd']) {
    run.goalEvidence.push(observed(id));
    assert.equal(Boolean(controller.beforeFinal(progress(id))), id !== 'd');
  }
});

test('an automatic ongoing Goal executes queued work on its native thread after a setup-only status', async () => {
  const f=fixture();
  f.run.goal.objective=f.goal.objective='Process all invoices';
  f.run.goal.automatic=true;
  f.run.goalDispatch={conversationId:'t',goalId:'g',generation:2,epoch:0};
  f.goals.publish=()=>{};
  f.goals.conversations.changeState=async (_,patch)=>Object.assign(f.state,patch);
  const reported=await f.goals.handle(f.run,'agent',{arguments:{action:'progress',summary:'Saved next invoice.',
    workItems:[{key:'invoice:41',label:'Invoice 41',status:'pending'}]}});
  assert.equal(reported.success,true,reported.contentItems?.[0]?.text);
  assert.equal(f.goals.modelRead(f.run,'agent').workSelection?.nextItem?.key,'invoice:41','fixture has current eligible queued work');
  delete f.run.goalProgress; // This dispatch has no new model-proposed checkpoint.
  const read=f.goals.wrapTools(f.run,'agent',async()=>({success:true,
    contentItems:[{type:'inputText',text:JSON.stringify({entry:{id:'applicable-method'}})}]}));
  await read({name:'relay_skills',arguments:{action:'read',id:'applicable-method'}});
  const status='Invoice 17 is on the first screen and has no receipt.';
  const setup=[...f.run.goalEvidence];
  for(const row of [observed('edit',{kind:'tool_executed_unverified',action:'write'}),
    observed('dispatch',{actionDispatched:true}),observed('unknown',{kind:'uncertain_external_effect',success:false})]){
    f.state.goal.lastToolEvidence=[row];
    f.run.goalEvidence=[row,...setup];
    assert.equal(f.bind().beforeFinal({turnId:'prior-operation',output:status}),null,
      'a previously observed operation, dispatch or uncertain effect does not qualify as setup');
  }
  f.run.goalEvidence=setup;
  const controller=f.bind();
  const decision=controller.beforeFinal({turnId:'first',output:status});
  assert.ok(decision?.isStillAdmitted());
  assert.match(decision.prompt,/continue the actionable operation already underway/i);
  assert.match(decision.prompt,/queue when that work is finished or blocked/i);
  assert.doesNotMatch(decision.prompt,/invoice:41/i);
  assert.match(decision.prompt,/reuse/i);
  const requests=[];
  const native={threadId:'existing',turnId:'first',pendingDirections:[],toolController:new AbortController(),
    finalMessageEvents:[{type:'message',text:status}],usage:{},completedReviewTurns:new Set(),
    messages:new Map(),contextPrompt:f.goal.objective,turnOptions:{},onBeforeFinal:()=>decision};
  await CodexRuntime.prototype._reviewFinal.call({_emitRun(){},_finalOutput:()=>status,_flushPendingDirections:async()=>{},
    _request:async(method,args)=>{requests.push([method,args.threadId]);return {turn:{id:'next'}};}},native);
  assert.deepEqual(requests,[['turn/start','existing']]);
  assert.equal(controller.beforeFinal({turnId:'second',output:status}),null,'unchanged setup alone cannot keep extending a turn');
  f.run.goalEvidence.push(observed('processed'));
  assert.ok(controller.beforeFinal({turnId:'third',output:status}),'fresh operational evidence can continue the current work');
  const finished=await f.goals.handle(f.run,'agent',{arguments:{action:'progress',summary:'Invoice processed.',
    workItems:[{key:'invoice:41',status:'completed',reason:'Destination receipt exists.'}]}});
  assert.equal(finished.success,true);
  assert.equal(decision.isStillAdmitted(),false,'a held or finished target is never reassigned by a stale review');
});

test('a bound application-history check stays advisory and never drives the continuation by itself', async t => {
  const f=fixture('objective');
  const dir=await mkdtemp(path.join(tmpdir(),'goal-review-history-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const source=path.join(dir,'applications.json');
  const prior='https://jobs.ashbyhq.com/example/11111111-1111-4111-8111-111111111111';
  const other='https://jobs.ashbyhq.com/example/22222222-2222-4222-8222-222222222222';
  await writeFile(source,JSON.stringify([{url:prior,state:'confirmed'}]));
  f.run.goal.objective=f.goal.objective='Apply to jobs';
  f.run.goal.automatic=true;
  f.run.goal.applicationHistoryFile=f.goal.applicationHistoryFile=source;
  f.run.goalDispatch={conversationId:'t',goalId:'g',generation:2,epoch:0};
  const check=urls=>f.goals.handle(f.run,'agent',{arguments:{action:'application_history',urls}});
  const controller=f.bind(), final=turnId=>({turnId,output:'No new application was submitted this turn.'});
  assert.equal(controller.beforeFinal(final('before')),null);
  // The advisory inspection still reports dispositions to the agent.
  const reported=JSON.parse((await check([prior])).contentItems[0].text);
  assert.equal(reported.results[0].disposition,'confirmed');
  assert.equal(f.run.goalEvidence.length,0,'ordinary Goal file lookups are not browser actions');
  // A ledger lookup alone never keeps the session alive or orders the next work.
  assert.equal(controller.beforeFinal(final('duplicate')),null);
  assert.equal((await check([prior])).success,true);
  assert.equal(controller.beforeFinal(final('same')),null,'repeating a lookup does not renew it');
  assert.equal((await check([other])).success,true);
  assert.equal(controller.beforeFinal(final('distinct')),null,'a different lookup is not new work either');
  f.goal.lastSettlementAssessment={generation:2,workReviewKeys:f.run.goalWorkReviewKeys};
  assert.equal(f.bind().beforeFinal(final('next-run-same-batch')),null);
  for (const objective of ['Apply only to this specific job','Monitor this job']) {
    f.run.goal.objective=f.goal.objective=objective;
    assert.equal(f.bind().beforeFinal(final('narrow')),null);
  }
});

test('method and tab setup give an unqueued job search one concrete discovery opportunity', async () => {
  const f=fixture('objective');
  f.run.goal.objective=f.goal.objective='Apply to jobs';
  f.run.goal.automatic=true;
  f.run.goal.applicationHistoryFile=f.goal.applicationHistoryFile=path.join(tmpdir(),'selected.json');
  f.run.goalDispatch={conversationId:'t',goalId:'g',generation:2,epoch:0};
  f.run.goalEvidence=[observed('method',{tool:'relay_skills',action:'read'}),observed('inventory',{tool:'relay_browser',action:'tabs'})];
  const final=turnId=>({turnId,output:'The saved leads still require eligibility and submission checks. No new employer receipt.'});
  const controller=f.bind();
  const setup=controller.beforeFinal(final('setup'));
  assert.ok(setup?.isStillAdmitted());
  assert.doesNotMatch(setup.prompt,/Skip prior confirmed/i,'the continuation never orders a ledger-driven skip');
  assert.equal(controller.beforeFinal(final('same-setup')),null);
  const executed=[];
  const native=f.goals.wrapTools(f.run,'agent',async call=>{
    executed.push(call.arguments.action);
    return {success:true,actionDispatched:true,inputDispatched:true,
      contentItems:[{type:'inputText',text:JSON.stringify({browser:'relay',actionDispatched:true,inputDispatched:true,receipt:{input:'browser protocol'}})}]};
  });
  for (const [i, action] of ['fill','select','upload'].entries()) {
    const result=await native({name:'relay_browser',arguments:{action,ref:'field-'+i,tabId:'application'}});
    assert.equal(result.success,true);
    assert.equal(f.run.goalEvidence.at(-1).kind,'tool_executed_unverified');
    const review=controller.beforeFinal(final('operation-'+i));
    assert.equal(Boolean(review?.isStillAdmitted()),true,'distinct operations remain on the automatic session beyond three continuations');
    assert.equal(controller.beforeFinal(final('same-operation-'+i)),null);
  }
  assert.deepEqual(executed,['fill','select','upload']);
  f.goal.lastToolEvidence=[...f.run.goalEvidence];
  f.goal.lastSettlementAssessment={generation:2,workReviewKeys:f.run.goalWorkReviewKeys};
  assert.equal(f.bind().beforeFinal(final('next-run')),null,'unchanged setup also stays consumed on the adjacent durable turn');
  f.goal.lastSettlementAssessment={generation:2,workReviewKeys:f.run.goalWorkReviewKeys};
  f.run.goalEvidence=f.run.goalEvidence.slice(0,2);
  assert.ok(f.bind().beforeFinal(final('later-run'))?.isStillAdmitted(),'a report on unchanged setup never suppresses a useful opportunity permanently');
  f.goal.lastSettlementAssessment=null;
  for (const output of ['I need your approval before continuing.', 'I will wait until the scheduled window.'])
    assert.equal(f.bind().beforeFinal({turnId:'owner',output}),null);
  f.run.goal.objective=f.goal.objective='Complete all forms';
  // The ledger no longer suppresses or redirects the generic continuation.
  const unrelated=f.bind().beforeFinal(final('unrelated'));
  assert.doesNotMatch(unrelated?.prompt||'',/application history|Skip prior confirmed/i,
    'a saved job ledger cannot redirect a different objective');
  f.run.goal.objective=f.goal.objective='Apply to jobs';
  f.run.goalEvidence.push(observed('failed',{tool:'relay_browser',action:'click',success:false,kind:'uncertain_external_effect'}));
  assert.equal(f.bind().beforeFinal(final('failed')),null);
});

test('setup receipts, earlier identical evidence and failed last operations do not extend a turn', () => {
  const { run, goal, bind } = fixture();
  goal.lastToolEvidence = [observed('old')];
  const controller = bind();
  run.goalEvidence.push(observed('old'), observed('tabs', { tool: 'relay_browser', action: 'tabs' }),
    observed('skill', { tool: 'relay_skills' }), observed('checkpoint', { tool: 'relay_goal', action: 'progress' }));
  assert.equal(controller.beforeFinal({ turnId: '1' }), null);
  run.goalEvidence.push(observed('new'), observed('failure', { success: false, kind: 'uncertain_external_effect' }));
  assert.equal(controller.beforeFinal({ turnId: '2' }), null);
});

test('an automatic objective can execute its concrete next step after a changed observation without a checkpoint',()=>{
  const f=fixture('objective');
  f.run.goal.automatic=true;f.run.goalDispatch={conversationId:'t',goalId:'g',generation:2,epoch:0};
  const prior=observed('first'), fresh=observed('second');
  f.goal.lastToolEvidence=[prior];f.run.goalEvidence=[prior];
  const controller=f.bind();
  assert.equal(controller.beforeFinal(progress('unchanged')),null);
  f.run.goalEvidence.push(fresh);
  assert.equal(controller.beforeFinal({turnId:'owner-handoff',output:'I will check the next source after the owner confirms.'}),null);
  const change=controller.beforeFinal({turnId:'observed',output:'The source remains unfinished.'});
  assert.equal(change?.isStillAdmitted(),true);
  assert.match(change.prompt,/checkpoint, not a handoff/);
  assert.equal(controller.beforeFinal(progress('same')),null);
  f.run.goalEvidence.push(observed('third'));
  assert.equal(controller.beforeFinal(progress('next'))?.continue,true);
});

test('an objective Goal needs its own fresh nonterminal checkpoint plus operational evidence', () => {
  const { run, bind } = fixture('objective');
  const controller = bind();
  run.goalEvidence.push(observed('a'));
  assert.equal(controller.beforeFinal({ turnId: '1' }), null);
  run.goalProgress = { runId: 'r', nodeId: 'agent', at: '2026-12-05T12:00:01.000Z', nextAction: 'Inspect the next source.' };
  assert.equal(controller.beforeFinal({ turnId: '1' }).continue, true);
  run.goalEvidence.push(observed('b'));
  assert.equal(controller.beforeFinal({ turnId: '2' }), null);
  run.goalProgress = { ...run.goalProgress, at: '2026-12-05T12:01:00Z', laterToolActivity: { count: 1 } };
  assert.equal(controller.beforeFinal({ turnId: '2' }), null);
  run.goalProgress = { ...run.goalProgress, laterToolActivity: null, blockedBranch: 'Needs owner sign-in.' };
  assert.equal(controller.beforeFinal({ turnId: '2' }), null);
});

test('only an explicit ongoing report can extend a manual Goal without a fresh checkpoint', () => {
  for (const [output, expected] of [
    ['The application is still unsubmitted. It still needs contact details.', true],
    ['I found two current sources. The next step is to inspect both sources.', true],
    ['I verified the two requested items.', false],
    ['No next steps remain. The example is still unfinished.', false],
    ['The source says “The next step is to inspect both sources.”', false],
    ['The source quotes "I will continue gathering more sources."', false],
    ['The work remains pending. Which source should I use? I can wait.', false],
    ['> The next useful step is to inspect the source.', false],
    ['The goal is complete. The next step is to review the results.', false],
    ['The next step is verification. I need you to sign in.', false],
    ['The work remains unfinished. Do you want me to proceed?', false],
  ]) {
    const { run, bind } = fixture();
    run.goalEvidence.push(observed('new'));
    assert.equal(Boolean(bind().beforeFinal({ turnId: 'one', output })), expected, output);
  }
});

test('completion, negation and a request to the owner override a recent structured checkpoint', () => {
  for (const output of [
    'All requested steps are done. The next step is optional.',
    'All requested work is finished.',
    'No next steps remain.',
    'The next step is not needed.',
    'I will continue only when you approve.',
    'Would you review [the document](https://example.com/doc)?',
  ]) {
    const { run, bind } = fixture();
    run.goalEvidence.push(observed('record'));
    run.goalProgress = { runId: run.id, nodeId: 'agent', nextAction: 'Review the new record.', at: '2026-12-05T12:00:01Z' };
    assert.equal(bind().beforeFinal({ turnId: 'closing', output }), null, output);
  }
});

test('the per-Goal-turn skill check can read an owner edit through the same retrieval handler', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'goal-skill-edit-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const handler = createRetrievalToolHandler({ cwd: dir, dataDir: dir });
  const skill = async args => {
    const result = await handler({ name: 'relay_skills', arguments: args });
    assert.equal(result.success, true);
    return JSON.parse(result.contentItems[0].text).entry;
  };
  const original = await skill({ action: 'create', content: '# Research sources\n\nConsult the current source.' });
  const { run, bind } = fixture();
  run.goalEvidence.push(observed('one'));
  const decision = bind().beforeFinal(progress('1'));
  assert.match(decision.prompt, /Read the current version/);
  await skill({ action: 'save', id: original.id, expectedRevision: original.revision,
    content: '# Research sources\n\nConsult the owner-edited source.' });
  const next = await skill({ action: 'read', id: original.id });
  assert.ok(next.revision > original.revision);
  assert.match(next.content, /owner-edited source/);
});

test('live controls invalidate an optional continuation before the next native turn', () => {
  const changes = {
    pause: ({goal}) => { goal.status = 'paused'; goal.finishCurrentRunId = 'r'; },
    wait: ({goal}) => { goal.waitForRunId = 'worker'; },
    stop: ({goals}) => { goals.closed = true; },
    cancel: ({run}) => run.abortController.abort(),
    steer: ({goals}) => goals.invalidate('t'),
    pendingDirection: ({run}) => { run.nodes.agent.pendingDirections = ['owner edit']; },
    userHold: ({goals}) => goals.userHolds.set('t', 1),
    queuedControl: ({goals}) => goals.queuedControls.set('t', {}),
    changedGeneration: ({goal}) => { goal.generation++; },
    newRun: ({goal}) => { goal.currentRunId = 'new'; },
    complete: ({run}) => { run.goalCompletion = {}; },
    deadline: ({goal, now}) => { goal.deadlineAt = new Date(now).toISOString(); },
    minutes: ({goal, now}) => { goal.maxMinutes = 1; goal.activatedAt = new Date(now - 61000).toISOString(); },
    turnBudget: ({goal}) => { goal.maxTurns = 10; },
    unknown: ({state}) => { state.goalUnresolvedEffects = [{ resolution: {outcome: 'unknown'} }]; },
    pendingUnknown: ({goals}) => { goals.pendingUnresolvedEffects = new Map([['t', [{}]]]); },
    nativeWriteUnknown: ({run}) => { run.nodes.agent.nativeWriteUncertain = [{ writeId: 'unsettled' }]; },
    archived: ({state}) => { state.state = 'archived'; },
  };
  for (const [name, change] of Object.entries(changes)) {
    const f = fixture();
    f.run.goalEvidence.push(observed('one'));
    const proposed = f.bind().beforeFinal(progress('t1'));
    assert.ok(proposed, name);
    change(f);
    assert.equal(proposed.isStillAdmitted(), false, name);
  }
  const f = fixture();
  delete f.run.goal;
  assert.equal(f.bind(), null);
});

test('an earlier unknown effect permits independent discovery while the native tool guards its exact replay', async () => {
  const { run, goals, goal, state, bind } = fixture();
  goals.conversations.changeState = async (_id, patch) => Object.assign(state, patch);
  const earlier = { ...run, id: 'older-run', goalEvidence: [] };
  goals.engine.runs.set(earlier.id, earlier);
  goal.currentRunId = earlier.id;
  const click = { name: 'relay_browser', arguments: { browser: 'relay', action: 'click', tabId: 'old-page', ref: 'observed-control' } };
  const lost = { success: false, code: 'BROWSER_TIMEOUT', contentItems: [{ type: 'inputText', text: 'Lost the response after dispatch.' }] };
  await goals.wrapTools(earlier, 'agent', async () => lost)(click);
  const [olderReceipt] = state.goalUnresolvedEffects;
  assert.equal(olderReceipt.kind, 'uncertain_external_effect');
  assert.equal(olderReceipt.runId, earlier.id);
  earlier.settled = true;
  earlier.status = 'completed';
  goal.currentRunId = run.id;

  let dispatched = 0;
  const handler = goals.wrapTools(run, 'agent', async call => {
    dispatched++;
    return call.arguments.action === 'read'
      ? { success: true, contentItems: [{ type: 'inputText', text: 'A newly inspected independent listing.' }] }
      : lost;
  });
  assert.equal((await handler({ name: 'relay_workspace', arguments: { action: 'read', path: 'new-source.txt' } })).success, true);
  const proposed = bind().beforeFinal(progress('one'));
  assert.equal(proposed?.isStillAdmitted(), true);
  assert.equal((await handler(click)).code, 'GOAL_EFFECT_UNRESOLVED');
  assert.equal(dispatched, 1);
  olderReceipt.resolution = { outcome: 'occurred' };
  assert.equal((await handler(click)).code, 'GOAL_EFFECT_RECORDED_OCCURRED');
  assert.equal(dispatched, 1);

  await handler({ name: 'relay_browser', arguments: { ...click.arguments, tabId: 'new-page' } });
  assert.equal(dispatched, 2);
  assert.equal(state.goalUnresolvedEffects.at(-1).runId, run.id);
  assert.equal(proposed.isStillAdmitted(), false);
});

test('Codex rechecks admission after review observers and preserves a final when a pause wins', async () => {
  const events = [];
  const requests = [];
  const state = {
    threadId: 'existing-thread', turnId: 'first', pendingDirections: [], toolController: new AbortController(),
    finalMessageEvents: [{ type: 'message', text: 'Progress so far' }], usage: {},
    onBeforeFinal: () => ({ continue: true, prompt: 'Continue', isStillAdmitted: () => !events.includes('host.final-review') })
  };
  const runtime = {
    _emitRun: (_, event) => events.push(event.type),
    _finalOutput: () => 'Progress so far', _finish: () => events.push('finished'),
    _request: (...args) => { requests.push(args); },
  };
  await CodexRuntime.prototype._reviewFinal.call(runtime, state);
  assert.deepEqual(requests, []);
  assert.deepEqual(events, ['host.final-review', 'host.final-review', 'message', 'turn', 'finished']);
});

test('Codex starts the admitted next segment on the same native thread before notifying continuation listeners', async () => {
  const events = [];
  const args = [];
  const state = {
    threadId: 'existing-thread', turnId: 'first', pendingDirections: [], toolController: new AbortController(),
    finalMessageEvents: [{ type: 'message', text: 'Progress' }], usage: {}, completedReviewTurns: new Set(),
    messages: new Map(), contextPrompt: 'original task', turnOptions: { effort: 'medium' },
    onBeforeFinal: () => ({ continue: true, prompt: 'Continue with returned evidence', isStillAdmitted: () => true })
  };
  const runtime = {
    _emitRun: (_, event) => events.push(event.type), _finalOutput: () => 'Progress',
    _flushPendingDirections: async () => {},
    _request: async (op, value) => { events.push(op); args.push(value); return { turn: { id: 'second' } }; },
  };
  await CodexRuntime.prototype._reviewFinal.call(runtime, state);
  assert.deepEqual(events, ['host.final-review', 'turn/start', 'planning.continuation']);
  assert.equal(state.turnId, 'second');
  assert.equal(args[0].threadId, 'existing-thread');
  assert.equal(args[0].effort, 'medium');
  assert.match(args[0].input[0].text, /Continue with returned evidence/);
});

test('a rejected or unacknowledged optional turn preserves its predecessor and propagates the provider error once', async () => {
  for (const code of ['SERVICE_REJECTED', 'CODEX_TIMEOUT']) {
    const messages = [], errors = [], requests = [];
    const error = Object.assign(new Error('Next provider turn could not be acknowledged'), { code });
    const state = {
      threadId: 'existing-thread', turnId: 'attributed-first', pendingDirections: [], toolController: new AbortController(),
      finalMessageEvents: [{ type: 'message', phase: 'final_answer', text: 'First source checked. Inspect the second source next.' }],
      usage: {}, completedReviewTurns: new Set(), messages: new Map(), contextPrompt: 'Research current sources',
      onBeforeFinal: () => ({ continue: true, prompt: 'Continue', isStillAdmitted: () => true }),
    };
    const runtime = {
      _emitRun: (current, event) => messages.push({ ...event, threadId: current.threadId, turnId: current.turnId }),
      _finalOutput: current => current.finalMessageEvents[0].text,
      _request: async (...args) => { requests.push(args); throw error; },
      _finish: (_state, err) => errors.push(err), _connectionFailed: err => errors.push(err),
    };
    await CodexRuntime.prototype._reviewFinal.call(runtime, state);
    assert.equal(requests.length, 1);
    assert.deepEqual(errors, [error]);
    const recovered = messages.filter(event => event.source === 'goal-continuation-start-failure');
    assert.equal(recovered.length, 1);
    assert.deepEqual([recovered[0].threadId, recovered[0].turnId, recovered[0].phase, recovered[0].continuationErrorCode],
      ['existing-thread', 'attributed-first', 'commentary', code]);
    assert.equal(recovered[0].text, 'First source checked. Inspect the second source next.');
    assert.equal(messages.some(event => event.phase === 'final_answer'), false);
  }
});

function recoverableBrowserCase() {
  const f=fixture('objective');
  f.run.goal.automatic=true;
  f.run.goalDispatch={conversationId:'t',goalId:'g',generation:2,epoch:0};
  const tab={tabId:'full-owned-tab',url:'https://jobs.example.test/positions/12345',documentId:'full-owned-tab:4',
    browser:'relay',owner:{taskId:'t',nodeId:'agent'}};
  const status={acceptingActions:true,tabs:[tab]};
  f.goals.engine.browser={status:()=>status};
  const fail=async (args,body,extra={},callExtra={})=>{
    const wire={success:false,code:body.code,actionDispatched:false,
      ...(typeof body.inputDispatched==='boolean'?{inputDispatched:body.inputDispatched}:{}),
      contentItems:[{type:'inputText',text:JSON.stringify(body)}],...extra};
    await f.goals.wrapTools(f.run,'agent',async()=>wire)({name:'relay_browser',arguments:args,...callExtra});
  };
  const tabError={code:'BROWSER_TAB_NOT_FOUND',actionDispatched:false,
    recovery:{nextCall:{action:'tabs',browser:'relay'},ownedTabs:[],replayOriginal:false}};
  const refusal={code:'BROWSER_REOBSERVE_REQUIRED',actionDispatched:false,inputDispatched:false,receiptState:'missing-after-observation',
    recovery:{nextCall:{action:'snapshot',browser:'relay',tabId:tab.tabId}}};
  return {...f,tab,status,fail,tabError,refusal};
}

test('a refused snapshot gets one same-thread read-only inventory recovery across unchanged Goal dispatches',async()=>{
  const f=recoverableBrowserCase(),args={action:'snapshot',browser:'relay',tabId:'shortened-tab'};
  await f.fail(args,f.tabError);
  const controller=f.bind(),decision=controller.beforeFinal({turnId:'first',remainingSteps:10,output:'The previous tab handle is gone.'});
  assert.equal(decision?.continue,true);assert.equal(decision.isStillAdmitted(),true);
  assert.match(decision.prompt,/"action":"tabs","browser":"relay"/);
  assert.doesNotMatch(decision.prompt,/shortened-tab/);
  const requests=[];
  const native={threadId:'same-thread',turnId:'first',pendingDirections:[],toolController:new AbortController(),
    finalMessageEvents:[{type:'message',text:'The previous tab handle is gone.'}],usage:{},completedReviewTurns:new Set(),
    messages:new Map(),contextPrompt:'Continue the saved goal',turnOptions:{},onBeforeFinal:()=>decision};
  await CodexRuntime.prototype._reviewFinal.call({_emitRun(){},_finalOutput:()=>native.finalMessageEvents[0].text,
    _flushPendingDirections:async()=>{},_request:async(op,input)=>{requests.push([op,input.threadId]);return {turn:{id:'next'}};}},native);
  assert.deepEqual(requests,[['turn/start','same-thread']]);
  assert.equal(controller.beforeFinal({turnId:'second',output:'The handle is gone.'}),null);
  f.goals.conversations.changeState=async(_,patch)=>Object.assign(f.state,patch);
  f.goals.publish=()=>{};f.goals.schedule=()=>{};
  Object.assign(f.run,{status:'completed',settled:true});await f.goals.settled('t',f.run);
  assert.deepEqual(f.goal.lastSettlementAssessment?.browserRecoveryKeys??f.state.goal.lastSettlementAssessment.browserRecoveryKeys,f.run.goalBrowserRecoveryKeys);
  const next=recoverableBrowserCase();
  next.goal.lastSettlementAssessment=f.state.goal.lastSettlementAssessment;
  await next.fail({...args,tabId:'another-bogus-handle'},next.tabError);
  assert.equal(next.bind().beforeFinal({turnId:'next-durable',output:'The handle is gone.'}),null);
  next.status.tabs[0].documentId='full-owned-tab:5';
  assert.ok(next.bind().beforeFinal({turnId:'changed',output:'The handle is gone.'}));
});

test('a stale handle with an exact URL snapshots only the unique currently owned matching document',async()=>{
  const f=recoverableBrowserCase();
  const failure={...f.tabError,recovery:{...f.tabError.recovery,nextCall:{action:'snapshot',browser:'relay',url:f.tab.url}}};
  await f.fail({action:'read',browser:'relay',tabId:'stale',url:f.tab.url},failure);
  const recovery=f.bind().beforeFinal({turnId:'first'});
  assert.equal(recovery?.continue,true);
  assert.match(recovery.prompt,/"action":"snapshot","browser":"relay","url":"https:\/\/jobs.example.test\/positions\/12345"/);
  assert.doesNotMatch(recovery.prompt,/"tabId":"stale"/);
  f.status.tabs.push({...f.tab,tabId:'another',documentId:'another:1'});
  assert.equal(recovery.isStillAdmitted(),false);
  const ambiguous=f.bind().beforeFinal({turnId:'ambiguous'});
  assert.match(ambiguous?.prompt||'',/"action":"tabs"/);
  f.status.tabs.forEach(t=>t.owner={taskId:'other',nodeId:'agent'});
  assert.equal(ambiguous.isStillAdmitted(),false);
});

test('a native refused press can only refresh its prior observed owned document',async()=>{
  const f=recoverableBrowserCase(),page={browser:'relay',tabId:f.tab.tabId,url:f.tab.url,documentId:f.tab.documentId,
    observationReceipt:'obs-'+ '10000000-0000-4000-8000-000000000001',frames:[{frame:'main',url:f.tab.url,elements:[]}]};
  await f.goals.wrapTools(f.run,'agent',async()=>({success:true,contentItems:[{type:'inputText',text:JSON.stringify(page)}]}))(
    {name:'relay_browser',arguments:{action:'snapshot',browser:'relay',tabId:f.tab.tabId}});
  await f.fail({action:'press',browser:'relay',tabId:f.tab.tabId,key:'Enter'},f.refusal);
  const recovery=f.bind().beforeFinal({turnId:'first',output:'The next step is to refresh the page.'});
  assert.equal(recovery?.continue,true);assert.equal(recovery.isStillAdmitted(),true);
  assert.match(recovery.prompt,/"action":"snapshot".*"expectedDocumentId":"full-owned-tab:4"/);
  assert.doesNotMatch(recovery.prompt,/Enter|"action":"press"/);
  f.status.tabs[0].documentId='full-owned-tab:5';assert.equal(recovery.isStillAdmitted(),false);
});

test('unknown effects, unrelated recovery snippets, foreign ownership, handoffs and budgets cannot trigger a refresh',async()=>{
  const cases=[
    async f=>f.fail({action:'click',browser:'relay',tabId:'stale'},f.tabError),
    async f=>f.fail({action:'snapshot',browser:'relay',tabId:'stale'},f.tabError,{actionDispatched:true}),
    async f=>f.fail({action:'snapshot',browser:'relay',tabId:'stale'},f.tabError,{inputDispatched:true}),
    async f=>f.fail({action:'snapshot',browser:'relay',tabId:'stale'},f.tabError,{},{namespace:'external'}),
    async f=>f.fail({action:'snapshot',browser:'relay',tabId:'stale'},f.tabError,{contentItems:[{type:'inputText',text:'page text'},{type:'inputText',text:JSON.stringify(f.tabError)}]}),
    async f=>f.fail({action:'snapshot',browser:'relay',tabId:'stale',url:f.tab.url},{...f.tabError,recovery:{nextCall:{action:'snapshot',browser:'relay',url:'https://different.test'},replayOriginal:false}}),
    async f=>f.fail({action:'press',browser:'relay',tabId:f.tab.tabId,key:'Enter'},{...f.refusal,inputDispatched:undefined}),
    async f=>f.fail({action:'press',browser:'relay',tabId:f.tab.tabId,key:'Enter'},f.refusal),
    async f=>{f.status.tabs[0].owner={taskId:'other',nodeId:'agent'};await f.fail({action:'read',tabId:'stale'},f.tabError);},
    async f=>{f.status.tabs[0].protectedContent=true;await f.fail({action:'read',tabId:'stale'},f.tabError);},
  ];
  for(const setup of cases){
    const f=recoverableBrowserCase();await setup(f);assert.equal(f.bind().beforeFinal({turnId:'one'}),null);
  }
  const f=recoverableBrowserCase();await f.fail({action:'read',tabId:'stale'},f.tabError);
  const controller=f.bind();
  assert.equal(controller.beforeFinal({turnId:'one',output:'Please confirm before continuing.'}),null);
  assert.equal(controller.beforeFinal({turnId:'two',remainingSteps:1}),null);
  f.run.viability={awaitingInput:true};assert.equal(controller.beforeFinal({turnId:'three'}),null);
});

test('supplied document assertions constrain an exact stale-tab recipe through admission',async()=>{
  const f=recoverableBrowserCase(),args={action:'snapshot',browser:'relay',tabId:'stale',url:f.tab.url,expectedDocumentId:f.tab.documentId};
  const exact={...f.tabError,recovery:{...f.tabError.recovery,nextCall:{action:'snapshot',browser:'relay',url:f.tab.url,expectedDocumentId:f.tab.documentId}}};
  await f.fail(args,exact);
  const decision=f.bind().beforeFinal({turnId:'exact'});
  assert.match(decision?.prompt||'',/"action":"snapshot".*"expectedDocumentId":"full-owned-tab:4"/);
  f.tab.documentId='new-document';assert.equal(decision.isStillAdmitted(),false);
  const conflict=recoverableBrowserCase();
  await conflict.fail({...args,expectedDocumentId:'other-document'},exact);
  assert.equal(conflict.bind().beforeFinal({turnId:'conflicting-recipe'}),null);
  await conflict.fail({...args,expectedDocumentId:'other-document'},conflict.tabError);
  assert.match(conflict.bind().beforeFinal({turnId:'inventory-only'})?.prompt||'',/"action":"tabs"/);
});

test('a scroll rejected before tab selection only gets an inventory when native input and dispatch are explicitly false',async()=>{
  const f=recoverableBrowserCase(),args={action:'scroll',browser:'relay',tabId:'malformed',deltaY:100};
  await f.fail(args,f.tabError);
  assert.equal(f.bind().beforeFinal({turnId:'missing-input-flag'}),null);
  await f.fail(args,{...f.tabError,inputDispatched:false});
  assert.match(f.bind().beforeFinal({turnId:'no-input'})?.prompt||'',/"action":"tabs","browser":"relay"/);
});


test('automatic Goal keeps one native thread across eight status-only checkpoints, then honors completion',async()=>{
  const f=fixture('objective');
  f.run.goal.automatic=true;
  f.run.goalDispatch={conversationId:'t',goalId:'g',generation:2,epoch:0};
  const review=f.bind();
  const starts=[],events=[];
  const native={threadId:'one-live-session',turnId:'initial',pendingDirections:[],
    toolController:new AbortController(),finalMessageEvents:[],usage:{},
    completedReviewTurns:new Set(),messages:new Map(),contextPrompt:'Work through every requested item.',
    turnOptions:{},onBeforeFinal:candidate=>review.beforeFinal(candidate)};
  const runtime={_emitRun:(_state,event)=>events.push(event.type),
    _finalOutput:state=>state.finalMessageEvents[0]?.text||'',
    _flushPendingDirections:async()=>{},
    _request:async(method,args)=>{starts.push([method,args.threadId]);return {turn:{id:'segment-'+starts.length}};},
    _finish:()=>events.push('settled')};
  for(let i=0;i<8;i++){
    f.run.goalEvidence.push(observed('distinct-operation-'+i));
    native.finalMessageEvents=[{type:'message',text:'Checked item '+i+'.'}];
    await CodexRuntime.prototype._reviewFinal.call(runtime,native);
    assert.equal(starts.length,i+1,'Status-only checkpoint '+i+' must not settle a running automatic Goal');
    assert.equal(events.includes('settled'),false);
  }
  assert.deepEqual(starts,Array.from({length:8},()=>['turn/start','one-live-session']));
  f.run.goalCompletion={goalId:f.goal.id,generation:f.goal.generation};
  native.finalMessageEvents=[{type:'message',text:'All eight items completed.'}];
  await CodexRuntime.prototype._reviewFinal.call(runtime,native);
  assert.equal(starts.length,8);
  assert.equal(events.at(-1),'settled');
});

test('automatic session yields on an unchanged checkpoint and honors live deadline and steering',()=>{
  for(const control of ['stalled','deadline','steer','uncertain']){
    const f=fixture('objective');f.run.goal.automatic=true;
    f.run.goalDispatch={conversationId:'t',goalId:'g',generation:2,epoch:0};
    const controller=f.bind();
    f.run.goalEvidence.push(observed('new'));
    const admitted=controller.beforeFinal({turnId:'first',output:'Inspected one item.'});
    assert.ok(admitted?.isStillAdmitted(),control);
    if(control==='stalled'){
      assert.equal(controller.beforeFinal({turnId:'again',output:'Inspected one item.'}),null);
    }else{
      if(control==='deadline') f.goal.deadlineAt=new Date(f.now).toISOString();
      if(control==='steer') f.goals.invalidate('t');
      if(control==='uncertain') f.run.nodes.agent.nativeWriteUncertain=[{writeId:'unknown'}];
      assert.equal(admitted.isStillAdmitted(),false,control);
      f.run.goalEvidence.push(observed('another'));
      assert.equal(controller.beforeFinal({turnId:'next',output:'Inspected another item.'}),null,control);
    }
  }
});

test('Goal read and initial instructions carry the authoritative remaining host deadline',()=>{
 const f=fixture('manual');
 let now=f.now, mono=1000;
 f.goals.now=()=>now;f.goals.monotonicNow=()=>mono;
 f.goal.deadlineAt=f.run.goal.deadlineAt=new Date(now+120000).toISOString();
 f.goals.deadlineMonotonic.set('t',{deadlineAt:f.goal.deadlineAt,due:121000});
 const expect={source:'host-clock',nowUtc:new Date(now).toISOString(),deadlineAt:f.goal.deadlineAt,state:'open',remainingMs:120000};
 assert.deepEqual(f.goals.modelDeadlineClock(f.run),expect);
 assert.deepEqual(f.goals.modelRead(f.run,'agent').deadlineClock,expect);
 assert.deepEqual(JSON.parse(f.goals.instructions(f.run).split('PERSISTENT CONVERSATION GOAL\n')[1].split('\n')[0]).deadlineClock,expect);
 now-=30000;mono+=60000;
 const rolledBack=f.goals.modelDeadlineClock(f.run);
 assert.equal(rolledBack.state,'open');assert.equal(rolledBack.remainingMs,60000);
 assert.equal(f.goals.deadlinePassed('t'),false);
 mono=121000;
 assert.equal(f.goals.deadlinePassed('t'),true);
 assert.equal(f.goals.modelRead(f.run,'agent').deadlineClock.state,'expired');
 assert.equal(f.goals.modelRead(f.run,'agent').deadlineClock.remainingMs,0);
 f.goal.deadlineAt=null;
 assert.equal(f.goals.modelDeadlineClock(f.run),null);
 assert.equal(f.goals.modelRead(f.run,'agent').deadlineClock,undefined);
});
test('one contradicted deadline final stays on the same automatic provider session even without operational evidence',()=>{
 for(const variant of ['manual','objective']){
  const f=fixture(variant);f.run.goal.automatic=true;
  f.run.goalDispatch={conversationId:'t',goalId:'g',generation:2,epoch:0};
  f.goal.deadlineAt=f.run.goal.deadlineAt=new Date(f.now+120000).toISOString();
  const controller=f.bind();
  const decision=controller.beforeFinal({turnId:'false-expiry',output:'The saved Goal remains active, but its configured deadline has passed. No new application was submitted.'});
  assert.ok(decision?.continue);assert.ok(decision.isStillAdmitted());
  assert.match(decision.prompt,/"remainingMs":120000/);assert.match(decision.prompt,/incorrectly treated the deadline as elapsed/);
  assert.equal(controller.beforeFinal({turnId:'same-claim',output:'The deadline has passed.'}),null);
  f.goal.deadlineAt=new Date(f.now).toISOString();
  assert.equal(decision.isStillAdmitted(),false);
  assert.equal(controller.beforeFinal({turnId:'actual-expiry',output:'The deadline expired.'}),null);
 }
});
test('deadline correction honors owner handoff, explicit negation, stale binding, and real cancellation',()=>{
 for(const kind of ['handoff','negated','steered','cancelled','uncertain']){
  const f=fixture('objective');f.run.goal.automatic=true;
  f.run.goalDispatch={conversationId:'t',goalId:'g',generation:2,epoch:0};
  f.goal.deadlineAt=f.run.goal.deadlineAt=new Date(f.now+120000).toISOString();
  const controller=f.bind();
  if(kind==='steered')f.goals.invalidate('t');
  if(kind==='cancelled')f.run.abortController.abort();
  if(kind==='uncertain')f.run.nodes.agent.nativeWriteUncertain=[{writeId:'uncertain'}];
  const text=kind==='handoff'?'The deadline has passed. I need you to provide the missing document.':
   kind==='negated'?'The deadline has not passed.':'The deadline has passed.';
  assert.equal(controller.beforeFinal({turnId:'candidate',output:text}),null,kind);
 }
});

test('automatic manual-mode Goals structurally reject toolless opening finals regardless of phrasing',()=>{
 for(const output of ['All current channels have been reviewed.', "I'll pause here until you return.", 'Standing by for further direction.']){
  const f=fixture('manual');f.run.goal.automatic=true;
  f.run.goalDispatch={conversationId:'t',goalId:'g',generation:2,epoch:0};
  const controller=f.bind();
  const first=controller.beforeFinal({turnId:'toolless-1',output});
  assert.equal(first?.continue,true,output);
  assert.match(first.prompt,/zero working tool calls/i);
  // Bounded to one structural pushback if the model still emits zero tool calls.
  assert.equal(controller.beforeFinal({turnId:'toolless-2',output}),null,output);
 }
});

test('automatic Goal continuations retain the whole ready group and select batching only when attached',()=>{
 for(const attached of [true,false]){
  const f=fixture('objective');
  f.run.goal.automatic=true;
  f.run.goalDispatch={conversationId:'t',goalId:'g',generation:2,epoch:0};
  f.run.nodes.agent.toolNames=attached?['relay_batch','relay_workspace']:['relay_workspace'];
  f.run.goalEvidence.push(observed('new-group'));
  const decision=f.bind().beforeFinal({turnId:'group-checkpoint',output:'Inspected the current group.'});
  assert.ok(decision?.isStillAdmitted());
  assert.match(decision.prompt,/whole current ready group/);
  assert.match(decision.prompt,/preserve every outstanding target/);
  if(attached)assert.match(decision.prompt,/group the already determined operations in relay_batch/);
  else assert.doesNotMatch(decision.prompt,/group the already determined operations in relay_batch/);
  const guidance=f.goals.instructions(f.run);
  assert.match(guidance,/finite owner list, mark each target required:true and finish the ready group before advancing/);
  assert.match(guidance,/do not invent minimum counts, required categories or sources, or a requirement to exhaust every imaginable option/);
 }
});

test('automatic objective sessions and deterministic non-browser errors continue in one live session while slimmer cues avoid bloat', () => {
  const f = fixture('objective');
  f.run.goal.automatic = true;
  f.run.goalDispatch = { conversationId: 't', goalId: 'g', generation: 2, epoch: 0 };
  const controller = f.bind();
  const prompts = [];
  for (let i = 0; i < 5; i++) {
    f.run.goalEvidence.push(observed('step-' + i));
    const decision = controller.beforeFinal({ turnId: 'seg-' + i, output: 'Completed step ' + i + '.' });
    assert.equal(decision?.continue, true, 'automatic objective continues past MAX_CONTINUATIONS (' + i + ')');
    prompts.push(decision.prompt);
  }
  assert.ok(prompts[1].length < prompts[0].length, 'later in-session checkpoints skip repeated generic instructions');

  f.run.goalEvidence.push({ tool: 'relay_workspace', action: 'run', kind: 'tool_executed_unverified', signature: 'fail-cmd', code: 'COMMAND_FAILED', success: false });
  const failRecovery = controller.beforeFinal({ turnId: 'after-test-fail', output: 'The unit test exited 1.' });
  assert.equal(failRecovery?.continue, true);
  assert.match(failRecovery.prompt, /COMMAND_FAILED/);
  assert.equal(controller.beforeFinal({ turnId: 'repeat-same-fail', output: 'Still exited 1.' }), null, 'unchanged repeated error stops cleanly');
});

const automaticSession = () => {
  const f = fixture('objective');
  f.run.goal.automatic = true;
  f.run.goalDispatch = { conversationId: 't', goalId: 'g', generation: 2, epoch: 0 };
  return f;
};

test('one refused browser step does not end a productive automatic turn', () => {
  const refusal = () => observed('press', { tool: 'relay_browser', action: 'press', success: false,
    actionDispatched: false, kind: 'recoverable_no_dispatch', code: 'BROWSER_REOBSERVE_REQUIRED' });
  const productive = automaticSession(), controller = productive.bind();
  productive.run.goalEvidence.push(observed('page'), refusal());
  assert.match(controller.beforeFinal({ turnId: '1', output: 'Pressing Enter was refused.' }).prompt, /BROWSER_REOBSERVE_REQUIRED/);
  productive.run.goalEvidence.push(refusal());
  assert.equal(controller.beforeFinal({ turnId: '2', output: 'Refused again.' }), null, 'the same refusal without new results stops');
  const idle = automaticSession(), idleController = idle.bind();
  idle.run.goalEvidence.push(refusal());
  assert.equal(idleController.beforeFinal({ turnId: '1', output: 'Refused.' }), null);
});

test('an automatic Goal does postponed work in the same turn instead of starting another', () => {
  const f = automaticSession(), controller = f.bind();
  const output = 'I need you to enter the emailed code for one application. Scanning other postings can proceed next turn.';
  const decision = controller.beforeFinal({ turnId: '1', output });
  assert.ok(decision?.isStillAdmitted());
  assert.match(decision.prompt, /do that work now/);
  assert.match(decision.prompt, /needs the owner as waiting/);
  assert.equal(controller.beforeFinal({ turnId: '2', output }), null, 'a repeated deferral with no new results stops');
  f.run.goalEvidence.push(observed('more'));
  assert.equal(controller.beforeFinal({ turnId: '3', output })?.continue, true, 'new results allow another push');
  for (const final of ['I need you to provide the code before anything else.', 'If nothing changes I will check next turn.']) {
    const held = automaticSession();
    assert.equal(held.bind().beforeFinal({ turnId: '1', output: final }), null, final);
  }
});
