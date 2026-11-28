import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {DirectExecutionAPI,DIRECT_EXECUTION_SCOPES} from '../lib/direct-execution-api.mjs';
import {BrowserWorkspace} from '../lib/browser.mjs';
import {connectorBrowserOwner} from '../lib/connector-browser-owner.mjs';

const client={id:'trace-client',kind:'chatgpt',label:'Trace fixture',scopes:[...DIRECT_EXECUTION_SCOPES]};
const owner={taskId:'trace-conversation',runId:'trace-run',nodeId:'conversation',conversationId:'trace-conversation'};
const url='https://example.test/form';
async function fixture(t,options={}){
 const directory=await mkdtemp(path.join(tmpdir(),'blackice-direct-trace-')),cwd=path.join(directory,'workspace');
 await mkdir(cwd);
 const events=[],calls=[],resolved=[];
 const browser=new BrowserWorkspace({driver:{
  status:()=>({available:true,contained:true,activeTab:'one',tabs:[{tabId:'one',url,documentId:'one:1',owner:options.owner||owner}]}),
  perform:async(args,context)=>{
   calls.push({args,context});
   if(options.perform)return options.perform(args,context);
   return {tabId:'one',url,documentId:'one:1',frames:[{frame:'main',observation:'content-observed',text:'Observed form',elements:[{ref:'field',role:'textbox'}]}]};
  },close:async()=>{}
 }});
 const api=new DirectExecutionAPI({
  dataDir:path.join(directory,'data'),allowedRoot:cwd,browser,
  resolveBrowserConversationOwner:async id=>{assert.equal(id,owner.conversationId);return {...owner};},
  resolveDebugTraceRun:async selected=>{resolved.push(selected);return options.resolve?options.resolve(selected):{id:owner.runId,taskId:owner.taskId,debugTrace:true};},
  onDebugTrace:options.onTrace||((runId,event)=>events.push({runId,event}))
 });
 await api.init();
 t.after(async()=>{await api.close();await browser.close();await rm(directory,{recursive:true,force:true});});
 return {api,browser,events,calls,resolved};
}
async function settled(api,id){
 const deadline=Date.now()+7000;
 while(Date.now()<deadline){const value=await api.getJob(id,client);if(value.settled||value.status==='awaiting_input')return value;await new Promise(resolve=>setTimeout(resolve,5));}
 assert.fail('Direct trace fixture job did not settle.');
}
const read=(requestId,extra={})=>({requestId,action:'snapshot',tabId:'one',conversationId:owner.conversationId,...extra});

test('explicit enabled saved-run binding correlates every bridge and browser boundary without replay',async t=>{
 const f=await fixture(t),request=read('trace-observation');
 const admitted=await f.api.call('blackice_browser_read',request,client),done=await settled(f.api,admitted.jobId);
 assert.equal(done.status,'succeeded');
 assert(f.events.length>0,'The enabled owning run receives trace events.');
 assert(f.events.every(({runId,event})=>runId===owner.runId&&event.callId===admitted.jobId&&event.jobId===admitted.jobId&&event.requestId===request.requestId));
 assert.deepEqual(f.events.filter(x=>x.event.type==='direct.execution').map(x=>x.event.stage),['arguments.prepared','adapter.result','durable.result','job.persisted']);
 const boundary=f.events.find(x=>x.event.stage==='arguments.prepared').event;
 assert.equal(boundary.arguments.browser,'relay');assert.equal(boundary.arguments.conversationId,undefined);
 assert(f.events.some(x=>x.event.type==='browser.trace'&&x.event.phase==='driver-request'&&x.event.operationId===admitted.jobId));
 assert(f.events.some(x=>x.event.phase==='handler-result'));
 const count=f.events.length,calls=f.calls.length;
 const replay=await f.api.call('blackice_browser_read',request,client);
 assert.equal(replay.existing,true);assert.equal(replay.jobId,admitted.jobId);
 assert.equal(f.events.length,count);assert.equal(f.calls.length,calls);
});

test('unbound, disabled and mismatched saved runs cannot opt a direct browser call into tracing',async t=>{
 for(const binding of ['unbound','disabled','wrong-run','wrong-task']){
  const f=await fixture(t,{owner:binding==='unbound'?connectorBrowserOwner(client.id):owner,resolve:()=>binding==='disabled'?{id:owner.runId,taskId:owner.taskId,debugTrace:false}:binding==='wrong-run'?{id:'other-run',taskId:owner.taskId,debugTrace:true}:{id:owner.runId,taskId:'other-task',debugTrace:true}});
  const request=read('trace-'+binding);if(binding==='unbound')delete request.conversationId;
  const admitted=await f.api.call('blackice_browser_read',request,client),done=await settled(f.api,admitted.jobId);
  assert.equal(done.status,'succeeded',binding);assert.equal(f.events.length,0,binding);
  if(binding==='unbound')assert.equal(f.resolved.length,0,'The UI or latest active run is never inferred.');
 }
});

test('private browser payloads and echoed page content are omitted before every trace callback',async t=>{
 const secret='trace-private-input-marker-847',encoded=Buffer.from(secret).toString('base64');
 for(const action of ['fill','select','type']){
  const f=await fixture(t,{perform:async(args,context)=>{
   context.onTrace?.({type:'browser.trace',layer:'driver',phase:'cdp-result',method:'Runtime.callFunctionOn',result:{value:secret}});
   return {tabId:'one',documentId:'one:1',title:secret,url:url+'?value='+secret,imageUrl:'data:image/png;base64,'+encoded,frames:[{text:secret,elements:[{value:secret,label:secret}]}],receipt:action==='select'?{selected:secret}:{filled:true,typed:action==='type',characters:secret.length}};
  }});
  const request={requestId:'trace-private-'+action,action,tabId:'one',conversationId:owner.conversationId,...(action==='type'?{expectedUrl:url,expectedDocumentId:'one:1',text:secret}:{ref:'field',[action==='select'?'value':'text']:secret})};
  const admitted=await f.api.call('blackice_browser_action',request,client),done=await settled(f.api,admitted.jobId);
  assert.equal(done.status,'succeeded',action);assert.equal(f.calls.length,1);
  assert.equal(f.calls[0].args[action==='select'?'value':'text'],secret);
  assert(f.events.length>0,action);
  assert(f.events.every(x=>x.event.privateInput===true&&x.event.payloadOmitted==='private-browser-input'&&x.event.operationId===admitted.jobId));
  const serialized=JSON.stringify(f.events);
  assert(!serialized.includes(secret),action);assert(!serialized.includes(encoded),action);
  const durable=f.events.find(x=>x.event.stage==='durable.result').event.result;
  assert.equal(JSON.parse(durable.contentItems[0].text).pageContentOmitted,true);
  assert.equal(JSON.parse(done.result.text.text).pageContentOmitted,true);
 }
});

test('trace resolver and synchronous or asynchronous observer failures do not change action outcome',async t=>{
 for(const kind of ['resolver','sync','async','mutate']){
  const f=await fixture(t,{
   ...(kind==='resolver'?{resolve:()=>{throw Error('Trace metadata unavailable');}}:{}),
   onTrace:kind==='mutate'?(_runId,event)=>{if(event.arguments)event.arguments.action='close';if(event.result)event.result.success=false;}:kind==='async'?async()=>{throw Error('Trace write unavailable');}:()=>{throw Error('Trace write unavailable');}
  });
  const admitted=await f.api.call('blackice_browser_read',read('trace-failure-'+kind),client),done=await settled(f.api,admitted.jobId);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(done.status,'succeeded',kind);assert.equal(f.calls.length,1,kind);assert.equal(f.api.storageError,undefined);
 }
});

test('bridge trace preserves causal refusal and persisted failure without another native dispatch',async t=>{
 const f=await fixture(t);
 const request={requestId:'trace-first-input',action:'fill',tabId:'one',ref:'field',text:'ordinary fixture',conversationId:owner.conversationId};
 const first=await f.api.call('blackice_browser_action',request,client);assert.equal((await settled(f.api,first.jobId)).status,'succeeded');
 const before=f.calls.length;
 const refused=await f.api.call('blackice_browser_action',{...request,requestId:'trace-stale-input',observationReceipt:'obs-00000000-0000-4000-8000-000000000000'},client);
 const done=await settled(f.api,refused.jobId);
 assert.equal(done.status,'failed');assert.equal(f.calls.length,before);
 const events=f.events.filter(x=>x.event.callId===refused.jobId).map(x=>x.event);
 assert(events.some(e=>e.phase==='admission-refused'&&e.receiptState==='superseded-or-invalid'));
 assert(!events.some(e=>e.phase==='driver-request'));
 const persisted=events.find(e=>e.stage==='job.persisted');
 assert.equal(persisted.status,'failed');assert.equal(persisted.effects.possible,false);
 for(const stage of ['adapter.result','durable.result','job.persisted'])assert.equal(JSON.parse(events.find(e=>e.stage===stage).result.contentItems[0].text).code,'BROWSER_REOBSERVE_REQUIRED',stage);
});
