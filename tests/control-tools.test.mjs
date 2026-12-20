import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createHarnessServer} from '../server.mjs';
import {CONTROL_TOOL,CONTROL_SCHEMA_VERSION,createControlToolHandler} from '../lib/control-tools.mjs';
import {ResponseCycleService} from '../lib/response-cycle.mjs';
import {validateWorkflow} from '../lib/engine.mjs';
import {validateObservePresentation} from '../lib/live-edits.mjs';
import {DEFAULT_PLANNING_ONTOLOGY} from '../public/planning-module-policy.mjs';

const until=async(check,label='control operation')=>{const end=Date.now()+7000;while(Date.now()<end){const value=await check();if(value)return value;await new Promise(resolve=>setTimeout(resolve,5));}assert.fail(`${label} did not settle`);};
// These mocks exercise configuration contracts; Planning has its own protocol tests.
const graph=(id='controlled-workflow')=>({id,name:'Configured through chat',nodes:[{id:'input',type:'input',name:'Task'},{id:'agent',type:'agent',name:'Worker',prompt:'Verify the original requested result.',model:'control-fixture-model'},{id:'output',type:'output',name:'Result'}],edges:[{source:'input',target:'agent'},{source:'agent',target:'output'}],settings:{maxParallel:1,planningMode:'off'}});
const unpack=result=>JSON.parse(result.contentItems.find(item=>item.type==='inputText').text);
const call=async(options,args,success=true)=>{const result=await options.onToolCall({name:'relay_control',arguments:args});assert.equal(result.success,success,JSON.stringify(unpack(result)));return unpack(result);};

test('scheduled workers can read saved receipts but cannot restart retired Cronjobs',async()=>{
  let called=0;
  const operations={snapshot:()=>({retired:true,status:{retired:true,paused:true},deployments:[],jobs:[]}),
    trigger:async()=>{called++;},resume:async()=>{called++;},pause:async()=>{called++;}};
  const handler=createControlToolHandler({engine:{},getOperations:()=>operations,run:{id:'saved-agent',metadata:{managedBy:'operations'}},nodeId:'agent'});
  for(const action of ['schedule_preview','deployment_save','deployment_update','deployment_run','job_retry','operations_pause','operations_resume']){
    const receipt=await handler({name:'relay_control',arguments:{action,id:'saved'}});
    assert.equal(receipt.success,false);assert.equal(unpack(receipt).code,'CRONJOBS_RETIRED');
    assert.equal(unpack(receipt).actionDispatched,false);
  }
  assert.equal(called,0);
  const read=await handler({name:'relay_control',arguments:{action:'operations_list'}});
  assert.equal(read.success,true);assert.equal(unpack(read).retired,true);
});




class Desktop extends EventEmitter{status(){return{available:false,enabled:false};}async setEnabled(){return this.status();}}
async function fixture(t,execute,{currentCycleCatalog=false}={}){
  const directory=await mkdtemp(path.join(tmpdir(),'relay-control-tools-')),dataDir=path.join(directory,'data'),cwd=path.join(directory,'workspace'),calls=[];
  class Runtime extends EventEmitter{status(){return{connected:true,authenticated:true,models:[{model:'control-fixture-model'}],defaultModel:'control-fixture-model'};}async start(){return this.status();}async close(){}async runAgent(options){calls.push(options);return execute?execute(options,calls.length):{output:'Control fixture completed.',threadId:'control-thread'};}}
  const app=await createHarnessServer({port:0,dataDir,defaultCwd:cwd,runtime:new Runtime(),desktop:new Desktop(),taskViability:false});
  // Current-catalog compatibility cases need the actual cycle editing service.
  // Planning Off skips its automatic pipeline but preserves explicit management.
  const cycle=currentCycleCatalog?new ResponseCycleService({store:app.planningBrowser,runner:app.planningBrowserRuntime,engine:app.engine,getSettings:()=>app.runtimeSettings.get()}):null;
  if(cycle)app.engine.responseCycle=cycle;
  t.after(async()=>{await cycle?.close();await app.close();assert.match(path.basename(directory),/^relay-control-tools-/);await rm(directory,{recursive:true,force:true});});
  const settled=id=>until(()=>{const run=app.engine.getRun(id);return run.settled&&run;},'controlled foreground task');
  return{app,cwd,calls,dataDir,settled};
}

test('the actual engine attaches the configuration gateway; saved revisions and step edits affect future runs only',async t=>{
  let firstSnapshot,updatedRevision,originalRevision;
  const context=await fixture(t,async(options,index)=>{
    assert.ok(options.dynamicTools.some(tool=>tool.name===CONTROL_TOOL.name));assert.match(options.prompt,/AGENT CONFIGURATION/);
    if(index===1){
      const description=await call(options,{action:'describe'});assert.ok(description.tool.inputSchema.properties.action.enum.includes('step_update'));
      const catalog=await call(options,{action:'catalog'});assert.equal(catalog.defaultModel,'control-fixture-model');assert.equal(catalog.cwd,context.cwd);assert.ok(catalog.workflows.some(item=>item.id==='controlled-workflow'));
      const original=await call(options,{action:'workflow_get',id:'controlled-workflow'});originalRevision=original.revision;assert.match(originalRevision,/^[a-f0-9]{24}$/);
      const invalid=structuredClone(original.workflow);invalid.edges.push({source:'agent',target:'input'});await call(options,{action:'workflow_save',workflow:invalid,expectedRevision:originalRevision},false);
      const saved=await call(options,{action:'workflow_save',workflow:{...original.workflow,description:'A real revision-aware save requested through chat.'},expectedRevision:originalRevision});assert.equal(saved.workflow.description,'A real revision-aware save requested through chat.');assert.notEqual(saved.revision,originalRevision);
      const created=await call(options,{action:'workflow_save',workflow:graph('new-from-agent')});assert.equal(created.workflow.id,'new-from-agent');assert.match(created.revision,/^[a-f0-9]{24}$/);
      const changed=await call(options,{action:'step_update',id:original.workflow.id,nodeId:'agent',step:{prompt:'Read the actual result before reporting success.',name:'Verifier'},expectedRevision:saved.revision});updatedRevision=changed.revision;assert.notEqual(updatedRevision,saved.revision);assert.equal(changed.applies,'future runs');assert.deepEqual(changed.workflow.nodes[1].context,original.workflow.nodes[1].context);assert.deepEqual(changed.workflow.settings.context,original.workflow.settings.context);
      await call(options,{action:'step_update',id:original.workflow.id,nodeId:'agent',step:{model:'stale-overwrite'},expectedRevision:originalRevision},false);
      await call(options,{action:'step_update',id:original.workflow.id,nodeId:'agent',step:{id:'replacement'},expectedRevision:updatedRevision},false);
      firstSnapshot=context.app.engine.getRun(catalog.currentRunId);assert.equal(firstSnapshot.workflow.nodes[1].name,'Worker');assert.equal(firstSnapshot.workflow.nodes[1].prompt,'Verify the original requested result.');assert.match(options.prompt,/Verify the original requested result/);
    }else assert.match(options.prompt,/Read the actual result before reporting success/);
    return{output:'Configured and checked the real saved workflow.',threadId:`control-${index}`};
  });
  const configured=graph();configured.nodes[1].context={preset:'custom',windowTokens:64000,autoCompact:false,outputReserveTokens:2048,headroomTokens:1024,keepRecentTokens:4096};configured.settings.context={preset:'900k',autoCompact:true};await context.app.engine.saveWorkflow(validateWorkflow(configured));const started=context.app.engine.startRun({workflow:context.app.engine.listWorkflows().find(item=>item.id==='controlled-workflow'),input:'Change the saved worker to verify outputs.'});const first=await context.settled(started.id);assert.equal(first.status,'completed',first.error);
  const saved=context.app.engine.listWorkflows().find(item=>item.id==='controlled-workflow');assert.equal(saved.nodes[1].name,'Verifier');assert.equal(saved.nodes[1].model,'control-fixture-model');assert.equal(first.workflow.nodes[1].name,'Worker');assert.equal(firstSnapshot.workflow.nodes[1].name,'Worker');
  const next=context.app.engine.startRun({workflow:saved,input:'Use the configured workflow.'});assert.equal((await context.settled(next.id)).status,'completed');assert.equal(context.calls.length,2);
  const disk=JSON.parse(await readFile(path.join(context.dataDir,'workflows.json'),'utf8'));assert.equal(disk.find(item=>item.id===saved.id).nodes[1].name,'Verifier');
});

test('the actual agent schema replaces cron creation with saved history and Goal guidance',async t=>{
  const context=await fixture(t,async options=>{
    const tool=options.dynamicTools.find(item=>item.name===CONTROL_TOOL.name);
    for(const action of ['schedule_preview','deployment_save','deployment_update','deployment_run','job_retry','operations_pause','operations_resume'])assert.equal(tool.inputSchema.properties.action.enum.includes(action),false,action);
    assert.equal(Object.hasOwn(tool.inputSchema.properties,'deployment'),false);
    assert.match(options.prompt,/Cronjobs have been retired.*Goal/);
    const description=await call(options,{action:'describe'});assert.equal(Object.hasOwn(description,'deployment'),false);
    const value=await call(options,{action:'schedule_preview',trigger:{type:'cron',expression:'0 9 * * MON-FRI',timezone:'America/New_York'},count:2},false);
    assert.equal(value.code,'CRONJOBS_RETIRED');
    const history=await call(options,{action:'operations_list'});assert.equal(history.retired,true);assert.deepEqual(history.jobs,[]);
    return{output:'Cronjobs are retired; use a Goal for ongoing work.',threadId:'retired-calendar'};
  });
  const started=context.app.engine.startRun({workflow:graph('retired-calendar'),input:'Inspect scheduled work options.'});
  const done=await context.settled(started.id);assert.equal(done.status,'completed',done.error);
  assert.equal(context.calls.length,1);await assert.rejects(readFile(path.join(context.dataDir,'operations.json')),error=>error.code==='ENOENT');
});
test('stale finite-operation requests return retirement without saving limits or admitting a job',async t=>{
  const context=await fixture(t,async options=>{
    for(const args of [
      {action:'deployment_save',deployment:{name:'Old finite request',cwd:context.cwd,workflow:graph(),trigger:{type:'manual'},limits:{maxIterations:1}}},
      {action:'deployment_update',id:'old',deployment:{expectedRevision:1,limits:null}},
      {action:'deployment_run',id:'old',idempotencyKey:'old-finite-request'}
    ]){
      const result=await call(options,args,false);assert.equal(result.code,'CRONJOBS_RETIRED');assert.equal(result.actionDispatched,false);
    }
    const listed=await call(options,{action:'operations_list'});assert.deepEqual(listed.deployments,[]);assert.deepEqual(listed.jobs,[]);
    return{output:'The retired request admitted no work.',threadId:'retired-finite'};
  });
  const started=context.app.engine.startRun({workflow:graph('retired-finite'),input:'Inspect a saved old scheduling request.'}),done=await context.settled(started.id);
  assert.equal(done.status,'completed',done.error);assert.equal(context.calls.length,1);
  await assert.rejects(readFile(path.join(context.dataDir,'operations.json')),error=>error.code==='ENOENT');
});
test('independent agent handlers cannot overwrite a newer saved workflow with the same stale revision',async t=>{
  const {app,cwd}=await fixture(t);await app.engine.saveWorkflow(graph());
  const run={id:'parallel-control-fixture',cwd,workflowId:'controlled-workflow'},make=()=>createControlToolHandler({engine:app.engine,getOperations:()=>app.operations,getJournal:()=>app.liveEdits,validateWorkflow,validatePresentation:validateObservePresentation,run,nodeId:'agent',signal:new AbortController().signal});
  const first=make(),second=make(),read=unpack(await first({name:'relay_control',arguments:{action:'workflow_get',id:'controlled-workflow'}}));
  const changes=await Promise.all([first({name:'relay_control',arguments:{action:'step_update',id:'controlled-workflow',nodeId:'agent',expectedRevision:read.revision,step:{name:'First writer'}}}),second({name:'relay_control',arguments:{action:'step_update',id:'controlled-workflow',nodeId:'agent',expectedRevision:read.revision,step:{prompt:'Second writer instructions.'}}})]);
  assert.equal(changes.filter(result=>result.success).length,1);assert.match(unpack(changes.find(result=>!result.success)).error,/Workflow changed/);
  const saved=app.engine.listWorkflows().find(item=>item.id==='controlled-workflow');assert.equal(saved.nodes[1].name,'First writer');assert.equal(saved.nodes[1].prompt,'Verify the original requested result.');
});

test('retired deployment requests cannot spawn another run while ordinary foreground file work still succeeds',async t=>{
  const context=await fixture(t,async options=>{
    for(let attempt=0;attempt<2;attempt++){
      const receipt=await call(options,{action:'deployment_run',id:'saved-deployment',idempotencyKey:'old-request'},false);
      assert.equal(receipt.code,'CRONJOBS_RETIRED');assert.equal(receipt.actionDispatched,false);
    }
    const wrote=await options.onToolCall({name:'relay_workspace',arguments:{action:'write',path:'foreground-proof.txt',text:'One foreground result.\n'}});
    assert.equal(wrote.success,true);
    const read=await options.onToolCall({name:'relay_workspace',arguments:{action:'read',path:'foreground-proof.txt'}});
    assert.equal(read.success,true);
    return{output:'Verified the foreground result.',threadId:'foreground-with-retired-cron'};
  });
  const started=context.app.engine.startRun({workflow:graph(),input:'Write and verify a foreground result.'}),done=await context.settled(started.id);
  assert.equal(done.status,'completed',done.error);assert.equal(context.calls.length,1);
  assert.equal(await readFile(path.join(context.cwd,'foreground-proof.txt'),'utf8'),'One foreground result.\n');
  assert.deepEqual(context.app.operations.snapshot().jobs,[]);
});
test('Observe accepts presentation only; an agent cannot inject file evidence or alter its execution snapshot',async t=>{
  const emitted=[];
  const context=await fixture(t,async options=>{
    const initial=await call(options,{action:'observe_get'});assert.equal(initial.watching,false);const allowed={version:1,title:'Current file changes',focus:'edits',file:'fixture.txt',stepIds:['agent'],showAgents:false};const configured=await call(options,{action:'observe_set',presentation:allowed});assert.deepEqual(configured.presentation,allowed);
    for(const presentation of [{...allowed,events:[{path:'invented.txt',diff:'fabricated'}]},{...allowed,evidence:'made up'},{...allowed,status:'completed'},{...allowed,file:'../private.txt'},{...allowed,title:'control\u0000text'}])await call(options,{action:'observe_set',presentation},false);
    const current=await call(options,{action:'observe_get'});assert.deepEqual(current.presentation,allowed);assert.equal(current.watching,false);return{output:'Configured actual presentation without fabricated evidence.',threadId:'observe-control-thread'};
  });
  context.app.engine.on('event',event=>emitted.push(event));const started=context.app.engine.startRun({workflow:graph(),input:'Focus Observe on actual file changes.'}),run=await context.settled(started.id);assert.equal(run.status,'completed',run.error);assert.equal(context.app.liveEdits.runs.size,0);assert.equal(run.observePresentation.title,'Current file changes');assert.equal(run.events.filter(event=>event.type==='run.edit'||event.data?.type==='run.edit').length,0);assert.equal(emitted.filter(event=>event.type==='observe.presentation').length,1);assert.equal(run.workflow.nodes[1].prompt,'Verify the original requested result.');
});

test('legacy operation arguments cannot reach folder or attachment validation after retirement',async t=>{
  const context=await fixture(t,async options=>{
    for(const deployment of [{cwd:path.join(context.cwd,'missing-folder')},{attachmentIds:['file_missing']},{name:'Previously valid',cwd:context.cwd,workflow:graph(),trigger:{type:'manual'}}]){
      for(const action of ['deployment_save','deployment_update']){
        const result=await call(options,{action,id:'old',deployment},false);
        assert.equal(result.code,'CRONJOBS_RETIRED');assert.match(result.error,/Goal/);
      }
    }
    assert.deepEqual((await call(options,{action:'operations_list'})).deployments,[]);
    return{output:'Old operation arguments cannot change saved data.',threadId:'retired-validation'};
  });
  const started=context.app.engine.startRun({workflow:graph(),input:'Inspect compatibility for an old operation request.'}),done=await context.settled(started.id);
  assert.equal(done.status,'completed',done.error);assert.equal(context.calls.length,1);
});
test('retired pause and resume agent actions cannot change the independent inbox stop state',async t=>{
  const context=await fixture(t,async options=>{
    for(const args of [{action:'operations_pause',reason:'Old request'},{action:'operations_resume',resumeInbox:false},{action:'operations_resume',resumeInbox:true},{action:'job_retry',id:'old'}]){
      const result=await call(options,args,false);assert.equal(result.code,'CRONJOBS_RETIRED');
      assert.equal(context.app.inbox.status().paused,true);
    }
    const history=await call(options,{action:'operations_list'});assert.equal(history.status.retired,true);assert.equal(history.status.paused,true);
    return{output:'The independent inbox stop remains unchanged.',threadId:'retired-stop'};
  });
  await context.app.inbox.pause('Explicit fixture Stop');
  const started=context.app.engine.startRun({workflow:graph(),input:'Check retired pause controls.'}),done=await context.settled(started.id);
  assert.equal(done.status,'completed',done.error);assert.equal(context.app.inbox.status().paused,true);
  assert.equal(context.calls.length,1);
});
 test('agent-facing execution settings preserve user choices and reject invalid or interrupted writes',async t=>{const{app,cwd}=await fixture(t),handler=createControlToolHandler({engine:app.engine,getOperations:()=>app.operations,validateWorkflow,run:{id:'execution-control',cwd},nodeId:'agent',signal:new AbortController().signal}),invoke=async args=>handler({name:'relay_control',arguments:args});assert.equal(unpack(await invoke({action:'execution_get'})).maxConcurrentRuns,null);const limited=await invoke({action:'execution_set',execution:{maxConcurrentRuns:64}});assert.equal(limited.success,true);assert.equal(unpack(limited).maxConcurrentRuns,null);assert.equal(app.engine.executionStatus().capacity,null);assert.equal((await invoke({action:'execution_set',execution:{maxConcurrentRuns:0}})).success,false);assert.equal(app.engine.executionStatus().capacity,null);const unlimited=await invoke({action:'execution_set',execution:{maxConcurrentRuns:null}});assert.equal(unlimited.success,true);assert.equal(app.engine.executionStatus().unlimited,true);const stopped=new AbortController();stopped.abort();const cancelHandler=createControlToolHandler({engine:app.engine,validateWorkflow,run:{id:'cancelled-control',cwd},nodeId:'agent',signal:stopped.signal}),receipt=await cancelHandler({name:'relay_control',arguments:{action:'execution_set',execution:{maxConcurrentRuns:1}}});assert.equal(receipt.success,false);assert.equal(app.engine.executionSettings().maxConcurrentRuns,null);});

test('agents read persistent history and legacy preference input cannot change active admission or re-enable temporary sessions',async t=>{
  let chosen;
  const context=await fixture(t,async options=>{
    assert.equal(options.codexHistory,'codex');
    assert.equal((await call(options,{action:'catalog'})).runtimeSettings.codexHistory,'codex');
    assert.deepEqual(await call(options,{action:'runtime_get'}),{codexHistory:'codex',runTimeoutMs:null,providerIdleTimeoutMs:300000,defaultEffort:'default',defaultServiceTier:'default',defaultContext:{preset:'model',windowTokens:null,autoCompact:true},subagentsEnabled:true,maxSubagents:3,connectedGmail:false,executionGuardrails:false,planningOntology:DEFAULT_PLANNING_ONTOLOGY,hiddenModelProviders:[],promptGatewayProviders:[],promptGatewayConfig:{},promptGatewayDefaultConfig:{},promptGatewayCustomPresets:[],chatDefaults:{directoryActions:'off',chatPlanning:'off',pastChats:'off'}});
    await call(options,{action:'runtime_set',runtime:{codexHistory:'invalid'}},false);
    chosen=await call(options,{action:'runtime_set',runtime:{codexHistory:'relay'}});
    assert.equal(chosen.codexHistory,'codex');
    assert.equal(options.codexHistory,'codex','the admitted turn retains persistent history');
    return{output:'Preference saved for future turns.',threadId:'runtime-settings-agent'};
  });
  const saved=await context.app.engine.saveWorkflow(graph('runtime-preference'));
  const run=context.app.engine.startRun({workflow:context.app.engine.listWorkflows().find(item=>item.id==='runtime-preference'),input:{task:'Read persistent native history and accept legacy preference input.',cwd:context.cwd}});
  const done=await context.settled(run.id);assert.equal(done.status,'completed',done.error);
  assert.equal(context.app.engine.getRun(run.id).runtimeSettings.codexHistory,'codex');
  assert.equal(JSON.parse(await readFile(path.join(context.dataDir,'runtime-settings.json'),'utf8')).codexHistory,'codex');
  assert.match(chosen.applies,/future agent responses/);
});

test('agents patch user-selected durations through the real tool without changing active budgets or unrelated settings',async t=>{
  const context=await fixture(t,async options=>{
    assert.equal(options.timeoutMs,null);assert.equal(options.providerIdleTimeoutMs,300000);
    const tool=options.dynamicTools.find(item=>item.name==='relay_control'),schema=tool.inputSchema.properties.runtime;
    assert.equal(schema.minProperties,1);assert.equal(schema.required,undefined);assert.deepEqual(schema.properties.runTimeoutMs.type,['integer','null']);
    const saved=await call(options,{action:'runtime_set',runtime:{runTimeoutMs:30*86400000,providerIdleTimeoutMs:null}});
    assert.equal(saved.runTimeoutMs,30*86400000);assert.equal(saved.providerIdleTimeoutMs,null);assert.equal(saved.codexHistory,'codex');assert.match(saved.applies,/active work keeps/);
    assert.equal(options.timeoutMs,null,'the admitted turn retains its own budget');assert.equal(options.providerIdleTimeoutMs,300000);
    await call(options,{action:'runtime_set',runtime:{providerIdleTimeoutMs:0}},false);
    await call(options,{action:'runtime_set',runtime:{notASetting:true}},false);
    assert.equal((await call(options,{action:'runtime_get'})).runTimeoutMs,30*86400000);
    return{output:'Saved time limits for the next responses.',threadId:'time-limit-control'};
  });
  const started=context.app.engine.startRun({workflow:graph('time-limit-chat'),input:{task:'Save future response limits.',cwd:context.cwd}}),done=await context.settled(started.id);
  assert.equal(done.status,'completed',done.error);assert.equal(done.runtimeSettings.runTimeoutMs,null);
  const disk=JSON.parse(await readFile(path.join(context.dataDir,'runtime-settings.json'),'utf8'));assert.equal(disk.runTimeoutMs,30*86400000);assert.equal(disk.providerIdleTimeoutMs,null);
});

test('parallel agent runtime patches merge independently and cancellation cannot change the saved preferences',async t=>{
  const {app,cwd}=await fixture(t),make=signal=>createControlToolHandler({engine:app.engine,validateWorkflow,run:{id:'duration-control',cwd},nodeId:'agent',signal}),a=make(new AbortController().signal),b=make(new AbortController().signal);
  const results=await Promise.all([a({name:'relay_control',arguments:{action:'runtime_set',runtime:{runTimeoutMs:60000}}}),b({name:'relay_control',arguments:{action:'runtime_set',runtime:{codexHistory:'codex'}}})]);assert.ok(results.every(item=>item.success));assert.deepEqual(app.runtimeSettings.get(),{codexHistory:'codex',runTimeoutMs:60000,providerIdleTimeoutMs:300000,defaultEffort:'default',defaultServiceTier:'default',defaultContext:{preset:'model',windowTokens:null,autoCompact:true},subagentsEnabled:true,maxSubagents:3,connectedGmail:false,executionGuardrails:false,planningOntology:DEFAULT_PLANNING_ONTOLOGY,hiddenModelProviders:[],promptGatewayProviders:[],promptGatewayConfig:{},promptGatewayDefaultConfig:{},promptGatewayCustomPresets:[],chatDefaults:{directoryActions:'off',chatPlanning:'off',pastChats:'off'}});
  const cancelled=new AbortController();cancelled.abort();assert.equal((await make(cancelled.signal)({name:'relay_control',arguments:{action:'runtime_set',runtime:{runTimeoutMs:null}}})).success,false);assert.equal(app.runtimeSettings.get().runTimeoutMs,60000);
});

test('agents can save future reasoning and 900k defaults without changing the active chat choices',async t=>{
  const context=await fixture(t,async options=>{
    assert.equal(options.effort,'default');assert.equal(options.context.windowTokens,null);
    const schema=CONTROL_TOOL.inputSchema.properties.runtime.properties;assert.ok(schema.defaultEffort.enum.includes('max'));assert.ok(schema.defaultEffort.enum.includes('ultra'));assert.ok(schema.defaultContext.properties.preset.enum.includes('900k'));
    const saved=await call(options,{action:'runtime_set',runtime:{defaultEffort:'ultra',defaultContext:{preset:'900k',autoCompact:true}}});
    assert.equal(saved.defaultEffort,'ultra');assert.equal(saved.defaultContext.windowTokens,900000);assert.equal(saved.defaultContext.autoCompact,true);assert.equal(options.effort,'default');assert.equal(options.context.windowTokens,null);return{output:'Saved future conversation defaults.',threadId:'default-control'};
  });
  const started=context.app.engine.startRun({workflow:graph('default-control-chat'),input:{task:'Set future default reasoning and context.',cwd:context.cwd}}),done=await context.settled(started.id);assert.equal(done.status,'completed',done.error);assert.equal(done.runtimeSettings.defaultEffort,'default');assert.equal(context.app.runtimeSettings.get().defaultEffort,'ultra');assert.equal(context.app.runtimeSettings.get().defaultContext.windowTokens,900000);
});

test('agents can configure and inspect optional delegation without changing the admitted turn',async t=>{
 const context=await fixture(t,async options=>{
  const schema=options.dynamicTools.find(tool=>tool.name==='relay_control').inputSchema.properties.runtime.properties;
  assert.equal(Object.hasOwn(schema,'verbosity'),false);
  assert.equal(schema.maxSubagents.maximum,8);
  assert.equal(options.dynamicTools.some(tool=>tool.name==='relay_delegate'),false);
  const saved=await call(options,{action:'runtime_set',runtime:{subagentsEnabled:true,maxSubagents:4}});
  assert.equal(saved.subagentsEnabled,true);assert.equal(saved.maxSubagents,4);
  assert.equal(options.dynamicTools.some(tool=>tool.name==='relay_delegate'),false,'tools for active turns are immutable');
  return{output:'Preferences saved',threadId:'delegation-settings'};
 });
 await context.app.runtimeSettings.update({subagentsEnabled:false});
 const started=context.app.engine.startRun({workflow:graph('delegation-control'),input:'Enable parallel agents.'}),done=await context.settled(started.id);
 assert.equal(done.status,'completed',done.error);
 assert.equal(done.runtimeSettings.subagentsEnabled,false);
 const settings=context.app.runtimeSettings.get();
 assert.equal(settings.subagentsEnabled,true);assert.equal(settings.maxSubagents,4);
});
