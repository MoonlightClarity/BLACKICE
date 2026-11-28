import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {randomUUID} from 'node:crypto';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {HarnessEngine} from '../lib/engine.mjs';
import {createToolFailureHistory,projectToolFailureHistory} from '../public/next/chat/tool-failure.mjs';
import {searchRunActivity} from '../lib/run-activity-view.mjs';
import {projectTurnReceipts} from '../lib/turn-receipts.mjs';

async function fixture(t,{failFirst=false}={}){
 const root=await mkdtemp(path.join(os.tmpdir(),'blackice-new-run-failure-history-'));
 const cwd=path.join(root,'work'),dataDir=path.join(root,'data');
 await mkdir(cwd);
 let calls=0,engine;
 class Runtime extends EventEmitter{
  defaultModel='fixture';
  status(){return{connected:true,authenticated:true,defaultModel:'fixture',models:[{id:'fixture',supportsTools:true,contextWindowTokens:128000,maxOutputTokens:4096}]};}
  async savedThreadModel(){return'fixture';}
  async runAgent(options){
   calls++;
   options.onPromptAccepted?.(options.prompt);
   if(failFirst&&calls===1){
    const call={callId:'fixture-missing-file',name:'relay_workspace',arguments:{action:'read',path:path.join(cwd,'absent.txt')}};
    const result=await options.onToolCall(call);
    await options.onToolResultDelivered?.({call,result});
    options.onEvent?.({type:'tool.result',tool:call.name,action:call.arguments.action,callId:call.callId,success:result.success,code:result.code});
    assert.equal(result.success,false);
    throw Object.assign(Error('Fixture run interrupted after the admitted failed read.'),{code:'FIXTURE_INTERRUPTED'});
   }
   return{output:'Fixture execution finished.',threadId:'fixture-thread-'+calls};
  }
 }
 const runtime=new Runtime();
 engine=await new HarnessEngine({runtime,dataDir,defaultCwd:cwd}).init();
 t.after(async()=>{await engine.close();await rm(root,{recursive:true,force:true});});
 const workflow={id:'failure_history_fixture',description:'Local diagnostics construction fixture',name:'Failure history fixture',
  nodes:[{id:'input',type:'input'},{id:'agent',type:'agent',model:'fixture',prompt:'Run the local fixture.'},{id:'output',type:'output'}],
  edges:[{source:'input',target:'agent'},{source:'agent',target:'output'}],settings:{planningMode:'off',maxParallel:1}};
 const options={planningMode:'off',directoryMode:'off',directoryActions:'off',chatPlanning:'off',pastChats:'off'};
 return {cwd,dataDir,get engine(){return engine;},start:()=>engine.startRun({workflow,input:{task:'Run the local diagnostics fixture.',cwd,...options}}),
  continue:id=>engine.continueRun(id,{nodeId:'agent',message:'Run the next local fixture turn.',...options}),
  reopen:async()=>{await engine.close();engine=await new HarnessEngine({runtime,dataDir,defaultCwd:cwd}).init();}};
}

test('new initial, retry and continuation run identities own fresh complete failure histories',async t=>{
 const f=await fixture(t,{failFirst:true});
 const first=f.start(),initial=f.engine.runs.get(first.id).toolFailureHistory;
 assert.deepEqual(initial,createToolFailureHistory());
 await f.engine.executions.get(first.id);
 const failed=f.engine.runs.get(first.id);
 assert.equal(failed.status,'failed');assert.equal(failed.toolFailureHistory.total,1,failed.error);
 assert.equal(failed.toolFailureHistory.receipts.length,1);

 const retry=f.engine.retryRun(first.id),retryHistory=f.engine.runs.get(retry.id).toolFailureHistory;
 assert.notEqual(retry.id,first.id);assert.equal(f.engine.runs.get(retry.id).retryOf,first.id);
 assert.deepEqual(retryHistory,createToolFailureHistory());assert.notEqual(retryHistory,initial);
 await f.engine.executions.get(retry.id);assert.equal(f.engine.getRun(retry.id).status,'completed');

 const continued=f.continue(retry.id),continuedHistory=f.engine.runs.get(continued.id).toolFailureHistory;
 assert.notEqual(continued.id,retry.id);assert.equal(f.engine.runs.get(continued.id).parentRunId,retry.id);
 assert.deepEqual(continuedHistory,createToolFailureHistory());assert.notEqual(continuedHistory,retryHistory);
 await f.engine.executions.get(continued.id);assert.equal(f.engine.getRun(continued.id).status,'completed');
 assert.equal(f.engine.runs.get(first.id).toolFailureHistory.total,1,'A new turn does not clear its parent failure history.');
});

test('legacy restored and reopened runs retain unknown history after successful tool results',async t=>{
 const f=await fixture(t),first=f.start();await f.engine.executions.get(first.id);
 const legacy=structuredClone(f.engine.runs.get(first.id));legacy.id='legacy-'+randomUUID();legacy.taskId=legacy.id;
 delete legacy.toolFailureHistory;
 f.engine.restoreArchivedRun(legacy);
 const observedSuccess={type:'tool.result',tool:'relay_workspace',action:'read',callId:'legacy-success',success:true};
 f.engine.notify('agent.event',f.engine.runs.get(legacy.id),'agent',observedSuccess);
 assert.equal(Object.hasOwn(f.engine.runs.get(legacy.id),'toolFailureHistory'),false,
  'One observed success cannot establish coverage of unknown legacy history.');
 await f.engine.persist();await f.reopen();
 const reopened=f.engine.runs.get(legacy.id);assert.ok(reopened);
 assert.equal(Object.hasOwn(reopened,'toolFailureHistory'),false,'Hydration does not manufacture a known-zero history.');
 f.engine.notify('agent.event',reopened,'agent',{...observedSuccess,callId:'legacy-success-after-reopen'});
 assert.equal(Object.hasOwn(reopened,'toolFailureHistory'),false);
 assert.deepEqual(f.engine.runs.get(first.id).toolFailureHistory,createToolFailureHistory(),'An actual new-run zero remains known across reopen.');
 assert.notEqual(f.engine.runs.get(first.id).toolFailureHistory.unrecordedPrior,true);
 f.engine.notify('agent.event',reopened,'agent',{type:'tool.result',tool:'relay_workspace',action:'read',callId:'legacy-first-new-failure',success:false,code:'FILE_NOT_FOUND'});
 assert.equal(reopened.toolFailureHistory.total,1,'The count describes the newly observed failure only.');
 assert.equal(reopened.toolFailureHistory.unrecordedPrior,true,'The new failure cannot establish earlier coverage.');
 await f.engine.persist();await f.reopen();
 assert.equal(f.engine.runs.get(legacy.id).toolFailureHistory.total,1);
 assert.equal(f.engine.runs.get(legacy.id).toolFailureHistory.unrecordedPrior,true,'Unknown prior coverage survives persistence.');
});

test('legacy indexing preserves retained failures across known nodes and excludes foreign events',async t=>{
 const f=await fixture(t),first=f.start();await f.engine.executions.get(first.id);
 const legacy=structuredClone(f.engine.runs.get(first.id));legacy.id='legacy-retained-'+randomUUID();legacy.taskId=legacy.id;
 delete legacy.toolFailureHistory;
 legacy.nodes.archivedWorker={status:'completed',output:'Earlier saved worker.',reused:false};
 legacy.workflow.nodes.push({id:'archivedWorker',type:'agent',model:'fixture',prompt:'Historical fixture worker.'});
 legacy.workflow.edges.push({source:'input',target:'archivedWorker'},{source:'archivedWorker',target:'output'});
 const failure=(runId,nodeId,callId,code)=>({type:'agent.event',runId,nodeId,at:'2026-11-27T10:00:00.000Z',
  data:{type:'tool.result',tool:'relay_workspace',action:'read',callId,success:false,code}});
 legacy.events=[
  failure(legacy.id,'agent','older-agent-failure','FILE_NOT_FOUND'),
  failure(legacy.id,'archivedWorker','older-other-worker-failure','EACCES'),
  failure('another-run','agent','foreign-run-failure','EIO'),
  failure(legacy.id,'foreign-node','foreign-node-failure','EPERM'),
 ];
 f.engine.restoreArchivedRun(legacy);
 const run=f.engine.runs.get(legacy.id),current={type:'tool.result',tool:'relay_workspace',action:'read',callId:'current-failure',success:false,code:'ENOTDIR'};
 f.engine.notify('agent.event',run,'agent',current);
 assert.equal(run.toolFailureHistory.total,3);assert.equal(run.toolFailureHistory.unrecordedPrior,true);
 assert.deepEqual(run.toolFailureHistory.receipts.map(r=>r.callId),['older-agent-failure','older-other-worker-failure','current-failure']);
 f.engine.notify('agent.event',run,'agent',current);
 assert.equal(run.toolFailureHistory.total,3,'The current receipt identity is not duplicated.');
 const projected=projectToolFailureHistory(run.toolFailureHistory);
 assert.equal(projected.total,3);assert.equal(projected.unrecordedPrior,true);
 assert.deepEqual(projected.receipts.map(r=>r.code),['FILE_NOT_FOUND','EACCES','ENOTDIR']);
 assert.ok(!JSON.stringify(projected).includes('foreign'));
 run.events=[];f.engine.markRunDirty(run.id);
 const activity=searchRunActivity(run,{view:'failures'}),receipts=projectTurnReceipts(run,{view:'failures'});
 assert.deepEqual(activity.items.map(row=>row.failure.code).sort(),['EACCES','ENOTDIR','FILE_NOT_FOUND']);
 assert.deepEqual(receipts.actions.map(row=>row.code).sort(),['EACCES','ENOTDIR','FILE_NOT_FOUND']);
 assert.equal(activity.coverage.unrecordedPrior,true);assert.equal(receipts.coverage.unrecordedPrior,true);
 assert.equal(searchRunActivity(run,{view:'failures',distinct:true}).groupCount,3);
 assert.equal(projectTurnReceipts(run,{view:'failures',distinct:true}).groupCount,3);
 await f.engine.persist();await f.reopen();
 const restored=projectToolFailureHistory(f.engine.getRun(legacy.id).toolFailureHistory);
 assert.deepEqual(restored,projected,'Inspector history preserves all available older failures after reopen.');
});
