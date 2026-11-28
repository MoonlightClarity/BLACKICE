import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {HarnessEngine} from '../lib/engine.mjs';
import {ConversationArchive} from '../lib/conversations.mjs';
import {ConversationGoals} from '../lib/conversation-goals.mjs';
import {createChatExecutionReview} from '../lib/chat-execution-review.mjs';
import {OUTCOME_FEEDBACK_TOOL} from '../lib/outcome-review-feedback.mjs';

const waitFor=async(fn,label='condition')=>{
 const until=Date.now()+15000;
 while(Date.now()<until){const v=await fn();if(v)return v;await new Promise(r=>setTimeout(r,5));}
 assert.fail('Timed out: '+label);
};
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return{promise,resolve};};
const reviewData=options=>JSON.parse(options.prompt.split('\nREVIEW DATA (JSON):\n').at(-1));
const verdict=(snapshot,decision,{summary='Current admitted evidence was assessed.',nextAction='Read result.txt.',remaining=['Read the requested source.']}={})=>({
 decision,summary,remaining:decision==='continue'?remaining:[],nextAction:decision==='continue'?nextAction:'',
 evidenceRefs:snapshot.evidence.records.filter(r=>r.tool==='relay_workspace').map(r=>r.citationRef).concat(
  snapshot.evidence.records.some(r=>r.tool==='relay_workspace')?[]:['user-request']),
 blockers:[],verificationMethod:{methods:['direct-result'],reason:'Inspect the exact admitted file result.',triggers:['before-final-report']}
});
async function fixture(t,{worker,review,goalOptions={}}={}){
 const root=await mkdtemp(path.join(os.tmpdir(),'blackice-goal-outcome-')),cwd=path.join(root,'work'),dataDir=path.join(root,'data');
 await mkdir(cwd);await writeFile(path.join(cwd,'result.txt'),'READY');
 const state={workers:0,reviews:0,snapshots:[],calls:[],errors:[]};let engine,goals,conversations;
 class Runtime extends EventEmitter{
  defaultModel='fixture';
  status(){return{connected:true,authenticated:true,defaultModel:'fixture',models:[{id:'fixture',supportsTools:true,contextWindowTokens:128000,maxOutputTokens:4096}]};}
  async savedThreadModel(){return 'fixture';}
  async runAgent(options){
   try{
    if(options.hostOnlyTools===true){
     state.reviews++;const data=reviewData(options);state.snapshots.push(data.snapshot);
     const value=await review(options,data,state);
     return typeof value==='string'?{output:value}:{output:JSON.stringify(value)};
    }
    state.workers++;state.calls.push(options);options.onPromptAccepted?.(options.prompt);
    options.onEvent?.({type:'thread',threadId:'fixture-thread-'+state.workers});
    return await worker(options,state,{engine,goals,conversations,cwd});
   }catch(error){state.errors.push(error);throw error;}
  }
 }
 const runtime=new Runtime();
 engine=await new HarnessEngine({runtime,dataDir,defaultCwd:cwd}).init();
 conversations=await new ConversationArchive({dataDir,engine}).init();
 goals=await new ConversationGoals({engine,conversations,continuationDelayMs:5,retryDelayMs:5,...goalOptions}).init();
 t.after(async()=>{await goals.close();await engine.close();await conversations.close();await rm(root,{recursive:true,force:true});});
 const workflow={id:'mission_chat_goal_outcome_fixture',description:'A focused task started from Mission.',name:'Goal outcome fixture',
  nodes:[{id:'input',type:'input'},{id:'agent',type:'agent',name:'Agent',model:'fixture',prompt:'Complete the user request.'},{id:'output',type:'output'}],
  edges:[{source:'input',target:'agent'},{source:'agent',target:'output'}],settings:{planningMode:'off',maxParallel:1}};
 let sequence=0;
 const call=async(options,name,args)=>{
  const c={name,arguments:args,callId:'fixture-call-'+(++sequence)};
  const result=await options.onToolCall(c);
  await options.onToolResultDelivered?.({call:c,result});
  return result;
 };
 const complete=async(options)=>{
  const r=await call(options,'relay_goal',{action:'read'});assert.equal(r.success,true);
  const id=JSON.parse(r.contentItems[0].text).goal.id;
  return call(options,'relay_goal',{action:'complete',goalId:id,summary:'The requested exact read was completed.',evidence:'The admitted workspace receipt contains the requested source text.'});
 };
 const start=(task,goal=true,extra={})=>engine.startRun({workflow,input:{task,cwd,planningMode:'off',directoryMode:'off',directoryActions:'off',chatPlanning:'off',pastChats:'off',outcomeReviewFeedback:'gate-only',...(goal?{goal:{objective:task,...extra}}:{})}});
 return {root,cwd,engine,goals,conversations,state,call,complete,start};
}

for(const goal of [false,true])for(const candidate of ['That route is handled.','The next search should use another source.']){
 test('independent request-and-receipt review handles '+(goal?'Goal':'ordinary Chat')+' candidate '+candidate,async t=>{
  const task='Read result.txt and report its exact current contents.';
  let f;
  f=await fixture(t,{
   review:async(_options,{snapshot})=>{
    assert.equal(snapshot.request,task,'Review uses the user objective, not a keyword-specific checkpoint.');
    const actualRead=snapshot.evidence.records.some(r=>r.tool==='relay_workspace'&&r.action==='read'&&JSON.stringify(r.result).includes('READY'));
    return verdict(snapshot,actualRead?'respond':'continue');
   },
   worker:async(options,state,{cwd})=>{
    assert.equal(state.workers,1);
    assert.ok(options.dynamicTools.some(t=>t.name===OUTCOME_FEEDBACK_TOOL.name));
    if(goal)assert.equal((await f.complete(options)).success,true,'An authored completion is only a proposal.');
    if(!goal){
     assert.equal((await options.onBeforeFinal({output:candidate,remainingSteps:10})).continue,true);
     assert.equal(state.reviews,0,'Ordinary Chat retains its existing first self-review pass.');
    }
    const first=await options.onBeforeFinal({output:candidate,remainingSteps:10});
    assert.equal(first?.continue,true);assert.equal(state.reviews,1,'Persistent Goals receive independent assessment on their first candidate.');
    const feedback=await f.call(options,OUTCOME_FEEDBACK_TOOL.name,{action:'read'});
    assert.equal(feedback.success,true);assert.equal(JSON.parse(feedback.contentItems[0].text).decision,'continue');
    const read=await f.call(options,'relay_workspace',{action:'read',path:path.join(cwd,'result.txt')});assert.equal(read.success,true);
    if(goal)assert.equal((await f.complete(options)).success,true);
    if(!goal)assert.equal((await options.onBeforeFinal({output:'READY',remainingSteps:8})).continue,true);
    assert.equal(await options.onBeforeFinal({output:'READY',remainingSteps:8}),null);
    assert.equal(state.reviews,2,'Fresh operational receipts receive substantive review too.');
    return{output:'READY',threadId:'fixture-thread'};
   }
  });
  const run=f.start(task,goal);await f.engine.executions.get(run.id);
  const done=f.engine.getRun(run.id);assert.equal(done.status,'completed',done.error);
  if(goal)await waitFor(()=>f.goals.raw(run.id)?.status==='completed','reviewed read-only Goal completion');
  assert.equal(f.state.workers,1);assert.equal(f.state.reviews,2);
  assert.ok(f.state.snapshots.at(-1).evidence.records.every(r=>r.tool!=='relay_goal'||['read','effects'].includes(r.action)),'Authored Goal claims are not operational outcomes.');
  assert.equal(await readFile(path.join(f.cwd,'result.txt'),'utf8'),'READY');
  assert.ok(done.events.some(e=>e.data?.type==='chat.execution-review'&&e.data.reason==='task-outcome-supported')||!goal);
 });
}

test('Goal claims cannot reset an unchanged evidence state or hide a failed recovery',async()=>{
 const decisions=[],snapshots=[];
 const review=createChatExecutionReview({assessFirstCandidate:true,input:'Produce the requested output.',onDecision:d=>decisions.push(d),
  assessOutcome:async payload=>{snapshots.push(payload);return{decision:'continue',summary:'No requested output exists.',remaining:['Requested output'],nextAction:'Create the requested output.'};}});
 assert.equal((await review.beforeFinal({output:'The next action is clear.'})).continue,true);
 for(const action of ['progress','complete','wait','reconcile']){
  const call={name:'relay_goal',callId:'claim-'+action,arguments:{action,summary:'Rephrased progress '+action,evidence:'Agent-authored claim'}};
  review.started(call);review.observe({type:'tool.result',callId:call.callId,success:true});
  review.delivered({call,result:{success:true,contentItems:[{type:'inputText',text:JSON.stringify({accepted:true,summary:action})}]}});
 }
 await assert.rejects(review.beforeFinal({output:'Everything is handled; a different phrase.'}),{code:'CHAT_OUTCOME_STALLED'});
 assert.equal(snapshots.length,2);assert.equal(snapshots[0].evidenceFingerprint,snapshots[1].evidenceFingerprint);
 assert.equal(snapshots[1].evidence.records.length,0);assert.equal(decisions.at(-1).reviewDecision,'stopped');
});

test('failed Goal coordination remains visible to independent assessment',async()=>{
 let observed;
 const review=createChatExecutionReview({assessFirstCandidate:true,input:'Finish the requested operation.',assessOutcome:async payload=>{observed=payload;return{decision:'continue',summary:'The Goal report failed.',remaining:['Requested operation'],nextAction:'Perform the actual requested operation.'};}});
 const call={name:'relay_goal',callId:'failed-progress',arguments:{action:'progress',summary:''}};
 review.started(call);review.observe({type:'tool.result',callId:call.callId,success:false,actionDispatched:false});
 review.delivered({call,result:{success:false,code:'GOAL_INVALID',actionDispatched:false,contentItems:[{type:'inputText',text:'Progress summary was missing.'}]}});
 assert.equal((await review.beforeFinal({output:'It is complete.'})).continue,true);
 assert.equal(observed.evidence.records.length,1);assert.equal(observed.evidence.records[0].success,false);
 assert.equal(observed.evidence.records[0].result.code,'GOAL_INVALID');
});


test('a supported blocked report cannot complete an earlier unsupported Goal claim',async t=>{
 let f;
 f=await fixture(t,{
  review:async(_options,{snapshot})=>{
   const missing=snapshot.evidence.records.find(r=>r.tool==='relay_workspace'&&r.action==='read'&&r.success===false);
   assert.ok(missing,'The blocked report has an actual missing-source receipt.');
   return {decision:'blocked',summary:'The exact requested source is absent.',remaining:['Read the exact missing source.'],
    nextAction:'',evidenceRefs:[missing.citationRef],blockers:[{scope:'The requested source',evidenceRefs:[missing.citationRef],whyNotRepairable:'The user limited this task to the exact source; it is absent.'}],
    verificationMethod:{methods:['direct-result'],reason:'Inspect the returned source read.',triggers:['before-final-report']}};
  },
  worker:async(options,_state,{cwd})=>{
   const read=await f.call(options,'relay_workspace',{action:'read',path:path.join(cwd,'absent.txt')});assert.equal(read.success,false);
   assert.equal((await f.complete(options)).success,true,'An agent can propose completion despite a contradictory observation.');
   assert.equal(await options.onBeforeFinal({output:'The exact requested source is absent; its contents could not be read.',remainingSteps:5}),null);
   return {output:'The exact requested source is absent; its contents could not be read.',threadId:'fixture-blocked'};
  }
 });
 const run=f.start('Read only absent.txt and report its exact contents; do not substitute another file.',true,{maxTurns:1});
 await waitFor(()=>f.goals.raw(run.id)?.status==='budget_exhausted','incomplete Goal settlement');
 const ended=f.engine.getRun(run.id);
 assert.equal(ended.status,'completed','An honest final report is permitted.');
 assert.equal(f.engine.runs.get(run.id).goalCompletion.outcomeReview.reason,'task-outcome-blocked');
 assert.notEqual(f.goals.raw(run.id).status,'completed','The report is not the requested completed outcome.');
 assert.equal(f.state.reviews,1);
});

for(const maxTurns of [1,2]){
 test('provider-step boundary stays incomplete and respects Goal turn budget '+maxTurns,async t=>{
  const task='Read result.txt and report its exact current contents.';let f;
  f=await fixture(t,{
   review:async(_options,{snapshot})=>verdict(snapshot,snapshot.evidence.records.some(r=>r.tool==='relay_workspace'&&r.action==='read')?'respond':'continue'),
   worker:async(options,state,{cwd})=>{
    if(state.workers===1)return options.onBeforeFinal({output:'The report is done.',remainingSteps:0});
    assert.equal(state.workers,2);assert.equal(typeof options.onBeforeFinal,'function');
    assert.equal((await f.call(options,'relay_workspace',{action:'read',path:path.join(cwd,'result.txt')})).success,true);
    assert.equal((await f.complete(options)).success,true);
    assert.equal(await options.onBeforeFinal({output:'READY',remainingSteps:5}),null);
    return{output:'READY',threadId:'fixture-successor'};
   }
  });
  const first=f.start(task,true,{maxTurns});
  await waitFor(()=>f.goals.raw(first.id)?.status===(maxTurns===1?'budget_exhausted':'completed'),'explicit Goal budget or completion');
  const run=f.engine.getRun(first.id);assert.equal(run.status,'failed');assert.equal(run.errorCode,'CHAT_OUTCOME_STEP_BUDGET');
  assert.equal(f.state.workers,maxTurns);assert.equal(f.goals.raw(first.id).repeatedFailures,0,'A visible incomplete boundary is not an execution-service outage.');
  assert.ok(f.state.snapshots.every(s=>s.request===task),'Successor review receives the unchanged Goal objective.');
  if(maxTurns===2){
   const successor=[...f.engine.runs.values()].find(r=>r.id!==first.id&&r.goalDispatch);
   assert.ok(successor);assert.equal(successor.status,'completed');assert.equal(f.goals.raw(first.id).lastSettledRunId,successor.id);
  }
 });
}


test('a modern Goal cannot complete when its provider omits the final-review callback',async t=>{
 let f;
 f=await fixture(t,{
  review:async()=>assert.fail('The omitted callback must not synthesize a review.'),
  worker:async options=>{
   assert.equal((await f.complete(options)).success,true);
   return{output:'The requested result is complete.',threadId:'fixture-skipped-review'};
  }
 });
 const first=f.start('Read result.txt and report its exact current contents.',true,{maxTurns:1});
 await f.engine.executions.get(first.id);
 await waitFor(()=>f.goals.raw(first.id)?.status==='budget_exhausted','unreviewed Goal remains incomplete');
 const saved=f.engine.getRun(first.id);
 assert.equal(saved.status,'failed');assert.equal(saved.errorCode,'CHAT_OUTCOME_UNREVIEWED');
 assert.equal(saved.nodes.agent.goalOutcomeReview.required,true,'Run-view settlement preserves the required-review marker.');
 assert.equal(saved.nodes.agent.goalOutcomeReview.reviewDecision,'pending');
 assert.equal(f.state.reviews,0);assert.notEqual(f.goals.raw(first.id).status,'completed');
 assert.ok(f.engine.runs.get(first.id).goalCompletion,'The unverified claim remains available as a claim.');
 await f.engine.persist();await f.goals.close();await f.engine.close();
 const reopened=await new HarnessEngine({runtime:{status:()=>({connected:true,authenticated:true,defaultModel:'fixture'}),runAgent:async()=>assert.fail('Reopen must not dispatch a provider.')},
  dataDir:path.join(f.root,'data'),defaultCwd:f.cwd}).init();
 try{
  const restored=reopened.getRun(first.id);
  assert.equal(restored.nodes.agent.goalOutcomeReview.required,true,'Durable reload preserves modern review requirements.');
  assert.equal(restored.errorCode,'CHAT_OUTCOME_UNREVIEWED');
 }finally{await reopened.close();}
});

test('independent reviewer errors are not accepted as a Goal result',async t=>{
 let f;f=await fixture(t,{
  review:async()=>{throw Object.assign(Error('Fixture independent reviewer unavailable.'),{code:'FIXTURE_REVIEW_UNAVAILABLE'});},
  worker:options=>options.onBeforeFinal({output:'Everything is done.',remainingSteps:5})
 });
 const run=f.start('Read result.txt and report its exact current contents.',true,{maxTurns:1});
 await f.engine.executions.get(run.id);
 const ended=f.engine.getRun(run.id);assert.equal(ended.status,'failed');assert.notEqual(f.goals.raw(run.id)?.status,'completed');
 assert.ok(ended.errorCode||ended.nodes.agent.errorCode);assert.equal(f.state.workers,1);assert.ok(f.state.reviews>0);
});

test('uncertain effects remain distinct while a reviewer can request independent useful work',async()=>{
 let observed;
 const review=createChatExecutionReview({assessFirstCandidate:true,input:'Finish the authorized work.',assessOutcome:async p=>{observed=p;return{decision:'continue',summary:'An earlier send is uncertain; an independent read remains.',remaining:['Independent result'],nextAction:'Read the independent source; do not resend.'};}});
 const call={name:'relay_email',callId:'unknown-send',arguments:{action:'send',to:'fixture@example.invalid',body:'fixture'}};
 review.started(call);review.observe({type:'tool.result',callId:call.callId,success:false});
 review.delivered({call,result:{success:false,code:'TIMEOUT',contentItems:[{type:'inputText',text:'Delivery unknown.'}]}});
 const result=await review.beforeFinal({output:'No further work is possible.'});
 assert.equal(result.continue,true);assert.equal(observed.pendingEffects[0].state,'outcome-unresolved');
 assert.equal(observed.evidence.records[0].result.code,'TIMEOUT');
});

for(const stop of ['pause','deadline']){
 test('Goal '+stop+' cancels an in-flight independent review without new worker admission',async t=>{
  const entered=deferred();let f;
  f=await fixture(t,{
   review:async(options)=>{entered.resolve();await new Promise((_,reject)=>{
    const abort=()=>reject(options.signal.reason||Object.assign(Error('Stopped.'),{code:'ABORT_ERR'}));
    if(options.signal.aborted)abort();else options.signal.addEventListener('abort',abort,{once:true});
   });},
   worker:options=>options.onBeforeFinal({output:'The work is complete.',remainingSteps:5})
  });
  const first=f.start('Read result.txt and report its exact current contents.',true,stop==='deadline'?{deadlineAt:new Date(Date.now()+1000).toISOString(),deadlineTimeZone:'UTC'}:{});
  await entered.promise;
  if(stop==='pause')await f.goals.control(first.id,{action:'pause',pauseRunId:first.id});
  await waitFor(()=>f.engine.getRun(first.id).settled,'review cancellation');
  await waitFor(()=>f.goals.raw(first.id)?.status==='paused','paused Goal after '+stop);
  assert.equal(f.engine.getRun(first.id).status,'cancelled');assert.equal(f.state.workers,1);
  assert.notEqual(f.goals.raw(first.id).completionEvidence?.summary,'The work is complete.');
  if(stop==='deadline')assert.ok(f.goals.raw(first.id).deadlineExpiredAt);
 });
}
