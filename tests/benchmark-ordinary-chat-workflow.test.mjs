import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createBenchmarkChatWorkflow} from '../scripts/benchmark-chat-workflow.mjs';
import {ordinaryChatWorkflow} from '../public/chat-turn-defaults.mjs';
import {HarnessEngine} from '../lib/engine.mjs';

test('benchmark factory produces the exact graph identity required by ordinary BLACKICE Chat, not a generic workflow',()=>{
 const chat=createBenchmarkChatWorkflow('fixture',{workflowKind:'ordinary-chat'});
 const generic=createBenchmarkChatWorkflow('fixture',{workflowKind:'generic'});
 assert.equal(chat.id,'mission_chat_context_benchmark');
 assert.equal(chat.description,'A focused task started from Mission.');
 assert.equal(ordinaryChatWorkflow(chat),true);
 assert.equal(ordinaryChatWorkflow(generic),false);
 assert.deepEqual(chat.nodes,generic.nodes);
 assert.deepEqual(chat.edges,generic.edges);
 assert.deepEqual(chat.settings,generic.settings);
});

class Runtime extends EventEmitter{
 status(){return{connected:true,authenticated:true,models:[{id:'fixture',supportsTools:true}]};}
 async runAgent(options){return this.execute(options);}
}
test('ordinary Chat benchmark preserves the worker report without automatic outcome-review turns',{timeout:45000},async t=>{
 const root=await mkdtemp(path.join(tmpdir(),'benchmark-ordinary-review-'));
 const runtime=new Runtime();
 const engine=await new HarnessEngine({runtime,dataDir:path.join(root,'engine'),defaultCwd:root}).init();
 t.after(async()=>{await engine.close();await rm(root,{recursive:true,force:true});});
 let workers=0;
 const output='I inspected the source but did not complete the requested repair or tests.';
 runtime.execute=async options=>{
  workers++;
  assert.notEqual(options.hostOnlyTools,true,'The benchmark uses the ordinary worker path.');
  assert.equal(options.onBeforeFinal,undefined,'The retired automatic outcome-review hook stays absent.');
  assert.ok(!options.dynamicTools.some(tool=>['relay_outcome_review','relay_outcome_feedback'].includes(tool.name)));
  assert.match(options.prompt,/Repair the local code, then run node --test/);
  return{output};
 };
 const workflow=createBenchmarkChatWorkflow('fixture',{workflowKind:'ordinary-chat'});
 const started=engine.startRun({workflow,input:{task:'Repair the local code, then run node --test.',directoryActions:'off'}});
 await engine.executions.get(started.id);
 const ended=engine.getRun(started.id);
 assert.equal(workers,1,'A final report does not trigger an implicit reviewer or another worker.');
 assert.equal(ended.status,'completed',ended.error);
 const agent=workflow.nodes.find(node=>node.type==='agent');
 assert.equal(ended.nodes[agent.id].output,output);
 assert.equal(ended.output,'['+agent.name+']\n'+output,'Execution settlement preserves the report that the task remains incomplete.');
 assert.equal(ended.nodes[agent.id].goalOutcomeReview,undefined);
});
