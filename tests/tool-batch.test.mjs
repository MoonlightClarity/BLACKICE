import test from 'node:test';
import assert from 'node:assert/strict';
import {BATCH_TOOL,batchToolForCatalog,executeToolBatch} from '../lib/tool-batch.mjs';

const definition=(name,actions)=>({type:'function',name,inputSchema:{type:'object',required:['action','target'],additionalProperties:false,properties:{action:{enum:actions},target:{type:'string'},value:{type:'string'}}}});
const catalog=[definition('relay_workspace',['read','write']),definition('relay_browser',['snapshot','click']),definition('relay_goal',['read','complete','application_history']),definition('relay_credentials',['read'])];
const spec=batchToolForCatalog(catalog);
const step=(id,tool,action,target,extra={})=>({id,tool,arguments:{action,target},...extra});
const ok=data=>({success:true,contentItems:[{type:'inputText',text:JSON.stringify(data)}]});
const decode=r=>JSON.parse(r.contentItems[0].text);
function invoke(steps,options={}){
 const calls=[], receipts=[];
 const promise=executeToolBatch({name:BATCH_TOOL.name,arguments:{steps}},{catalog,definition:spec,
  dispatch:async c=>{calls.push(c);return options.dispatch?options.dispatch(c,calls):ok({path:c.arguments.target,value:'observed',extra:'large ignored text'});},
  onChild:(c,r,o)=>receipts.push({id:c.callId,success:o.success}),...Object.fromEntries(Object.entries(options).filter(([k])=>k!=='dispatch'))});
 return {promise,calls,receipts};
}
test('one model call performs multiple real dispatches, binds observed data, and retains every child receipt',async()=>{
 const {promise,calls,receipts}=invoke([
  step('read','relay_workspace','read','one',{pick:['/path']}),
  step('dependent','relay_workspace','write',{$from:'read',pointer:'/path'}),
  step('inspect','relay_browser','snapshot','two'),
 ]);
 const result=await promise, body=decode(result);
 assert.equal(result.success,true);assert.equal(body.completed,true);
 assert.deepEqual(calls.map(c=>[c.name,c.arguments.target]),[['relay_workspace','one'],['relay_workspace','one'],['relay_browser','two']]);
 assert.deepEqual(body.steps[0].selected,{'/path':'one'});
 assert.equal(new Set(calls.map(c=>c.callId)).size,3);
 assert.deepEqual(receipts.map(r=>r.id),calls.map(c=>c.callId));
});
test('not attached tools and duplicate IDs are rejected before dispatch',async()=>{
 for(const steps of [
  [step('a','relay_workspace','read','x'),step('b','relay_credentials','read','x')],
  [step('a','relay_workspace','read','x'),step('a','relay_workspace','read','y')],
  [step('a','relay_workspace','read','x'),step('b','relay_goal','complete','x')]
 ]){
  const {promise,calls}=invoke(steps);assert.equal((await promise).success,false);assert.equal(calls.length,0);
 }
});
test('resolved arguments are checked against the same attached child schema',async()=>{
 const {promise,calls}=invoke([step('read','relay_workspace','read','one'),step('bad','relay_workspace','write',{$from:'read',pointer:''}),step('next','relay_browser','snapshot','three')]);
 const r=decode(await promise);
 assert.equal(calls.length,1);assert.deepEqual(r.remaining,['bad','next']);assert.equal(r.code,'BATCH_ARGUMENTS_INVALID');
});
test('stop, deadline, steering, and failed effect leave explicit unexecuted remainder',async()=>{
 const controller=new AbortController();
 const steps=[step('first','relay_workspace','write','one'),step('second','relay_workspace','write','two'),step('third','relay_browser','snapshot','three')];
 for(const scenario of ['abort','deadline','failed','unknown','throw']){
  let admissions=0;
  const {promise,calls,receipts}=invoke(steps,{signal:scenario==='abort'?controller.signal:undefined,
   admit:()=>{if(scenario==='deadline'&&admissions++>0)throw Object.assign(Error('Deadline'),{code:'GOAL_DEADLINE_EXPIRED'});},
   dispatch:async c=>{
    if(scenario==='abort')controller.abort();
    if(scenario==='failed')return {success:false,code:'BROWSER_REF_STALE',actionDispatched:false,contentItems:[]};
    if(scenario==='unknown')return {...ok({operationOutcome:'unknown'}),operationOutcome:'unknown'};
    if(scenario==='throw')throw Error('Lost acknowledgment');
    return ok({path:c.arguments.target});
   }});
  const result=await promise,body=decode(result);
  assert.equal(result.success,false,scenario);assert.equal(calls.length,1,scenario);
  assert.equal(receipts.length,1);assert.deepEqual(body.remaining,['second','third']);
  if(scenario==='throw')assert.equal(Object.hasOwn(body.steps[0],'actionDispatched'),false);
 }
});
test('missing and prototype paths fail closed without another child action',async()=>{
 for(const pointer of ['/missing','/constructor','/bad~2']){
  const {promise,calls}=invoke([step('a','relay_workspace','read','one'),step('b','relay_workspace','write',{$from:'a',pointer})]);
  const result=await promise;assert.equal(result.success,false);assert.ok(calls.length<=1);
 }
});
test('workspace exit failure and non-text observations are not treated as completed batch',async()=>{
 for(const output of [ok({exitCode:2}),{success:true,contentItems:[{type:'inputImage',imageUrl:'data:image/png;base64,AAAA'}]}]){
  const {promise,calls}=invoke([step('a','relay_workspace','read','one'),step('b','relay_workspace','write','two')],{dispatch:async()=>output});
  const result=await promise;assert.equal(result.success,false);assert.equal(calls.length,1);assert.deepEqual(decode(result).remaining,['b']);
 }
});
test('projecting values reduces the returned context without removing operational receipts',async()=>{
 const result=ok({value:'x'.repeat(150000),path:'small'});
 const full=invoke([step('a','relay_workspace','read','one'),step('b','relay_workspace','read','two')],{dispatch:async()=>result});
 assert.equal(decode(await full.promise).code,'BATCH_RETURN_BOUNDARY');
 const projected=invoke([step('a','relay_workspace','read','one',{pick:['/path']}),step('b','relay_workspace','read','two',{pick:['/path']})],{dispatch:async()=>result});
 const data=await projected.promise;assert.equal(data.success,true);assert.ok(data.contentItems[0].text.length<1000);assert.equal(projected.calls.length,2);
});


test('actionless tool schemas remain usable and invalid literal steps are rejected before writes',async()=>{
 const find={type:'function',name:'relay_find_files',inputSchema:{type:'object',required:['query'],additionalProperties:false,properties:{query:{type:'string'}}}};
 const c=[...catalog,find],d=batchToolForCatalog(c);
 const seen=[];
 const run=steps=>executeToolBatch({arguments:{steps}},{catalog:c,definition:d,dispatch:async call=>{seen.push(call);return ok({items:[]});}});
 assert.equal((await run([{id:'find',tool:'relay_find_files',arguments:{query:'file.txt'}}])).success,true);
 assert.equal(seen.length,1);
 const bad=await run([step('write','relay_workspace','write','one'),step('invalid','relay_workspace','read',3)]);
 assert.equal(bad.success,false);assert.equal(seen.length,1);
});

test('image payloads are delivered to the model when a visual decision interrupts the batch',async()=>{
 const image={type:'inputImage',imageUrl:'data:image/png;base64,AAAA'};
 const {promise,calls}=invoke([step('a','relay_browser','snapshot','one'),step('b','relay_workspace','write','two')],{dispatch:async()=>({success:true,contentItems:[image]})});
 const r=await promise;
 assert.equal(calls.length,1);assert.deepEqual(r.contentItems[1],image);
 assert.deepEqual(decode(r).remaining,['b']);
});
