import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {HarnessEngine} from '../lib/engine.mjs';

async function fixture(t,{ordinary=false,checkRetiredReview=false}={}){
  const cwd=await fs.mkdtemp(path.join(tmpdir(),'blackice-provider-config-engine-'));
  const calls=[],results=[];
  let engine;
  t.after(async()=>{await engine?.close();await fs.rm(cwd,{recursive:true,force:true});});
  class Runtime extends EventEmitter{
    status(){return {connected:true,authenticated:true,isolatedHistory:true,defaultModel:'fixture',
      models:[{id:'fixture',supportsTools:true}]};}
    async runAgent(options){
      const index=calls.length+1;
      calls.push({prompt:options.prompt,developerInstructions:options.developerInstructions,responseOnly:options.responseOnly===true,
        hasTrace:typeof options.onProviderTrace==='function',hasBeforeFinal:typeof options.onBeforeFinal==='function'});
      options.onProviderTrace?.({type:'provider.config.trace',provider:'codex',phase:'request',
        invocationId:'synthetic-'+index,requestId:index,nativeMethod:'thread/start',
        traceOnlyMarker:'HOST_CONFIG_TRACE_ONLY',request:{configPresent:true,config:{model_auto_compact_token_limit:123456}}});
      if(options.responseOnly){
        return {output:JSON.stringify({artifact:{status:'proposed',focus:'inspect',reason:'Read the synthetic evidence.',
          actions:[{id:'inspect',objective:'Read the saved synthetic fixture.',dependsOn:[]}]}})};
      }
      options.onEvent?.({type:'thread',threadId:'synthetic-thread-'+index,turnId:'synthetic-turn-'+index,
        model:'fixture',codexHistory:'relay'});
      const call={name:'relay_workspace',callId:'synthetic-call-'+index,
        arguments:{action:'read',path:path.join(cwd,'fixture.txt')}};
      const result=await options.onToolCall(call,{});
      await options.onToolResultDelivered?.({call,result,delivery:'synthetic-fixture-delivery'});
      results.push(result);
      if(checkRetiredReview)assert.equal(options.onBeforeFinal,undefined);
      return {output:'Synthetic fixture read completed.',threadId:'synthetic-thread-'+index,turnId:'synthetic-turn-'+index};
    }
  }
  await fs.writeFile(path.join(cwd,'fixture.txt'),'Synthetic local evidence.');
  const runtime=new Runtime();
  engine=await new HarnessEngine({experimentalChatControllers:true,runtime,dataDir:path.join(cwd,'engine'),defaultCwd:cwd}).init();
  const workflow={id:ordinary?'mission_chat_provider_config_review':'provider_config_fixture',
    name:'Provider trace fixture',...(ordinary?{description:'A focused task started from Mission.'}:{}),
    nodes:[{id:'input',type:'input',name:'Request'},
      {id:'agent',type:'agent',name:'Assistant',model:'fixture',prompt:'Read the synthetic fixture.'},
      {id:'output',type:'output',name:'Result'}],
    edges:[{source:'input',target:'agent'},{source:'agent',target:'output'}]};
  const run=async input=>{const started=engine.startRun({workflow,input:{task:'Read the synthetic fixture.',planningMode:'off',directoryMode:'off',...input}});
    await engine.executions.get(started.id);return engine.getRun(started.id);};
  return {engine,runtime,calls,results,run};
}

test('admitted debug runs capture native agent and planning configuration without adding it to model context',async t=>{
  const f=await fixture(t);
  const enabled=await f.run({debugTrace:true,directoryActions:'on',chatPlanning:'on'});
  const captured=await f.engine.debugTraceExport(enabled.id);
  const records=captured.records.filter(row=>row.type==='provider.config.trace');
  assert(records.length>=2,'The actual planning and agent invocations must both reach the host trace sink.');
  assert(records.some(row=>row.payload.providerRole==='chat-planning'));
  assert(records.some(row=>row.payload.providerRole==='agent'));
  assert(records.every(row=>row.runId===enabled.id&&row.nodeId==='agent'));
  assert(records.every(row=>row.payload.request.config.model_auto_compact_token_limit===123456));
  assert(f.calls.every(call=>call.hasTrace));
  assert(f.calls.every(call=>!String(call.prompt).includes('HOST_CONFIG_TRACE_ONLY')&&!String(call.developerInstructions).includes('HOST_CONFIG_TRACE_ONLY')));
  const offset=f.calls.length;
  const disabled=await f.run({debugTrace:false,directoryActions:'on',chatPlanning:'on'});
  assert(f.calls.slice(offset).every(call=>call.hasTrace===false));
  await assert.rejects(f.engine.debugTraceExport(disabled.id),{code:'DEBUG_TRACE_DISABLED'});
  assert.equal(enabled.input,disabled.input);
  assert.equal(enabled.status,disabled.status,'Tracing must not change the Directory outcome.');
  assert.equal(enabled.error,disabled.error);
});

test('ordinary Chat traces its task owner without attaching a retired outcome-review invocation',async t=>{
  const f=await fixture(t,{ordinary:true,checkRetiredReview:true});
  const run=await f.run({debugTrace:true,directoryActions:'off',chatPlanning:'off'});
  assert.equal(run.status,'completed',run.error);
  assert.equal(f.calls.length,1,'Only the admitted task-owner invocation runs.');
  assert.equal(f.calls[0].responseOnly,false);
  assert.equal(f.calls[0].hasBeforeFinal,false);
  const dump=await f.engine.debugTraceExport(run.id);
  const records=dump.records.filter(row=>row.type==='provider.config.trace');
  assert.equal(records.length,1);
  assert.equal(records[0].payload.providerRole,'agent');
  assert.equal(records[0].payload.request.config.model_auto_compact_token_limit,123456);
  assert(records.every(row=>row.runId===run.id&&row.nodeId==='agent'));
  assert(f.calls.every(call=>call.hasTrace&&!String(call.prompt).includes('HOST_CONFIG_TRACE_ONLY')));
  assert.equal(f.results.length,1);
  assert.equal(f.results[0].success,true);
  assert.match(JSON.stringify(f.results[0]),/Synthetic local evidence/);
  assert.equal(f.engine.runs.get(run.id).nodes.agent.outcomeAssessment,undefined);
});

test('the actual Directory unfinished rejection persists a matching marker with diagnostics off',async t=>{
  const f=await fixture(t);
  const run=await f.run({debugTrace:false,directoryActions:'on',chatPlanning:'on',directoryDiagnostics:'off'});
  assert.equal(run.status,'failed',run.error);
  assert.equal(run.nodes.agent.errorCode,'DIRECTORY_ACTION_UNFINISHED');
  assert.deepEqual(run.nodes.agent.directoryFinalReview,{
    reviewDecision:'rejected',code:'DIRECTORY_ACTION_UNFINISHED',runId:run.id,nodeId:'agent'
  });
});
