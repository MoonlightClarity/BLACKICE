import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {randomUUID,createHash} from 'node:crypto';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {HarnessEngine} from '../lib/engine.mjs';
import {ConversationArchive} from '../lib/conversations.mjs';
import {ConversationGoals} from '../lib/conversation-goals.mjs';
import {createHarnessServer} from '../server.mjs';

const graph=(id='mission_chat_controller_policy')=>({
 id,name:'Controller policy fixture',description:'A focused task started from Mission.',
 nodes:[{id:'input',type:'input'},{id:'agent',type:'agent',name:'Assistant',model:'fixture-model',prompt:'Perform the requested local task.'},{id:'output',type:'output'}],
 edges:[{source:'input',target:'agent'},{source:'agent',target:'output'}],settings:{maxParallel:1,planningMode:'off'}
});
class Runtime extends EventEmitter {
 constructor(worker){super();this.worker=worker;this.calls=[];}
 status(){return {connected:true,authenticated:true,defaultModel:'fixture-model',models:[{id:'fixture-model',supportsTools:true,contextWindowTokens:128000,maxOutputTokens:4096}]};}
 async start(){}
 async close(){}
 async savedThreadModel(){return 'fixture-model';}
 async runAgent(options){
  this.calls.push(options);
  if(options.prompt.includes('CURRENT DIRECTORY PROJECTION (data):'))return {output:JSON.stringify({artifact:{
   status:'proposed',focus:'inspect',reason:'Inspect the local evidence',sourceRefs:[],
   actions:[{id:'inspect',objective:'Inspect the fixture evidence',dependsOn:[]}]
  }})};
  options.onEvent?.({type:'thread',threadId:'fixture-thread-'+this.calls.length});
  return this.worker?this.worker(options,this.calls.length):{output:'The requested local explanation is complete.'};
 }
}
async function fixture(t,{worker,experimentalChatControllers=false,withGoals=false}={}){
 const root=await mkdtemp(path.join(tmpdir(),'blackice-controller-policy-')),dataDir=path.join(root,'data'),cwd=path.join(root,'work');
 await mkdir(cwd);await writeFile(path.join(cwd,'evidence.txt'),'CONFIRMED_LOCAL_EVIDENCE');
 const runtime=new Runtime(worker);
 const engine=await new HarnessEngine({runtime,dataDir,defaultCwd:cwd,experimentalChatControllers}).init();
 let conversations,goals;
 if(withGoals){
  conversations=await new ConversationArchive({dataDir,engine}).init();
  goals=await new ConversationGoals({engine,conversations,autoStart:false,continuationDelayMs:5,retryDelayMs:5}).init();
 }
 t.after(async()=>{await goals?.close();await engine.close();await conversations?.close();await rm(root,{recursive:true,force:true});});
 return {root,dataDir,cwd,runtime,engine,conversations,goals};
}
async function done(engine,started){
 await engine.executions.get(started.id);
 const run=engine.getRun(started.id);assert.equal(run.status,'completed',run.error);return run;
}
const workerCalls=runtime=>runtime.calls.filter(o=>!o.prompt.includes('CURRENT DIRECTORY PROJECTION (data):'));
function assertOff(run,options){
 assert.equal(run.directoryActions,'off');assert.equal(run.chatPlanning,'off');
 assert.equal(run.nodes.agent.chatPlanningPass,undefined);
 assert(!options.dynamicTools.some(tool=>tool.name==='relay_directory_action'));
 assert.doesNotMatch(options.prompt,/Explicit Action Directory is ON|CURRENT DIRECTORY PROJECTION \(data\):/);
}
async function waitFor(check,label){
 const end=Date.now()+10000;
 while(Date.now()<end){const value=await check();if(value)return value;await new Promise(r=>setTimeout(r,5));}
 assert.fail('Timed out: '+label);
}

test('production capability defeats requested/default modes and workflow renaming without changing manual planning catalogs',async t=>{
 const f=await fixture(t);
 f.engine.runtimeSettings={get:()=>({chatDefaults:{directoryActions:'on',chatPlanning:'on',pastChats:'off'}})};
 f.engine.nativePlanningTools=Object.assign(async()=>({tools:[],handle:async()=>({success:true})}),{catalog:[{name:'relay_planning_read',description:'Manual planning fixture',inputSchema:{type:'object',properties:{}}}]});
 for(const id of ['mission_chat_controller_policy','authored_workflow','renamed_experiment']){
  const request={requestId:'policy-'+id,workflow:graph(id),experimentalChatControllers:true,input:{
   task:'Explain the local process.',experimentalChatControllers:true,directoryActions:'on',chatPlanning:'on'
  }};
  const run=await done(f.engine,f.engine.startRun(request));
  assertOff(run,workerCalls(f.runtime).at(-1));
  assert.deepEqual(run.chatControllerPolicy.requested,{directoryActions:'on',chatPlanning:'on'});
  assert.equal(run.chatControllerPolicy.reason,'production-controllers-retired');
  const count=f.runtime.calls.length;
  assert.equal(f.engine.startRun(request).id,run.id,'authored request replay remains stable');
  assert.equal(f.runtime.calls.length,count);
 }
 const fromDefaults=await done(f.engine,f.engine.startRun({workflow:graph(),input:{task:'Explain another local process.'}}));
 assertOff(fromDefaults,workerCalls(f.runtime).at(-1));
 assert.equal(f.engine.actionDirectories.entries.size,0,'no controller store or preparation was activated');
 assert.equal(f.runtime.calls.length,4);
 assert.equal(f.engine.experimentalChatControllers,false);
 assert.throws(()=>{f.engine.experimentalChatControllers=true;},TypeError);
 const catalog=f.engine.nativeToolDefinitions().map(row=>row.name);
 assert(!catalog.includes('relay_directory_action'));
 assert(catalog.includes('relay_effects'));assert(catalog.includes('relay_goal'));assert(catalog.includes('relay_planning_read'));
 const layers=await f.engine.executionLayerDefinitions();
 for(const id of ['directory-operations','preparation-contract','planning-artifact'])assert(!layers.some(row=>row.id===id));
 assert(layers.some(row=>row.id==='planning'),'general optional planning editor remains available');
 assert.throws(()=>f.engine.startRun({workflow:graph(),input:{task:'Invalid explicit request',directoryActions:null}}),{code:'DIRECTORY_ACTION_MODE'});
});

test('only explicit isolated construction retains working Planning and Directory execution',async t=>{
 const f=await fixture(t,{experimentalChatControllers:true,worker:async options=>{
  const call=(name,args)=>options.onToolCall({name,arguments:args,callId:randomUUID()});
  const control=async args=>{const result=await call('relay_directory_action',args);assert.equal(result.success,true,JSON.stringify(result));return JSON.parse(result.contentItems[0].text);};
  let state=await control({action:'read'});
  assert.equal(state.actions[0].id,'inspect','the real planning pass committed its proposal');
  await control({action:'focus',id:'inspect'});
  const read=await call('relay_workspace',{action:'read',path:path.join(f.cwd,'evidence.txt')});assert.equal(read.success,true);
  state=await control({action:'read'});
  const refs=state.receipts.filter(row=>row.actionId==='inspect'&&row.state==='returned').map(row=>row.id);
  await control({action:'observe',outcome:'objective-met',id:'inspect',claim:'Read the exact fixture evidence.',receipts:refs});
  return {output:'Read and verified the local fixture evidence.'};
 }});
 const run=await done(f.engine,f.engine.startRun({workflow:graph(),input:{task:'Inspect the fixture evidence.',directoryActions:'on',chatPlanning:'on'}}));
 assert.equal(run.directoryActions,'on');assert.equal(run.chatPlanning,'on');assert.equal(run.chatControllerPolicy,undefined);
 assert(f.runtime.calls.some(o=>o.prompt.includes('CURRENT DIRECTORY PROJECTION (data):')));
 assert(workerCalls(f.runtime).at(-1).dynamicTools.some(row=>row.name==='relay_directory_action'));
 assert(f.engine.nativeToolDefinitions().some(row=>row.name==='relay_directory_action'));
});

for(const legacy of [
 {name:'Directory',directoryActions:'on',chatPlanning:'off'},
 {name:'Planning only',directoryActions:'off',chatPlanning:'on'},
 {name:'retained catalog without mode flags',catalog:true},
 {name:'legacy null flags',directoryActions:null,chatPlanning:null}
])test('continuation retires saved '+legacy.name+' while preserving source attribution',async t=>{
 const f=await fixture(t);
 const first=await done(f.engine,f.engine.startRun({workflow:graph(),input:{task:'ORIGINAL_SCOPE_SENTINEL: explain the full local process.'}}));
 const previous=f.engine.runs.get(first.id);
 delete previous.directoryActions;delete previous.chatPlanning;
 if(Object.hasOwn(legacy,'directoryActions'))previous.directoryActions=legacy.directoryActions;
 if(Object.hasOwn(legacy,'chatPlanning'))previous.chatPlanning=legacy.chatPlanning;
 if(legacy.catalog)previous.nodes.agent.toolNames=['relay_workspace','relay_directory_action'];
 const before=structuredClone(previous);
 const next=await done(f.engine,f.engine.continueRun(first.id,{nodeId:'agent',message:'Continue that local explanation.'}));
 assertOff(next,workerCalls(f.runtime).at(-1));
 if(legacy.name!=='legacy null flags'){
  assert.equal(next.modelHandoff.reason,'chat-controller-policy');
  assert.equal(workerCalls(f.runtime).at(-1).threadId,undefined);
  assert.match(workerCalls(f.runtime).at(-1).prompt,/ORIGINAL_SCOPE_SENTINEL/);
 }
 assert.deepEqual(f.engine.getRun(first.id).directoryActions,before.directoryActions);
 assert.deepEqual(f.engine.getRun(first.id).chatPlanning,before.chatPlanning);
 assert.equal(f.engine.getRun(first.id).nodes.agent.threadId,before.nodes.agent.threadId);
});

test('retry removes a saved planning-only controller and refreshes the provider session',async t=>{
 const f=await fixture(t);
 const first=await done(f.engine,f.engine.startRun({workflow:graph(),input:{task:'ORIGINAL_RETRY_SCOPE: explain the local process.'}}));
 const previous=f.engine.runs.get(first.id);
 previous.status='failed';previous.nodes.agent.status='failed';previous.chatPlanning='on';previous.directoryActions='off';
 const next=await done(f.engine,f.engine.retryRun(first.id));
 assertOff(next,workerCalls(f.runtime).at(-1));
 assert.equal(next.nodeHandoffs.agent.reason,'chat-controller-policy');
 assert.equal(workerCalls(f.runtime).at(-1).threadId,undefined);
 assert.match(workerCalls(f.runtime).at(-1).prompt,/ORIGINAL_RETRY_SCOPE/);
 assert.equal(f.engine.getRun(first.id).chatPlanning,'on');
});

for(const mode of ['on','off','missing'])test('queued '+mode+' modes cannot reuse a retired catalog or discard a richer continuity archive',async t=>{
 const f=await fixture(t);
 const first=await done(f.engine,f.engine.startRun({workflow:graph(),input:{task:'Preserve the original task.'}}));
 const queued=structuredClone(f.engine.runs.get(first.id));
 queued.id=randomUUID();queued.parentRunId=first.id;queued.status='queued';queued.settled=false;queued.startedAt=null;queued.finishedAt=null;queued.output='';queued.events=[];
 delete queued.metadata;
 if(mode==='missing'){delete queued.directoryActions;delete queued.chatPlanning;}
 else {queued.directoryActions=mode;queued.chatPlanning=mode;}
 const content='FULL_HISTORY_SENTINEL: original accepted directions and prior confirmed effect receipt remain available.';
 const hash=createHash('sha256').update(content).digest('hex');
 const archiveDir=path.join(f.dataDir,'context-archives');await mkdir(archiveDir,{recursive:true});
 const archivePath=path.join(archiveDir,hash+'.txt');await writeFile(archivePath,content);
 const handoff={from:'fixture-model',to:'fixture-model',reason:'verified-checkpoint',sourceRunId:first.id,context:content,archivePath,checkpointPath:'retained-checkpoint-provenance',sourceChars:content.length,retainedChars:content.length};
 queued.nodeHandoffs={agent:handoff};
 for(const node of queued.workflow.nodes)queued.nodes[node.id]={status:'queued',output:'',reused:false};
 queued.nodes.agent.resumeThreadId=first.nodes.agent.threadId;
 queued.nodes.agent.resumeToolNames=['relay_workspace','relay_directory_action'];
 const run=await done(f.engine,f.engine.dispatchRun(queued));
 assertOff(run,workerCalls(f.runtime).at(-1));
 assert.equal(workerCalls(f.runtime).at(-1).threadId,undefined);
 assert.equal(run.nodeHandoffs.agent.archivePath,archivePath);
 assert.equal(run.nodeHandoffs.agent.checkpointPath,handoff.checkpointPath);
 assert.equal(run.nodeHandoffs.agent.priorHandoffReason,'verified-checkpoint');
 assert.match(workerCalls(f.runtime).at(-1).prompt,/FULL_HISTORY_SENTINEL/);
 assert.equal(await readFile(archivePath,'utf8'),content);
});

test('execute admission also refreshes retained planning provenance without mode flags',async t=>{
 const f=await fixture(t);
 const first=await done(f.engine,f.engine.startRun({workflow:graph(),input:{task:'ORIGINAL_DIRECT_EXECUTE_SCOPE'} }));
 const queued=structuredClone(f.engine.runs.get(first.id));
 queued.id=randomUUID();queued.parentRunId=first.id;queued.status='queued';queued.settled=false;queued.output='';queued.events=[];
 delete queued.directoryActions;delete queued.chatPlanning;delete queued.metadata;
 for(const node of queued.workflow.nodes)queued.nodes[node.id]={status:'queued',output:'',reused:false};
 queued.nodes.agent.resumeThreadId=first.nodes.agent.threadId;
 queued.nodes.agent.chatPlanningPass={mode:'on',status:'completed'};
 f.engine.runs.set(queued.id,queued);
 await f.engine.execute(queued,new AbortController());queued.settled=true;
 assertOff(queued,workerCalls(f.runtime).at(-1));
 assert.equal(workerCalls(f.runtime).at(-1).threadId,undefined);
 assert.equal(queued.nodeHandoffs.agent.reason,'chat-controller-policy');
 assert.match(workerCalls(f.runtime).at(-1).prompt,/ORIGINAL_DIRECT_EXECUTE_SCOPE/);
});

test('Goal resume and automatic admission retire inherited on modes without changing the saved objective',async t=>{
 const f=await fixture(t,{withGoals:true});
 const objective='Preserve all original local-task directions.';
 const first=await done(f.engine,f.engine.startRun({workflow:graph(),input:{task:objective,goal:{objective,maxTurns:1}}}));
 await f.goals.control(first.id,{action:'pause'});
 const previous=f.engine.runs.get(first.id);previous.directoryActions='on';previous.chatPlanning='on';
 await f.goals.start();
 const resumed=await f.goals.control(first.id,{action:'resume'});
 assert(resumed.run?.id,'resume admitted the authorized saved Goal');
 const run=await done(f.engine,resumed.run);
 assertOff(run,workerCalls(f.runtime).at(-1));
 assert.equal(run.goal.objective,objective);assert(run.goalDispatch);
 assert.equal(run.modelHandoff.reason,'chat-controller-policy');
 await waitFor(async()=>(await f.goals.get(first.id)).status==='budget_exhausted','the explicit single-turn Goal limit');
 assert.equal(workerCalls(f.runtime).length,2);
 assert.equal(f.engine.getRun(first.id).directoryActions,'on','history still records its historical mode');
});

test('production HTTP admission cannot grant the constructor capability',async t=>{
 const root=await mkdtemp(path.join(tmpdir(),'blackice-controller-http-')),runtime=new Runtime();
 const app=await createHarnessServer({runtime,port:0,dataDir:path.join(root,'data'),defaultCwd:root,remoteAccess:false,experimentalChatControllers:true});
 t.after(async()=>{await app.close();await rm(root,{recursive:true,force:true});});
 const base=await app.listen({waitForRemote:false}),home=await fetch(base);
 const cookie=home.headers.get('set-cookie').split(';')[0];await home.arrayBuffer();
 const response=await fetch(base+'/api/runs',{method:'POST',headers:{Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify({
  workflow:graph('renamed_workflow'),experimentalChatControllers:true,input:{task:'Explain a local procedure.',directoryActions:'on',chatPlanning:'on',experimentalChatControllers:true}
 })});
 assert.equal(response.status,201,await response.clone().text());
 const reply=await response.json(),run=await done(app.engine,reply.run||reply);
 assertOff(run,workerCalls(runtime).at(-1));assert.equal(app.engine.experimentalChatControllers,false);
});

test('historical request replay preserves original mode attribution without executing controllers again',async t=>{
 const f=await fixture(t);
 const request={requestId:'historical-controller-request',workflow:graph(),input:{task:'Explain the saved local task.',directoryActions:'on',chatPlanning:'on'}};
 const first=await done(f.engine,f.engine.startRun(request));
 const historical=structuredClone(first);
 historical.directoryActions='on';historical.chatPlanning='on';delete historical.chatControllerPolicy;
 f.engine.runs.delete(first.id);
 f.engine.restoreArchivedRun(historical);
 const count=f.runtime.calls.length,replayed=f.engine.startRun(request);
 assert.equal(replayed.id,first.id);assert.equal(f.runtime.calls.length,count);
 assert.equal(replayed.directoryActions,'on');assert.equal(replayed.chatPlanning,'on');
 assert.equal(replayed.chatControllerPolicy,undefined);
 assert.equal(replayed.metadata.clientRequestHash,historical.metadata.clientRequestHash);
 const next=await done(f.engine,f.engine.continueRun(first.id,{nodeId:'agent',message:'Continue the saved task.'}));
 assertOff(next,workerCalls(f.runtime).at(-1));
 assert.equal(f.engine.getRun(first.id).directoryActions,'on');
});
