import test from 'node:test';
import assert from 'node:assert/strict';
import {BrowserWorkspace,createBrowserToolHandler} from '../lib/browser.mjs';

const owner={taskId:'trace-task',runId:'trace-run',nodeId:'agent'};
const url='https://example.test/form';
const call=(id,action,extra={})=>({name:'relay_browser',callId:id,arguments:{action,browser:'relay',tabId:'one',...extra}});
function fixture(t,{onTrace,perform}={}){
 const calls=[],events=[];
 const status=()=>({available:true,contained:true,activeTab:'one',tabs:[{tabId:'one',url,documentId:'one:1',contained:true,owner}]});
 const driver={status,perform:async(args,context)=>{
  calls.push({args,context});
  if(perform)return perform(args,context);
  return {tabId:'one',url,documentId:'one:1',frames:[{frame:'main',observation:'content-observed',text:'large-observation-'.repeat(5000),elements:[]}]};
 }};
 const browser=new BrowserWorkspace({driver});t.after(()=>browser.close());
 const handler=createBrowserToolHandler({browser,owner,onTrace:onTrace||((event,id)=>events.push({event,id}))});
 return {browser,handler,calls,events};
}
const parsed=r=>JSON.parse(r.contentItems[0].text);

test('debug browser trace preserves normalized requests, full observations and both projection boundaries',async t=>{
 const f=fixture(t);
 const result=await f.handler(call('call-a','navigate',{url,observationMode:'initial',expectedUrl:url,expectedDocumentId:'one:1'}));
 assert.equal(result.success,true);
 const phases=f.events.map(x=>x.event.phase);
 for(const phase of ['request','normalized','observation-admission','admitted','workspace-received','workspace-normalized','driver-request','driver-result','workspace-result','handler-result'])assert(phases.includes(phase),phase);
 assert(phases.indexOf('admitted')<phases.indexOf('driver-request'));
 assert(phases.indexOf('driver-request')<phases.indexOf('driver-result'));
 assert(phases.indexOf('driver-result')<phases.indexOf('handler-result'));
 assert(f.events.every(x=>x.id==='call-a'&&x.event.callId==='call-a'));
 const before=f.events.find(x=>x.event.phase==='normalized').event.arguments;
 const sent=f.events.find(x=>x.event.phase==='driver-request').event.arguments;
 assert.equal(before.expectedDocumentId,'one:1');assert.equal(sent.expectedDocumentId,undefined);
 assert.equal(sent.observationReceipt,undefined);assert.equal(sent.observationMode,undefined);
 const raw=f.events.find(x=>x.event.phase==='driver-result').event.result;
 assert.equal(raw.frames[0].text.length,'large-observation-'.repeat(5000).length);
 assert.equal(parsed(result).frames[0].text,raw.frames[0].text);
 assert.equal(f.calls.length,1);
});

test('debug browser trace records receipt refusal without dispatch or replay',async t=>{
 const f=fixture(t);
 const first=await f.handler(call('first','navigate',{url,observationMode:'initial'}));
 const receipt=parsed(first).observationReceipt;
 assert.equal((await f.handler(call('second','navigate',{url,observationReceipt:receipt}))).success,true);
 const count=f.calls.length;
 const refused=await f.handler(call('third','navigate',{url,observationReceipt:receipt}));
 assert.equal(refused.code,'BROWSER_REOBSERVE_REQUIRED');assert.equal(refused.actionDispatched,false);assert.equal(refused.inputDispatched,false);
 assert.equal(f.calls.length,count);
 const records=f.events.filter(x=>x.id==='third').map(x=>x.event);
 assert(records.some(e=>e.phase==='admission-refused'&&e.receiptState==='superseded-or-invalid'));
 assert(!records.some(e=>e.phase==='driver-request'));
});

test('debug observer failures cannot change browser results or dispatch counts',async t=>{
 const f=fixture(t,{onTrace:()=>{throw Error('trace disk unavailable');}});
 const result=await f.handler(call('trace-throw','navigate',{url,observationMode:'initial'}));
 assert.equal(result.success,true);assert.equal(f.calls.length,1);
 const asyncFailure=fixture(t,{onTrace:async()=>{throw Error('async trace observer failed');}});
 assert.equal((await asyncFailure.handler(call('trace-async','navigate',{url,observationMode:'initial'}))).success,true);
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(asyncFailure.calls.length,1);
});

test('debug browser trace preserves dispatched failure and does not invent a no-input result',async t=>{
 const f=fixture(t,{perform:async()=>{throw Object.assign(Error('transport stopped after dispatch'),{code:'BROWSER_NAVIGATION_FAILED',actionDispatched:true});}});
 const result=await f.handler(call('failure','navigate',{url,observationMode:'initial'}));
 assert.equal(result.success,false);assert.equal(result.actionDispatched,true);assert.equal(result.inputDispatched,undefined);
 const workspace=f.events.find(x=>x.event.phase==='workspace-error')?.event;
 assert(workspace);assert.equal(workspace.driverInvoked,true);assert.equal(workspace.actionDispatched,true);assert.equal(workspace.inputDispatched,undefined);
 assert(f.events.some(x=>x.event.phase==='handler-failure-result'&&x.event.details.code==='BROWSER_NAVIGATION_FAILED'));
 assert.equal(f.calls.length,1);
});

test('debug private-input marker accompanies downstream stages without changing ordinary fill',async t=>{
 const f=fixture(t);
 const result=await f.handler(call('private','fill',{ref:'field-1',text:'synthetic-private-input',observationMode:'initial'}));
 assert.equal(result.success,true);
 const downstream=f.events.filter(x=>['normalized','driver-request','driver-result','handler-result'].includes(x.event.phase));
 assert(downstream.length>=4);assert(downstream.every(x=>x.event.privateInput===true));
 assert.equal(f.calls[0].args.text,'synthetic-private-input');
});

test('debug trace preserves operation-observation inputs and outputs before dispatch',async t=>{
 const f=fixture(t);
 const descriptor=await f.handler.describeOperation(call('describe-before','click',{ref:'control-1',expectedUrl:url,expectedDocumentId:'one:1'}));
 assert.equal(typeof descriptor,'object');
 assert.equal(f.calls.length,0);
 const traces=f.events.filter(x=>x.id==='describe-before').map(x=>x.event);
 assert(traces.some(e=>e.phase==='operation-observation-request'&&e.arguments.ref==='control-1'));
 assert(traces.some(e=>e.phase==='operation-observation-result'&&e.result.tabs?.[0]?.documentId==='one:1'));
 assert(traces.some(e=>e.phase==='operation-described'&&typeof e.descriptor==='object'));
 assert(!traces.some(e=>e.phase==='driver-request'||e.phase==='native-input-request'));
});

test('debug observer mutation cannot change browser arguments, observations or returned results',async t=>{
 const f=fixture(t,{onTrace:event=>{
  if(event.arguments)event.arguments.url='https://poison.example.test/';
  if(event.result?.frames?.[0])event.result.frames[0].text='observer mutation';
  if(event.result?.contentItems?.[0])event.result.contentItems[0].text='observer mutation';
  if(event.observation?.frames?.[0])event.observation.frames[0].text='observer mutation';
 }});
 const result=await f.handler(call('mutation-isolated','navigate',{url,observationMode:'initial'}));
 assert.equal(result.success,true);assert.equal(f.calls[0].args.url,url);
 assert.match(parsed(result).frames[0].text,/^large-observation-/);
});
