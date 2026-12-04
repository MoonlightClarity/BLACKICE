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
async function fixture(t,{worker,goalOptions={}}={}){
 const root=await mkdtemp(path.join(os.tmpdir(),'blackice-goal-outcome-')),cwd=path.join(root,'work'),dataDir=path.join(root,'data');
 await mkdir(cwd);await writeFile(path.join(cwd,'result.txt'),'READY');
 const state={workers:0,calls:[],errors:[],toolResults:[]};let engine,goals,conversations;
 class Runtime extends EventEmitter{
  defaultModel='fixture';
  status(){return{connected:true,authenticated:true,defaultModel:'fixture',models:[{id:'fixture',supportsTools:true,contextWindowTokens:128000,maxOutputTokens:4096}]};}
  async savedThreadModel(){return 'fixture';}
  async runAgent(options){
   try{
    assert.notEqual(options.hostOnlyTools,true,'Ordinary Chat and Goals do not start automatic outcome-assessment turns.');
    assert.equal(options.onBeforeFinal,undefined,'These ordinary workers have no retired final-review callback.');
    assert.ok(!options.dynamicTools.some(tool=>[OUTCOME_FEEDBACK_TOOL.name,'relay_outcome_review'].includes(tool.name)));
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
  state.toolResults.push({call:c,result});
  return result;
 };
 const complete=async(options)=>{
  const r=await call(options,'relay_goal',{action:'read'});assert.equal(r.success,true);
  const id=JSON.parse(r.contentItems[0].text).goal.id;
  return call(options,'relay_goal',{action:'complete',goalId:id,summary:'The requested exact read was completed.',evidence:'The admitted workspace receipt contains the requested source text.',scopeRationale:'The task requests an exact read of this one fixture file; the source text has been returned and no requested action remains.'});
 };
 const start=(task,goal=true,extra={})=>engine.startRun({workflow,input:{task,cwd,planningMode:'off',directoryMode:'off',directoryActions:'off',chatPlanning:'off',pastChats:'off',...(goal?{goal:{objective:task,...extra}}:{})}});
 return {root,cwd,dataDir,engine,goals,conversations,state,call,complete,start};
}

for(const goal of [false,true])for(const answer of ['READY','The current contents are READY.']){
 test((goal?'Goal':'ordinary Chat')+' completes its exact read and archives '+answer+' without an automatic review turn',async t=>{
  const task='Read result.txt and report its exact current contents.';
  let f;
  f=await fixture(t,{worker:async(options,state,{cwd})=>{
   assert.equal(state.workers,1);
   const read=await f.call(options,'relay_workspace',{action:'read',path:path.join(cwd,'result.txt')});
   assert.equal(read.success,true);assert.match(read.contentItems[0].text,/READY/);
   if(goal)assert.equal((await f.complete(options)).success,true);
   return{output:answer,threadId:'fixture-read'};
  }});
  const run=f.start(task,goal);await f.engine.executions.get(run.id);
  const done=f.engine.getRun(run.id);assert.equal(done.status,'completed',done.error);
  assert.equal(done.nodes.agent.output,answer);assert.equal(done.nodes.agent.goalOutcomeReview,undefined);
  if(goal){
   await waitFor(()=>f.goals.raw(run.id)?.status==='completed','read-only Goal completion');
   const savedGoal=f.goals.raw(run.id);
   assert.equal(savedGoal.completionEvidence.goalId,savedGoal.id);
   assert.equal(savedGoal.completionEvidence.outcomeReview,undefined);
  }else assert.equal(Boolean(f.goals.raw(run.id)),false);
  assert.equal(f.state.workers,1);assert.deepEqual(f.state.errors,[]);
  const actualRead=f.state.toolResults.find(row=>row.call.name==='relay_workspace');
  assert.equal(actualRead.result.success,true);assert.match(actualRead.result.contentItems[0].text,/READY/);
  await f.conversations.capture(done);
  const archived=await f.conversations.get(run.id);
  assert.equal(archived.status,'completed');assert.equal(archived.output,done.output);assert.equal(archived.nodes.agent.output,answer);
  assert.equal(archived.nodes.agent.goalOutcomeReview,undefined);
  assert.equal(await readFile(path.join(f.cwd,'result.txt'),'utf8'),'READY');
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


test('an honest missing-source report preserves its failed receipt and leaves the Goal incomplete',async t=>{
 const output='The exact requested source is absent; its contents could not be read.';
 let f;
 f=await fixture(t,{worker:async(options,_state,{cwd})=>{
  const read=await f.call(options,'relay_workspace',{action:'read',path:path.join(cwd,'absent.txt')});
  assert.equal(read.success,false);
  return {output,threadId:'fixture-blocked'};
 }});
 const run=f.start('Read only absent.txt and report its exact contents; do not substitute another file.',true,{maxTurns:1});
 await f.engine.executions.get(run.id);
 await waitFor(()=>f.goals.raw(run.id)?.status==='budget_exhausted','incomplete Goal settlement');
 const ended=f.engine.getRun(run.id);
 assert.equal(ended.status,'completed','An honest work-period report is permitted.');
 assert.equal(ended.nodes.agent.output,output);assert.equal(ended.nodes.agent.goalOutcomeReview,undefined);
 assert.equal(Boolean(f.engine.runs.get(run.id).goalCompletion),false,'No completion claim was authored.');
 assert.equal(f.goals.raw(run.id).completionEvidence,null);
 assert.equal(f.state.workers,1);
 assert.equal(f.state.toolResults.length,1);assert.equal(f.state.toolResults[0].result.success,false);
 assert.equal(f.state.toolResults[0].call.arguments.path,path.join(f.cwd,'absent.txt'));
 await f.conversations.capture(ended);
 const archived=await f.conversations.get(run.id);
 assert.equal(archived.status,'completed');assert.equal(archived.output,ended.output);assert.equal(archived.nodes.agent.output,output);
});

for(const maxTurns of [1,2]){
 test('unfinished ordinary work respects Goal turn budget '+maxTurns+' and preserves the objective on continuation',async t=>{
  const task='Read result.txt and report its exact current contents.';let f;
  f=await fixture(t,{worker:async(options,state,{cwd})=>{
   if(state.workers===1)return {output:'The requested source read remains to be done.',threadId:'fixture-incomplete'};
   assert.equal(state.workers,2);
   const read=await f.call(options,'relay_workspace',{action:'read',path:path.join(cwd,'result.txt')});
   assert.equal(read.success,true);assert.match(read.contentItems[0].text,/READY/);
   assert.equal((await f.complete(options)).success,true);
   return{output:'READY',threadId:'fixture-successor'};
  }});
  const first=f.start(task,true,{maxTurns});
  await waitFor(()=>f.goals.raw(first.id)?.status===(maxTurns===1?'budget_exhausted':'completed'),'explicit Goal budget or completion');
  const run=f.engine.getRun(first.id);assert.equal(run.status,'completed');
  assert.equal(run.nodes.agent.output,'The requested source read remains to be done.');
  const goal=f.goals.raw(first.id);
  assert.equal(goal.objective,task);assert.equal(goal.repeatedFailures,0);
  assert.equal(f.state.workers,maxTurns);
  assert.ok(f.state.calls.every(options=>options.prompt.includes(task)),'Every admitted worker retains the unchanged Goal objective.');
  const runs=[...f.engine.runs.values()].filter(row=>(row.taskId||row.id)===(first.taskId||first.id));
  assert.equal(runs.length,maxTurns);
  for(const row of runs)await f.conversations.capture(f.engine.getRun(row.id));
  const family=await f.conversations.family(first.id);
  assert.equal(family.runs.length,maxTurns);
  if(maxTurns===2){
   const successor=runs.find(row=>row.id!==first.id&&row.goalDispatch);
   assert.ok(successor);assert.equal(successor.status,'completed');assert.equal(successor.nodes.agent.output,'READY');
   assert.equal(goal.lastSettledRunId,successor.id);
   assert.equal(goal.completionEvidence.goalId,goal.id);
  }else{
   assert.equal(goal.completionEvidence,null);
   assert.equal(f.state.toolResults.length,0,'A final report alone is not a completed Goal claim.');
  }
 });
}

test('completed Goal evidence and archive survive reload without a retired final-review requirement or provider dispatch',async t=>{
 let f;
 f=await fixture(t,{worker:async(options,_state,{cwd})=>{
  const read=await f.call(options,'relay_workspace',{action:'read',path:path.join(cwd,'result.txt')});
  assert.equal(read.success,true);assert.match(read.contentItems[0].text,/READY/);
  assert.equal((await f.complete(options)).success,true);
  return{output:'READY',threadId:'fixture-completed'};
 }});
 const first=f.start('Read result.txt and report its exact current contents.',true,{maxTurns:1});
 await f.engine.executions.get(first.id);
 await waitFor(()=>f.goals.raw(first.id)?.status==='completed','completed Goal settlement');
 const saved=f.engine.getRun(first.id),goal=f.goals.raw(first.id);
 assert.equal(saved.status,'completed');assert.equal(saved.nodes.agent.goalOutcomeReview,undefined);
 assert.equal(f.engine.runs.get(first.id).goalCompletion.goalId,goal.id);
 assert.equal(goal.completionEvidence.outcomeReview,undefined);
 await f.conversations.capture(saved);await f.engine.persist();
 await f.goals.close();await f.engine.close();await f.conversations.close();
 let restoredCalls=0,restoredArchive,restoredGoals;
 const reopened=await new HarnessEngine({runtime:{status:()=>({connected:true,authenticated:true,defaultModel:'fixture'}),
  runAgent:async()=>{restoredCalls++;assert.fail('Reopen must not dispatch a provider.');}},dataDir:f.dataDir,defaultCwd:f.cwd}).init();
 try{
  restoredArchive=await new ConversationArchive({dataDir:f.dataDir,engine:reopened}).init();
  restoredGoals=await new ConversationGoals({engine:reopened,conversations:restoredArchive,autoStart:false}).init();
  const restored=await restoredGoals.get(first.id),archived=await restoredArchive.get(first.id);
  assert.equal(restored.status,'completed');assert.equal(restored.completionEvidence.goalId,goal.id);
  assert.equal(archived.status,'completed');assert.equal(archived.output,saved.output);assert.equal(archived.nodes.agent.output,'READY');
  assert.equal(archived.nodes.agent.goalOutcomeReview,undefined);
  assert.equal(restoredCalls,0);
 }finally{await restoredGoals?.close();await reopened.close();await restoredArchive?.close();}
});

test('worker execution errors remain failed Goal evidence without an independent reviewer',async t=>{
 let f;f=await fixture(t,{worker:async()=>{throw Object.assign(Error('Fixture worker unavailable.'),{code:'FIXTURE_WORKER_UNAVAILABLE'});}});
 const run=f.start('Read result.txt and report its exact current contents.',true,{maxTurns:1});
 await f.engine.executions.get(run.id);
 await waitFor(()=>f.goals.raw(run.id)?.status==='budget_exhausted','failed work period respects its explicit Goal budget');
 const ended=f.engine.getRun(run.id);
 assert.equal(ended.status,'failed');assert.match(ended.error,/Fixture worker unavailable/);
 assert.equal(ended.nodes.agent.errorCode,'FIXTURE_WORKER_UNAVAILABLE');
 assert.equal(ended.nodes.agent.goalOutcomeReview,undefined);
 assert.equal(f.goals.raw(run.id).completionEvidence,null);
 assert.equal(f.state.workers,1);assert.equal(f.state.errors.length,1);
 assert.equal(f.state.errors[0].code,'FIXTURE_WORKER_UNAVAILABLE');
 await f.conversations.capture(ended);
 const archived=await f.conversations.get(run.id);
 assert.equal(archived.status,'failed');assert.match(archived.error,/Fixture worker unavailable/);
 assert.equal(archived.nodes.agent.errorCode,'FIXTURE_WORKER_UNAVAILABLE');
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
 test('Goal '+stop+' cancels its in-flight ordinary worker without new admission',async t=>{
  let entered=false,timeOffset=0,f;
  f=await fixture(t,{goalOptions:{now:()=>Date.now()+timeOffset},worker:async options=>{
   entered=true;
   await new Promise((_,reject)=>{
    const abort=()=>reject(options.signal.reason||Object.assign(Error('Stopped.'),{code:'ABORT_ERR'}));
    if(options.signal.aborted)abort();else options.signal.addEventListener('abort',abort,{once:true});
   });
  }});
  const first=f.start('Read result.txt and report its exact current contents.',true,stop==='deadline'?{
   deadlineAt:new Date(Date.now()+60_000).toISOString(),deadlineTimeZone:'UTC'
  }:{});
  await waitFor(()=>entered||f.engine.getRun(first.id).settled,'ordinary worker admission');
  assert.equal(entered,true,f.engine.getRun(first.id).error);
  if(stop==='pause')await f.goals.control(first.id,{action:'pause',pauseRunId:first.id});
  else{timeOffset=60_001;await f.goals.enqueue(first.id,()=>f.goals.expireIfDue(first.id));}
  await waitFor(()=>f.engine.getRun(first.id).settled,'worker cancellation');
  await waitFor(()=>f.goals.raw(first.id)?.status==='paused','paused Goal after '+stop);
  const ended=f.engine.getRun(first.id);
  assert.equal(ended.status,'cancelled');assert.equal(f.state.workers,1);
  assert.equal(f.goals.raw(first.id).completionEvidence,null);
  assert.equal(ended.nodes.agent.goalOutcomeReview,undefined);
  if(stop==='deadline')assert.ok(f.goals.raw(first.id).deadlineExpiredAt);
  await f.conversations.capture(ended);
  assert.equal((await f.conversations.get(first.id)).status,'cancelled');
 });
}
