import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chatGPTStartChatTool } from '../lib/chatgpt-start-chat.mjs';
import { DirectExecutionAPI } from '../lib/direct-execution-api.mjs';
import { submitChat } from '../public/next/chat/send.mjs';
import { projectFamily } from '../public/next/chat/reader-model.mjs';
import { createChatFrame } from '../public/next/chat/render.mjs';
import { createTurnReceiptsInspector } from '../public/next/chat/turn-receipts-inspector.mjs';
import { planningDOM } from './fixture-planning-dom.mjs';

const client = { id:'debug-entry-fixture', kind:'chatgpt', scopes:['read'] };
const task = 'apply to jobs';
const goal = { objective:task, deadlineAt:'2099-01-01T16:30:00.000Z' };
const prior = (changes={}) => ({
  id:'previous', taskId:'task', status:'completed', settled:true,
  workflow:{nodes:[{id:'agent',type:'agent'}]}, nodes:{agent:{status:'completed'}},
  ...changes,
});
const tick = () => new Promise(resolve => setTimeout(resolve,0));
async function until(check) {
  const end=Date.now()+2000;
  while(!check()&&Date.now()<end)await tick();
  assert.ok(check(),'Expected bounded asynchronous fixture to settle.');
}
async function settledJob(api,id) {
  const end=Date.now()+5000;
  while(Date.now()<end){const job=await api.getJob(id,client);if(job.settled)return job;await tick();}
  assert.fail('Direct debug launch did not settle.');
}

test('direct launch forwards only the explicit Boolean while preserving message, Goal, attachments and workflow',async()=>{
  const starts=[];
  const engine={startRun:value=>{starts.push(value);return{id:'run-'+starts.length,status:'queued',debugTrace:value.input.debugTrace===true};}};
  const tool=chatGPTStartChatTool({engine,defaultCwd:tmpdir()});
  assert.equal(tool.definition.inputSchema.properties.debugTrace?.type,'boolean');
  for(const [i,choice]of [undefined,false,true].entries()){
    const args={requestId:'debug-'+i,message:task,planningMode:'off',directoryMode:'off',
      goal:{deadlineAt:goal.deadlineAt},context:{preset:'extended'},...(choice===undefined?{}:{debugTrace:choice})};
    const saved=structuredClone(args),durable=tool.durableArguments(args);
    const result=JSON.parse((await tool.execute(args,{client})).contentItems[0].text);
    const request=starts.at(-1);
    assert.deepEqual(args,saved);
    assert.equal(request.input.task,task);
    assert.equal(request.input.goal.objective,task);
    assert.equal(request.input.goal.deadlineAt,goal.deadlineAt);
    assert.deepEqual(request.input.attachmentIds,[]);
    assert.equal(Object.hasOwn(request.workflow.settings,'debugTrace'),false);
    assert.equal(Object.hasOwn(request.input,'debugTrace'),choice!==undefined);
    assert.equal(Object.hasOwn(durable,'debugTrace'),choice!==undefined);
    if(choice!==undefined){assert.equal(request.input.debugTrace,choice);assert.equal(durable.debugTrace,choice);}
    assert.equal(result.debugTrace,choice===true);
    assert.equal(result.completed,false);
  }
});

test('invalid direct debug settings fail before attachment import or model admission',async()=>{
  let imports=0,starts=0;
  const attachments={init:async()=>{imports++;},importPath:async()=>{imports++;return{id:'file_'+'a'.repeat(32)};},importBytes:async()=>{imports++;return{id:'file_'+'a'.repeat(32)};},validateIds:ids=>ids};
  const tool=chatGPTStartChatTool({engine:{startRun(){starts++;return{id:'unexpected',status:'queued'};}},attachments,defaultCwd:tmpdir()});
  for(const debugTrace of ['true','false',0,1,null,{}]){
    await assert.rejects(tool.execute({requestId:'invalid-debug',message:task,debugTrace,attachmentPaths:['unused.pdf']},{client}),/Debug trace|debugTrace/);
  }
  assert.equal(imports,0);
  assert.equal(starts,0);
});

test('the real direct API admits debug once, preserves its value, and detects conflicting replay',async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'debug-entry-')),cwd=path.join(root,'workspace');await mkdir(cwd);
  const starts=[],engine={startRun:value=>{starts.push(value);return{id:'debug-run',status:'queued',debugTrace:value.input.debugTrace===true};}};
  const api=await new DirectExecutionAPI({dataDir:path.join(root,'profile'),allowedRoot:cwd,
    additionalTools:[chatGPTStartChatTool({engine,defaultCwd:cwd})]}).init();
  t.after(async()=>{await api.close();await rm(root,{recursive:true,force:true});});
  const args={requestId:'debug-exact-once',message:task,planningMode:'off',debugTrace:true};
  const first=await api.call('blackice_start_chat',args,client);
  assert.equal((await settledJob(api,first.jobId)).status,'succeeded');
  assert.equal(starts[0].input.debugTrace,true);
  assert.equal((await api.call('blackice_start_chat',args,client)).jobId,first.jobId);
  await assert.rejects(api.call('blackice_start_chat',{...args,debugTrace:false},client),{code:'DIRECT_REQUEST_CONFLICT'});
  for(const [i,debugTrace]of ['on',null,1].entries())
    await assert.rejects(api.call('blackice_start_chat',{requestId:'invalid-'+i,message:task,debugTrace},client),{code:'DIRECT_REQUEST_INVALID'});
  assert.equal(starts.length,1);
});

test('Chat sends debug separately from literal task and Goal, including explicit false on continuation',async()=>{
  const calls=[],api=async(...args)=>{calls.push(args);return args[0]==='/api/workflows'?{workflow:args[2]}:{run:{id:'new'}};};
  await submitChat({api,runs:[],task,cwd:'C:/fixture',goal,debugTrace:true});
  const first=calls.at(-1)[2];
  assert.equal(first.input.debugTrace,true);
  assert.equal(first.input.task,task);
  assert.deepEqual(first.input.goal,goal);
  assert.equal(Object.hasOwn(first.workflow.settings,'debugTrace'),false);
  calls.length=0;
  await submitChat({api,runs:[prior({debugTrace:true})],task:'Continue',debugTrace:false});
  assert.equal(calls[0][0],'/api/runs/previous/continue');
  assert.equal(calls[0][2].debugTrace,false);
  calls.length=0;
  await submitChat({api,runs:[prior({debugTrace:true})],task:'Continue'});
  assert.equal(Object.hasOwn(calls[0][2],'debugTrace'),false,'Omission leaves inheritance to the host.');
});

test('debug defaults do not leak into new tasks or live direction; invalid values never write',async()=>{
  const calls=[],api=async(...args)=>{calls.push(args);return {id:'saved',accepted:true,run:{id:'new'}};};
  await submitChat({api,runs:[],task,cwd:'C:/fixture'});
  assert.equal(Object.hasOwn(calls.at(-1)[2].input,'debugTrace'),false);
  calls.length=0;
  await submitChat({api,runs:[prior({status:'running',settled:false,nodes:{agent:{status:'running',threadId:'thread',turnId:'turn'}}})],task:'Keep going',debugTrace:true});
  assert.equal(calls[0][0],'/api/runs/previous/steer');
  assert.deepEqual(calls[0][2],{nodeId:'agent',message:'Keep going'});
  for(const debugTrace of ['on',0,null])
    await assert.rejects(submitChat({api:()=>assert.fail('Invalid debug setting must not write.'),runs:[],task,cwd:'C:/fixture',debugTrace}),/Debug trace|debugTrace/);
});

test('the compact control defaults Off and the reader preserves only an actual Boolean',t=>{
  const dom=planningDOM(t),view=createChatFrame(dom.mount);
  assert.ok(view.debugTrace);
  assert.equal(view.debugTrace.id,'next-chat-debug-trace');
  assert.equal(view.debugTrace.value,'off');
  assert.equal(view.debugTrace.getAttribute('aria-label'),'Capture deep diagnostics for the next response');
  assert.ok(dom.mount.querySelector('.next-chat-advanced-diagnostics'),'Advanced contains opt-in deep diagnostics');
  for(const value of [undefined,false,true,'true']){
    const family=projectFamily({runs:[{id:'r',taskId:'r',nodes:{},debugTrace:value}]});
    assert.equal(family.runs[0].debugTrace,value===true);
  }
});

function receiptFixture(t,{debugTrace=true,fetchTrace}={}){
  const dom=planningDOM(t),downloads=[],blobs=[];
  dom.document.defaultView=globalThis.window;
  dom.document.defaultView.fetch=fetchTrace||(async()=>new Response('{"type":"manifest","coverage":{"complete":false}}\n',{headers:{'Content-Type':'application/x-ndjson'}}));
  Object.getPrototypeOf(dom.mount).click=function(){if(this.tagName==='A')downloads.push({href:this.href,filename:this.download});};
  t.mock.method(URL,'createObjectURL',blob=>{blobs.push(blob);return 'blob:debug-'+blobs.length;});
  t.mock.method(URL,'revokeObjectURL',()=>{});
  let rows=[{id:'first',taskId:'task',debugTrace}];
  const ui=createTurnReceiptsInspector({frame:dom.mount,getRuns:()=>rows,api:async path=>{
    const id=/conversations\/([^/]+)/.exec(path)[1];return{runId:id,taskId:'task',depth:'maximal',terminal:{},receipts:[],actions:[],revision:'r',nextOffset:null,coverage:{reason:'Retained receipts',receiptAvailability:'recorded'}};
  }});
  t.after(()=>ui.destroy());
  return{dom,ui,downloads,blobs,setRows:value=>{rows=value;},button:()=>dom.mount.querySelector('[data-debug-trace-download]')};
}

test('debug export downloads the selected persisted run separately from the existing Maximal JSON',async t=>{
  const requested=[],f=receiptFixture(t,{fetchTrace:async(path,options)=>{requested.push({path,signal:options.signal});return new Response('{"type":"manifest","coverage":{"complete":false}}\n',{headers:{'Content-Type':'application/x-ndjson; charset=utf-8'}});}});
  await f.ui.open();
  assert.equal(f.button().hidden,false);
  await f.button().dispatch('click');
  await until(()=>f.downloads.length===1);
  assert.equal(requested[0].path,'/api/runs/first/debug-trace');
  assert.equal(f.downloads[0].filename,'blackice-debug-trace-first.jsonl');
  assert.match(await f.blobs[0].text(),/"complete":false/);
  assert.ok(f.dom.mount.querySelectorAll('button').some(b=>b.textContent==='Download trace JSON'));
});

test('debug download is absent for ordinary runs and export errors are visible without a false download',async t=>{
  const f=receiptFixture(t,{debugTrace:false,fetchTrace:async()=>new Response(JSON.stringify({error:'No debug trace was retained for this run.'}),{status:404,headers:{'Content-Type':'application/json'}})});
  await f.ui.open();assert.equal(f.button().hidden,true);
  f.setRows([{id:'first',taskId:'task',debugTrace:true}]);await f.ui.open();assert.equal(f.button().hidden,false);
  await f.button().dispatch('click');
  await until(()=>f.dom.mount.textContent.includes('No debug trace was retained'));
  assert.equal(f.downloads.length,0);
});

test('unexpected export content is rejected and changing selected runs cancels an in-flight debug download',async t=>{
  let resolve,requestSignal;
  const f=receiptFixture(t,{fetchTrace:async(_path,options)=>{requestSignal=options.signal;return new Promise(r=>{resolve=r;});}});
  await f.ui.open();await f.button().dispatch('click');await until(()=>Boolean(resolve));
  f.setRows([{id:'second',taskId:'task',debugTrace:true}]);f.ui.refresh('second');
  assert.equal(requestSignal.aborted,true);
  resolve(new Response('{"type":"manifest"}\n',{headers:{'Content-Type':'application/x-ndjson'}}));await tick();await tick();
  assert.equal(f.downloads.length,0);
  f.dom.document.defaultView.fetch=async()=>new Response('<html>not a trace</html>',{headers:{'Content-Type':'text/html'}});
  await f.ui.open();await f.button().dispatch('click');
  await until(()=>/NDJSON|unexpected|Unexpected/.test(f.dom.mount.textContent));
  assert.equal(f.downloads.length,0);
});
