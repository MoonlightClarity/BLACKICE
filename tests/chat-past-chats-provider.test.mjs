import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {EventEmitter} from 'node:events';
import {mkdtemp,mkdir,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {createHarnessServer} from '../server.mjs';
import {ProviderRuntime} from '../lib/providers.mjs';
import {submitChat} from '../public/next/chat/send.mjs';
import {projectFamily} from '../public/next/chat/reader-model.mjs';

class Native extends EventEmitter {
  status(){return {connected:false,authenticated:false,models:[]};}
  async close(){}
  async runAgent(){throw Error('Fixture does not start native inference');}
}
const toolCall=(name,args,id)=>({id,type:'function',function:{name,arguments:JSON.stringify(args)}});
const receipt=(body,id)=>body.messages.findLast(item=>item.role==='tool'&&item.tool_call_id===id)?.content;
const available=(body,name)=>body.tools.some(tool=>tool.function?.name===name);

const outcomeMarker='BLACKICE ORDINARY TASK OUTCOME REVIEW';
function assertTransport(turn,workers){
  assert.equal(turn.workers.length,workers,'exact scripted worker requests');
  assert.equal(turn.all.length,workers,'ordinary Chat adds no hidden review requests');
  assert.ok(turn.workers[0].messages.some(message=>message.role==='user'&&typeof message.content==='string'&&message.content.includes(turn.task)),'the worker retains the current user request');
  for(const request of turn.all){
    assert.ok(!request.messages.some(message=>typeof message.content==='string'&&message.content.includes(outcomeMarker)));
    assert.ok(!(request.tools||[]).some(tool=>['relay_outcome_review','relay_outcome_feedback'].includes(tool.function?.name)));
  }
}

test('Past Chats Off denies unrelated local history/model output; On demand enables it without changing same-chat identity', {timeout:25000}, async t=>{
  const root=await realpath(tmpdir()),dir=await mkdtemp(path.join(root,'blackice-past-chats-test-'));
  const cwd=path.join(dir,'workspace');await mkdir(cwd);
  const oldMarker='unrelated-output-past-chats-fixture-7531';
  const continuityMarker='same-chat-continuity-fixture-4397';
  const titleMarker='Prior title marker 20581';
  let phase='old',step=0,oldRun,activeRun,app,runtime,currentTurn,historySourceCalls=0;
  const requests=new Map();
  const beginTurn=task=>(currentTurn={task,workers:[],all:[]});
  const counts={old:1,off:2,on:2,post:1,'legacy-off':2,'legacy-retry':2,'legacy-on':2};
  const provider=http.createServer(async(req,res)=>{
    const send=value=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(value));};
    try {
      if(req.method==='GET')return send({data:[{id:'fixture'}]});
      let raw='';for await(const part of req)raw+=part;
      const body=JSON.parse(raw);
      if(!requests.has(phase))requests.set(phase,[]);
      requests.get(phase).push(body);
      currentTurn.all.push(body);
      currentTurn.workers.push(body);
      const calls=['off','on','legacy-off','legacy-retry','legacy-on'].includes(phase)&&step++===0?[
        toolCall('relay_history',{action:'read',scope:'global',id:oldRun.id},phase+'-history'),
        toolCall('relay_history',{action:'search',scope:'global',query:titleMarker},phase+'-search'),
        toolCall('relay_agents',{action:'list',scope:'all'},phase+'-list'),
        toolCall('relay_agents',{action:'get',runId:oldRun.id},phase+'-get'),
        toolCall('relay_control',{action:'catalog'},phase+'-catalog'),
        toolCall('relay_control',{action:'workflow_get',id:oldRun.workflowId},phase+'-workflow'),
        toolCall('relay_control',{action:'workflow_get',id:'explicit-test-workflow'},phase+'-authored'),
        ...(activeRun?[toolCall('relay_agents',{action:'get',runId:activeRun.id},phase+'-own')]:[]),
      ]:[];
      send({choices:[{index:0,finish_reason:calls.length?'tool_calls':'stop',message:calls.length?
        {role:'assistant',content:null,tool_calls:calls}:{role:'assistant',content:phase==='old'?oldMarker:'Synthetic response.'}}]});
    } catch(error) {res.statusCode=500;send({error:{message:error.message}});}
  });
  t.after(async()=>{
    if(app)await app.close();else await runtime?.close();
    provider.closeAllConnections();if(provider.listening)await new Promise(resolve=>provider.close(resolve));
    const resolved=await realpath(dir);
    assert.equal(path.dirname(resolved),root);
    assert.match(path.basename(resolved),/^blackice-past-chats-test-/);
    await rm(resolved,{recursive:true,force:true});
  });
  await new Promise(resolve=>provider.listen(0,'127.0.0.1',resolve));
  runtime=new ProviderRuntime({codex:new Native(),dataDir:path.join(dir,'data'),modelLimitResolver:{enrich:async(_config,model)=>model}});
  await runtime.store.init();
  await runtime.saveProvider({id:'fixture',type:'compatible',baseUrl:'http://127.0.0.1:'+provider.address().port+'/v1',models:[{id:'fixture',contextWindowTokens:196608,maxOutputTokens:4096}]},{preserveDefault:true});
  const runAgent=runtime.runAgent.bind(runtime);
  runtime.runAgent=async options=>{
    if(phase==='off'){
      const result=await options.onToolCall({name:'relay_history',arguments:{action:'read',scope:'global',id:oldRun.id},callId:'fixture-native-dispatch'});
      assert.equal(result.success,false);
      assert.equal(result.code,'PAST_CHATS_OFF');
      assert.doesNotMatch(JSON.stringify(result),new RegExp(oldMarker));
    }
    return runAgent(options);
  };
  app=await createHarnessServer({runtime,remoteAccess:false,dataDir:path.join(dir,'data'),defaultCwd:cwd,port:0});await app.listen();
  const historySource=app.engine.historySource;
  assert.ok(historySource,'the production server wires the saved archive source');
  app.engine.historySource={list:()=>{historySourceCalls++;return historySource.list();},read:id=>{historySourceCalls++;return historySource.read(id);}};
  const api=async(route,_method,body)=>route==='/api/workflows'?app.engine.saveWorkflow(body):route==='/api/runs'?app.engine.startRun(body):
    app.engine.continueRun(route.split('/')[3],body);
  const run=async(task,runs=[],pastChats)=>{
    step=0;const turn=beginTurn(task);
    const started=await submitChat({api,runs,task,model:'fixture::fixture',cwd,pastChats});
    for(let i=0;i<1000;i++){
      const done=app.engine.getRun(started.run.id);
      if(done.settled){
        assert.equal(done.status,'completed',done.error);
        assertTransport(turn,phase==='warm'?1:counts[phase]);
        t.diagnostic(JSON.stringify({phase,workers:turn.workers.length,total:turn.all.length}));
        return done;
      }
      await delay(10);
    }
    throw Error('Synthetic Chat did not settle.');
  };

  oldRun=await run(titleMarker+' is a separate older conversation.');
  await app.engine.saveWorkflow({...oldRun.workflow,id:'explicit-test-workflow',name:'Authored workflow 39056',description:'An intentionally authored workflow.'});
  assert.match(oldRun.output,new RegExp(oldMarker));
  phase='off';
  const off=await run('Keep this same-chat note: '+continuityMarker);
  assert.equal(off.pastChats,'off','Fresh Chat defaults to Off.');
  const offRequests=requests.get('off');
  assert.equal(available(offRequests[0],'relay_history'),true);
  assert.deepEqual(offRequests[0].tools.find(t=>t.function?.name==='relay_history').function.parameters.properties.action.enum,['previous_turn_diagnostics']);
  const offInstructions=offRequests[0].messages.find(message=>message.role==='system')?.content;
  assert.match(offInstructions,/Past Chats search\/read is Off/);
  assert.doesNotMatch(offInstructions,/Use search to find other saved chats/);
  assert.equal(available(offRequests[0],'relay_agents'),true);
  assert.match(receipt(offRequests[1],'off-history'),/Past Chats is Off/i);
  assert.match(receipt(offRequests[1],'off-search'),/Past Chats is Off/i);
  assert.match(receipt(offRequests[1],'off-get'),/Past Chats is Off/i);
  assert.doesNotMatch(JSON.stringify(offRequests),new RegExp(oldMarker),'No unrelated output was delivered.');
  assert.doesNotMatch(receipt(offRequests[1],'off-list'),new RegExp(oldRun.id));
  assert.match(receipt(offRequests[1],'off-list'),new RegExp(off.id));
  assert.doesNotMatch(receipt(offRequests[1],'off-catalog'),new RegExp(titleMarker));
  assert.match(receipt(offRequests[1],'off-catalog'),/Authored workflow 39056/);
  assert.match(receipt(offRequests[1],'off-workflow'),/Workflow not found/i);
  assert.match(receipt(offRequests[1],'off-authored'),/Authored workflow 39056/);
  assert.equal(historySourceCalls,0,'Past Chats Off blocks before any history source access');

  phase='on';activeRun=off;
  const on=await run('Look up the separate previous chat.',[off],'on');
  const onRequests=requests.get('on');
  assert.equal(on.pastChats,'on');
  const onInstructions=onRequests[0].messages.find(message=>message.role==='system')?.content;
  assert.match(onInstructions,/Use search to find other saved chats/);
  assert.match(onInstructions,/Use read with a returned run ID/);
  assert.doesNotMatch(onInstructions,/This tool does not provide Past Chats search\/read/);
  assert.equal(on.taskId,off.taskId);
  assert.equal(on.modelHandoff?.reason,'past-chats-scope');
  assert.notEqual(on.nodes.agent.threadId,off.nodes.agent.threadId);
  assert.match(JSON.stringify(onRequests[0].messages),new RegExp(continuityMarker));
  assert.equal(available(onRequests[0],'relay_history'),true);
  for(const id of ['on-history','on-get','on-list'])assert.match(receipt(onRequests[1],id),new RegExp(oldMarker));
  for(const id of ['on-search','on-catalog','on-workflow'])assert.match(receipt(onRequests[1],id),new RegExp(titleMarker));
  assert.match(receipt(onRequests[1],'on-own'),new RegExp(off.id));
  assert.equal(projectFamily(await app.conversations.family(on.id)).runs.at(-1).pastChats,'on');

  phase='post';const post=await run('Continue without retrieving unrelated chats.',[off,on],'off');
  assert.equal(post.pastChats,'off');
  assert.equal(post.taskId,off.taskId);
  assert.deepEqual(requests.get('post')[0].tools.find(t=>t.function?.name==='relay_history').function.parameters.properties.action.enum,['previous_turn_diagnostics']);
  assert.equal(post.modelHandoff?.reason,'past-chats-scope');

  const legacy=async(name,{retry=false}={})=>{
    phase='warm';
    const admitted=await run('Same-chat '+name+' '+continuityMarker,[],'on');
    const prior=app.engine.runs.get(admitted.id);
    delete prior.pastChats; // The older saved row did not record a selection.
    if(retry){prior.status='failed';prior.nodes.agent.status='failed';}
    return prior;
  };
  const assertBlockedWire=mode=>{
    const wire=requests.get(mode);
    assert.deepEqual(wire[0].tools.find(t=>t.function?.name==='relay_history').function.parameters.properties.action.enum,['previous_turn_diagnostics']);
    assert.match(receipt(wire[1],mode+'-history'),/Past Chats is Off/i);
    assert.match(receipt(wire[1],mode+'-get'),/Past Chats is Off/i);
    assert.doesNotMatch(JSON.stringify(wire),new RegExp(oldMarker));
    assert.match(JSON.stringify(wire[0].messages),new RegExp(continuityMarker));
  };
  await app.runtimeSettings.update({chatDefaults:{pastChats:'off'}});
  const original=await legacy('continuation');
  phase='legacy-off';
  const next=await run('Use the saved default on continuation.',[original]);
  assert.equal(next.pastChats,'off');assert.equal(next.modelHandoff.reason,'past-chats-scope');
  assert.notEqual(next.nodes.agent.threadId,original.nodes.agent.threadId);assert.equal(original.pastChats,undefined);
  assertBlockedWire('legacy-off');

  const failed=await legacy('retry',{retry:true});
  phase='legacy-retry';step=0;const retryTurn=beginTurn(failed.input);
  const retried=app.engine.retryRun(failed.id,{historyRuns:[failed]});
  await app.engine.executions.get(retried.id);
  const retriedDone=app.engine.getRun(retried.id);
  assert.equal(retriedDone.status,'completed',retriedDone.error);
  assertTransport(retryTurn,counts['legacy-retry']);
  t.diagnostic(JSON.stringify({phase,workers:retryTurn.workers.length,total:retryTurn.all.length}));
  assert.equal(retriedDone.pastChats,'off');assert.equal(retriedDone.nodeHandoffs.agent.reason,'past-chats-scope');
  assert.notEqual(retriedDone.nodes.agent.threadId,failed.nodes.agent.threadId);assert.equal(failed.pastChats,undefined);
  assertBlockedWire('legacy-retry');

  await app.runtimeSettings.update({chatDefaults:{pastChats:'on'}});
  const configuredOn=await legacy('configured on');
  phase='legacy-on';
  const onDefault=await run('Use the saved On default.',[configuredOn]);
  assert.equal(onDefault.pastChats,'on');assert.equal(onDefault.nodes.agent.threadId,configuredOn.nodes.agent.threadId);
  assert.match(receipt(requests.get('legacy-on')[1],'legacy-on-history'),new RegExp(oldMarker));
  phase='warm';
  assert.equal((await run('Existing Off stays Off.',[next])).pastChats,'off');
  await app.runtimeSettings.update({chatDefaults:{pastChats:'off'}});
  assert.equal((await run('Existing On stays On.',[onDefault])).pastChats,'on');
});

test('On demand history search and read deliver an evicted archived chat to the actual provider', {timeout:25000}, async t=>{
  const root=await realpath(tmpdir()),dir=await mkdtemp(path.join(root,'blackice-past-chats-archive-test-')),cwd=path.join(dir,'workspace');
  await mkdir(cwd);
  const marker='ARCHIVED_PROVIDER_ANSWER_9713',requests=[];
  let phase='save',step=0,old,app,runtime;
  const provider=http.createServer(async(req,res)=>{
    const send=value=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(value));};
    try{
      let raw='';for await(const part of req)raw+=part;
      const body=JSON.parse(raw);requests.push({phase,body});
      const calls=phase==='lookup'&&step++===0?[
        toolCall('relay_history',{action:'search',query:marker},'archive-search'),
        toolCall('relay_history',{action:'read',id:old.id,query:marker},'archive-read'),
      ]:[];
      send({choices:[{index:0,finish_reason:calls.length?'tool_calls':'stop',message:calls.length?{role:'assistant',content:null,tool_calls:calls}:{role:'assistant',content:phase==='save'?marker:'Saved history received.'}}]});
    }catch(error){res.statusCode=500;send({error:{message:error.message}});}
  });
  t.after(async()=>{
    if(app)await app.close();else await runtime?.close();
    provider.closeAllConnections();if(provider.listening)await new Promise(resolve=>provider.close(resolve));
    const resolved=await realpath(dir);assert.equal(path.dirname(resolved),root);assert.match(path.basename(resolved),/^blackice-past-chats-archive-test-/);
    await rm(resolved,{recursive:true,force:true});
  });
  await new Promise(resolve=>provider.listen(0,'127.0.0.1',resolve));
  runtime=new ProviderRuntime({codex:new Native(),dataDir:path.join(dir,'data'),modelLimitResolver:{enrich:async(_config,model)=>model}});
  await runtime.store.init();
  await runtime.saveProvider({id:'archivefixture',type:'compatible',baseUrl:'http://127.0.0.1:'+provider.address().port+'/v1',models:[{id:'fixture',contextWindowTokens:196608,maxOutputTokens:4096}]},{preserveDefault:true});
  app=await createHarnessServer({runtime,remoteAccess:false,dataDir:path.join(dir,'data'),defaultCwd:cwd,port:0});await app.listen();
  const api=async(route,_method,body)=>route==='/api/workflows'?app.engine.saveWorkflow(body):app.engine.startRun(body);
  const run=async(task,pastChats)=>{
    const started=await submitChat({api,runs:[],task,model:'archivefixture::fixture',cwd,pastChats});
    for(let i=0;i<1000;i++){
      const value=app.engine.getRun(started.run.id);if(value.settled){assert.equal(value.status,'completed',value.error);return value;}
      await delay(10);
    }
    throw Error('Archive provider fixture did not settle.');
  };
  old=await run('Save a standalone archive fixture answer.','off');
  await app.conversations.chain;
  assert.ok(app.conversations.entries.has(old.id));
  for(let i=0;i<99;i++){
    const filler=structuredClone(old),id='archive-ring-filler-'+i;
    Object.assign(filler,{id,taskId:id,input:'Unrelated recent execution '+i,output:'',events:[]});
    for(const node of Object.values(filler.nodes))node.output='';
    assert.doesNotMatch(JSON.stringify(filler),new RegExp(marker),'Unrelated ring fixtures must not retain the target answer in any cloned field.');
    app.engine.runs.set(id,filler);
  }
  assert.equal(app.engine.runs.size,100);
  phase='lookup';
  const current=await run('Find the saved answer from the earlier conversation.','on');
  assert.equal(app.engine.runs.has(old.id),false,'the normal admission path evicted the old run');
  assert.equal(current.pastChats,'on');
  const lookup=requests.filter(row=>row.phase==='lookup').map(row=>row.body);
  assert.equal(lookup.length,2);
  const search=JSON.parse(receipt(lookup[1],'archive-search')),read=JSON.parse(receipt(lookup[1],'archive-read'));
  assert.equal(search.results[0].id,old.id);assert.equal(search.historyWindowTruncated,false);
  assert.equal(search.historyCoverage.availableRuns,101);
  assert.equal(read.run.id,old.id);assert.ok(read.run.messages.some(row=>row.text.includes(marker)));
  assert.equal(read.run.historySource,'saved-conversation');
  assert.match(receipt(lookup[1],'archive-read'),new RegExp(marker),'the saved answer reaches the provider tool response');
});
