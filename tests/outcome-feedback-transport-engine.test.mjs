import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {HarnessEngine} from '../lib/engine.mjs';
import {OUTCOME_FEEDBACK_TOOL} from '../lib/outcome-review-feedback.mjs';

for(const mode of ['gate-only','gate-and-steer'])test('legacy '+mode+' feedback selection does not activate automatic ordinary Chat review',async t=>{
 const cwd=await mkdtemp(path.join(os.tmpdir(),'blackice-feedback-engine-'));
 let engine,providerCalls=0,workerCalls=0;
 const task='Save result.txt containing READY, read it back, and report exactly READY.';
 const candidate={output:'READY'};
 class Runtime extends EventEmitter{
  status(){return{connected:true,authenticated:true,defaultModel:'fixture',models:[{id:'fixture',supportsTools:true,contextWindowTokens:128000,maxOutputTokens:4096}]};}
  async runAgent(options){
   providerCalls++;
   assert.equal(options.responseOnly===true,false);
   assert.doesNotMatch(options.prompt,/BLACKICE ORDINARY TASK OUTCOME REVIEW/);
   assert.equal(options.dynamicTools.some(x=>x.name===OUTCOME_FEEDBACK_TOOL.name),false);
   const call=async(name,args)=>{
    const c={name,arguments:args,callId:'call-'+(++workerCalls)};
    const result=await options.onToolCall(c);
    assert.equal(result.success,true,JSON.stringify(result).slice(0,500));
    await options.onToolResultDelivered?.({call:c,result});
    return result;
   };
   const dir=args=>call('relay_directory_action',args);
   await dir({action:'plan',actions:[{id:'save',objective:'Save and read exact READY',dependsOn:[]}]});
   await dir({action:'focus',id:'save'});
   const p=path.join(cwd,'result.txt'),w=await call('relay_workspace',{action:'write',path:p,text:'READY'}),r=await call('relay_workspace',{action:'read',path:p});
   assert.match(JSON.stringify(r),/READY/);
   const receipt=x=>x.contentItems.at(-1).text.match(/receipt-[0-9]+/)[0];
   await dir({action:'observe',id:'save',outcome:'objective-met',claim:'Saved and read back exact READY.',receipts:[receipt(w),receipt(r)]});
   assert.equal(Boolean(await options.onBeforeFinal(candidate)),false,'The completed experimental outline does not request review feedback.');
   return{output:candidate.output};
  }
 }
 t.after(async()=>{await engine?.close();await rm(cwd,{recursive:true,force:true});});
 const workflow={id:'mission_chat_feedback_transport_fixture',description:'A focused task started from Mission.',name:'Feedback transport fixture',
  nodes:[{id:'i',type:'input'},{id:'a',type:'agent',name:'Agent',model:'fixture',prompt:'Perform the current task.'},{id:'o',type:'output'}],
  edges:[{source:'i',target:'a'},{source:'a',target:'o'}],settings:{planningMode:'off',maxParallel:1}};
 engine=await new HarnessEngine({experimentalChatControllers:true,runtime:new Runtime(),dataDir:path.join(cwd,'data'),defaultCwd:cwd}).init();
 const started=engine.startRun({workflow,input:{task,cwd,chatPlanning:'off',directoryActions:'on',directoryDiagnostics:'maximal',outcomeReviewFeedback:mode}});
 await engine.executions.get(started.id);
 const run=engine.getRun(started.id);
 assert.equal(run.status,'completed',String(run.error));
 assert.equal(run.outcomeReviewFeedback,mode,'Saved legacy attribution remains inspectable.');
 assert.equal(providerCalls,1);
 assert.equal(await readFile(path.join(cwd,'result.txt'),'utf8'),'READY');
 const directory=(await engine.actionDirectories.get(started.id,task)).read();
 assert.equal(directory.receipts.filter(r=>r.tool===OUTCOME_FEEDBACK_TOOL.name).length,0);
 const operations=directory.receipts.filter(r=>r.tool==='relay_workspace');
 assert.deepEqual(operations.map(r=>r.observationOnly===true),[false,true]);
 assert.ok(operations.every(r=>r.state==='returned'&&r.success===true));
 assert.equal(directory.actions[0].state,'observed');
 assert.equal(engine.runs.get(started.id).nodes.a.outcomeFeedback,undefined);
 assert.equal(engine.runs.get(started.id).nodes.a.outcomeAssessment,undefined);
 assert.equal(run.events.filter(e=>e.data?.type==='chat.outcome-feedback').length,0);
});
