import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {validDirectArguments} from '../lib/direct-execution-api.mjs';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {HarnessEngine} from '../lib/engine.mjs';
import {createMissionWorkflow} from '../public/mission-model.mjs';
import {ConversationArchive} from '../lib/conversations.mjs';
import {ConversationGoals} from '../lib/conversation-goals.mjs';
import {PAGE_TOOL, READ_ONLY_PAGE_TOOL, executePageTool} from '../lib/page-tool.mjs';

const url = 'https://fixture.example.test/registration';
const documentId = 'doc-1';
const tabId = 'fixture-tab';
const args = {action:'form',tabId,expectedUrl:url,expectedDocumentId:documentId,
  fields:[{ref:'name',text:'Alex'},{ref:'city',text:'Boston'}]};
const decoded = result => JSON.parse(result.contentItems[0].text);

async function runPageTask(t,{runProvider,goal=false,disableBrowser=false,disablePage=false,model='fixture'}) {
  const root = await mkdtemp(path.join(tmpdir(),'blackice-page-engine-'));
  const cwd = path.join(root,'workspace');
  await mkdir(cwd);
  let runId, providerTurns = 0;
  const actions = [], events = [];
  const values = {name:'',city:''};
  let focused;
  const tab = () => ({tabId,url,documentId,browser:'relay',purpose:'task',
    owner:{runId,taskId:runId,nodeId:'agent'}});
  const browser = {
    status:()=>({available:true,contained:true,tabs:[tab()],activeTab:tabId}),
    async perform(operation) {
      assert.equal(operation.tabId,tabId);
      actions.push(operation.action);
      if (operation.action === 'fill') values[operation.ref] = operation.text;
      else if(operation.action==='click'){focused=operation.ref;assert.ok(Object.hasOwn(values,focused));}
      else if(operation.action==='type'){assert.ok(focused);values[focused]=operation.text;}
      else assert.equal(operation.action,'snapshot');
      return {tabId,url,documentId,...(operation.action === 'fill' ? {actionDispatched:true,inputDispatched:true,receipt:{filled:true}} :
        operation.action==='click'?{actionDispatched:true,inputDispatched:true,receipt:{clicked:true}}:
        operation.action==='type'?{actionDispatched:true,inputDispatched:true,receipt:{typed:true,characters:operation.text.length}}:{}),
        frames:[{frame:'main',url,observation:'content-observed',text:'Observed form content. '.repeat(3500),elements:
          Object.entries(values).map(([ref,value])=>({ref,tag:'input',role:'textbox',type:'text',name:ref,value}))}]};
    },
  };
  class Runtime extends EventEmitter {
    status() { return {connected:true,authenticated:true,defaultModel:model,models:[{id:model,available:true,supportsTools:true}]}; }
    async runAgent(options) {
      providerTurns++;
      await runProvider(options,actions);
      return {output:'Page task finished.',threadId:options.threadId || (model.includes('::') ? 'provider_page_fixture_' : 'page-test-thread-')+providerTurns};
    }
  }
  const engine = await new HarnessEngine({runtime:new Runtime(),browser,dataDir:root,defaultCwd:cwd,
    contextPagingPolicy:'eager'}).init();
  const archive = goal && await new ConversationArchive({engine,dataDir:root}).init();
  const goals = goal && await new ConversationGoals({engine,conversations:archive,autoStart:false}).init();
  t.after(async()=>{if(goals) await goals.close();await engine.close();if(archive) await archive.close();await rm(root,{recursive:true,force:true});});
  for (const toolName of [disableBrowser && 'relay_browser',disablePage && 'relay_page'].filter(Boolean))
    await engine.toolDescriptions.save({name:toolName,action:'disable',expectedRevision:engine.toolDescriptions.revision},engine.nativeToolDefinitions());
  engine.on('event',event=>{if([PAGE_TOOL.name,'automatic-browser-recovery'].includes(event.data?.source)) events.push(event.data);});
  const task = 'Inspect and complete the registration form.';
  const workflow = createMissionWorkflow({id:'mission_chat_page_test',task,model,cwd,planningMode:'off'});
  const started = engine.startRun({workflow,input:goal ? {task,goal:{objective:task,maxTurns:1}} : task});
  runId=started.id;
  await engine.executions.get(runId);
  const done = engine.getRun(runId);
  assert.equal(done.status,'completed',done.error || done.nodes.agent.error);
  assert.equal(providerTurns,1);
  return {engine,done,events,actions,values,goalEvidence:done.goalEvidence};
}

test('one model form call runs multiple guarded inputs from the full native page with child receipts',async t=>{
  const {events,actions,values,goalEvidence} = await runPageTask(t,{goal:true,async runProvider(options){
    const names=options.dynamicTools.map(tool=>tool.name);
    assert.ok(names.includes('relay_page') && names.indexOf('relay_page') < names.indexOf('relay_browser'));
    assert.match(options.developerInstructions,/start with relay_page.*using the known URL directly/);
    assert.match(options.developerInstructions,/Send all known fields in one form call/);
    const call = {name:'relay_page',arguments:JSON.stringify(args),callId:'whole-form'};
    const result = await options.onToolCall(call);
    assert.equal(result.success,true,JSON.stringify(result));
    assert.deepEqual(decoded(result).fields.map(field=>field.status),['verified','verified']);
  }});
  assert.deepEqual(actions,['snapshot','fill','fill']);
  assert.deepEqual(values,{name:'Alex',city:'Boston'});
  assert.deepEqual(events.map(event=>event.action),actions);
  assert.deepEqual(goalEvidence.filter(row=>row.tool==='relay_browser').map(row=>row.action),actions);
  assert.ok(events.every(event=>event.parentCallId==='whole-form' && event.success===true));
  assert.equal(new Set(events.map(event=>event.callId)).size,3);
});

test('inspection reads field refs through the engine even when provider paging is eager',async t=>{
  const {actions} = await runPageTask(t,{async runProvider(options){
    const tool=options.dynamicTools.find(item=>item.name===PAGE_TOOL.name);
    const inspect=await options.onToolCall({name:tool.name,arguments:{action:'inspect',tabId}});
    assert.equal(inspect.success,true,JSON.stringify(inspect));
    assert.deepEqual(decoded(inspect).records.filter(row=>row.kind==='field').map(row=>row.ref),['name','city']);
  }});
  assert.deepEqual(actions,['snapshot']);
});

test('the restricted page catalog rejects a mutating operation before calling the browser',async()=>{
  const result = await executePageTool({name:'relay_page',arguments:args},READ_ONLY_PAGE_TOOL,
    {browserCall:()=>assert.fail('A read-only form must not reach the browser.')});
  assert.equal(result.success,false);
  assert.equal(result.actionDispatched,false);
});

test('a disabled underlying browser cannot be reached through the compound tool',async t=>{
  const {actions} = await runPageTask(t,{disableBrowser:true,async runProvider(options){
    assert.ok(!options.dynamicTools.some(item=>item.name===PAGE_TOOL.name));
    assert.doesNotMatch(options.developerInstructions,/start with relay_page/);
    const blocked=await options.onToolCall({name:PAGE_TOOL.name,arguments:args});
    assert.equal(blocked.code,'RUNTIME_TOOL_NOT_ATTACHED');
    assert.equal(blocked.actionDispatched,false);
  }});
  assert.deepEqual(actions,[]);
});

test('an existing API browser conversation receives the page tool through one saved-history handoff',async t=>{
  const rounds=[];
  const {engine,done} = await runPageTask(t,{disablePage:true,model:'fixture-api::model',
    async runProvider(options){
      rounds.push({thread:options.threadId,page:options.dynamicTools.some(tool=>tool.name==='relay_page')});
    }});
  await engine.toolDescriptions.save({name:'relay_page',action:'enable',expectedRevision:engine.toolDescriptions.revision},engine.nativeToolDefinitions());
  const next=engine.continueRun(done.id,{nodeId:'agent',message:'Continue the same registration work.'});
  await engine.executions.get(next.id);
  const after=engine.getRun(next.id);
  assert.equal(after.status,'completed',after.error||after.nodes.agent.error);
  assert.equal(after.taskId,done.taskId);
  assert.equal(after.modelHandoff.reason,'source-tool-catalog');
  assert.deepEqual(rounds,[{thread:undefined,page:false},{thread:undefined,page:true}]);
  const continued=engine.continueRun(next.id,{nodeId:'agent',message:'Inspect the registration again.'});
  await engine.executions.get(continued.id);
  const last=engine.getRun(continued.id);
  assert.equal(last.status,'completed',last.error||last.nodes.agent.error);
  assert.deepEqual(rounds[2],{thread:after.nodes.agent.threadId,page:true});
});

test('page catalog accepts empty field lists only with an explicit final submit control',()=>{
  assert.equal(validDirectArguments({...args,fields:[],submitRef:'submit'},PAGE_TOOL.inputSchema),true);
  assert.equal(validDirectArguments({...args,fields:[]},PAGE_TOOL.inputSchema),false);
  assert.equal(validDirectArguments(args,PAGE_TOOL.inputSchema),true);
});


test('engine batch executes a dependent native page form using current observed bindings and guarded child receipts',async t=>{
 const {actions,values,goalEvidence}=await runPageTask(t,{goal:true,async runProvider(options){
  assert.ok(options.dynamicTools.some(item=>item.name==='relay_batch'));
  const result=await options.onToolCall({name:'relay_batch',callId:'batch-root',arguments:{steps:[
    {id:'read',tool:'relay_page',arguments:{action:'inspect',tabId},pick:['/tabId','/url','/documentId']},
    {id:'form',tool:'relay_page',arguments:{action:'form',
      tabId:{$from:'read',pointer:'/tabId'},expectedUrl:{$from:'read',pointer:'/url'},expectedDocumentId:{$from:'read',pointer:'/documentId'},fields:args.fields}}
  ]}});
  assert.equal(result.success,true,JSON.stringify(result));
  const body=decoded(result);
  assert.deepEqual(body.steps.map(row=>row.success),[true,true]);
  assert.deepEqual(body.steps[1].data.fields.map(field=>field.status),['verified','verified']);
 }});
 assert.deepEqual(actions,['snapshot','snapshot','fill','fill']);
 assert.deepEqual(values,{name:'Alex',city:'Boston'});
 assert.deepEqual(goalEvidence.filter(row=>row.tool==='relay_browser').map(row=>row.action),actions);
});

test('batch cannot access an owner-disabled page adapter',async t=>{
 await runPageTask(t,{disablePage:true,async runProvider(options){
  const batch=options.dynamicTools.find(t=>t.name==='relay_batch');
  assert.ok(batch);assert.ok(!batch.inputSchema.properties.steps.items.properties.tool.enum.includes('relay_page'));
  const result=await options.onToolCall({name:'relay_batch',arguments:{steps:[{id:'x',tool:'relay_page',arguments:{action:'inspect',tabId}}]}});
  assert.equal(result.success,false);
 }});
});


test('ordinary engine dispatch corrects missing receipt metadata in one provider invocation and preserves both child attempts',async t=>{
 const {actions,values,events}=await runPageTask(t,{goal:true,async runProvider(options){
  const clicked=await options.onToolCall({name:'relay_browser',callId:'select-field',arguments:{action:'click',browser:'relay',tabId,ref:'name'}});
  assert.equal(clicked.success,true,JSON.stringify(clicked));
  const result=await options.onToolCall({name:'relay_browser',callId:'input-parent',arguments:{action:'type',browser:'relay',tabId,expectedUrl:url,expectedDocumentId:documentId,text:'Verified'}});
  assert.equal(result.success,true,JSON.stringify(result));
  assert.equal(result.automaticRecovery.code,'BROWSER_REOBSERVE_REQUIRED');
 }});
 assert.deepEqual(actions,['click','type']);
 assert.equal(values.name,'Verified');
 const repaired=events.filter(e=>e.source==='automatic-browser-recovery');
 assert.equal(repaired.length,2);
 assert.equal(repaired[0].success,false);
 assert.equal(repaired[0].actionDispatched,false);
 assert.equal(repaired[1].success,true);
 assert.deepEqual(repaired[1].browserRecovery.recoveredCallIds,[repaired[0].callId]);
 assert.ok(repaired.every(r=>r.parentCallId==='input-parent'));
});

test('page inspection supplies an exact form-call skeleton and no guessed answer or submit ref',async t=>{
 const {actions,values}=await runPageTask(t,{async runProvider(options){
  const inspected=await options.onToolCall({name:'relay_page',arguments:{action:'inspect',tabId}});
  const view=decoded(inspected);
  assert.deepEqual(view.formCall,{action:'form',tabId,expectedUrl:url,expectedDocumentId:documentId,fields:[]});
  assert.match(view.formCallGuide,/exactly one answer key/);
  const fields=view.records.filter(r=>r.kind==='field').map(r=>({ref:r.ref,text:r.ref==='name'?'Alex':'Boston'}));
  const result=await options.onToolCall({name:'relay_page',arguments:{...view.formCall,fields}});
  assert.equal(result.success,true);
 }});
 assert.deepEqual(actions,['snapshot','snapshot','fill','fill']);
 assert.deepEqual(values,{name:'Alex',city:'Boston'});
});
test('malformed form arguments return bounded field diagnostics before any browser operation',async()=>{
 const invalid={...args,fields:[{ref:'name',text:'PRIVATE_VALUE',option:'PRIVATE_OPTION'},{ref:'city',checked:'PRIVATE_TYPE'},{ref:'other',unexpected:'PRIVATE_OTHER'}]};
 const result=await executePageTool({name:'relay_page',arguments:invalid},PAGE_TOOL,{browserCall:()=>assert.fail('Invalid arguments dispatched')});
 assert.equal(result.code,'PAGE_ARGUMENTS_INVALID');assert.equal(result.actionDispatched,false);
 assert.ok(result.pageArgumentProblems.some(r=>r.index===0&&r.reason==='exactly-one-answer-key'));
 assert.ok(result.pageArgumentProblems.some(r=>r.index===1&&r.field==='checked'&&r.reason==='invalid-type-or-length'));
 assert.ok(result.pageArgumentProblems.some(r=>r.index===2&&r.reason==='unexpected-property'));
 assert.doesNotMatch(JSON.stringify(result),/PRIVATE_|other|city|name"/);
 const {toolResultEvent}=await import('../lib/tool-outcomes.mjs');
 const ev=toolResultEvent({name:'relay_page',arguments:invalid},result);
 assert.deepEqual(ev.evidence.pageArgumentProblems,result.pageArgumentProblems);
 assert.equal(ev.evidence.argumentTypes.fields,'array');
 assert.doesNotMatch(JSON.stringify(ev),/PRIVATE_/);
});
test('read-only page inspection does not advertise a form mutation template',async()=>{
 const result=await executePageTool({name:'relay_page',arguments:{action:'inspect',tabId}},READ_ONLY_PAGE_TOOL,{browserCall:async()=>({success:true,contentItems:[{type:'inputText',text:JSON.stringify({tabId,url,documentId,frames:[{frame:'main',url,elements:[{tag:'input',type:'text',ref:'name',name:'Name'}]}]})}]})});
 assert.equal(result.success,true);assert.equal(decoded(result).formCall,undefined);
});

test('a batched skill read records a load only after exact outer result delivery',async t=>{
 const {done}=await runPageTask(t,{goal:true,async runProvider(options){
  const call={name:'relay_batch',callId:'batch-skills',arguments:{steps:[
    {id:'goal',tool:'relay_goal',arguments:{action:'read'}},
    {id:'skill',tool:'relay_skills',arguments:{action:'read',id:'library-pdf-evidence'}},
  ]}};
  const result=await options.onToolCall(call);
  assert.equal(result.success,true,JSON.stringify(result));
  const body=decoded(result);
  assert.equal(body.steps[1].data.entry.id,'library-pdf-evidence');
  assert.ok(body.steps[1].data.entry.content.length>100);
  // Delivery of a different or partial body must not consume the pending proof.
  options.onToolResultDelivered({call,result:{...result,contentItems:[{type:'inputText',text:'not the full batch'}]}});
  options.onToolResultDelivered({call,result});
 }});
 const loaded=done.skillLoadReceipts.filter(s=>s.type==='skill_loaded');
 assert.equal(loaded.length,1);
 assert.equal(loaded[0].skillId,'library-pdf-evidence');
 const audit=done.nodes.agent.instructionAudit.sections.find(s=>s.role==='tool'&&s.source.endsWith('library-pdf-evidence'));
 assert.equal(audit.status,'delivered');
});

test('an executed but undelivered batched skill read never records a skill load',async t=>{
 const {done}=await runPageTask(t,{async runProvider(options){
  const call={name:'relay_batch',callId:'undelivered-skill',arguments:{steps:[
    {id:'skill',tool:'relay_skills',arguments:{action:'read',id:'library-pdf-evidence'}},
  ]}};
  const result=await options.onToolCall(call);
  assert.equal(result.success,true);
  const body=decoded(result);assert.equal(body.steps[0].data.entry.id,'library-pdf-evidence');
 }});
 assert.ok(!(done.skillLoadReceipts||[]).some(s=>s.type==='skill_loaded'));
});
