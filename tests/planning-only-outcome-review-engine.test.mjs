import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {HarnessEngine} from '../lib/engine.mjs';
import {createMissionWorkflow} from '../public/mission-model.mjs';

class Runtime extends EventEmitter{
 constructor(){super();this.planningCalls=0;this.operationalCalls=0;this.toolResults=[];}
 status(){return {connected:true,authenticated:true,defaultModel:'fixture',models:[{id:'fixture',supportsTools:true}]};}
 async runAgent(options){
  assert.doesNotMatch(options.prompt,/BLACKICE ORDINARY TASK OUTCOME REVIEW/);
  if(options.responseOnly){
   this.planningCalls++;
   return {output:JSON.stringify({artifact:{status:'needs-evidence',reason:'Inspect source before planning changes',sourceRefs:[],focus:null,actions:[]}})};
  }
  this.operationalCalls++;
  assert.equal(options.onBeforeFinal,undefined,'Isolated planning does not restore the retired automatic ordinary Chat reviewer.');
  const target=path.join(options.cwd,'result.mjs');
  for(const [action,args] of [
   ['write',{path:target,text:'export const status = "written";\n'}],
   ['read',{path:target}],
  ]){
   const call={name:'relay_workspace',arguments:{action,...args},callId:action+'-after-planning'};
   const result=await options.onToolCall(call);
   this.toolResults.push({action,result});
   assert.equal(result.success,true,JSON.stringify(result));
   await options.onToolResultDelivered?.({call,result});
   if(action==='read')assert.match(JSON.stringify(result),/written/);
  }
  return {output:'The requested file was written and read back.'};
 }
}
test('isolated Planning-only preparation preserves direct operational execution without an automatic outcome reviewer',async t=>{
 const root=await mkdtemp(path.join(os.tmpdir(),'blackice-planning-outcome-'));
 const runtime=new Runtime();
 const engine=await new HarnessEngine({experimentalChatControllers:true,runtime,dataDir:path.join(root,'data'),defaultCwd:root}).init();
 t.after(async()=>{await engine.close();await rm(root,{recursive:true,force:true});});
 const task='Write result.mjs and do not stop after planning';
 const workflow=createMissionWorkflow({id:'mission_chat_continuation_fixture',task,cwd:root,model:'fixture',planningMode:'off'});
 const started=engine.startRun({workflow,input:{task,cwd:root,chatPlanning:'on',directoryActions:'off'}});
 await engine.executions.get(started.id);
 const saved=engine.getRun(started.id);
 assert.equal(saved.status,'completed',String(saved.error));
 assert.ok(runtime.planningCalls>=1,'The explicit isolated experiment still prepares planning.');
 assert.equal(runtime.operationalCalls,1);
 assert.equal(await readFile(path.join(root,'result.mjs'),'utf8'),'export const status = "written";\n');
 assert.deepEqual(runtime.toolResults.map(row=>row.action),['write','read'],'The effect runs once and its exact result is read.');
 assert.equal(engine.runs.get(started.id).nodes.agent.outcomeAssessment,undefined);
});
