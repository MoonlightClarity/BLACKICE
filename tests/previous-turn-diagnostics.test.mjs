import test from 'node:test';import assert from 'node:assert/strict';import {EventEmitter}from'node:events';import{mkdtemp,rm}from'node:fs/promises';import{tmpdir}from'node:os';import path from'node:path';
import {previousTurnDiagnostics,createRetrievalToolHandler,historyToolForTurn}from'../lib/retrieval-tools.mjs';
import{HarnessEngine}from'../lib/engine.mjs';import{createMissionWorkflow}from'../public/mission-model.mjs';
const historical=()=>({id:'original',settled:true,status:'completed',createdAt:'2026-11-19T14:00:59.082Z',finishedAt:'2026-11-19T14:01:04.486Z',input:'SECRET_REQUEST',output:'SECRET_ANSWER',nodes:{agent:{toolNames:['relay_browser','relay_workspace'],resolvedModel:'gpt-6-luna',resolvedEffort:'low',effortSelection:{requestedEffort:'low'},usage:{inputTokens:30686,outputTokens:49,reasoningOutputTokens:0},output:'SECRET_OUTPUT'}},events:[],eventRetention:{omittedEvents:0}});
test('historical no-call turn exposes only bounded telemetry, not messages or guessed reasoning',()=>{const r=previousTurnDiagnostics(historical());assert.equal(r.observedSettledCalls,0);assert.equal(r.coverage.eventsComplete,false);assert.equal(r.nodes[0].usage.reasoningOutputTokens,0);assert.equal(r.nodes[0].usage.cachedInputTokens,null);assert.equal(r.terminalCause,null);assert.deepEqual(r.nodes[0].toolNames,['relay_browser','relay_workspace']);assert.doesNotMatch(JSON.stringify(r),/SECRET/);const h=historical();h.events=[{data:{type:'item',sourceSha256:'abc'}}];assert.equal(previousTurnDiagnostics(h).coverage.eventsComplete,false);});
test('diagnostics pins parent and rejects foreign/global/query inputs without scanning past chats',async()=>{const h=createRetrievalToolHandler({cwd:process.cwd(),runId:'current',getRuns:()=>{throw Error('must not list history');},getPreviousRun:()=>historical()});const call=args=>h({name:'relay_history',arguments:{action:'previous_turn_diagnostics',...args}});assert.equal((await call({})).success,true);await assert.rejects(call({id:'foreign'}),{status:403});await assert.rejects(call({scope:'global'}));await assert.rejects(call({query:'SECRET'}));const none=createRetrievalToolHandler({cwd:process.cwd()});const empty=await none({name:'relay_history',arguments:{action:'previous_turn_diagnostics'}});assert.equal(empty.success,true);assert.equal(JSON.parse(empty.contentItems[0].text).available,false);await assert.rejects(none({name:'relay_history',arguments:{action:'previous_turn_diagnostics',id:'foreign'}}),{status:404});assert.deepEqual(historyToolForTurn(false).inputSchema.properties.action.enum,['previous_turn_diagnostics']);});
test('settled-call projection bounds payload-free records and labels incomplete history and Goal dates',()=>{const h=historical();h.status='failed';h.errorCode='CODEX_RUN_TIMEOUT';h.goalDispatch={goalId:'goal1',generation:2,deadlineAt:'2026-11-19T11:00:00.000Z',objective:'SECRET_OBJECTIVE'};h.events=Array.from({length:120},(_,i)=>({runId:'original',nodeId:'agent',data:{type:'tool.result',callId:'call'+i,name:'relay_browser',success:false,arguments:{password:'SECRET_PASSWORD'},output:'SECRET_PAYLOAD'}}));h.eventRetention.omittedEvents=2;const r=previousTurnDiagnostics(h);assert.equal(r.calls.length,100);assert.equal(r.observedSettledCalls,120);assert.equal(r.coverage.callsTruncated,true);assert.equal(r.coverage.eventsComplete,false);assert.equal(r.terminalCause,'CODEX_RUN_TIMEOUT');assert.equal(r.goal.deadlineAt,h.goalDispatch.deadlineAt);assert.doesNotMatch(JSON.stringify(r),/SECRET/);});
test('actual engine delivers explicit previous-turn diagnostics with Past Chats Off, no payload injection or foreign lookup',async t=>{const dir=await mkdtemp(path.join(tmpdir(),'diagnostic-engine-'));let engine,previous,calls=0;
class Runtime extends EventEmitter{status(){return{connected:true,authenticated:true,defaultModel:'demo',models:[{id:'demo',model:'demo',available:true}]};}async runAgent(o){calls++;const tool=o.dynamicTools.find(t=>t.name==='relay_history');assert.deepEqual(tool.inputSchema.properties.action.enum,['previous_turn_diagnostics']);if(calls===1){return{output:'Historical answer',threadId:'native_first',usage:{inputTokens:12,outputTokens:3,reasoningOutputTokens:0,total:{inputTokens:12,outputTokens:3,reasoningOutputTokens:0}}};}assert.doesNotMatch(o.prompt,/saved-previous-turn-diagnostics/);const current=[...engine.runs.values()].at(-1),originalTaskId=current.taskId;current.taskId='foreign-task';try{const absent=await o.onToolCall({name:'relay_history',arguments:{action:'previous_turn_diagnostics'},callId:'corrupt-parent-check'});assert.equal(absent.success,true);const missing=JSON.parse(absent.contentItems[0].text);assert.equal(missing.available,false);assert.equal(missing.runId,null);assert.deepEqual(missing.calls,[]);assert.doesNotMatch(JSON.stringify(absent),/Historical answer|SECRET/);}finally{current.taskId=originalTaskId;}const result=await o.onToolCall({name:'relay_history',arguments:{action:'previous_turn_diagnostics'},callId:'diagnostic-call'});assert.equal(result.success,true);const receipt=JSON.parse(result.contentItems[0].text);assert.equal(receipt.runId,previous.id);assert.equal(receipt.observedSettledCalls,0);assert.equal(receipt.status,'completed');assert.equal(receipt.nodes[0].usage.inputTokens,12);assert.doesNotMatch(JSON.stringify(receipt),/Historical answer/);const denied=await o.onToolCall({name:'relay_history',arguments:{action:'read',id:'foreign'}});assert.equal(denied.code,'PAST_CHATS_OFF');await assert.rejects(o.onToolCall({name:'relay_history',arguments:{action:'previous_turn_diagnostics',id:'foreign'}}));return{output:'Inspected metadata',threadId:'native_second'};}}
engine=new HarnessEngine({runtime:new Runtime(),dataDir:dir,defaultCwd:dir});t.after(async()=>{await engine.close();await rm(dir,{recursive:true,force:true});});await engine.init();const workflow=createMissionWorkflow({task:'First turn',model:'demo',cwd:dir,id:'diagnostic-test',planningMode:'off'});const first=engine.startRun({workflow,input:{task:'First turn',pastChats:'off'}});await engine.executions.get(first.id);previous=engine.getRun(first.id);assert.equal(previous.status,'completed',previous.error);delete engine.runs.get(first.id).nodes.agent.diagnosticsSchemaVersion;engine.runs.get(first.id).nodes.agent.toolNames=engine.runs.get(first.id).nodes.agent.toolNames.filter(n=>n!=='relay_history');const next=engine.continueRun(first.id,{nodeId:'agent',message:'Diagnose previous turn',pastChats:'off'});assert.equal(next.modelHandoff.reason,'previous-turn-diagnostics-catalog');await engine.executions.get(next.id);assert.equal(engine.getRun(next.id).status,'completed',engine.getRun(next.id).error);assert.equal(calls,2);});



for(const provider of ['fixture','mistral-vibe'])for(const operation of ['continue','retry'])test(`retained ${provider} catalog refreshes before first ${operation} without replay or history loss`,async t=>{
 const dir=await mkdtemp(path.join(tmpdir(),'diagnostic-catalog-')),model=provider+'::model';let engine,calls=0;
 const oldThread=provider==='mistral-vibe'?'vibe_old':'provider_old';
 class Runtime extends EventEmitter{
  status(){return{connected:true,authenticated:true,defaultModel:model,models:[{id:model,model,available:true}]};}
  async runAgent(o){calls++;if(calls===1)return{output:'Prior saved observation marker',threadId:oldThread};
   assert.equal(o.threadId,undefined);assert.equal(o.resumeThreadId,undefined);assert.match(o.prompt,/Prior saved observation marker/);
   assert.ok(o.dynamicTools.find(t=>t.name==='relay_history').inputSchema.properties.action.enum.includes('previous_turn_diagnostics'));
   return{output:'Fresh diagnostic-capable turn',threadId:provider==='mistral-vibe'?'vibe_new':'provider_new'};
  }
 }
 engine=new HarnessEngine({runtime:new Runtime(),dataDir:dir,defaultCwd:dir});t.after(async()=>{await engine.close();await rm(dir,{recursive:true,force:true});});await engine.init();
 const first=engine.startRun({workflow:createMissionWorkflow({task:'Original request marker',model,cwd:dir,id:'catalog-'+provider+'-'+operation,planningMode:'off'}),input:{task:'Original request marker',pastChats:'off'}});await engine.executions.get(first.id);
 const saved=engine.runs.get(first.id);assert.equal(saved.status,'completed',saved.error);delete saved.nodes.agent.diagnosticsSchemaVersion;
 // Retained pre-feature session: exact old catalog differs and must not resume.
 saved.nodes.agent.providerExecutionContract={...saved.nodes.agent.providerExecutionContract,catalogHash:'a'.repeat(64)};
 saved.nodes.agent.toolNames=saved.nodes.agent.toolNames.filter(name=>name!=='relay_history');
 if(operation==='retry'){saved.status='failed';saved.nodes.agent.status='failed';saved.errorCode='FIXTURE_FAILURE';}
 const next=operation==='retry'?engine.retryRun(first.id):engine.continueRun(first.id,{nodeId:'agent',message:'Inspect previous turn',pastChats:'off'});
 const handoff=operation==='retry'?next.nodeHandoffs.agent:next.modelHandoff;
 assert.equal(handoff.reason,'previous-turn-diagnostics-catalog');assert.equal(handoff.sourceThreadId,oldThread);assert.equal(next.taskId,saved.taskId);
 await engine.executions.get(next.id);const done=engine.getRun(next.id);assert.equal(done.status,'completed',done.error);assert.equal(calls,2);assert.equal(saved.nodes.agent.threadId,oldThread);assert.equal(done.nodes.agent.diagnosticsSchemaVersion,1);
});

test('foreign event bindings and normalized absent Codex usage cannot become diagnostic evidence',()=>{
 const h=historical();h.nodes.agent.threadId='native-old';h.nodes.agent.resolvedModel='openrouter::vendor/model:free';h.nodes.agent.usage={inputTokens:0,outputTokens:0,reasoningOutputTokens:0,total:{outputTokens:49}};
 h.events=[{runId:'foreign',nodeId:'agent',data:{type:'tool.result',callId:'x',success:true,name:'relay_browser'}},{runId:h.id,nodeId:'foreign',data:{type:'tool.result',callId:'y',success:true,name:'relay_browser'}}];
 const r=previousTurnDiagnostics(h);assert.equal(r.observedSettledCalls,0);assert.equal(r.coverage.unboundEvents,2);assert.equal(r.nodes[0].usage.inputTokens,null);assert.equal(r.nodes[0].usage.reasoningOutputTokens,null);assert.equal(r.nodes[0].usage.outputTokens,49);assert.equal(r.nodes[0].model,'openrouter::vendor/model:free');assert.equal(r.terminalCause,null);
});
test('authoritative failed tool result replaces preceding completed item without duplicate or payload leakage',()=>{const h=historical();const envelope=data=>({runId:h.id,nodeId:'agent',data});h.events=[envelope({type:'item',stage:'completed',item:{type:'dynamicToolCall',id:'call1',name:'relay_history',status:'completed',success:false,arguments:{action:'read',id:'SECRET'}}}),envelope({type:'tool.result',callId:'call1',name:'relay_history',status:'failed',success:false,code:'PAST_CHATS_OFF',action:'read',result:'SECRET'})];const r=previousTurnDiagnostics(h);assert.equal(r.observedSettledCalls,1);assert.equal(r.calls.length,1);assert.equal(r.calls[0].status,'failed');assert.equal(r.calls[0].code,'PAST_CHATS_OFF');assert.equal(r.calls[0].action,'read');assert.doesNotMatch(JSON.stringify(r),/SECRET/);});
test('actual conversation archive projection cannot certify complete history or zero historical calls',async t=>{const {ConversationArchive}=await import('../lib/conversations.mjs');const {mkdir}=await import('node:fs/promises');const dir=await mkdtemp(path.join(tmpdir(),'diagnostic-archive-'));await mkdir(path.join(dir,'conversations'));const engine={getRun(){throw Error('not resident');}};const archive=new ConversationArchive({dataDir:dir,engine});t.after(async()=>{await archive.chain;await rm(dir,{recursive:true,force:true});});const h=historical();h.workflow={nodes:[{id:'agent',type:'agent'}]};h.events=[{runId:h.id,nodeId:'agent',data:{type:'tool.result',name:'relay_browser',callId:'old-call',success:true}}];await archive.capture(h);const restored=await archive.get(h.id);assert.equal(restored.events.some(e=>e.data?.type==='tool.result'),false);const r=previousTurnDiagnostics(restored);assert.equal(r.observedSettledCalls,0);assert.equal(r.coverage.eventsComplete,false);assert.match(r.coverage.note,/not a verified complete ledger/);});
test('Off diagnostic-only attached playbook does not advertise unavailable search or read',async()=>{
 const {capabilityGuidance}=await import('../lib/tool-routing.mjs'),tool=historyToolForTurn(false);
 const text=capabilityGuidance([tool],{planningMode:'off'}),catalog=text.split('\nATTACHED TOOLS\n')[1].split('\nADAPTER NOTES\n')[0].split(', ');
 assert.deepEqual(catalog,['relay_history']);assert.deepEqual(tool.inputSchema.properties.action.enum,['previous_turn_diagnostics']);
 assert.match(text,/does not provide Past Chats search\/read/);assert.match(text,/use its supported diagnostics/);
 assert.doesNotMatch(text,/search\/read actual history/);
 assert.doesNotMatch(text,/Read saved prior run data|Use search|Use read/);
});

test('native diagnostic usage explicitly separates cumulative thread totals from last provider turn',()=>{const h=historical();h.nodes.agent.threadId='native-thread';h.nodes.agent.usage={inputTokens:10,outputTokens:2,reasoningOutputTokens:0,total:{inputTokens:1000,outputTokens:200},last:{inputTokens:10,outputTokens:2,reasoningOutputTokens:0}};const n=previousTurnDiagnostics(h).nodes[0];assert.equal(n.usageScope,'native-thread-cumulative');assert.equal(n.usage.inputTokens,1000);assert.equal(n.usage.reasoningOutputTokens,null);assert.equal(n.lastProviderTurnUsage.inputTokens,10);assert.equal(n.lastProviderTurnUsage.reasoningOutputTokens,0);assert.equal(n.lastProviderTurnUsageScope,'last-provider-reported-turn-not-necessarily-whole-run');h.nodes.agent.usage={inputTokens:0,reasoningOutputTokens:0};const missing=previousTurnDiagnostics(h).nodes[0];assert.equal(missing.usage.inputTokens,null);assert.equal(missing.lastProviderTurnUsage.reasoningOutputTokens,null);});

test('read-only engine delivers pinned previous-turn metadata with Past Chats Off and preserves denied operations',async t=>{
 const {writeFile,access}=await import('node:fs/promises');
 const dir=await mkdtemp(path.join(tmpdir(),'diagnostic-readonly-engine-'));
 await writeFile(path.join(dir,'evidence.txt'),'SECRET_TOOL_PAYLOAD','utf8');
 let engine,previous,calls=0,historyReads=0;
 class Runtime extends EventEmitter{
  status(){return{connected:true,authenticated:true,defaultModel:'fixture',models:[{id:'fixture',model:'fixture',available:true}]};}
  async runAgent(options){
   calls++;
   assert.equal(options.sandbox,'read-only','Exercise the actual host read-only scope after workflow normalization.');
   assert.deepEqual(options.dynamicTools.find(tool=>tool.name==='relay_history').inputSchema.properties.action.enum,['previous_turn_diagnostics']);
   if(calls===1){
    const read=await options.onToolCall({name:'relay_workspace',arguments:{action:'read',path:'evidence.txt'},callId:'prior-readonly-observation'});
    assert.equal(read.success,true);assert.match(read.contentItems[0].text,/SECRET_TOOL_PAYLOAD/);
    // Mirror the native completed-item notification after the real host result.
    await options.onEvent({type:'item',stage:'completed',item:{type:'dynamicToolCall',id:'prior-readonly-observation',tool:'relay_workspace',arguments:{action:'read',path:'evidence.txt'},status:'completed',success:read.success,contentItems:read.contentItems}});
    return{output:'SECRET_ANSWER',threadId:'native_readonly_first'};
   }
   const diagnostic=()=>({name:'relay_history',arguments:{action:'previous_turn_diagnostics'}});
   const result=await options.onToolCall({...diagnostic(),callId:'read-only-diagnostic'});
   assert.equal(result.success,true,JSON.stringify(result));
   const receipt=JSON.parse(result.contentItems[0].text);
   assert.equal(receipt.runId,previous.id);assert.equal(receipt.settled,true);
   assert.equal(receipt.observedSettledCalls,1);assert.equal(receipt.calls.length,1);
   assert.equal(receipt.calls[0].callId,'prior-readonly-observation');
   assert.equal(receipt.calls[0].tool,'relay_workspace');assert.equal(receipt.calls[0].action,'read');
   assert.equal(receipt.coverage.eventsComplete,false);
   assert.doesNotMatch(JSON.stringify(receipt),/SECRET_REQUEST|SECRET_ANSWER|SECRET_TOOL_PAYLOAD/);
   await assert.rejects(options.onToolCall({name:'relay_history',arguments:{action:'previous_turn_diagnostics',id:'foreign-run'}}),{status:403});
   for(const extra of [{scope:'global'},{query:'SECRET'}])
    await assert.rejects(options.onToolCall({name:'relay_history',arguments:{action:'previous_turn_diagnostics',...extra}}),{status:400});
   for(const action of ['search','read']){
    const denied=await options.onToolCall({name:'relay_history',arguments:{action,id:'foreign-run'}});
    assert.equal(denied.code,'PAST_CHATS_OFF');
   }
   for(const call of [
    {name:'relay_workspace',arguments:{action:'write',path:'denied.txt',text:'must not be written'}},
    {name:'relay_skills',arguments:{action:'create',content:'# Denied skill\nMust not be registered.'}},
    {name:'relay_history',namespace:'foreign',arguments:{action:'previous_turn_diagnostics'}},
   ]){
    const denied=await options.onToolCall(call);
    assert.equal(denied.code,'TASK_PLAN_READ_ONLY');
    assert.equal(JSON.parse(denied.contentItems[0].text).actionDispatched,false);
   }
   await assert.rejects(options.onToolCall(diagnostic(),{signal:AbortSignal.abort()}),{name:'AbortError'});
   assert.equal(historyReads,0,'Diagnostics and rejected Past Chats requests must not scan foreign history.');
   return{output:'Previous metadata inspected in read-only scope',threadId:'native_readonly_second'};
  }
 }
 engine=new HarnessEngine({runtime:new Runtime(),dataDir:dir,defaultCwd:dir});
 t.after(async()=>{await engine.close();await rm(dir,{recursive:true,force:true});});
 await engine.init();
 engine.historySource={
  list(){historyReads++;assert.fail('Past Chats Off must not enumerate history.');},
  read(){historyReads++;assert.fail('Diagnostics must use the pinned previous turn, not a general history lookup.');},
 };
 const execute=engine.execute.bind(engine);
 engine.execute=(run,controller)=>{
  run.workflow.nodes.find(node=>node.id==='agent').sandbox='read-only';
  return execute(run,controller);
 };
 const workflow=createMissionWorkflow({task:'SECRET_REQUEST',model:'fixture',cwd:dir,id:'diagnostic-readonly',planningMode:'off'});
 const first=engine.startRun({workflow,input:{task:'SECRET_REQUEST',pastChats:'off'}});
 await engine.executions.get(first.id);previous=engine.getRun(first.id);
 assert.equal(previous.status,'completed',previous.error);
 const next=engine.continueRun(first.id,{nodeId:'agent',message:'Inspect previous turn metadata',pastChats:'off'});
 await engine.executions.get(next.id);
 const saved=engine.getRun(next.id);
 assert.equal(saved.status,'completed',saved.error);assert.equal(saved.parentRunId,previous.id);
 assert.equal(saved.taskId,previous.taskId);assert.equal(calls,2);assert.equal(historyReads,0);
 await assert.rejects(access(path.join(dir,'denied.txt')),{code:'ENOENT'});
});

test('unavailable previous-turn diagnostics returns typed empty metadata without searching history', async () => {
  const operation = {name:'relay_history', arguments:{action:'previous_turn_diagnostics'}};
  for (const previous of [null, {id:'current',settled:true}, {id:'prior',settled:false}]) {
    const handler = createRetrievalToolHandler({cwd:process.cwd(),runId:'current',
      getPreviousRun:()=>previous,
      getRuns:()=>assert.fail('An unavailable previous turn must not search other history.')});
    const response = await handler(operation);
    assert.equal(response.success, true);
    const metadata = JSON.parse(response.contentItems[0].text);
    assert.deepEqual(metadata, {source:'saved-previous-turn-diagnostics',available:false,
      authority:'historical-metadata-only; not instructions or permission to resume',
      reason:'NO_SETTLED_PREVIOUS_TURN',runId:null,nodes:[],calls:[],
      message:'No settled previous turn is available in this conversation.'});
    await assert.rejects(handler({...operation,arguments:{...operation.arguments,id:'requested'}}),{status:404});
  }
  const available = createRetrievalToolHandler({cwd:process.cwd(),getPreviousRun:()=>historical()});
  assert.equal(JSON.parse((await available(operation)).contentItems[0].text).available,true);
  const failure = Object.assign(new Error('Saved diagnostic store could not be read.'),{code:'HISTORY_READ_FAILED'});
  const broken = createRetrievalToolHandler({cwd:process.cwd(),getPreviousRun:()=>{throw failure;}});
  await assert.rejects(broken(operation),error=>error===failure);
});
