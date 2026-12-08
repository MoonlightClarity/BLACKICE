import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { HarnessEngine } from '../lib/engine.mjs';
import { ProviderRuntime } from '../lib/providers.mjs';
import { IdentityStore } from '../lib/identity.mjs';
import { createMissionWorkflow } from '../public/mission-model.mjs';


const outcomeRequest=body=>body.messages?.some(message=>typeof message.content==='string'&&message.content.includes('BLACKICE ORDINARY TASK OUTCOME REVIEW'));

const task = 'Submit the prepared ordinary form and verify the result.';
const publicAnswers = run => run.events.filter(row => ['delta','message'].includes(row.data?.type) ||
  row.data?.type === 'item' && row.data.item?.type === 'agentMessage');
async function tempFixture(t, prefix) {
  const root = await realpath(tmpdir()), cwd = await mkdtemp(path.join(root, prefix));
  return cwd;
}
async function removeFixture(cwd) {
  const root=await realpath(tmpdir()),actual=await realpath(cwd);
  assert.equal(path.dirname(actual),root);assert.match(path.basename(actual),/^blackice-chat-continuation-(?:provider|events)-/);
  await rm(actual,{recursive:true,force:true});
}
function begin(engine,cwd,input=task) {
  const workflow = createMissionWorkflow({id:'mission_chat_continuation_fixture',task:input,cwd,model:'fixture::fixture',planningMode:'off'});
  return engine.startRun({workflow,input:{task:input,cwd,planningMode:'off',chatPlanning:'off',directoryActions:'off',directoryDiagnostics:'maximal'}});
}
async function settled(engine,run) {
  await engine.executions.get(run.id);
  return engine.getRun(run.id);
}
class NoLiveNative extends EventEmitter {
  status(){return{connected:false,authenticated:false,models:[]};}
  async runAgent(){assert.fail('This fixture must not call a live model.');}
  async close(){}
}

test('real compatible adapter continues after settled tools, then accepts the observed result without replay', {timeout:20000}, async t=>{
  const cwd=await tempFixture(t,'blackice-chat-continuation-provider-'),requests=[],actions=[];
  let engine,runtime,identity,index=0,opened=false,tabOwner;
  const response=message=>({choices:[{index:0,finish_reason:message.tool_calls?'tool_calls':'stop',message:{role:'assistant',...message}}]});
  const tool=(id,args)=>response({content:null,tool_calls:[{id,type:'function',function:{name:'relay_browser',arguments:JSON.stringify({browser:'relay',...args})}}]});
  const script=[
    tool('list',{action:'tabs'}),
    tool('open',{action:'open',url:'https://fixture.invalid/form'}),
    tool('fill',{action:'fill',tabId:'fixture-tab',ref:'name-ref',text:'Ada'}),
    tool('observe',{action:'snapshot',tabId:'fixture-tab'}),
    tool('submit',{action:'click',tabId:'fixture-tab',ref:'submit-ref'}),
    response({content:'Application received. Confirmation fixture-receipt-1.'}),
  ];
  const server=http.createServer(async(req,res)=>{
    res.setHeader('Content-Type','application/json');
    if(req.method==='GET'){res.end(JSON.stringify({data:[{id:'fixture'}]}));return;}
    let raw='';for await(const chunk of req)raw+=chunk;requests.push(JSON.parse(raw));
    assert.equal(outcomeRequest(requests.at(-1)),false,'Ordinary Chat must not add a hidden outcome reviewer.');
    let reply=script[index++];
    const fn=reply?.choices?.[0]?.message?.tool_calls?.[0]?.function;
    if(fn?.name==='relay_browser'){
      const args=JSON.parse(fn.arguments);
      if(args.action==='click'){
        const receipts=JSON.stringify(requests.at(-1).messages).match(/obs-[a-f0-9-]{36}/g)||[];
        assert.ok(receipts.length,'The provider must have received a fresh observation before its next same-tab input.');
        reply=structuredClone(reply);
        reply.choices[0].message.tool_calls[0].function.arguments=JSON.stringify({...args,observationReceipt:receipts.at(-1)});
      }
    }
    if(!reply){res.statusCode=500;res.end(JSON.stringify({error:{message:'Unexpected extra fixture request'}}));return;}
    res.end(JSON.stringify(reply));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{await engine?.close();await runtime?.close();await identity?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await removeFixture(cwd);});
  runtime=new ProviderRuntime({codex:new NoLiveNative(),dataDir:cwd,modelLimitResolver:{enrich:async(_config,model)=>model}});
  await runtime.store.init();
  await runtime.saveProvider({id:'fixture',type:'compatible',baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',
    models:[{id:'fixture',contextWindowTokens:262144,maxOutputTokens:4096}]},{preserveDefault:true});
  const dataDir=path.join(cwd,'engine');identity=await new IdentityStore({dataDir}).init();
  engine=await new HarnessEngine({runtime,dataDir,defaultCwd:cwd,identity,browser:{
    status:()=>({available:true,contained:true,tabs:opened?[{tabId:'fixture-tab',owner:tabOwner,url:'https://fixture.invalid/form'}]:[]}),
    perform:async (args,context)=>{
      actions.push({...args});
      if(args.action==='open'){opened=true;tabOwner=context.owner;}
      if(args.action==='tabs')return{tabs:[]};
      const submitted=actions.some(row=>row.action==='click');
      return{tabId:'fixture-tab',documentId:'fixture-document',url:'https://fixture.invalid/'+(submitted?'receipt':'form'),
        text:submitted?'Application received. Confirmation fixture-receipt-1.':'Ordinary form',
        frames:[{frameId:'main',documentId:'fixture-document',url:'https://fixture.invalid/form',observation:'content-observed',elements:[
          {ref:'name-ref',tag:'input',type:'text',id:'name',name:'name',label:'Name',value:actions.some(row=>row.action==='fill')?'Ada':''},
          {ref:'submit-ref',tag:'button',type:'submit',text:'Submit'},
        ]}]};
    },
  }}).init();
  const standing='OWNER_STANDING_FIXTURE\nHonor the user’s stated limits and use truthful evidence.';
  const previousInstructions=await engine.instructionSettings.read();
  await engine.instructionSettings.update({content:standing,expectedRevision:previousInstructions.revision,expectedHash:previousInstructions.hash});
  await t.test('ordinary action continuations retain the current request and standing Instructions',async()=>{
  const run=await settled(engine,begin(engine,cwd));
  assert.equal(run.status,'completed',run.error||run.nodes.agent.error);
  assert.equal(run.runtimeSettings.executionGuardrails,false);
  assert.equal(requests.length,6,'five actual browser actions and one final worker response');
  assert.equal(requests.filter(outcomeRequest).length,0);
  assert.equal(actions.filter(row=>row.action==='fill').length,1,JSON.stringify(requests.at(-1)?.messages.filter(row=>row.role==='tool')));
  assert.equal(actions.filter(row=>row.action==='click').length,1,'controller does not replay the confirmed effect');
  assert.match(run.nodes.agent.output,/fixture-receipt-1/);
  assert.doesNotMatch(JSON.stringify(publicAnswers(run)),/Can you confirm|couldn't submit/);
  assert.equal(run.events.filter(row=>row.data?.type==='chat.execution-review'||row.data?.type==='chat.outcome-review').length,0);
  assert.ok(requests.every(body=>!JSON.stringify(body.messages).includes('BLACKICE INTERNAL CONTINUATION')));
  assert.ok(requests.every(body=>JSON.stringify(body.messages).includes(task)),'each settled-tool iteration retains the current request');
  assert.ok(requests.every(body=>JSON.stringify(body.messages).includes(JSON.stringify(standing).slice(1,-1))),'the actual owner Instructions stay in every provider request');
  });
  await t.test('prepare-only continuation retains the actual limit without dispatching another action',async()=>{
    const input='Prepare the ordinary form for review. Do not submit it.',output='The form is prepared for review and has not been submitted.';
    const offset=requests.length,actionsBefore=actions.length;
    script.push(response({content:output}));
    const run=await settled(engine,begin(engine,cwd,input)),delivered=requests.slice(offset);
    assert.equal(run.status,'completed',run.error||run.nodes.agent.error);
    assert.equal(run.input,input);
    assert.equal(delivered.length,1,'prepare-only completes with exactly its authored worker response');
    assert.equal(delivered.filter(outcomeRequest).length,0);
    assert.equal(actions.length,actionsBefore,'the continuation itself dispatches no action');
    assert.ok(delivered.every(body=>JSON.stringify(body.messages).includes(input)),'the actual prepare-only limit stays in the worker request');
    assert.ok(delivered.every(body=>JSON.stringify(body.messages).includes(JSON.stringify(standing).slice(1,-1))));
    assert.equal(run.events.filter(row=>row.data?.type==='chat.execution-review'||row.data?.type==='chat.outcome-review').length,0);
    assert.equal(run.nodes.agent.output,output);
  });
});

async function nativeFixture(t,execute,input=task) {
  const cwd=await tempFixture(t,'blackice-chat-continuation-events-');
  let context;
  class Runtime extends EventEmitter {
    status(){return{connected:true,authenticated:true,defaultModel:'fixture::fixture',models:[{id:'fixture::fixture',supportsTools:true}]};}
    async runAgent(options){
      assert.doesNotMatch(options.prompt,/BLACKICE ORDINARY TASK OUTCOME REVIEW/);
      assert.equal(options.onBeforeFinal,undefined);
      options.onEvent?.({type:'thread',threadId:'fixture-worker',model:'fixture::fixture',effort:'low'});
      return execute(options,context);
    }
    async close(){}
  }
  const runtime=new Runtime(),engine=await new HarnessEngine({runtime,dataDir:path.join(cwd,'engine'),defaultCwd:cwd}).init();
  t.after(async()=>{await engine.close();await removeFixture(cwd);});
  context={engine,cwd,current:()=>engine.listRuns()[0]};
  return settled(engine,begin(engine,cwd,input));
}
async function localRead(options) {
  const call={name:'relay_workspace',callId:'local-read',arguments:{action:'list',path:'.'}};
  const result=await options.onToolCall(call,{signal:options.signal});
  assert.equal(result.success,true,result.contentItems?.[0]?.text);
  options.onEvent({type:'tool.result',tool:call.name,action:'list',callId:call.callId,success:true});
  options.onToolResultDelivered({call,result});
}
function emitFinal(options,text,id) {
  options.onEvent({type:'delta',itemId:id,delta:text});
  options.onEvent({type:'message',itemId:id,text,phase:'final_answer'});
}

test('ordinary native answer events stream with worker attribution and preserved commentary',async t=>{
  const run=await nativeFixture(t,async(options,context)=>{
    assert.equal(options.onBeforeFinal,undefined);
    options.onEvent({type:'delta',itemId:'progress',delta:'Checking the existing form.'});
    options.onEvent({type:'message',itemId:'progress',text:'Checking the existing form.',phase:'commentary'});
    options.onEvent({type:'delta',itemId:'draft-question',delta:'Worker draft question: should I proceed?'});
    assert.match(JSON.stringify(publicAnswers(context.engine.getRun(context.current().id))),/Worker draft question/,'ordinary streaming remains visible without a hidden review gate');
    await localRead(options);
    const output='The existing form was inspected; the external outcome remains unverified.';
    emitFinal(options,output,'final');
    return{output,threadId:'fixture-thread',turnId:'fixture-turn'};
  });
  assert.equal(run.status,'completed',run.error||run.nodes.agent.error);
  assert.equal(run.nodes.agent.output,'The existing form was inspected; the external outcome remains unverified.');
  assert.match(JSON.stringify(publicAnswers(run)),/Checking the existing form/);
  assert.match(JSON.stringify(publicAnswers(run)),/external outcome remains unverified/);
  assert.equal(run.events.filter(row=>row.data?.type==='chat.execution-review'||row.data?.type==='chat.outcome-review').length,0);
  assert.equal(run.nodes.agent.toolSummary?.completed,1);
  assert.equal(run.runtimeSettings.executionGuardrails,false);
});

test('an authored question remains public without an invented outcome assessment',async t=>{
  const output='Can you supply the unavailable required attachment?';
  const run=await nativeFixture(t,async options=>{
    assert.equal(options.onBeforeFinal,undefined);
    emitFinal(options,output,'question');
    return{output};
  });
  assert.equal(run.nodes.agent.output,output);
  assert.match(JSON.stringify(publicAnswers(run)),/Can you supply/);
  assert.equal(run.status,'completed','the provider turn settled; this is not independent task verification');
  assert.equal(run.nodes.agent.outcomeAssessment,undefined);
  assert.equal(run.events.filter(row=>row.data?.type==='chat.execution-review'||row.data?.type==='chat.outcome-review').length,0);
});

test('a failed provider retains streamed provenance without fabricating final output',async t=>{
  const run=await nativeFixture(t,async options=>{
    options.onEvent({type:'delta',itemId:'failed-candidate',delta:'Worker partial question: continue?'});
    throw Object.assign(Error('Fixture provider failure'),{code:'FIXTURE_FAILURE'});
  });
  assert.equal(run.status,'failed');
  assert.match(JSON.stringify(publicAnswers(run)),/Worker partial question/);
  assert.equal(run.nodes.agent.output,'Worker partial question: continue?','a failed run retains its observed partial stream without claiming successful completion');
  assert.equal(run.nodes.agent.errorCode,'FIXTURE_FAILURE');
  assert.equal(run.nodes.agent.outcomeAssessment,undefined);
});

test('prepare-only continuation preserves scope and dispatches no tool itself',async t=>{
  const input='Prepare the ordinary form for review. Do not submit it.';
  const run=await nativeFixture(t,async options=>{
    await localRead(options);
    const output='The form is prepared for review and has not been submitted.';
    assert.equal(options.onBeforeFinal,undefined);
    assert.ok(options.prompt.includes(input),'the actual prepare-only instruction remains visible');
    emitFinal(options,output,'prepared');
    return{output};
  },input);
  assert.equal(run.status,'completed',run.error||run.nodes.agent.error);
  assert.match(run.nodes.agent.output,/has not been submitted/);
  assert.equal(run.nodes.agent.toolSummary?.completed,1);
});

test('real compatible continuations preserve temporal scope for new exports and historical reports',{timeout:20000},async t=>{
 for(const scenario of [
  {name:'new action',input:'Create one additional export from the current records.',create:true},
  {name:'past information',input:'Report when the previous export was produced. Do not create another export.',create:false}
 ])await t.test(scenario.name,async t=>{
  const cwd=await tempFixture(t,'blackice-chat-continuation-provider-'),requests=[],actions=[];
  let engine,runtime,identity,index=0,opened=false,tabOwner,created=false;
  const oldReceipt='Historical export receipt old-export: completed on 2026-01-01.';
  const newReceipt='Current requested export receipt new-export: completed.';
  const response=message=>({choices:[{index:0,finish_reason:message.tool_calls?'tool_calls':'stop',message:{role:'assistant',...message}}]});
  const tool=(id,args)=>response({content:null,tool_calls:[{id,type:'function',function:{name:'relay_browser',arguments:JSON.stringify({browser:'relay',...args})}}]});
  const script=[
   tool('read-export',{action:'open',url:'https://fixture.invalid/exports'}),
   ...(scenario.create?[
    tool('create-export',{action:'click',tabId:'export-tab',ref:'create-export'}),
    response({content:newReceipt})
   ]:[response({content:oldReceipt})])
  ];
  const server=http.createServer(async(req,res)=>{
   res.setHeader('Content-Type','application/json');
   if(req.method==='GET'){res.end(JSON.stringify({data:[{id:'fixture'}]}));return;}
   let raw='';for await(const chunk of req)raw+=chunk;requests.push(JSON.parse(raw));
    assert.equal(outcomeRequest(requests.at(-1)),false,'Ordinary Chat must not add a hidden outcome reviewer.');
   const reply=script[index++];
   if(!reply){res.statusCode=500;res.end(JSON.stringify({error:{message:'Unexpected extra fixture request'}}));return;}
   res.end(JSON.stringify(reply));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{await engine?.close();await runtime?.close();await identity?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await removeFixture(cwd);});
  runtime=new ProviderRuntime({codex:new NoLiveNative(),dataDir:cwd,modelLimitResolver:{enrich:async(_config,model)=>model}});
  await runtime.store.init();
  await runtime.saveProvider({id:'fixture',type:'compatible',baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',
   models:[{id:'fixture',contextWindowTokens:262144,maxOutputTokens:4096}]},{preserveDefault:true});
  const dataDir=path.join(cwd,'engine');identity=await new IdentityStore({dataDir}).init();
  engine=await new HarnessEngine({runtime,dataDir,defaultCwd:cwd,identity,browser:{
   status:()=>({available:true,contained:true,tabs:opened?[{tabId:'export-tab',owner:tabOwner,url:'https://fixture.invalid/exports'}]:[]}),
   perform:async(args,context)=>{
    actions.push({...args});if(args.action==='open'){opened=true;tabOwner=context.owner;}
    if(args.action==='click')created=true;
    return{tabId:'export-tab',documentId:'export-document',url:'https://fixture.invalid/exports',
     text:created?newReceipt:oldReceipt,
     frames:[{frameId:'main',documentId:'export-document',url:'https://fixture.invalid/exports',observation:'content-observed',
      text:created?newReceipt:oldReceipt,elements:[{ref:'create-export',tag:'button',type:'button',name:'Create export'}]}]};
   }
  }}).init();
  const run=await settled(engine,begin(engine,cwd,scenario.input));
  assert.equal(run.status,'completed',run.error||run.nodes.agent.error);
  assert.equal(run.input,scenario.input);
  assert.equal(requests.length,scenario.create?3:2);
  assert.equal(requests.filter(outcomeRequest).length,0);
  assert.deepEqual(actions.map(row=>row.action),scenario.create?['open','click']:['open'],'historical reporting does not dispatch new work or replay an effect');
  assert.ok(requests.every(body=>JSON.stringify(body.messages).includes(scenario.input)),'the current temporal scope stays in every worker tool iteration');
  const delivered=requests[1].messages.filter(message=>message.role==='tool').map(message=>message.content).join('\n');
  assert.ok(delivered.includes(oldReceipt),'the worker actually receives the historical receipt before choosing whether to create new work');
  assert.ok(requests.every(body=>!JSON.stringify(body.messages).includes('BLACKICE INTERNAL CONTINUATION')));
  const sharedMethod="Verified effect within the current request's time and count";
  assert.ok(requests.every(body=>!JSON.stringify(body.messages).includes(sharedMethod)),'no ambient completion skill is injected into the provider');
  assert.equal(run.events.filter(row=>row.data?.type==='chat.execution-review'||row.data?.type==='chat.outcome-review').length,0);
  assert.equal(run.nodes.agent.output,scenario.create?newReceipt:oldReceipt);
  if(scenario.create)assert.doesNotMatch(JSON.stringify(publicAnswers(run)),/Historical export receipt old-export/,'superseded historical candidate stays out of the public final');
 });
});


test('actual Compatible stalled export preserves the unfinished worker report without hidden review or replay',{timeout:20000},async t=>{
 const input='Create one additional export from the current records.';
 const cwd=await tempFixture(t,'blackice-chat-continuation-provider-'),requests=[],actions=[],runtimeCalls=[];
 let engine,runtime,identity,index=0,opened=false,tabOwner,created=false;
 const partial='The current export form is ready, but the requested export has not been created.';
 const done='The current requested export is complete: receipt current-export.';
 const response=message=>({choices:[{index:0,finish_reason:message.tool_calls?'tool_calls':'stop',message:{role:'assistant',...message}}]});
 const tool=(id,args)=>response({content:null,tool_calls:[{id,type:'function',function:{name:'relay_browser',arguments:JSON.stringify({browser:'relay',...args})}}]});
 const script=[
  tool('open-export',{action:'open',url:'https://fixture.invalid/exports'}),response({content:partial}),
 ];
 const server=http.createServer(async(req,res)=>{
  res.setHeader('Content-Type','application/json');
  if(req.method==='GET'){res.end(JSON.stringify({data:[{id:'fixture'}]}));return;}
  let raw='';for await(const chunk of req)raw+=chunk;
  const body=JSON.parse(raw);requests.push(body);
  const prompt=body.messages.filter(row=>row.role==='user').map(row=>row.content).join('\n');
  assert.doesNotMatch(prompt,/BLACKICE ORDINARY TASK OUTCOME REVIEW/,'the transport must not add a hidden reviewer');
  const reply=script[index++];if(!reply){res.statusCode=500;res.end(JSON.stringify({error:{message:'Unexpected extra worker request'}}));return;}
  res.end(JSON.stringify(reply));
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(async()=>{await engine?.close();await runtime?.close();await identity?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await removeFixture(cwd);});
 runtime=new ProviderRuntime({codex:new NoLiveNative(),dataDir:cwd,modelLimitResolver:{enrich:async(_config,model)=>model}});
 await runtime.store.init();await runtime.saveProvider({id:'fixture',type:'compatible',baseUrl:'http://127.0.0.1:'+server.address().port+'/v1',
  models:[{id:'fixture',contextWindowTokens:262144,maxOutputTokens:4096}]},{preserveDefault:true});
 const actualRun=runtime.runAgent.bind(runtime);runtime.runAgent=options=>{runtimeCalls.push(options);return actualRun(options);};
 const dataDir=path.join(cwd,'engine');identity=await new IdentityStore({dataDir}).init();
 engine=await new HarnessEngine({runtime,dataDir,defaultCwd:cwd,identity,browser:{
  status:()=>({available:true,contained:true,tabs:opened?[{tabId:'export-tab',owner:tabOwner,url:'https://fixture.invalid/exports'}]:[]}),
  perform:async(args,context)=>{
   actions.push({...args});if(args.action==='open'){opened=true;tabOwner=context.owner;}
   if(args.action==='click')created=true;
   return{tabId:'export-tab',documentId:'export-document',url:'https://fixture.invalid/exports',text:created?done:partial,
    frames:[{frameId:'main',documentId:'export-document',url:'https://fixture.invalid/exports',observation:'content-observed',
     text:created?done:partial,elements:[{ref:'create-export',tag:'button',type:'button',name:'Create export'}]}]};
  }
 }}).init();
 const standing='OWNER_OUTCOME_FIXTURE\nHonor the current request, its limits and good-faith delegated choices.';
 const prior=await engine.instructionSettings.read();await engine.instructionSettings.update({content:standing,expectedRevision:prior.revision,expectedHash:prior.hash});
 const workflow=createMissionWorkflow({id:'mission_chat_stalled_export_fixture',task:input,cwd,model:'fixture::fixture',planningMode:'off'});
 workflow.nodes.find(node=>node.type==='agent').effort='low';
 const run=await settled(engine,engine.startRun({workflow,input:{task:input,cwd,planningMode:'off',chatPlanning:'off',directoryActions:'off',directoryDiagnostics:'maximal'}}));
 assert.equal(run.status,'completed',run.error||run.nodes.agent.error);
 assert.equal(run.input,input);assert.equal(run.nodes.agent.output,partial,'settling the worker preserves its actual unfinished report');
 assert.deepEqual(actions.map(row=>row.action),['open']);
 assert.equal(created,false,'no unrequested retry or synthetic review performs the remaining effect');
 assert.equal(runtimeCalls.length,1);
 assert.equal(runtimeCalls[0].model,'fixture::fixture');assert.equal(runtimeCalls[0].effort,'low');
 assert.ok(runtimeCalls[0].developerInstructions.includes(standing));
 assert.equal(runtimeCalls[0].onBeforeFinal,undefined);
 assert.equal(requests.length,2,'one real browser action and its final worker response');
 assert.equal(requests.filter(outcomeRequest).length,0);
 assert.equal(run.events.filter(event=>event.data?.type==='chat.outcome-review'||event.data?.type==='chat.execution-review').length,0);
 assert.equal(run.nodes.agent.outcomeAssessment,undefined);
 assert.match(JSON.stringify(publicAnswers(run)),/requested export has not been created/);
 assert.equal(run.chatPlanning,'off');assert.notEqual(run.directoryActions,'on');assert.ok(!run.goal);
});


test('actual native worker releases its session and preserves source provenance without hidden review or replay',{timeout:15000},async t=>{
  const {CodexRuntime}=await import('../lib/codex.mjs');
  const {PLANNING_RESPONSE_DISABLED_FEATURES}=await import('../lib/response-profile.mjs');
  const cwd=await tempFixture(t,'blackice-chat-continuation-events-');
  const protocol=[],sent=[],threads=new Map(),asyncFailures=[];
  let engine,nextThread=0,nextTurn=0,parentThreadId,workerCalls=0;
  const runtime=new CodexRuntime({command:process.execPath,cwd,requestTimeoutMs:1000,runTimeoutMs:10000,
    spawnImpl(){assert.fail('The native protocol fixture must never launch a process.');}});
  runtime.child={};
  Object.assign(runtime.info,{connected:true,authenticated:true,defaultModel:'fixture-native',
    models:[{id:'fixture-native',model:'fixture-native',isDefault:true,supportsTools:true,
      defaultReasoningEffort:'medium',supportedReasoningEfforts:[{reasoningEffort:'medium'}],
      contextWindowTokens:128000}]});
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  const until=async predicate=>{for(let i=0;i<5000;i++){if(asyncFailures.length)throw asyncFailures[0];if(predicate())return;await new Promise(resolve=>setTimeout(resolve,1));}assert.fail('Native fixture did not reach the expected protocol state.');};
  const complete=(state,text)=>{
    const item={type:'agentMessage',id:'answer-'+state.turnId,phase:'final_answer',text};
    runtime._notification('thread/tokenUsage/updated',{threadId:state.threadId,turnId:state.turnId,
      tokenUsage:{total:{inputTokens:10,outputTokens:5,totalTokens:15},last:{inputTokens:10,outputTokens:5,totalTokens:15}}});
    runtime._notification('item/completed',{threadId:state.threadId,turnId:state.turnId,item});
    runtime._notification('turn/completed',{threadId:state.threadId,turn:{id:state.turnId,status:'completed',items:[item]}});
  };
  const output='I have not read the current source.';
  runtime._request=async(method,params={})=>{
    protocol.push({method,params:structuredClone(params)});
    if(method==='config/read')return{config:{plugins:{},mcp_servers:{},skills:{config:[]}}};
    if(method==='skills/list')return{data:(params.cwds||[]).map(cwd=>({cwd,skills:[],errors:[]}))};
    if(method==='experimentalFeature/list'){
      const config=threads.get(params.threadId)?.config||{};
      return{data:PLANNING_RESPONSE_DISABLED_FEATURES.map(name=>({name,stage:'stable',enabled:config['features.'+name]!==false})),nextCursor:null};
    }
    if(method==='thread/start'){
      const id='native-nested-'+(++nextThread);threads.set(id,params);
      return{thread:{id,ephemeral:Boolean(params.ephemeral)},sandbox:{type:'readOnly',networkAccess:false},approvalPolicy:'never',model:params.model};
    }
    if(method==='turn/start'){
      const id='native-turn-'+(++nextTurn),prompt=params.input.map(row=>row.text||'').join('\n');
      assert.doesNotMatch(prompt,/BLACKICE ORDINARY TASK OUTCOME REVIEW/,'ordinary native execution must not start a hidden review session');
      parentThreadId??=params.threadId;workerCalls++;
      return{turn:{id,status:'inProgress'}};
    }
    if(['thread/unsubscribe','turn/interrupt'].includes(method))return{};
    throw Error('Unexpected native fixture request '+method);
  };
  runtime._send=message=>sent.push(message);
  engine=await new HarnessEngine({runtime,dataDir:path.join(cwd,'engine'),defaultCwd:cwd}).init();
  let nativeObservation;
  engine.on('event',event=>{if(event.data?.type==='item'&&event.data.item?.id==='native-current-read')nativeObservation=structuredClone(event);});
  t.after(async()=>{
    runtime.closing=true;runtime._connectionFailed(Object.assign(new Error('Fixture closed.'),{code:'CODEX_CLOSED'}),runtime.child);
    await engine.close();await removeFixture(cwd);
  });
  const input='Summarize the opening statement from the current source. Do not modify files.';
  const workflow=createMissionWorkflow({id:'mission_chat_native_outcome',task:input,cwd,model:'default',planningMode:'off'});
  const agent=workflow.nodes.find(node=>node.type==='agent');agent.effort='default';agent.serviceTier='default';
  const run=engine.startRun({workflow,input:{task:input,cwd,planningMode:'off',chatPlanning:'off',directoryActions:'off',directoryDiagnostics:'maximal'}});
  await until(()=>parentThreadId&&runtime.threads.get(parentThreadId)?.turnId);
  const state=runtime.threads.get(parentThreadId),firstTurn=state.turnId;
  const item={type:'webSearch',id:'native-current-read',query:'current source',action:{type:'search',queries:['current source']},
    results:[{type:'text_result',domain:'fixture.invalid',ref_id:'turn1search0',title:'Current source',
      url:'https://fixture.invalid/current',snippet:'The archive is available. '+ 'x'.repeat(300000)}]};
  runtime._notification('item/completed',{threadId:parentThreadId,turnId:firstTurn,item});
  complete(state,output);
  const final=await settled(engine,run);if(asyncFailures.length)throw asyncFailures[0];
  assert.equal(final.status,'completed',JSON.stringify({error:final.error||final.nodes.agent.error,outcomes:final.events.filter(row=>row.data?.type==='chat.outcome-review').map(row=>row.data),protocol:protocol.map(row=>({method:row.method,threadId:row.params.threadId,model:row.params.model}))}));
  assert.equal(final.input,input);assert.equal(final.nodes.agent.output,output,'the worker report is attributed exactly, without a synthesized correction');
  assert.equal(workerCalls,1,'settled source observations do not trigger a second worker turn');
  assert.equal(runtime.threads.size,0,'the completed native session releases its runtime owner');
  const starts=protocol.filter(row=>row.method==='thread/start');
  const turns=protocol.filter(row=>row.method==='turn/start');
  assert.equal(starts.length,1);assert.equal(turns.length,1);
  assert.equal(starts[0].params.model,'fixture-native');
  assert.ok(!starts[0].params.dynamicTools?.some(tool=>tool.name==='relay_directory_action'));
  assert.equal(turns[0].params.threadId,parentThreadId);
  assert.equal(turns[0].params.model,'fixture-native');assert.equal(turns[0].params.effort,'medium');
  assert.equal(turns[0].params.serviceTier,'default');
  assert.ok(protocol.some(row=>row.method==='thread/unsubscribe'&&row.params.threadId===parentThreadId),'the actual native subscription is released after settlement');
  assert.ok(nativeObservation,'the live host receives the exact native source event');
  assert.deepEqual(nativeObservation.data.item,item);
  const nativeBytes=JSON.stringify(nativeObservation),nativeHash=createHash('sha256').update(nativeBytes).digest('hex');
  const retained=final.events.find(row=>row.data?.sourceSha256===nativeHash);
  assert.ok(retained,'the bounded run timeline retains the exact full source event identity');
  assert.equal(retained.data.originalBytes,Buffer.byteLength(nativeBytes));
  assert.match(JSON.stringify(publicAnswers(final)),/I have not read the current source/);
  assert.equal(final.events.filter(row=>row.data?.type==='chat.execution-review'||row.data?.type==='chat.outcome-review').length,0);
  assert.equal(final.nodes.agent.outcomeAssessment,undefined);
  assert.equal(final.outcomeReviewUsage.samples,0,'there are no read-only reviewer usage samples');
  assert.equal(final.outcomeReviewUsage.totalTokens,null);assert.equal(final.outcomeReviewUsage.availability.totalTokens,'unavailable');
  assert.equal(final.nodes.agent.usage.totalTokens,15,'actual worker usage remains attributable to its single native turn');
  assert.equal(final.planningMode,'off');assert.notEqual(final.directoryActions,'on');
});
