import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {HarnessEngine} from '../lib/engine.mjs';

test('new, continued and Goal-dispatched turns keep explicit debug mode independent of Planning and Directory',async t=>{
  const cwd=await fs.mkdtemp(path.join(tmpdir(),'blackice-debug-engine-'));
  let engine;
  t.after(async()=>{await engine?.close();await fs.rm(cwd,{recursive:true,force:true});});
  const prompts=[],calls=[];
  class Runtime extends EventEmitter{
    status(){return {connected:true,authenticated:true,isolatedHistory:true,defaultModel:'fixture',models:[{id:'fixture',supportsTools:true}]};}
    async runAgent(options){
      prompts.push(options.prompt);
      if(options.responseOnly)return {output:JSON.stringify({artifact:{status:'proposed',focus:'inspect',reason:'Inspect the local synthetic evidence.',actions:[{id:'inspect',objective:'Read the saved synthetic fixture.',dependsOn:[]}]}})};
      const index=calls.length+1;
      options.onEvent?.({type:'thread',threadId:'synthetic-thread-'+index,turnId:'synthetic-turn-'+index,model:'fixture',codexHistory:'relay'});
      const call={name:'relay_workspace',callId:'synthetic-call-'+index,arguments:{action:'read',path:path.join(cwd,'fixture.txt')}};
      const result=await options.onToolCall(call,{});
      calls.push({call,result});
      await options.onToolResultDelivered?.({call,result,delivery:'synthetic-fixture-delivery'});
      return {output:'Synthetic fixture read completed.',threadId:'synthetic-thread-'+index,turnId:'synthetic-turn-'+index};
    }
  }
  await fs.writeFile(path.join(cwd,'fixture.txt'),'Synthetic local evidence.');
  engine=await new HarnessEngine({experimentalChatControllers:true,runtime:new Runtime(),dataDir:path.join(cwd,'engine'),defaultCwd:cwd}).init();
  const workflow={id:'debug_trace_fixture',name:'Debug fixture',nodes:[{id:'input',type:'input',name:'Request'},{id:'agent',type:'agent',name:'Assistant',model:'fixture',prompt:'Read the synthetic fixture.'},{id:'output',type:'output',name:'Result'}],edges:[{source:'input',target:'agent'},{source:'agent',target:'output'}]};
  const settle=async(run,expected='failed')=>{await engine.executions.get(run.id);const result=engine.getRun(run.id);assert.equal(result.status,expected,result.error);if(expected==='failed')assert.equal(result.error,'Action Directory has unfinished work; no completion was recorded.');return result;};
  const first=await settle(engine.startRun({workflow,input:{task:'Read the synthetic fixture.',debugTrace:true,directoryActions:'on',chatPlanning:'on',planningMode:'off',directoryMode:'off'}}));
  assert.equal(first.debugTrace,true);
  assert.equal(first.directoryActions,'on');assert.equal(first.chatPlanning,'on');
  const exported=await engine.debugTraceExport(first.id);
  assert.ok(exported.records.some(row=>row.type==='tool.request'));
  assert.ok(exported.records.some(row=>row.type==='tool.return'));
  assert.ok(exported.records.some(row=>row.type==='tool.result.delivered'));
  const continued=await settle(engine.continueRun(first.id,{nodeId:'agent',message:'Read it again.'}));
  assert.equal(continued.debugTrace,true);
  const automatic=await settle(engine.continueRun(continued.id,{nodeId:'agent',message:'Read it once more.'},{goalDispatch:{goalId:'synthetic-goal',revision:1,generation:1}}));
  assert.equal(automatic.debugTrace,true);
  const disabled=await settle(engine.continueRun(automatic.id,{nodeId:'agent',message:'Read it without debug.',debugTrace:false}));
  assert.equal(disabled.debugTrace,false);
  await assert.rejects(engine.debugTraceExport(disabled.id),{code:'DEBUG_TRACE_DISABLED'});
  const fresh=await settle(engine.startRun({workflow,input:{task:'Read the synthetic fixture.',planningMode:'off',chatPlanning:'off',directoryActions:'off'}}),'completed');
  assert.equal(fresh.debugTrace,false);
  assert.ok(prompts.every(prompt=>!prompt.includes('blackice.debug-trace.v1')));
  await assert.rejects(engine.steerRun(first.id,{nodeId:'agent',message:'Continue.',debugTrace:true}),{code:'DEBUG_TRACE_ACTIVE_TURN'});
});

test('host resolver admits only the exact archived debug run and drains asynchronous trace capture before export',async t=>{
  const dataDir=await fs.mkdtemp(path.join(tmpdir(),'blackice-debug-archive-'));
  t.after(()=>fs.rm(dataDir,{recursive:true,force:true}));
  const engine=new HarnessEngine({runtime:{},dataDir,defaultCwd:dataDir});
  const run={id:'archived-debug-run',taskId:'archived-task',debugTrace:true};
  const seen=[];
  engine.debugTraceRunResolver=async id=>{seen.push(id);if(id===run.id)return structuredClone(run);throw Object.assign(Error('Missing saved run.'),{status:404});};
  const pending=engine.debugTraceEvent(run.id,{type:'direct.execution',stage:'received',callId:'direct-1'});
  const dump=await engine.debugTraceExport(run.id);
  assert.equal(await pending,true);
  assert.equal(dump.records.length,1);
  assert.equal(dump.records[0].callId,'direct-1');
  assert.ok(seen.every(id=>id===run.id));
  assert.equal(engine.runs.has(run.id),false,'Export does not re-admit an archived task.');
  await assert.rejects(engine.debugTraceExport('../outside'),{code:'RUN_NOT_FOUND'});
  engine.debugTraceRunResolver=async()=>({...run,id:'other'});
  assert.equal(await engine.debugTraceEvent('requested-id',{type:'direct.execution'}),false);
  await assert.rejects(engine.debugTraceExport('requested-id'),{code:'RUN_NOT_FOUND'});
});
