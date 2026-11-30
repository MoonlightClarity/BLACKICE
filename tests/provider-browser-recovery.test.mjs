import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {BrowserWorkspace,createBrowserToolHandler} from '../lib/browser.mjs';
import {ProviderRuntime} from '../lib/providers.mjs';
import {createToolFailureHistory,retainToolFailureHistory,archivedToolFailureHistory} from '../public/next/chat/tool-failure.mjs';
import {searchTaskFailures} from '../lib/run-activity-view.mjs';

const owner={taskId:'provider-recovery-task',runId:'first-turn',nodeId:'agent'};
const basis='host-bound-corrected-call';
const proof={version:1,matchBasis:basis,recoveredCallIds:['failed-input']};
const content=text=>[{type:'inputText',text:typeof text==='string'?text:JSON.stringify(text)}];
const body=result=>JSON.parse(result.contentItems[0].text);
const stamp=n=>new Date(Date.UTC(2026,10,29,23,30,n)).toISOString();

/** Real executeTool, emitRun and safe methods, without creating a provider account
 * or starting an inference request. Only the attached browser driver is a fixture. */
function provider(onToolCall,{tool='relay_browser',runId='first-turn',onResult=()=>{}}={}){
 const runtime=Object.create(ProviderRuntime.prototype);
 EventEmitter.call(runtime);runtime.store={redact:value=>value};
 const events=[];
 const state={record:{id:'thread-fixture'},turnId:runId,controller:new AbortController(),
  config:{type:'compatible',preset:'custom'},tools:[{wireName:tool,name:tool}],
  onToolCall,toolCalls:new Set(),onEvent:event=>{events.push(event);if(event.type==='tool.result')onResult(event);}};
 return {events,state,execute:(id,args)=>runtime.executeTool(state,{id,name:tool,arguments:JSON.stringify(args)})};
}

test('actual browser correction crosses provider filtering and survives an archived continuation',async t=>{
 const calls=[],tab={tabId:'one',url:'https://provider-fixture.test/form',documentId:'one:1',contained:true,owner};
 const driver={status:()=>({available:true,contained:true,activeTab:'one',tabs:[tab]}),perform:async args=>{
  calls.push(args);
  return args.action==='type'?{tabId:'one',url:tab.url,documentId:tab.documentId,receipt:{typed:true,characters:args.text.length}}
   :{tabId:'one',url:tab.url,documentId:tab.documentId,frames:[{frame:'main',observation:'content-observed',elements:[{ref:'field',tag:'input',type:'text',name:'Name'}]}]};
 }};
 const browser=new BrowserWorkspace({driver});t.after(()=>browser.close());
 let first=createToolFailureHistory(),next=createToolFailureHistory(),clock=0;
 const initial=provider(createBrowserToolHandler({browser,owner}),{onResult:data=>{
  first=retainToolFailureHistory(first,{at:stamp(++clock),nodeId:owner.nodeId,runId:'first-turn',data});
 }});
 assert.equal((await initial.execute('focus-input',{action:'click',browser:'relay',tabId:'one',ref:'field'})).success,true);
 const original={action:'type',browser:'relay',tabId:'one',text:'PRIVATE_PROVIDER_INPUT',expectedUrl:tab.url,expectedDocumentId:tab.documentId};
 const refusal=await initial.execute('failed-input',original);
 assert.equal(refusal.success,false);assert.equal(refusal.actionDispatched,false);
 assert.equal(calls.filter(call=>call.action==='type').length,0);
 assert.doesNotMatch(JSON.stringify(refusal),/PRIVATE_PROVIDER_INPUT/);
 const correction=body(refusal).recovery.argumentPatch;
 const continued=provider(createBrowserToolHandler({browser,owner:{...owner,runId:'next-turn'}}),{runId:'next-turn',onResult:data=>{
  next=retainToolFailureHistory(next,{at:stamp(++clock),nodeId:owner.nodeId,runId:'next-turn',data});
 }});
 const success=await continued.execute('corrected-input',{...original,...correction});
 assert.equal(success.success,true);assert.equal(calls.filter(call=>call.action==='type').length,1);
 assert.deepEqual(success.browserRecovery,proof,'provider normalization must preserve validated host proof');
 const emitted=continued.events.find(event=>event.type==='tool.result');
 assert.deepEqual(emitted.browserRecovery,proof);
 assert.equal(emitted.callId,'corrected-input');
 assert.equal(continued.state.toolCalls.size,0);
 first=archivedToolFailureHistory(JSON.parse(JSON.stringify(first)));
 next=archivedToolFailureHistory(JSON.parse(JSON.stringify(next)));
 assert.equal(first.total,1);assert.equal(next.total,0);
 assert.equal(next.correctedCallSuccesses.length,1);
 const runs=[['first-turn',first],['next-turn',next]].map(([id,toolFailureHistory])=>({
  id,taskId:owner.taskId,nodes:{agent:{}},events:[],toolFailureHistory,updatedAt:stamp(clock)}));
 const view=searchTaskFailures({rootId:owner.taskId,runs},{distinct:true}),group=JSON.parse(view.items[0].text);
 assert.equal(view.coverage.recordedFailures,1);assert.equal(group.count,1);
 assert.equal(group.followedByMatchingToolSuccess,0);assert.equal(group.withoutRecordedMatchingSuccess,1);
 assert.equal(group.followedByCorrectedCallSuccess,1);assert.equal(group.withoutRecordedRecovery,0);
 assert.doesNotMatch(JSON.stringify([first,next]),/PRIVATE_PROVIDER_INPUT|provider-fixture\.test|obs-/);
});

test('provider keeps the proof allowlist and rejects failed, nested, foreign and malformed metadata',async()=>{
 const cases=[
  {name:'host',result:{success:true,contentItems:content('typed'),browserRecovery:{...proof,privateInput:'MUST_NOT_BE_PERSISTED'}},accept:true},
  {name:'failure',result:{success:false,code:'BROWSER_REOBSERVE_REQUIRED',contentItems:content('failed'),browserRecovery:proof}},
  {name:'page',result:{success:true,contentItems:content({browserRecovery:proof})}},
  {name:'arguments',result:{success:true,contentItems:content('typed')},args:{browserRecovery:proof}},
  {name:'wrong-tool',tool:'relay_workspace',result:{success:true,contentItems:content('done'),browserRecovery:proof}},
  {name:'malformed',result:{success:true,contentItems:content('typed'),browserRecovery:{...proof,matchBasis:'same-tab'}}},
  {name:'too-many',result:{success:true,contentItems:content('typed'),browserRecovery:{...proof,recoveredCallIds:Array.from({length:17},(_,i)=>'call-'+i)}}},
  {name:'inherited',result:Object.assign(Object.create({browserRecovery:proof}),{success:true,contentItems:content('typed')})},
 ];
 for(const fixture of cases){
  const runtime=provider(async()=>fixture.result,{tool:fixture.tool});
  const result=await runtime.execute(fixture.name,{action:'type',...fixture.args});
  const emitted=runtime.events.find(event=>event.type==='tool.result');
  assert.deepEqual(result.browserRecovery,fixture.accept?proof:undefined,fixture.name);
  assert.deepEqual(emitted.browserRecovery,fixture.accept?proof:undefined,fixture.name);
  assert.doesNotMatch(JSON.stringify(emitted),/MUST_NOT_BE_PERSISTED/);
  assert.equal(runtime.state.toolCalls.size,0);
 }
});

test('completed input and its observation failure survive the actual provider path without replay',async t=>{
 const state={effects:0,statusFailure:false};
 const tab={tabId:'one',url:'https://provider-fixture.test/form',documentId:'one:1',contained:true,owner};
 const page=()=>({...tab,frames:[{frame:'main',observation:'content-observed',
  elements:[{ref:'field',tag:'input',type:'text',name:'Name'}],text:'PRIVATE_PAGE_BODY'}]});
 const driver={
  status(){if(state.statusFailure)throw Object.assign(Error('PRIVATE_STATUS_MESSAGE'),{code:'BROWSER_STATUS_UNAVAILABLE'});
   return {available:true,contained:true,activeTab:'one',tabs:[tab]};},
  async perform(args){if(args.action!=='click')return page();state.effects++;state.statusFailure=true;
   return {...page(),actionDispatched:true,inputDispatched:true};}
 };
 const browser=new BrowserWorkspace({driver});t.after(async()=>{state.statusFailure=false;await browser.close();});
 const runtime=provider(createBrowserToolHandler({browser,owner}));
 const args={action:'click',browser:'relay',tabId:'one',ref:'field'};
 const result=await runtime.execute('completed-input',args);
 const expected={status:'failed',stage:'post-action',code:'BROWSER_STATUS_UNAVAILABLE'};
 assert.equal(result.success,true);assert.deepEqual(result.observation,expected);
 assert.equal(body(result).recovery.replayOriginal,false);
 assert.deepEqual(body(result).recovery.nextCall,{action:'snapshot',browser:'relay',tabId:'one'});
 const event=runtime.events.find(value=>value.type==='tool.result'&&value.callId==='completed-input');
 const saved=JSON.parse(JSON.stringify(event));
 assert.equal(saved.success,true);assert.equal(saved.status,'completed');assert.deepEqual(saved.observation,expected);
 assert.equal(saved.actionDispatched,true);assert.equal(saved.inputDispatched,true);
 assert.doesNotMatch(JSON.stringify([result,saved]),/PRIVATE_PAGE_BODY|PRIVATE_STATUS_MESSAGE/);
 state.statusFailure=false;
 const repeated=await runtime.execute('repeat-probe',args);
 assert.equal(repeated.code,'BROWSER_REOBSERVE_REQUIRED');assert.equal(state.effects,1);
 const observed=await runtime.execute('read-recovery',{action:'snapshot',browser:'relay',tabId:'one'});
 assert.equal(observed.success,true);assert.match(body(observed).observationReceipt,/^obs-/);
 assert.equal(state.effects,1);assert.equal(runtime.state.toolCalls.size,0);
 assert.deepEqual(saved.observation,expected,'recovery preserves the original observation diagnostic');
 assert.equal(runtime.events.find(value=>value.type==='tool.result'&&value.callId==='read-recovery').observation,undefined);
});

test('provider preserves only bounded host observation metadata independently of action failure',async()=>{
 const observation={status:'failed',stage:'post-action',code:'BROWSER_STATUS_UNAVAILABLE'};
 const cases=[
  {name:'host',result:{success:true,contentItems:content('completed'),observation:{...observation,message:'PRIVATE_DIAGNOSTIC'}},accept:true},
  {name:'failed-input',result:{success:false,code:'BROWSER_FIELD_VALUE_DIFFERENT',contentItems:content('mismatch'),observation},accept:true},
  {name:'page',result:{success:true,contentItems:content({observation})}},
  {name:'arguments',result:{success:true,contentItems:content('completed')},args:{observation}},
  {name:'wrong-tool',tool:'relay_workspace',result:{success:true,contentItems:content('completed'),observation}},
  {name:'malformed',result:{success:true,contentItems:content('completed'),observation:{...observation,stage:'unknown'}}},
  {name:'inherited',result:Object.assign(Object.create({observation}),{success:true,contentItems:content('completed')})}
 ];
 for(const fixture of cases){
  const runtime=provider(async()=>fixture.result,{tool:fixture.tool});
  const result=await runtime.execute(fixture.name,{action:'click',...fixture.args});
  const event=runtime.events.find(value=>value.type==='tool.result');
  assert.equal(result.success,fixture.result.success);assert.equal(event.success,fixture.result.success);
  assert.deepEqual(result.observation,fixture.accept?observation:undefined,fixture.name);
  assert.deepEqual(event.observation,fixture.accept?observation:undefined,fixture.name);
  if(!fixture.result.success)assert.equal(event.code,'BROWSER_FIELD_VALUE_DIFFERENT');
  assert.doesNotMatch(JSON.stringify(event),/PRIVATE_DIAGNOSTIC/);
 }
});
