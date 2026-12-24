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
test('batch instructions select short operational batches without forcing bulky Goal reports into nesting',()=>{
  assert.match(spec.description,/Prefer small, clearly typed batches/);
  assert.match(spec.description,/report it directly before the next operations batch/);
  assert.match(spec.description,/Proactively execute known multi-step operations/);
});

test('serialized JSON step arrays are validated and run; unparseable or unsafe strings never dispatch',async()=>{
  const calls=[];
  const valid=[step('a','relay_workspace','read','fixture-a'),step('b','relay_workspace','read','fixture-b')];
  const dispatch=async call=>{calls.push(call);return ok({target:call.arguments.target});};
  const invokeSerialized=steps=>executeToolBatch({name:'relay_batch',arguments:{steps}},{catalog,definition:spec,dispatch});
  const accepted=await invokeSerialized(JSON.stringify(valid));
  assert.equal(accepted.success,true,JSON.stringify(accepted));
  assert.deepEqual(calls.map(c=>c.arguments.target),['fixture-a','fixture-b']);
  for(const steps of ['not json','{}','"hello"',JSON.stringify([step('a','relay_workspace','read','fixture'),step('a','relay_workspace','read','again')]),'x'.repeat(120000)]){
    const before=calls.length;
    const result=await invokeSerialized(steps);
    assert.equal(result.success,false);
    assert.equal(calls.length,before,'preflight must never dispatch a malformed serialized array');
  }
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

test('the reproduced goal, agent list, and browser inventory request is admitted as one batch',async()=>{
 const {GOAL_TOOL}=await import('../lib/conversation-goals.mjs');
 const {NATIVE_AGENT_TOOL}=await import('../lib/native-agent-control.mjs');
 const {BROWSER_TOOL}=await import('../lib/browser.mjs');
 const {OPERATIONAL_EFFECT_TOOL}=await import('../lib/operational-receipts.mjs');
 const c=[GOAL_TOOL,NATIVE_AGENT_TOOL,BROWSER_TOOL,OPERATIONAL_EFFECT_TOOL],d=batchToolForCatalog(c);
 const steps=[
  {id:'goal',tool:'relay_goal',arguments:{action:'read'}},
  {id:'queue',tool:'relay_agents',arguments:{action:'list',scope:'all'}},
  {id:'tabs',tool:'relay_browser',arguments:{action:'tabs',browser:'relay'}},
  {id:'effects',tool:'relay_effects',arguments:{action:'list'}}
 ];
 const calls=[];
 const result=await executeToolBatch({arguments:{steps}},{catalog:c,definition:d,dispatch:async call=>{calls.push(call);return ok({observed:true});}});
 assert.equal(result.success,true,JSON.stringify(result));
 assert.deepEqual(calls.map(c=>c.name),steps.map(s=>s.tool));
 assert.equal(decode(result).remaining.length,0);
 for(const [tool,action] of [['relay_agents','start'],['relay_agents','goal'],['relay_effects','reconcile'],['relay_goal','complete']]){
  const before=calls.length;
  const bad=await executeToolBatch({arguments:{steps:[steps[0],{id:'bad',tool,arguments:{action}}]}},{catalog:c,definition:d,dispatch:async call=>{calls.push(call);return ok({});}});
  assert.equal(bad.actionDispatched,false);
  assert.equal(bad.batchValidation.reason,'restricted-action');
  assert.equal(bad.batchValidation.index,1);
  assert.equal(calls.length,before);
 }
});
test('batch failures identify the rejected step and do not echo unknown keys or private argument values',async()=>{
 const {GOAL_TOOL}=await import('../lib/conversation-goals.mjs');
 const {toolResultEvent}=await import('../lib/tool-outcomes.mjs');
 const c=[...catalog.filter(t=>t.name!=='relay_goal'),GOAL_TOOL],d=batchToolForCatalog(c);
 const cases=[
  [{id:'one',tool:'relay_credentials',arguments:{action:'read'}},'unavailable-tool'],
  [{id:'one',tool:'relay_goal',arguments:{action:'application_history',urls:'PRIVATE_URLS',PRIVATE_KEY:'PRIVATE_VALUE'}},'child-schema'],
  [{id:'1',tool:'relay_goal',arguments:{action:'read'}},'invalid-id'],
  [{id:'one',tool:'relay_goal',args:{action:'read'}},'invalid-arguments']
 ];
 for(const [s,reason] of cases){
  const call={name:'relay_batch',arguments:{steps:[step('write','relay_workspace','write','x'),s]}};
  const bad=await executeToolBatch(call,{catalog:c,definition:d,dispatch:()=>assert.fail('Preflight rejection dispatched a child')});
  assert.equal(bad.actionDispatched,false);assert.equal(bad.batchValidation.index,1);
  assert.equal(bad.batchValidation.reason,reason);
  const event=toolResultEvent(call,bad);
  assert.equal(event.evidence.batchValidation.reason,reason);
  assert.equal(event.evidence.batchValidation.index,1);
  assert.doesNotMatch(JSON.stringify([bad,event]),/PRIVATE_/);
  if(reason==='child-schema'){
   assert.deepEqual(bad.batchValidation.invalidFields,['urls']);
   assert.equal(bad.batchValidation.unknownCount,1);
  }
 }
});

test('batch skill reads require full content and never permit skill changes',async()=>{
 const {skillsToolForTurn}=await import('../lib/retrieval-tools.mjs');
 const c=[skillsToolForTurn(true)],d=batchToolForCatalog(c);
 for(const [s,reason] of [
  [{id:'a',tool:'relay_skills',arguments:{action:'read',id:'library-pdf-evidence'},pick:['/entry/id']},'skill-read-pick'],
  [{id:'a',tool:'relay_skills',arguments:{action:'create',content:'# A'}},'restricted-action']
 ]){
  const bad=await executeToolBatch({arguments:{steps:[s]}},{catalog:c,definition:d,dispatch:()=>assert.fail('Unexpected dispatch')});
  assert.equal(bad.actionDispatched,false);assert.equal(bad.batchValidation.reason,reason);
 }
});

test('stable label binding follows the actual prior URL and stops before a missing label',async()=>{
 const {PAGE_TOOL}=await import('../lib/page-tool.mjs');
 const c=[PAGE_TOOL],d=batchToolForCatalog(c);
 const calls=[];
 const steps=[
  {id:'a',tool:'relay_page',arguments:{action:'inspect',url:'https://example.test/first',temporary:true}},
  {id:'b',tool:'relay_page',arguments:{action:'inspect',url:{$from:'a',pointer:'/linkTargets/Next section'},temporary:true}},
  {id:'c',tool:'relay_page',arguments:{action:'inspect',url:{$from:'b',pointer:'/linkTargets/Next section'},temporary:true}}
 ];
 const result=await executeToolBatch({arguments:{steps}},{catalog:c,definition:d,dispatch:async call=>{
  calls.push(call.arguments.url);
  return ok(calls.length===1?{linkTargets:{'Next section':'https://example.test/actual-destination'}}:{});
 }});
 assert.deepEqual(calls,['https://example.test/first','https://example.test/actual-destination']);
 assert.equal(result.success,false);assert.equal(result.code,'BATCH_RESULT_UNAVAILABLE');
 assert.deepEqual(decode(result).remaining,['c']);
});

test('typed top-level bindings omit unknown literals and dispatch the exact prior observed value',async()=>{
 const {PAGE_TOOL}=await import('../lib/page-tool.mjs');
 const c=[PAGE_TOOL],d=batchToolForCatalog(c);
 const first={id:'a',tool:'relay_page',arguments:{action:'inspect',url:'https://example.test/start',temporary:true}};
 const next={id:'b',tool:'relay_page',arguments:{action:'inspect',temporary:true},bindings:[{argument:'url',from:'a',pointer:'/linkTargets/Next section'}]};
 const calls=[];
 const result=await executeToolBatch({arguments:{steps:[first,next]}},{catalog:c,definition:d,dispatch:async call=>{
  calls.push(call.arguments);
  return ok({linkTargets:{'Next section':'https://example.test/actual'}});
 }});
 assert.equal(result.success,true,JSON.stringify(result));
 assert.deepEqual(calls,[first.arguments,{action:'inspect',temporary:true,url:'https://example.test/actual'}]);
 assert.equal(d.inputSchema.properties.steps.items.properties.bindings.items.required.length,3);
});
test('typed bindings cannot override literals or actions, reference future steps, or bind unsafe keys',async()=>{
 const {PAGE_TOOL}=await import('../lib/page-tool.mjs');
 const c=[PAGE_TOOL],d=batchToolForCatalog(c);
 const first={id:'a',tool:'relay_page',arguments:{action:'inspect',url:'https://example.test/start'}};
 const base={argument:'url',from:'a',pointer:'/url'};
 for(const invalid of [
  {arguments:{action:'inspect',url:'https://example.test/literal'},bindings:[base]},
  {arguments:{action:'inspect'},bindings:[{...base,argument:'action'}]},
  {arguments:{action:'inspect'},bindings:[{...base,from:'b'}]},
  {arguments:{action:'inspect'},bindings:[{...base,argument:'constructor'}]},
  {arguments:{action:'inspect'},bindings:[{...base,argument:'unrecognized'}]},
  {arguments:{action:'inspect'},bindings:[base,base]}
 ]){
  const r=await executeToolBatch({arguments:{steps:[first,{id:'b',tool:'relay_page',...invalid}]}},{catalog:c,definition:d,dispatch:()=>assert.fail('invalid batch dispatched')});
  assert.equal(r.actionDispatched,false);
  assert.equal(r.code,'BATCH_ARGUMENTS_INVALID');
 }
});

test('nonterminal Goal progress can be batched with next known operations but completion and wait remain standalone',async()=>{
 const {GOAL_TOOL}=await import('../lib/conversation-goals.mjs');
 const c=[GOAL_TOOL,catalog[0]],d=batchToolForCatalog(c);
 const steps=[
  {id:'checkpoint',tool:'relay_goal',arguments:{action:'progress',summary:'Observed the first group.',evidence:'Read the first source.'}},
  step('next','relay_workspace','read','next.txt')
 ];
 const calls=[];
 const result=await executeToolBatch({arguments:{steps}},{catalog:c,definition:d,dispatch:async call=>{calls.push(call);return ok({observed:true});}});
 assert.equal(result.success,true,JSON.stringify(result));
 assert.deepEqual(calls.map(c=>[c.name,c.arguments.action]),[['relay_goal','progress'],['relay_workspace','read']]);
 const stopped=await executeToolBatch({arguments:{steps}},{catalog:c,definition:d,dispatch:async call=>{assert.equal(call.name,'relay_goal');return {success:false,code:'GOAL_CHANGED',contentItems:[]}}});
 assert.deepEqual(decode(stopped).remaining,['next']);
 for(const action of ['complete','wait','reconcile']){
  const r=await executeToolBatch({arguments:{steps:[steps[1],{id:'control',tool:'relay_goal',arguments:{action}}]}},{catalog:c,definition:d,dispatch:()=>assert.fail('restricted action dispatched')});
  assert.equal(r.batchValidation.reason,'restricted-action');
 }
});

test('final image step completes the batch and still delivers the image',async()=>{
  const image={type:'inputImage',imageUrl:'data:image/png;base64,AAAA'};
  const {promise,calls}=invoke([step('a','relay_workspace','read','one'),step('b','relay_browser','snapshot','two')],{dispatch:async c=>c.name==='relay_browser'?{success:true,contentItems:[{type:'inputText',text:'{}'},image]}:ok({v:1})});
  const r=await promise;
  assert.equal(r.success,true);assert.equal(calls.length,2);assert.deepEqual(r.contentItems[1],image);
  assert.equal(decode(r).completed,true);assert.equal(decode(r).code,undefined);
});
test('final image step that is unsettled or failed still fails',async()=>{
  const image={type:'inputImage',imageUrl:'data:image/png;base64,AAAA'};
  for(const extra of [{success:true,operationOutcome:'unknown'},{success:false}]){
    const {promise}=invoke([step('a','relay_browser','snapshot','one')],{dispatch:async()=>({...extra,contentItems:[{type:'inputText',text:'{}'},image]})});
    assert.equal((await promise).success,false);
  }
});
