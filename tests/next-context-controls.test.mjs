import test from 'node:test';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {RuntimeSettingsStore} from '../lib/runtime-settings.mjs';
import {contextSnapshot} from '../lib/context.mjs';

import assert from 'node:assert/strict';
import {planningDOM} from './fixture-planning-dom.mjs';
import {createContextControls,createContextCompaction,contextModelInfo,contextBudgetPreview,validateContextOptions,conversationContext} from '../public/next/core/context-controls.mjs';
import {projectFamily} from '../public/next/chat/reader-model.mjs';
import {submitChat} from '../public/next/chat/send.mjs';
import {createChatWorkspace} from '../public/next/chat/chat.mjs';
import {createSettingsWorkspace} from '../public/next/workspaces/settings.mjs';
import {createWorkflowEditor} from '../public/next/workspaces/workflow-editor.mjs';

const tick=()=>new Promise(resolve=>setImmediate(resolve));
const until=async read=>{for(let i=0;i<100;i++){if(read())return;await tick();}throw Error('Context fixture did not settle.');};
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject};};
const info=()=>({connected:true,authenticated:true,cwd:'C:\\fixture',defaultModel:'gpt-6-luna',defaultModelSelection:'gpt-6-luna',
  runtimeSettings:{defaultContext:{preset:'model',autoCompact:true}},models:[
    {id:'first::gpt-6-luna',model:'gpt-6-luna',displayName:'First endpoint',available:true,contextWindowTokens:64000,contextWindowSource:'provider-reported'},
    {id:'gpt-6-luna',model:'gpt-6-luna',displayName:'GPT-6 Luna',available:true,runtimeDefaultContextWindowTokens:272000,contextWindowTokens:272000,maxContextWindowTokens:872000,effectiveContextWindowPercent:95,contextWindowSource:'runtime-reported'},
    {id:'second::gpt-6-luna',model:'gpt-6-luna',displayName:'Second endpoint',available:true,contextWindowTokens:128000,contextWindowSource:'provider-reported'},
  ]});
const saved=(id,context={preset:'extended',autoCompact:true},extra={})=>({id,taskId:id,status:'completed',settled:true,input:'Saved question',
  workflow:{nodes:[{id:'agent',type:'agent',model:'gpt-6-luna',context}]},nodes:{agent:{status:'completed',threadId:'thread-'+id,resolvedModel:'gpt-6-luna',output:'Saved answer',contextStatus:{preset:context.preset,requestedWindowTokens:context.windowTokens??null,autoCompact:context.autoCompact,nativeConfiguredWindowTokens:872000,nativeObservedWindowTokens:828400,effectiveWindowTokens:828400,nativeWindowBasis:'runtime-usage',actualInputTokens:12000}}},...extra});

function controls(t,options={}){
  const dom=planningDOM(t),calls=[],changed=[];
  const control=createContextControls({mount:dom.mount,id:'fixture-context',api:async(...args)=>{calls.push(args);return{compacted:false,reason:'No older exchanges.'};},onChange:value=>changed.push(value),...options});
  t.after(()=>control.destroy());control.update({status:info(),model:'gpt-6-luna'});
  return {...dom,control,calls,changed};
}


test('standard Chat calculates context instead of exposing manual token fields or inheriting legacy overrides',t=>{
  const f=controls(t,{meterOnly:true,automaticCompaction:true,calculatedOnly:true});
  const unknown='api-fixture::unreported-model';
  f.control.select('saved-chat',{preset:'custom',windowTokens:999999,autoCompact:false,compactAtTokens:700000,keepRecentTokens:1000,outputReserveTokens:4096,headroomTokens:512});
  f.control.update({status:{...info(),models:[...info().models,{id:unknown,providerType:'compatible',contextWindowSource:'unknown'}]},model:unknown});
  assert.equal(f.mount.dataset.contextMode,'model-derived');
  assert.equal(f.$('#fixture-context-heading').hidden,true);
  assert.equal(f.$('#fixture-context-body').hidden,true);
  assert.equal(f.$('#fixture-context-toggle').disabled,true);
  for(const key of ['preset','window','auto','trigger','recent','reserve','headroom'])
    assert.equal(f.$('#fixture-context-'+key).disabled,true,key);
  assert.deepEqual(f.control.read(),{preset:'model',windowTokens:null,autoCompact:true});
  assert.equal(f.$('#fixture-context-meter-budget').textContent,'Model context capacity unavailable');
  f.control.open();assert.equal(f.$('#fixture-context-body').hidden,true);
  f.control.update({status:info(),model:'gpt-6-luna'});
  assert.equal(f.control.selectPreset('extended'),true);
  assert.deepEqual(f.control.read(),{preset:'extended',windowTokens:null,autoCompact:true});
  assert.equal(f.$('#fixture-context-body').hidden,true);
});

test('Runtime defaults save only model-derived context and explicitly clear obsolete token overrides',t=>{
  const f=controls(t,{scope:'defaults',calculatedOnly:true});
  f.control.select('runtime',{preset:'900k',autoCompact:false,compactAtTokens:360000,keepRecentTokens:5000,outputReserveTokens:8192,headroomTokens:4096});
  assert.equal(f.$('#fixture-context-body').hidden,true);
  const result=f.control.read();
  assert.deepEqual(result,{preset:'model',windowTokens:null,autoCompact:true,compactAtTokens:null,keepRecentTokens:null,outputReserveTokens:null,headroomTokens:null});
  assert.ok(f.mount.textContent.includes('No token settings are needed.'));
});

const vibeSelection='mistral-vibe::fixture-reported-model';
const vibeInfo=()=>({...info(),subscriptionProviders:[{id:'mistral-vibe',type:'subscription-cli',available:true}],models:[...info().models,{
  id:vibeSelection,model:'fixture-reported-model',providerId:'mistral-vibe',providerType:'subscription-cli',displayName:'CLI-reported fixture model',
  available:true,contextWindowTokens:202144,contextWindowSource:'runtime-reported',
}]});

test('legacy context editor never treats unknown model capacity as a verified compression threshold',async t=>{
  let savedDrafts={};
  const f=controls(t,{meterOnly:true,automaticCompaction:true,draftStorage:{
    read:()=>savedDrafts,write:value=>{savedDrafts=value;},
  }});
  const id='api-fixture::deepseek-v4.1-flash';
  f.control.select('first-chat',{preset:'model',autoCompact:true});
  const status={...info(),models:[...info().models,{id,model:'deepseek-v4.1-flash',displayName:'DeepSeek V4.1 Flash',
    providerId:'api-fixture',providerType:'compatible',available:true,contextWindowSource:'unknown'}]};
  f.control.update({status,model:id});
  assert.equal(f.$('#fixture-context-heading').hidden,false);
  assert.equal(f.$('#fixture-context-toggle').textContent,'Set context window');
  assert.equal(f.$('#fixture-context-body').hidden,true);
  const fallback=contextSnapshot({options:f.control.read()});
  assert.equal(fallback.effectiveWindowTokens,null);
  assert.equal(fallback.compactAtTokens,96000);
  assert.equal(fallback.compactionTriggerSource,'capacity-unresolved');
  f.control.open();
  assert.equal(f.$('#fixture-context-body').hidden,false);
  assert.match(f.$('#fixture-context-budget-note').textContent,/rolling summary starts at 96,000/);
  const preset=f.$('#fixture-context-preset');
  preset.value='custom';await preset.dispatch('change');
  await f.input('#fixture-context-window','1048576');
  const request=f.control.read();
  assert.deepEqual(request,{preset:'custom',windowTokens:1048576,autoCompact:true});
  const manual=contextSnapshot({options:request});
  assert.equal(manual.requestedWindowTokens,1048576);
  assert.equal(manual.modelWindowTokens,null,'No provider-reported capacity was invented');
  assert.equal(manual.windowSource,'user-configured');
  assert.equal(manual.compactionTriggerSource,'model-window');
  assert.ok(manual.compactAtTokens>192000,'The fallback must not override the explicit working window');
  assert.match(f.$('#fixture-context-budget-note').textContent,/not a provider-confirmed maximum/);
  assert.equal(savedDrafts['first-chat'].preset,'custom');
  f.control.select('another-chat',{preset:'model',autoCompact:true});
  f.control.select('first-chat',{preset:'model',autoCompact:true});
  assert.deepEqual(f.control.read(),request,'The user-chosen budget survives switching away from this conversation');
  preset.value='model';await preset.dispatch('change');
  assert.equal(contextSnapshot({options:f.control.read()}).compactAtTokens,96000,'Clearing a custom budget restores the unresolved rolling trigger');
  f.control.close();
  assert.equal(f.$('#fixture-context-body').hidden,true);
  f.control.selectPreset('model');
  f.control.update({status:info(),model:'gpt-6-luna'});
  assert.equal(f.$('#fixture-context-heading').hidden,true,'Known-capacity native model retains compact meter-only UI');
});

test('meter-only context keeps saved budgets until an explicit named model choice',t=>{
  let stored={};
  const f=controls(t,{meterOnly:true,automaticCompaction:true,draftStorage:{read:()=>stored,write:value=>{stored=value;}}});
  const saved={preset:'custom',windowTokens:640000,autoCompact:true,compactAtTokens:560000,headroomTokens:2048};
  f.control.select('saved-chat',saved);
  f.control.open();
  assert.equal(f.$('#fixture-context-heading').hidden,true);assert.equal(f.$('#fixture-context-body').hidden,true);
  assert.ok(f.$('#fixture-context-meter'));assert.equal(f.mount.dataset.expanded,'false');
  assert.deepEqual(f.control.value,saved);assert.deepEqual(f.control.read(),saved);
  f.control.update({contextStatus:{actualInputTokens:24000,nativeObservedWindowTokens:608000}});
  assert.match(f.$('#fixture-context-usage').textContent,/24,000/);assert.deepEqual(f.control.read(),saved);
  const oldRevision=f.control.revision;
  assert.equal(f.control.selectPreset('extended'),true);
  assert.deepEqual(f.control.read(),{preset:'extended',windowTokens:null,autoCompact:true});
  const longRevision=f.control.revision;assert.ok(longRevision>oldRevision);
  f.control.selectPreset('model');
  assert.deepEqual(f.control.value,{preset:'model',windowTokens:null,autoCompact:true});
  assert.ok(f.control.revision>longRevision);assert.equal(f.control.dirty,true);
  assert.equal(stored['saved-chat'].preset,'model');
  assert.equal(f.control.commit('saved-chat',saved,oldRevision),false,'A stale result cannot overwrite the newer explicit selection.');
  assert.throws(()=>f.control.selectPreset('custom'),/normal or Long Context/);
  assert.equal(f.calls.length,0);
});

test('collapsed Chat meter distinguishes unavailable, estimated and provider-reported context',t=>{
  const f=controls(t),usage=f.$('#fixture-context-usage'),budget=f.$('#fixture-context-meter-budget'),gauge=f.$('#fixture-context-gauge');
  assert.equal(f.mount.hidden,false);assert.equal(f.$('#fixture-context-body').hidden,true);
  assert.equal(usage.textContent,'Context not reported');assert.match(budget.textContent,/estimated input budget/);assert.equal(gauge.hidden,true);
  f.control.update({contextStatus:{estimatedInputTokens:17200,actualInputTokens:8060,inputBudgetTokens:241000}});
  assert.equal(usage.textContent,'Context: 17,200 tokens estimated');assert.equal(budget.textContent,'241,000-token input budget');
  assert.equal(f.$('#fixture-context-meter').title,'Last reported input: 8,060 tokens');
  assert.equal(gauge.hidden,false);assert.equal(gauge.getAttribute('value'),'17200');assert.equal(gauge.getAttribute('max'),'241000');
  f.control.update({contextStatus:{actualInputTokens:8060,nativeObservedWindowTokens:258400}});
  assert.equal(usage.textContent,'Context: 8,060 tokens last reported');assert.equal(budget.textContent,'258,400-token usable window');
  f.control.update({contextStatus:{measuredInputTokens:5200,estimatedInputTokens:6700,actualInputTokens:2900,inputBudgetTokens:241000,remainingIsEstimate:false}});
  assert.equal(usage.textContent,'Context: 5,200 tokens measured');assert.equal(gauge.getAttribute('value'),'5200');
  assert.match(f.$('#fixture-context-saved').textContent,/Measured current input: 5,200/);
  f.control.update({contextStatus:{estimatedInputTokens:0,remainingIsEstimate:false,inputBudgetTokens:241000}});
  assert.equal(usage.textContent,'Context: 0 tokens reported');assert.equal(gauge.getAttribute('value'),'0');
  f.control.update({contextStatus:{estimatedInputTokens:Infinity,actualInputTokens:null},model:'unknown::model'});
  assert.equal(usage.textContent,'Context not reported');assert.equal(budget.hidden,true);assert.equal(gauge.hidden,true);
  f.control.update({loading:true,contextStatus:{actualInputTokens:888888}});
  assert.equal(usage.textContent,'Loading context');assert.equal(gauge.hidden,true);assert.equal(budget.hidden,true);
  f.control.open();f.control.close();assert.equal(f.mount.hidden,false);assert.equal(f.calls.length,0);
});

test('composer meter never draws against the Vibe catalog limit',t=>{
  const f=controls(t),status=vibeInfo(),model=status.models.find(item=>item.id===vibeSelection);
  Object.assign(model,{contextWindowTokens:1048576,contextWindowSource:'account-catalog'});
  f.control.update({status,model:vibeSelection,contextStatus:{estimatedInputTokens:12000,inputBudgetTokens:1032000,effectiveWindowTokens:1048576}});
  assert.match(f.$('#fixture-context-usage').textContent,/12,000 tokens estimated/);
  assert.equal(f.$('#fixture-context-meter-budget').textContent,'1,048,576-token catalog limit');
  assert.equal(f.$('#fixture-context-gauge').hidden,true);
});

test('Vibe context uses only reported capacity and accepts Model default without API budget controls',()=>{
  const status=vibeInfo(),native=contextModelInfo(status,vibeSelection);
  assert.equal(native.native,true);assert.equal(native.automaticOnly,true);assert.equal(native.defaultWindow,202144);
  assert.equal(native.maxWindow,null);assert.equal(native.outputLimit,null);assert.equal(native.percent,null);
  assert.deepEqual(contextBudgetPreview({preset:'extended',compactAtTokens:20000},native),{window:202144,requested:null,usable:202144,estimated:false,capped:false});
  assert.deepEqual(validateContextOptions({},native),{preset:'model',windowTokens:null,autoCompact:true});
  assert.deepEqual(validateContextOptions({preset:'model',windowTokens:null,autoCompact:true},native),{preset:'model',windowTokens:null,autoCompact:true});
  for(const options of [{preset:'extended'},{preset:'custom',windowTokens:64000},{autoCompact:false},{compactAtTokens:64000},{outputReserveTokens:4096},{keepRecentTokens:4000}])
    assert.throws(()=>validateContextOptions(options,native),/Use native automatic context/);
  assert.equal(contextModelInfo({models:[]},vibeSelection).automaticOnly,true,'A saved native identity retains its restriction while catalog data is loading.');
  assert.equal(contextModelInfo({providers:[{id:'mistral-vibe'}],models:[]},vibeSelection).automaticOnly,false,'A grandfathered API provider keeps its exact namespace.');
  assert.equal(contextModelInfo({models:[{id:vibeSelection,providerId:'mistral-vibe',providerType:'openai-compatible'}]},vibeSelection).automaticOnly,false);
  assert.equal(status.defaultModel,'gpt-6-luna');
});

test('Vibe catalog context limits are labelled separately from an observed native working window',t=>{
  const f=controls(t),status=vibeInfo(),catalogModel=status.models.find(model=>model.id===vibeSelection);
  Object.assign(catalogModel,{displayName:'Catalog fixture model',contextWindowTokens:1048576,contextWindowSource:'account-catalog'});
  const native=contextModelInfo(status,vibeSelection);
  assert.equal(native.source,'account-catalog');
  assert.deepEqual(contextBudgetPreview({preset:'model'},native),{window:1048576,requested:null,usable:null,estimated:false,capped:false});
  f.control.update({status,model:vibeSelection});f.control.open();
  assert.match(f.$('#fixture-context-capacity').textContent,/Catalog context limit: 1,048,576 tokens/);
  assert.match(f.$('#fixture-context-capacity').textContent,/Native automatic management determines the working window/);
  assert.doesNotMatch(f.$('#fixture-context-capacity').textContent,/CLI-reported context/);
  assert.match(f.$('#fixture-context-summary').textContent,/catalog limit 1,048,576 tokens/);
  assert.deepEqual(f.control.read(),{preset:'model',windowTokens:null,autoCompact:true});
  assert.equal(f.$('#fixture-context-api-options').hidden,true);assert.equal(f.$('#fixture-context-native-reset').hidden,true);
  f.control.update({status:vibeInfo()});
  assert.match(f.$('#fixture-context-capacity').textContent,/CLI-reported context: 202,144 tokens/);
  assert.doesNotMatch(f.$('#fixture-context-summary').textContent,/catalog limit/);
  assert.equal(f.control.dirty,false);assert.equal(f.changed.length,0);assert.equal(f.calls.length,0);
  assert.equal(status.defaultModel,'gpt-6-luna');
});

test('Vibe context hides unsupported controls and guards compression by the saved conversation model',async t=>{
  const f=controls(t),status=vibeInfo();f.control.update({status,model:vibeSelection});f.control.open();
  assert.deepEqual(f.control.read(),{preset:'model',windowTokens:null,autoCompact:true});
  for(const suffix of ['budget-controls','api-options','auto-row','advanced','native-reset'])assert.equal(f.$('#fixture-context-'+suffix).hidden,true,suffix);
  assert.match(f.$('#fixture-context-capacity').textContent,/CLI-reported context: 202,144/);
  assert.doesNotMatch(f.$('#fixture-context-capacity').textContent,/Maximum/);
  assert.match(f.$('#fixture-context-budget-note').textContent,/manages context automatically.*saved history is preserved/);
  assert.equal(f.document.activeElement,f.$('#fixture-context-toggle'));
  const savedVibe={key:'vibe:agent',runId:'vibe',nodeId:'agent',model:vibeSelection,reason:''};
  f.control.update({model:'gpt-6-luna',target:savedVibe});
  assert.deepEqual(f.control.compress(),{accepted:false,reason:'The native client manages context automatically. Manual compression and custom context settings are unavailable; saved history is preserved.'});
  assert.equal(f.calls.length,0,'No compaction request is sent for a saved Vibe thread.');
  f.control.update({model:vibeSelection,target:{key:'api:agent',runId:'api',nodeId:'agent',model:'first::gpt-6-luna',reason:''}});
  assert.equal(f.control.compress().accepted,true,'Selecting Vibe for the next response does not change the saved API target.');
  await tick();assert.equal(f.calls.length,1);assert.equal(f.calls[0][0],'/api/runs/api/compact');assert.equal(f.changed.length,0);
});

test('Vibe retains an unsupported draft until an explicit available reset, without changing model or defaults',async t=>{
  const f=controls(t),status=vibeInfo(),original={preset:'custom',windowTokens:140000,autoCompact:false,compactAtTokens:56000,keepRecentTokens:10000,outputReserveTokens:4096,headroomTokens:1024};
  f.control.select('draft-owner',original);f.control.update({status,model:vibeSelection});f.control.open();
  assert.equal(f.$('#fixture-context-preset').value,'custom');assert.equal(f.$('#fixture-context-window').value,'140000');
  assert.equal(f.$('#fixture-context-budget-controls').hidden,false);assert.equal(f.$('#fixture-context-preset').disabled,true);
  assert.equal(f.$('#fixture-context-native-reset').hidden,false);assert.equal(f.document.activeElement,f.$('#fixture-context-native-reset'));
  assert.match(f.$('#fixture-context-budget-note').textContent,/Unsupported draft retained: Preset: custom.*140,000.*Automatic compression: off.*56000.*10000/);
  assert.throws(()=>f.control.read(),/Use native automatic context/);assert.equal(f.control.dirty,false);assert.equal(f.changed.length,0);
  f.control.update({model:'gpt-6-luna'});assert.deepEqual(f.control.read(),original);
  f.control.update({model:vibeSelection,busy:true});await f.click('#fixture-context-native-reset');
  assert.equal(f.$('#fixture-context-window').value,'140000');assert.equal(f.changed.length,0);
  f.control.update({busy:false,readonly:true});await f.click('#fixture-context-native-reset');assert.equal(f.changed.length,0);
  f.control.update({readonly:false});await f.click('#fixture-context-native-reset');
  assert.deepEqual(f.control.read(),{preset:'model',windowTokens:null,autoCompact:true});
  assert.equal(f.control.dirty,true);assert.equal(f.changed.length,1);assert.equal(f.$('#fixture-context-native-reset').hidden,true);
  assert.equal(f.$('#fixture-context-api-options').hidden,true);
  assert.deepEqual(original,{preset:'custom',windowTokens:140000,autoCompact:false,compactAtTokens:56000,keepRecentTokens:10000,outputReserveTokens:4096,headroomTokens:1024});
  assert.equal(status.defaultModel,'gpt-6-luna');assert.equal(status.defaultModelSelection,'gpt-6-luna');
  assert.equal(contextModelInfo(status,vibeSelection).id,vibeSelection);
});

test('native capacity, allowance estimate and route identity stay distinct across three endpoints',()=>{
  const status=info(),native=contextModelInfo(status,'gpt-6-luna');
  assert.equal(native.defaultWindow,272000);assert.equal(native.maxWindow,872000);
  assert.deepEqual(contextBudgetPreview({preset:'model'},native),{window:272000,requested:272000,usable:258400,estimated:true,capped:false});
  assert.equal(contextBudgetPreview({preset:'extended'},native).usable,828400);
  assert.equal(contextBudgetPreview({preset:'extended'},contextModelInfo(status,'first::gpt-6-luna')).window,64000);
  assert.equal(contextBudgetPreview({preset:'extended'},contextModelInfo(status,'second::gpt-6-luna')).window,128000);
  assert.equal(contextModelInfo(status,'default').id,'gpt-6-luna');
});

test('an explicit configured native default wins, while runtime usage does not replace the raw default',()=>{
  const status=info(),model=status.models[1];model.contextWindowTokens=128000;model.contextWindowSource='user-configured';
  assert.equal(contextModelInfo(status,'gpt-6-luna').defaultWindow,128000);
  model.contextWindowTokens=828400;model.contextWindowSource='runtime-reported';
  assert.equal(contextModelInfo(status,'gpt-6-luna').defaultWindow,272000);
});

test('opening and metadata refresh never save settings or create a dirty context draft',async t=>{
  const f=controls(t);f.control.select('chat-a',{preset:'extended',autoCompact:true});
  assert.match(f.$('#fixture-context-summary').textContent,/Long context.*872k/);
  assert.match(f.$('#fixture-context-budget-note').textContent,/Estimated usable context: 828,400/);
  for(const model of ['first::gpt-6-luna','second::gpt-6-luna','gpt-6-luna'])f.control.update({status:info(),model});
  assert.equal(f.control.read().preset,'extended');assert.equal(f.control.dirty,false);assert.equal(f.changed.length,0);assert.equal(f.calls.length,0);
  assert.match(f.$('#fixture-context-auto-help').textContent,/Codex manages automatic compaction/);
  assert.equal(f.$('#fixture-context-recent-label').hidden,true);
  assert.match(f.$('#fixture-context-trigger-label').textContent,/Requested Codex/);
});

test('partial custom input and focus survive metadata changes and clean reconciliation cannot overwrite edits',async t=>{
  const f=controls(t),preset=f.$('#fixture-context-preset');preset.value='custom';await preset.dispatch('change');
  await f.input('#fixture-context-window','');f.$('#fixture-context-window').focus();
  f.control.update({status:info(),model:'second::gpt-6-luna'});f.control.reconcile({preset:'extended',autoCompact:false});
  assert.equal(preset.value,'custom');assert.equal(f.$('#fixture-context-window').value,'');
  assert.equal(f.document.activeElement,f.$('#fixture-context-window'));assert.throws(()=>f.control.read(),/whole token count/);
  await f.input('#fixture-context-window','90000');assert.equal(f.control.read().windowTokens,90000);
  f.control.select('other-chat',{preset:'model',autoCompact:false});
  assert.equal(preset.value,'model');assert.equal(f.control.dirty,false);assert.equal(f.control.read().autoCompact,false);
});

test('legacy900k remains editable with an honest route cap and unknown maxima are not invented',async t=>{
  const f=controls(t);f.control.load({preset:'900k',autoCompact:false,outputReserveTokens:4096});
  assert.deepEqual(f.control.read(),{preset:'900k',windowTokens:900000,autoCompact:false,outputReserveTokens:4096});
  assert.match(f.$('#fixture-context-budget-note').textContent,/caps the budget at 872,000/);
  const unknown={models:[{id:'unknown-native',contextWindowTokens:272000}]};f.control.update({status:unknown,model:'unknown-native'});
  assert.equal(f.$('#fixture-context-preset').children.find(option=>option.value==='extended').disabled,true);
  f.control.load({preset:'extended'});assert.equal(f.control.read().preset,'extended');
  assert.match(f.$('#fixture-context-budget-note').textContent,/maximum is unavailable.*known default/);
  f.control.update({status:{models:[]},model:'unknown-native'});assert.throws(()=>f.control.read(),/known model capacity/);
});

test('actual runtime observation is shown separately from a smaller active working budget',t=>{
  const f=controls(t);f.control.update({target:{key:'a:agent',runId:'a',nodeId:'agent'},contextStatus:{nativeConfiguredWindowTokens:872000,nativeObservedWindowTokens:828400,effectiveWindowTokens:600000,nativeWindowBasis:'runtime-usage',actualInputTokens:24000}});
  const text=f.$('#fixture-context-saved').textContent;
  assert.match(text,/Saved configured window: 872,000/);assert.match(text,/Runtime-reported usable window: 828,400/);assert.match(text,/Active context budget: 600,000/);
  assert.equal(f.control.dirty,false);
});

test('an existing native compaction trigger stays visible and can be lowered after a budget change',async t=>{
  const f=controls(t);f.control.load({preset:'custom',windowTokens:120000,compactAtTokens:600000,autoCompact:false});
  assert.equal(f.$('#fixture-context-trigger').value,'600000');assert.equal(f.$('#fixture-context-trigger').disabled,false);
  assert.match(f.$('#fixture-context-budget-note').textContent,/saved trigger exceeds/);assert.throws(()=>f.control.read(),/compression trigger exceeds/);
  await f.input('#fixture-context-trigger','80000');assert.equal(f.control.read().compactAtTokens,80000);
  await f.input('#fixture-context-trigger','');assert.equal(Object.hasOwn(f.control.read(),'compactAtTokens'),false);
  assert.equal(f.control.read().autoCompact,false,'Changing the trigger does not pretend to disable native compaction.');
});

test('saved reserve overrides remain visible and clearing one repairs a smaller budget without changing the other',async t=>{
  const f=controls(t);f.control.select('a',{preset:'extended',outputReserveTokens:100000,headroomTokens:20000});
  const preset=f.$('#fixture-context-preset');preset.value='custom';await preset.dispatch('change');await f.input('#fixture-context-window','120000');
  assert.equal(f.$('#fixture-context-advanced').open,true);assert.equal(f.$('#fixture-context-reserve').value,'100000');assert.equal(f.$('#fixture-context-headroom').value,'20000');
  assert.throws(()=>f.control.read(),/Advanced budgets/);f.control.update({status:info(),model:'second::gpt-6-luna'});
  assert.equal(f.$('#fixture-context-reserve').value,'100000');assert.equal(f.$('#fixture-context-headroom').value,'20000');
  await f.input('#fixture-context-reserve','');assert.equal(Object.hasOwn(f.control.read(),'outputReserveTokens'),false);assert.equal(f.control.read().headroomTokens,20000);
  f.control.select('b',{preset:'model'});f.control.select('a',{preset:'extended'});assert.equal(f.$('#fixture-context-reserve').value,'');assert.equal(f.$('#fixture-context-headroom').value,'20000');
  await f.input('#fixture-context-headroom','');assert.equal(Object.hasOwn(f.control.read(),'headroomTokens'),false);
});

test('projection preserves saved context for failed runs and bounds compression statistics without summary text',()=>{
  const original=saved('failed',{preset:'custom',windowTokens:120000,autoCompact:false,headroomTokens:1024},{status:'failed'});
  original.nodes.agent.status='failed';original.workflow.nodes[0].codexHistory='relay';
  original.nodes.agent.lastCompaction={at:'2026-10-30T12:00:00Z',compacted:true,checkpoint:{beforeTokens:90000,afterTokens:12000,summary:'PRIVATE CHECKPOINT'.repeat(5000),transcriptPath:'private-path'}};
  const projected=projectFamily({runs:[original]}).runs[0],reopened=conversationContext([projected],{preset:'900k'});
  assert.deepEqual(reopened.context,{preset:'custom',windowTokens:120000,autoCompact:false,headroomTokens:1024});
  assert.equal(projected.nodes.agent.contextStatus.nativeObservedWindowTokens,828400);
  assert.equal(projected.nodes.agent.resolvedModel,'gpt-6-luna');assert.equal(projected.workflow.nodes[0].codexHistory,'relay');
  assert.equal(reopened.lastCompaction.checkpoint.beforeTokens,90000);
  assert.equal(JSON.stringify(projected).includes('PRIVATE CHECKPOINT'),false);assert.equal(JSON.stringify(projected).includes('private-path'),false);
  assert.deepEqual(projected.events,[]);assert.equal(projected.precomputedMessages.filter(row=>row.role==='assistant').length,1);
});

test('older recorded budgets are recovered without freezing calculated triggers or adopting newer global defaults',()=>{
  const run=saved('old');delete run.workflow.nodes[0].context;
  run.nodes.agent.contextStatus={preset:'custom',requestedWindowTokens:160000,autoCompact:false,compactAtTokens:111111,outputReserveTokens:8192};
  let value=conversationContext([projectFamily({runs:[run]}).runs[0]],{preset:'extended'});
  assert.deepEqual(value.context,{preset:'custom',windowTokens:160000,autoCompact:false});assert.equal(value.contextOrigin,'recorded');
  delete run.nodes.agent.contextStatus;value=conversationContext([run],{preset:'900k'});
  assert.deepEqual(value.context,{preset:'model',windowTokens:null,autoCompact:true});assert.equal(value.contextOrigin,'legacy');
  assert.equal(conversationContext([],{preset:'extended'}).context.preset,'extended');
});

test('context applies to new workflows and continuations, but never changes an active direction',async()=>{
  const calls=[],api=async(route,method,body)=>{calls.push({route,body});return route==='/api/workflows'?body:route.endsWith('/steer')?{accepted:true}:{id:'created',status:'running'};};
  const context={preset:'extended',windowTokens:null,autoCompact:false};
  await submitChat({api,runs:[],task:'New',cwd:'C:\\fixture',model:'gpt-6-luna',context});
  assert.deepEqual(calls[0].body.settings.context,context);assert.deepEqual(calls[0].body.nodes.find(node=>node.type==='agent').context,context);
  assert.equal(calls[0].body.nodes.find(node=>node.type==='agent').model,'gpt-6-luna');
  calls.length=0;await submitChat({api,runs:[saved('previous')],task:'Next',context});
  assert.equal(calls[0].route,'/api/runs/previous/continue');assert.deepEqual(calls[0].body.context,context);
  context.autoCompact=true;assert.equal(calls[0].body.context.autoCompact,false,'Submitted payload owns its snapshot.');
  const active=saved('active');active.status='running';active.settled=false;Object.assign(active.nodes.agent,{status:'running',turnId:'turn-active'});
  calls.length=0;await submitChat({api,runs:[active],task:'Direction',context});
  assert.equal(calls[0].route,'/api/runs/active/steer');assert.equal(Object.hasOwn(calls[0].body,'context'),false);
});

test('manual eligibility accepts legacy native history while retaining settled and saved-context prerequisites',()=>{
  assert.match(conversationContext([]).reason,/Send a message/);
  const run=saved('a');assert.equal(conversationContext([run]).reason,'');
  run.settled=false;assert.match(conversationContext([run]).reason,/finish/);run.settled=true;
  delete run.nodes.agent.threadId;assert.equal(conversationContext([run]).reason,'','Saved native messages can create a resumable thread.');
  run.nodes.agent.resumeThreadId='resume-only';assert.equal(conversationContext([run]).reason,'');
  run.nodes.agent.threadId='thread';run.workflow.nodes[0].codexHistory='relay';assert.equal(conversationContext([run]).reason,'');
  delete run.workflow.nodes[0].codexHistory;run.nodes.agent.codexHistory='relay';
  const projected=projectFamily({runs:[run]}).runs[0];assert.equal(projected.nodes.agent.codexHistory,'relay');assert.equal(conversationContext([projected]).reason,'');
  delete projected.nodes.agent.threadId;assert.equal(conversationContext([projected]).reason,'','Saved native history can migrate without its expired thread ID.');
  delete projected.nodes.agent.resumeThreadId;assert.equal(conversationContext([projected]).reason,'');
  projected.nodes.agent.resolvedModel='first::model';assert.match(conversationContext([projected]).reason,/no saved model thread/,'API-provider threads keep their existing requirement.');
  projected.nodes.agent.resolvedModel='gpt-6-luna';projected.input='';projected.output='';projected.nodes.agent.output='';projected.precomputedMessages=[];
  assert.match(conversationContext([projected]).reason,/no saved messages/);
  projected.precomputedMessages=[{role:'assistant',text:'Recorded answer without a native thread identifier.'}];assert.equal(conversationContext([projected]).reason,'');
  projected.status='running';assert.match(conversationContext([projected]).reason,/finish/);
});

test('manual request waits for completion, deduplicates clicks, surfaces no-op and rejects an acceptance-only response',async()=>{
  const gate=deferred(),calls=[],completed=[];
  const action=createContextCompaction({api:async(...args)=>{calls.push(args);return gate.promise;},onComplete:(...args)=>completed.push(args)}),target={key:'a:agent',runId:'a',nodeId:'agent'};
  const first=action.start(target);void action.start(target);assert.equal(calls.length,1);assert.equal(action.state(target.key).pending,true);assert.equal(completed.length,0);
  gate.resolve({compacted:false,reason:'No complete older exchanges.'});await first;
  assert.equal(action.state(target.key).pending,false);assert.equal(action.state(target.key).message,'No complete older exchanges.');assert.equal(completed.length,1);
  const unconfirmed=createContextCompaction({api:async()=>({accepted:true})});await unconfirmed.start(target);
  assert.equal(unconfirmed.state(target.key).error,true);assert.match(unconfirmed.state(target.key).message,/did not confirm/);
});

test('a no-op compression attempt does not acquire a new last-compression timestamp',async t=>{
  const f=controls(t);f.control.update({target:{key:'a:agent',runId:'a',nodeId:'agent'},lastCompaction:{at:'2026-10-29T12:00:00Z',compacted:true,checkpoint:{beforeTokens:90000,afterTokens:12000}}});
  f.control.compress();await tick();
  assert.equal(f.$('#fixture-context-feedback').textContent,'No older exchanges.');
  assert.match(f.$('#fixture-context-saved').textContent,/Last compression: 2026-10-29 12:00:00 UTC/);
  f.control.update({lastCompaction:null});assert.doesNotMatch(f.$('#fixture-context-saved').textContent,/Last compression/);
});

function chatDOM(t){
  const dom=planningDOM(t),prototype=Object.getPrototypeOf(dom.mount),append=prototype.append,type=Object.getOwnPropertyDescriptor(prototype,'type');
  Object.defineProperties(prototype,{childNodes:{get(){return this.children;}},lastChild:{get(){return this.children.at(-1)||null;}},type:{get:type.get,set(value){this.setAttribute('type',value);}}});
  prototype.append=function(...items){for(const item of items)append.call(this,...(item.tagName==='#FRAGMENT'?[...item.children]:[item]));};
  prototype.replaceChildren=function(...items){for(const child of [...this.children])child.remove();this.rawText='';this.append(...items);};
  prototype.showModal=function(){this.open=true;};prototype.close=function(){this.open=false;};prototype.scrollIntoView=function(){};
  dom.document.createDocumentFragment=()=>dom.element('#fragment');
  return dom;
}

async function chatFixture(t,{compress,continueResponse,cancel,steerResponse,attachments=[],goalResponse}={}){
  const dom=chatDOM(t),status=info(),families=new Map(['a','b'].map(id=>[id,{rootId:id,state:'active',runs:[saved(id,id==='a'?{preset:'extended',autoCompact:true}:{preset:'custom',windowTokens:96000,autoCompact:false})]}])),calls=[],listeners=new Set(),storage=new Map();
  if(attachments.length)storage.set('blackice.next.attachments',JSON.stringify({a:attachments}));
  const oldWorker=globalThis.Worker,oldStorage=globalThis.localStorage;
  globalThis.localStorage={getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,String(value)),removeItem:key=>storage.delete(key)};
  globalThis.Worker=class{
    handlers=new Map();cancelled=new Set();
    addEventListener(type,handler){this.handlers.set(type,handler);}
    postMessage(message){if(message.type==='cancel'){this.cancelled.add(message.id);return;}queueMicrotask(()=>{if(!this.cancelled.has(message.id))this.handlers.get('message')?.({data:{id:message.id,ok:true,family:projectFamily(structuredClone(families.get(message.runId)))}});});}
    terminate(){}
  };
  const api=async(route,method='GET',body)=>{calls.push({route,method,body});
    if(route.startsWith('/api/conversations?'))return{conversations:[]};if(route==='/api/attachments')return[];
    if(route==='/api/status')return status;if(route.endsWith('/compact'))return compress(route,body);
    if(route.endsWith('/goal')&&goalResponse)return goalResponse(route,method,body);
    if(route.endsWith('/retry'))return families.get('b').runs[0];
    if(route.endsWith('/cancel')&&cancel)return cancel(route,body);
    if(route.endsWith('/continue')&&continueResponse)return continueResponse({route,body,families});
    if(route.endsWith('/steer'))return steerResponse||{accepted:true,delivery:'delivered'};
    throw Error('Unexpected fixture request '+route);
  };
  const create=()=>createChatWorkspace({mount:dom.mount,api,events:{subscribe:listener=>{listeners.add(listener);return()=>listeners.delete(listener);}},getStatus:()=>status});
  let workspace=create();
  t.after(()=>{workspace.destroy();if(oldWorker===undefined)delete globalThis.Worker;else globalThis.Worker=oldWorker;if(oldStorage===undefined)delete globalThis.localStorage;else globalThis.localStorage=oldStorage;});
  workspace.enter();await tick();
  const open=async id=>{workspace.openConversationId(id);await until(()=>workspace.getState().selected===id&&workspace.getState().runCount===1);};
  const refresh=async()=>{workspace.destroy();workspace=create();workspace.enter();await tick();};
  return {...dom,status,families,calls,get workspace(){return workspace;},open,storage,refresh,emit:event=>{for(const listener of listeners)listener(event);}};
}

test('Chat stops Direct on agent completion, preserves the draft and enables a follow-up after settlement',async t=>{
  const f=await chatFixture(t,{continueResponse:({families})=>families.get('a').runs[0]});
  const run=f.families.get('a').runs[0],agent=run.nodes.agent;
  Object.assign(run,{status:'running',settled:false});Object.assign(agent,{status:'running',runtimePhase:'main',turnId:'turn-a'});
  await f.open('a');
  const send=f.$('#next-chat-send'),input=await f.input('#next-chat-input','Keep this direction for the follow-up');
  assert.equal(send.textContent,'Direct');assert.equal(send.disabled,false);
  agent.status='completed';f.emit({type:'node.updated',runId:'a',nodeId:'agent',data:{...agent}});
  assert.equal(send.disabled,true);assert.equal(send.textContent,'Waiting…');
  await f.key(input,'Enter');await f.$('#next-chat-form').dispatch('submit');
  const writes=()=>f.calls.filter(call=>call.method==='POST');
  assert.equal(writes().length,0);assert.equal(input.value,'Keep this direction for the follow-up');
  Object.assign(run,{status:'completed',settled:true});
  f.emit({type:'run.updated',runId:'a',data:structuredClone(run)});
  assert.equal(send.disabled,false);assert.equal(send.textContent,'Send');assert.equal(writes().length,0);
  await f.key(input,'Enter');await until(()=>writes().some(call=>call.route==='/api/runs/a/continue'));
  assert.equal(writes().length,1);assert.equal(writes()[0].body.message,'Keep this direction for the follow-up');
});

test('Chat waits for a Goal successor to open before admitting explicit live direction',async t=>{
  const goal={id:'goal-a',status:'active',objective:'Finish the fixture',revision:1,generation:1,currentRunId:'a'};
  const f=await chatFixture(t,{goalResponse:()=>({goal}),steerResponse:{accepted:true,delivery:'queued'}});
  const first=f.families.get('a');first.goal={...goal};await f.open('a');
  const input=await f.input('#next-chat-input','Direct the new Goal turn');
  const next=saved('next');Object.assign(next,{taskId:'a',parentRunId:'a',status:'running',settled:false});
  Object.assign(next.nodes.agent,{status:'queued',threadId:null,turnId:null});
  Object.assign(goal,{currentRunId:'next',revision:2});f.families.set('next',{rootId:'a',state:'active',runs:[first.runs[0],next],goal:{...goal}});
  f.emit({type:'goal.updated',runId:'next',data:{conversationId:'a',goal:{...goal}}});
  await until(()=>f.workspace.getState().runCount===2);
  const send=f.$('#next-chat-send');
  assert.equal(send.disabled,true);await f.key(input,'Enter');
  const posts=()=>f.calls.filter(call=>call.method==='POST');
  assert.equal(posts().length,0);assert.equal(input.value,'Direct the new Goal turn');
  f.emit({type:'node.updated',runId:'next',nodeId:'agent',data:{status:'running',runtimePhase:'main-opening'}});
  assert.equal(send.disabled,false);assert.equal(send.textContent,'Direct');assert.equal(posts().length,0);
  await f.key(input,'Enter');await until(()=>f.$('#next-chat-hint').textContent==='Direction queued.');
  assert.equal(posts().length,1);assert.equal(posts()[0].route,'/api/runs/next/steer');
  assert.deepEqual(posts()[0].body,{nodeId:'agent',message:'Direct the new Goal turn'});
});

test('Chat restores reasoning by conversation and keeps an unsent concrete selection across reloads and rejected sends',async t=>{
  let rejectNext=false;
  const f=await chatFixture(t,{continueResponse:({route,body,families})=>{
    if(rejectNext){rejectNext=false;throw Error('Fixture rejected the reply.');}
    const run=families.get(route.split('/')[3]).runs[0];
    if(body.effort!==undefined)run.workflow.nodes[0].effort=body.effort;
    return run;
  }});
  const select=()=>f.$('#next-chat-effort');
  const reply=async(message,expected)=>{
    await f.input('#next-chat-input',message);
    await f.$('#next-chat-form').dispatch('submit');
    await until(()=>f.$('#next-chat-hint').textContent.includes(expected));
    return f.calls.filter(call=>call.route.endsWith('/continue')).at(-1).body;
  };
  f.families.get('a').runs[0].workflow.nodes[0].effort='high';
  f.families.get('b').runs[0].workflow.nodes[0].effort='low';
  f.status.runtimeSettings.defaultEffort='medium';
  f.workspace.updateStatus(f.status);
  assert.equal(select().value,'medium');
  await f.open('a');assert.equal(select().value,'high');
  select().value='medium';await select().dispatch('change');
  await f.open('b');assert.equal(select().value,'low');
  assert.equal((await reply('Continue with saved settings','Message sent.')).effort,'low');
  await f.refresh();await f.open('a');assert.equal(select().value,'medium');
  rejectNext=true;
  assert.equal((await reply('Keep this reset','Fixture rejected the reply.')).effort,'medium');
  await f.open('b');await f.open('a');assert.equal(select().value,'medium');
  assert.equal((await reply('Reset now','Message sent.')).effort,'medium');
  assert.equal((await reply('Continue with saved selection','Message sent.')).effort,'medium');
  await f.click('#next-chat-new');assert.equal(select().value,'medium');
});

test('Chat restores saved speed, keeps unsent overrides with their chat, and sends explicit Standard once',async t=>{
  let rejectNext=false;
  const f=await chatFixture(t,{continueResponse:({route,body,families})=>{
    if(rejectNext){rejectNext=false;throw Error('Fixture rejected the reply.');}
    const run=families.get(route.split('/')[3]).runs[0];
    if(body.serviceTier!==undefined)run.workflow.nodes[0].serviceTier=body.serviceTier;
    return run;
  }});
  const tier=()=>f.$('#next-chat-tier');
  const choose=async value=>{tier().value=value;await tier().dispatch('change');};
  const reply=async(message,expected)=>{
    await f.input('#next-chat-input',message);await f.$('#next-chat-form').dispatch('submit');
    await until(()=>f.$('#next-chat-hint').textContent.includes(expected));
    return f.calls.filter(call=>call.route.endsWith('/continue')).at(-1).body;
  };
  f.status.models.find(row=>row.id==='gpt-6-luna').serviceTiers=['priority'];
  f.status.runtimeSettings.defaultServiceTier='fast';f.workspace.updateStatus(f.status);
  assert.equal(tier().value,'fast');
  await choose('default');assert.equal(tier().value,'default');
  await choose('inherit');assert.equal(tier().value,'fast');
  f.families.get('a').runs[0].workflow.nodes[0].serviceTier='fast';
  f.families.get('a').runs[0].nodes.agent.serviceTier='default';
  f.families.get('b').runs[0].nodes.agent.serviceTier='fast';
  await f.open('a');assert.equal(tier().value,'fast');
  await choose('default');await f.open('b');assert.equal(tier().value,'fast');
  assert.equal(Object.hasOwn(await reply('Inherit saved speed','Message sent.'),'serviceTier'),false);
  await f.refresh();await f.open('a');assert.equal(tier().value,'default');
  rejectNext=true;
  assert.equal((await reply('Try Standard','Fixture rejected the reply.')).serviceTier,'default');
  await f.open('b');await f.open('a');assert.equal(tier().value,'default');
  assert.equal((await reply('Reset speed','Message sent.')).serviceTier,'default');
  assert.equal(Object.hasOwn(await reply('Inherit Standard','Message sent.'),'serviceTier'),false);
});

test('Chat keeps unavailable saved Fast visible until Standard is selected explicitly',async t=>{
  const f=await chatFixture(t,{continueResponse:({families})=>families.get('a').runs[0]});
  f.families.get('a').runs[0].workflow.nodes[0].serviceTier='fast';
  await f.open('a');
  const tier=f.$('#next-chat-tier');
  assert.equal(tier.value,'fast');assert.equal(tier.children.find(option=>option.value==='fast').disabled,true);
  await f.input('#next-chat-input','Continue this chat');await f.$('#next-chat-form').dispatch('submit');
  await until(()=>f.$('#next-chat-hint').textContent.includes('Choose Standard'));
  assert.equal(f.calls.some(call=>call.route.endsWith('/continue')),false);
  tier.value='default';await tier.dispatch('change');await f.$('#next-chat-form').dispatch('submit');
  await until(()=>f.calls.some(call=>call.route.endsWith('/continue')));
  assert.equal(f.calls.find(call=>call.route.endsWith('/continue')).body.serviceTier,'default');
});

test('Goal resume inherits saved speed and includes an explicit Standard reset',async t=>{
  const paused={id:'speed-goal',status:'paused',objective:'Continue the saved task',revision:1,generation:1};
  const f=await chatFixture(t,{goalResponse:()=>({goal:paused})});
  f.status.models.find(row=>row.id==='gpt-6-luna').serviceTiers=['priority'];
  f.families.get('a').runs[0].nodes.agent.serviceTier='fast';
  await f.open('a');assert.equal(f.$('#next-chat-tier').value,'fast');
  const resume=async count=>{
    await until(()=>!f.$('#next-chat-goal-resume').hidden&&!f.$('#next-chat-goal-resume').disabled);
    await f.click('#next-chat-goal-resume');
    const requests=()=>f.calls.filter(call=>call.route==='/api/conversations/a/goal'&&call.body?.action==='resume');
    await until(()=>requests().length===count);
    return requests().at(-1).body;
  };
  assert.equal(Object.hasOwn(await resume(1),'serviceTier'),false);
  const tier=f.$('#next-chat-tier');tier.value='default';await tier.dispatch('change');
  assert.equal((await resume(2)).serviceTier,'default');
});

test('Chat reasoning offers only concrete choices and sends the value shown for new and saved chats',async t=>{
  const f=await chatFixture(t,{continueResponse:({families})=>families.get('a').runs[0]});
  const select=()=>f.$('#next-chat-effort');
  const choose=async value=>{select().value=value;await select().dispatch('change');};
  const inspect=()=>{
    assert.equal(select().children.some(option=>['inherit','default'].includes(option.value)),false);
    assert.equal(select().children.some(option=>/Automatic|Use application preference|Use saved chat setting/.test(option.textContent)),false);
  };
  f.status.runtimeSettings.defaultEffort='medium';f.workspace.updateStatus(f.status);
  assert.equal(select().value,'medium');inspect();
  await choose('high');inspect();
  f.status.runtimeSettings.defaultEffort='low';f.workspace.updateStatus(f.status);
  assert.equal(select().value,'high','A concrete draft stays selected when application preferences change.');
  f.families.get('a').runs[0].workflow.nodes[0].effort='default';
  await f.open('a');assert.equal(select().value,'low');inspect();
  await choose('medium');inspect();
  await f.input('#next-chat-input','Continue with Medium reasoning');await f.$('#next-chat-form').dispatch('submit');
  await until(()=>f.calls.some(call=>call.route.endsWith('/continue')));
  assert.equal(f.calls.find(call=>call.route.endsWith('/continue')).body.effort,'medium');
});

test('fixed-route replies and Goal resume reset stale provider effort even when legacy workflow effort is missing',async t=>{
  const paused={id:'fixed-goal',status:'paused',objective:'Continue the saved task',revision:1,generation:1};
  const f=await chatFixture(t,{goalResponse:()=>({goal:paused}),continueResponse:({route,families})=>families.get(route.split('/')[3]).runs[0]});
  const fixed='gateway::fixture';
  f.status.models.push({id:fixed,providerType:'compatible',supportedParameters:['tools'],available:true});
  f.status.providers=[{id:'gateway',configured:true}];
  for(const [id,stored] of [['a','high'],['b',undefined]]){
    const run=f.families.get(id).runs[0];
    Object.assign(run.workflow.nodes[0],{model:fixed,effort:stored,context:{preset:'model'}});
    run.nodes.agent.resolvedModel=fixed;
    await f.open(id);assert.equal(f.$('#next-chat-effort').disabled,true);
    await f.input('#next-chat-input','Continue saved work');
    await f.$('#next-chat-form').dispatch('submit');
    await until(()=>!f.$('#next-chat-new').disabled);
    const request=f.calls.find(call=>call.route==='/api/runs/'+id+'/continue');
    assert.ok(request,f.$('#next-chat-hint').textContent);assert.equal(request.body.effort,'default');
    await until(()=>f.$('#next-chat-hint').textContent.includes('Message sent.'));
  }
  await until(()=>!f.$('#next-chat-goal-resume').hidden && !f.$('#next-chat-goal-resume').disabled);
  await f.click('#next-chat-goal-resume');
  await until(()=>f.calls.some(call=>call.body?.action==='resume'));
  const resumed=f.calls.find(call=>call.body?.action==='resume');
  assert.equal(resumed.route,'/api/conversations/b/goal');assert.equal(resumed.body.effort,'default');
});

function selectedChatModelLabel(f){
  const select=f.$('#next-chat-model');
  return select.children.find(option=>option.value===select.value)?.textContent;
}
async function chooseChatContextModel(f,preset){
  const select=f.$('#next-chat-model'),option=select.children.find(row=>preset==='extended'
    ?/^GPT-6 Luna.*Long Context$/.test(row.textContent):row.value==='gpt-6-luna');
  assert.ok(option,'Requested model variant is present');assert.equal(Boolean(option.disabled),false);
  select.value=option.value;await select.dispatch('change');
}

test('Chat removes the manual command palette and sends former commands as ordinary text',async t=>{
  const f=await chatFixture(t,{continueResponse:({families})=>families.get('a').runs[0]});await f.open('a');
  assert.equal(f.$('#next-chat-commands'),null);assert.equal(f.$('#next-chat-command-menu'),null);
  for(const text of ['/context','/ctx','/compress','/compact','/COMPACT','/context change model','/unknown','/home/user/report.md','Please explain /compress']){
    await f.input('#next-chat-input',text);
    const before=f.calls.filter(call=>call.method==='POST').length;
    await f.$('#next-chat-form').dispatch('submit');await until(()=>f.calls.filter(call=>call.method==='POST').length===before+1);await tick();
    const request=f.calls.filter(call=>call.method==='POST').at(-1);assert.equal(request.route,'/api/runs/a/continue');assert.equal(request.body.message,text);
    assert.equal(request.body.context.autoCompact,true);
  }
  assert.equal(f.calls.some(call=>call.route.endsWith('/compact')),false);
});

test('Chat submits model-derived context without showing token settings for unknown API models',async t=>{
  const f=await chatFixture(t,{continueResponse:({families})=>families.get('b').runs[0]});
  const id='api-fixture::deepseek-v4.1-flash';
  f.status.models.push({id,model:'deepseek-v4.1-flash',displayName:'DeepSeek V4.1 Flash',
    providerType:'compatible',providerId:'api-fixture',contextWindowSource:'unknown',available:true});
  f.status.providers=[{id:'api-fixture',configured:true,type:'compatible'}];
  f.workspace.updateStatus(f.status);
  await f.open('b');
  const menu=f.$('#next-chat-model');
  assert.ok(menu.children.some(option=>option.value===id),'The real API model appears in Chat');
  menu.value=id;await menu.dispatch('change');
  assert.equal(f.$('#next-chat-context-heading').hidden,true);
  assert.equal(f.$('#next-chat-context-body').hidden,true);
  assert.equal(f.$('#next-chat-context-preset').disabled,true);
  assert.equal(f.$('#next-chat-context-meter-budget').textContent,'Model context capacity unavailable');
  await f.input('#next-chat-input','Continue with my chosen context window');
  await f.$('#next-chat-form').dispatch('submit');
  await until(()=>f.calls.some(call=>call.route==='/api/runs/b/continue'));
  const request=f.calls.find(call=>call.route==='/api/runs/b/continue').body;
  assert.equal(request.model,id,'The UI variant does not invent a provider model identifier');
  assert.deepEqual(request.context,{preset:'model',windowTokens:null,autoCompact:true});
  assert.equal(f.status.models.find(model=>model.id===id).contextWindowTokens,undefined,
    'Choosing a window never alters or invents provider-reported metadata');
  assert.ok(!f.calls.some(call=>call.route.endsWith('/compact')),
    'Changing the next-turn window does not compress or modify a live thread');
});

test('Chat upgrades saved disabled compaction for the next response while preserving budget and old run',async t=>{
  const f=await chatFixture(t,{continueResponse:({families})=>families.get('b').runs[0]});await f.open('b');
  const old=structuredClone(f.families.get('b'));
  assert.equal(f.$('#next-chat-context-body').hidden,true);
  assert.equal(f.$('#next-chat-context-heading').hidden,true);
  assert.equal(selectedChatModelLabel(f),'GPT-6 Luna');
  await f.input('#next-chat-input','Continue normally');await f.$('#next-chat-form').dispatch('submit');
  await until(()=>f.calls.some(call=>call.route.endsWith('/continue')));
  const sent=f.calls.find(call=>call.route.endsWith('/continue')).body.context;
  assert.equal(sent.autoCompact,true);assert.equal(sent.preset,'model');assert.equal(sent.windowTokens,null);
  assert.deepEqual(f.families.get('b'),old,'Historical run is not rewritten');
  assert.equal(f.calls.some(call=>call.route.endsWith('/compact')),false,'No manual request needed');
});

test('real Chat first-open restores saved context and unsent per-chat model variants survive selection and runtime status',async t=>{
  const f=await chatFixture(t,{compress:async()=>({compacted:false})});await f.open('a');
  assert.match(selectedChatModelLabel(f),/Long Context/,'The first paint uses this conversation’s saved context.');
  await chooseChatContextModel(f,'model');
  f.emit({type:'runtime.status',data:{...f.status,runtimeSettings:{defaultContext:{preset:'900k',autoCompact:false}}}});
  assert.equal(selectedChatModelLabel(f),'GPT-6 Luna');
  await f.open('b');assert.equal(selectedChatModelLabel(f),'GPT-6 Luna');
  await f.open('a');assert.equal(selectedChatModelLabel(f),'GPT-6 Luna');
  assert.equal(JSON.parse(f.storage.get('blackice.next.contextDrafts')).a.preset,'model');
  assert.equal(f.calls.filter(call=>call.method!=='GET').length,0);
});

test('successful submission commits a context draft while later per-chat edits remain isolated',async t=>{
  const f=controls(t);f.control.select('a',{preset:'extended'});
  const preset=f.$('#fixture-context-preset');preset.value='custom';await preset.dispatch('change');await f.input('#fixture-context-window','150000');
  const revision=f.control.revision,submitted=f.control.read();
  f.control.select('b',{preset:'model'});f.control.select('a',{preset:'extended'});assert.equal(f.control.read().windowTokens,150000);
  assert.equal(f.control.commit('a',submitted,revision),false,'A newer restored/edit revision is not cleared by an old receipt.');
  assert.equal(f.control.commit('a',submitted,f.control.revision),true);assert.equal(f.control.dirty,false);
  f.control.select('b',{preset:'model'});f.control.select('a',{preset:'extended'});assert.equal(f.control.read().preset,'extended','After commit the next visit takes the saved server context.');
});

test('Chat meter renders beside the composer, updates from live context events and follows the selected chat',async t=>{
  const f=await chatFixture(t);
  Object.assign(f.families.get('b').runs[0].nodes.agent.contextStatus,{measuredInputTokens:7700,estimatedInputTokens:8100});
  await f.open('a');
  const meter=f.$('#next-chat-context-meter'),usage=f.$('#next-chat-context-usage'),budget=f.$('#next-chat-context-meter-budget');
  assert.equal(meter.closest('.next-chat-composer-area'),f.$('#next-chat-form').parentElement);
  assert.equal(f.$('#next-chat-context-body').hidden,true);
  assert.equal(usage.textContent,'Context: 12,000 tokens last reported');
  f.emit({type:'agent.event',runId:'a',nodeId:'agent',data:{type:'context',context:{estimatedInputTokens:38100,inputBudgetTokens:801000}}});
  assert.equal(usage.textContent,'Context: 38,100 tokens estimated');assert.equal(budget.textContent,'801,000-token input budget');
  f.emit({type:'agent.event',runId:'a',nodeId:'agent',data:{type:'context',context:{measuredInputTokens:28400,estimatedInputTokens:38100,inputBudgetTokens:801000,remainingIsEstimate:false}}});
  assert.equal(usage.textContent,'Context: 28,400 tokens measured');
  const compression=f.$('#next-chat-context-meter-compression');
  f.emit({type:'agent.event',runId:'a',nodeId:'agent',data:{type:'context',context:{compactionState:'running',estimatedInputTokens:38100,inputBudgetTokens:801000}}});
  assert.equal(compression.hidden,false);assert.equal(compression.textContent,'Compressing context');
  f.emit({type:'agent.event',runId:'a',nodeId:'agent',data:{type:'context',context:{compactionState:'failed',compactionReason:'Fixture could not compress safely.',estimatedInputTokens:38100,inputBudgetTokens:801000}}});
  assert.equal(compression.hidden,false);assert.equal(compression.textContent,'Context compression failed: Fixture could not compress safely.');
  assert.equal(compression.title,'Fixture could not compress safely.');assert.equal(compression.dataset.error,'true');
  await f.open('b');assert.equal(usage.textContent,'Context: 7,700 tokens measured');
  assert.equal(compression.hidden,true);
  f.emit({type:'agent.event',runId:'a',nodeId:'agent',data:{type:'context',context:{actualInputTokens:99999}}});
  assert.equal(usage.textContent,'Context: 7,700 tokens measured');
  assert.equal(f.calls.filter(call=>call.method!=='GET').length,0);
});

test('actual Chat submission commits the next-turn context and subsequent clean reopen reads backend context',async t=>{
  const f=await chatFixture(t,{continueResponse:({body,families})=>{
    const next=saved('a-next',body.context,{taskId:'a'});families.set('a-next',{rootId:'a',state:'active',runs:[next]});return next;
  }});await f.open('a');
  await chooseChatContextModel(f,'model');
  await f.input('#next-chat-input','Continue with this budget');await f.$('#next-chat-form').dispatch('submit');
  await until(()=>f.$('#next-chat-hint').textContent==='Message sent. BLACKICE is working.');
  const sent=f.calls.find(call=>call.route==='/api/runs/a/continue');
  assert.deepEqual(sent.body.context,{preset:'model',windowTokens:null,autoCompact:true});
  assert.equal(sent.body.model,'gpt-6-luna','An explicit picker choice uses the canonical provider model.');
  assert.equal(selectedChatModelLabel(f),'GPT-6 Luna');
  assert.equal(Object.hasOwn(JSON.parse(f.storage.get('blackice.next.contextDrafts')),'a'),false);
  f.families.get('a-next').runs[0].workflow.nodes[0].context={preset:'extended',autoCompact:true};
  await f.open('b');await f.open('a');assert.match(selectedChatModelLabel(f),/Long Context/,'Committed draft no longer shadows newer backend context.');
  assert.equal(f.calls.filter(call=>call.method!=='GET').length,1);
});

test('successful live direction leaves the next-response context draft intact',async t=>{
  const f=await chatFixture(t),active=f.families.get('a').runs[0];active.status='running';active.settled=false;Object.assign(active.nodes.agent,{status:'running',turnId:'turn-a'});
  await f.open('a');await chooseChatContextModel(f,'model');
  await f.input('#next-chat-input','Additional direction');await f.$('#next-chat-form').dispatch('submit');await until(()=>f.$('#next-chat-hint').textContent==='Direction delivered.');
  assert.equal(f.calls.find(call=>call.route.endsWith('/steer')).body.context,undefined);
  assert.equal(JSON.parse(f.storage.get('blackice.next.contextDrafts')).a.preset,'model');
  await f.open('b');await f.open('a');assert.equal(selectedChatModelLabel(f),'GPT-6 Luna');
  assert.equal(f.calls.filter(call=>call.method!=='GET').length,1);
});

test('Stop compression stays scoped to the original operation and a cancel acknowledgement does not end pending',async t=>{
  const compact=deferred(),cancel=deferred(),calls=[];
  const f=controls(t,{api:async(route,method,body)=>{calls.push({route,method,body});return route.endsWith('/cancel')?cancel.promise:compact.promise;}});
  const a={key:'a:agent',runId:'a',nodeId:'agent'},b={key:'b:agent',runId:'b',nodeId:'agent'};
  f.control.select('a',{preset:'extended'});f.control.update({target:a});f.control.compress();
  assert.equal(f.$('#fixture-context-stop').hidden,false);await f.click('#fixture-context-stop');await f.click('#fixture-context-stop');
  assert.equal(calls.filter(call=>call.route.endsWith('/cancel')).length,1);assert.equal(calls[1].route,'/api/runs/a/cancel');
  f.control.select('b',{preset:'custom',windowTokens:64000});f.control.update({target:b});cancel.resolve({status:'cancelled'});await tick();
  assert.equal(f.control.operation(a.key).pending,true);assert.equal(f.control.operation(a.key).cancelRequested,true);assert.equal(f.$('#fixture-context-stop').hidden,true);
  assert.equal(f.control.read().windowTokens,64000);assert.doesNotMatch(f.$('#fixture-context-feedback').textContent,/Stop|cancel/);
  f.control.select('a',{preset:'extended'});f.control.update({target:a});assert.equal(f.control.isCompacting(),true);assert.match(f.$('#fixture-context-feedback').textContent,/Waiting for compression to settle/);
  compact.reject(Error('Compression cancelled.'));await tick();assert.equal(f.control.operation(a.key).pending,false);assert.match(f.$('#fixture-context-feedback').textContent,/Compression cancelled/);
});

test('Runtime Save replaces obsolete manual context defaults with model-derived defaults without disturbing unrelated settings',async t=>{
  const dom=planningDOM(t),status=info(),calls=[],runtime={defaultEffort:'high',defaultServiceTier:'default',providerIdleTimeoutMs:300000,runTimeoutMs:null,maxSubagents:3,subagentsEnabled:false,connectedGmail:true,executionGuardrails:false,defaultContext:{preset:'900k',autoCompact:false,headroomTokens:2048}};
  let savedWrite;
  const dataDir=await mkdtemp(path.join(tmpdir(),'blackice-context-default-roundtrip-'));
  const store=await new RuntimeSettingsStore({dataDir}).init();await store.update(runtime);
  t.after(async()=>{await store.close();await rm(dataDir,{recursive:true,force:true});});
  const api=async(route,method='GET',body)=>{calls.push({route,method,body});if(route==='/api/status')return{...status,runtimeSettings:structuredClone(runtime)};if(route==='/api/runtime/settings'){if(method==='POST'){savedWrite=store.update(body);Object.assign(runtime,await savedWrite);}return structuredClone(runtime);}if(route==='/api/execution/settings')return{maxConcurrentRuns:null};throw Error('Unexpected default-context fixture route');};
  const workspace=createSettingsWorkspace({mount:dom.mount,api,getStatus:()=>status,events:{subscribe:()=>()=>{}}});t.after(()=>workspace.destroy());workspace.enter();
  await until(()=>dom.$('#next-runtime-idle').value==='5');
  assert.equal(dom.$('#next-runtime-context-body').hidden,true,'No configuration editor is exposed.');
  assert.equal(dom.$('#next-runtime-context-meter'),null,'Config does not get a conversation usage meter.');
  const preset=dom.$('#next-runtime-context-preset');assert.equal(preset.disabled,true);
  workspace.updateStatus({...status,runtimeSettings:{...runtime,defaultContext:{preset:'model'}}});assert.equal(preset.value,'model');
  assert.equal(calls.filter(call=>call.method!=='GET').length,0);
  await dom.$('#next-runtime-settings-form').dispatch('submit');
  await until(()=>savedWrite);await savedWrite;
  await until(()=>dom.$('#next-runtime-feedback').textContent==='Saved.');
  const writes=calls.filter(call=>call.method==='POST');assert.equal(writes.length,1);
  assert.deepEqual(writes[0].body.defaultContext,{preset:'model',windowTokens:null,autoCompact:true,headroomTokens:null,compactAtTokens:null,keepRecentTokens:null,outputReserveTokens:null});
  assert.equal(Object.hasOwn(writes[0].body,'connectedGmail'),false,'Settings does not submit the retired Gmail preference.');
  assert.equal(runtime.connectedGmail,true,'Saving current settings preserves a legacy stored preference.');
  for(const key of ['defaultEffort','defaultServiceTier','verbosity'])assert.equal(Object.hasOwn(writes[0].body,key),false,'Config omits response choice '+key);
  assert.equal(runtime.defaultEffort,'high');assert.equal(runtime.defaultServiceTier,'default');assert.equal(Object.hasOwn(runtime,'verbosity'),false);
  assert.equal(runtime.maxSubagents,3);assert.equal(runtime.subagentsEnabled,false);
  assert.deepEqual(runtime.defaultContext,{preset:'model',windowTokens:null,autoCompact:true});
  workspace.leave();workspace.enter();await tick();await tick();assert.equal(preset.value,'model');
  assert.equal(calls.filter(call=>call.method!=='GET').length,1);
});

test('a chat workflow with Extended context can reopen, edit and save through the workflow editor',async t=>{
  const dom=chatDOM(t),calls=[];
  let stored={id:'workflow-context',name:'Saved chat workflow',settings:{context:{preset:'extended',autoCompact:true},untouched:'keep'},nodes:[{id:'agent',type:'agent',name:'Agent',prompt:'Continue work',model:'gpt-6-luna',context:{preset:'extended',windowTokens:null,autoCompact:true,headroomTokens:2048},tools:['keep-tool']}],edges:[]};
  const editor=createWorkflowEditor({mount:dom.mount,api:async(route,method='GET',body)=>{calls.push({route,method,body});if(method==='GET')return structuredClone(stored);stored=structuredClone(body);return stored;}});
  t.after(()=>editor.destroy());editor.show(structuredClone(stored));
  const preset=dom.$('#next-workflow-edit-context');assert.equal(preset.value,'extended');assert.equal(preset.children.find(option=>option.value==='extended')?.textContent,'Extended (model’s supported maximum)');
  const compact=dom.$('#next-workflow-edit-compact');compact.checked=false;await compact.dispatch('change');
  assert.equal(calls.length,0);await dom.$('#next-workflow-edit-form').dispatch('submit');await until(()=>dom.$('#next-workflow-edit-feedback').textContent==='Workflow saved.');
  assert.deepEqual(stored.nodes[0].context,{preset:'extended',windowTokens:null,autoCompact:false,headroomTokens:2048});
  assert.deepEqual(stored.nodes[0].tools,['keep-tool']);assert.equal(stored.settings.untouched,'keep');assert.equal(preset.value,'extended');
});

test('Chat Retry restores the selected failed response budget with automatic compaction, not an unsent draft',async t=>{
  const f=await chatFixture(t),run=f.families.get('b').runs[0];run.status='failed';run.nodes.agent.status='failed';run.error='Fixture failure';
  const before=structuredClone(run);await f.open('b');
  await chooseChatContextModel(f,'extended');
  const retry=[...f.mount.querySelectorAll('button')].find(el=>el.textContent==='Retry');assert.ok(retry);
  await retry.dispatch('click');await until(()=>f.calls.some(call=>call.route.endsWith('/retry')));
  assert.deepEqual(f.calls.find(call=>call.route.endsWith('/retry')).body,{context:{preset:'custom',windowTokens:96000,autoCompact:true}});
  assert.deepEqual(run,before);
});
for(const [steerResponse,message] of [[{accepted:true,queued:true,phase:'main-opening'},'Direction queued.'],[{accepted:true,delivery:'uncertain'},'Direction saved; live delivery is uncertain.']])
test('Chat shows actual live steer receipt '+message,async t=>{
 const f=await chatFixture(t,{steerResponse}),active=f.families.get('a').runs[0];active.status='running';active.settled=false;Object.assign(active.nodes.agent,{status:'running',turnId:'turn-a'});
 await f.open('a');await f.input('#next-chat-input','Preserve work');await f.$('#next-chat-form').dispatch('submit');
 await until(()=>f.$('#next-chat-hint').textContent===message);
});

test('retired controller controls stay absent while Past Chats keeps default and saved values',async t=>{
 const f=await chatFixture(t),history=f.families.get('a').runs[0];
 const configured={directoryActions:'on',chatPlanning:'on',pastChats:'on'};
 Object.assign(history,{directoryActions:'on',chatPlanning:'on',pastChats:'off'});
 const assertControls=()=>{
   for(const id of ['next-chat-directory-actions','next-chat-planning-actions','next-chat-directory-diagnostics'])assert.equal(f.$('#'+id),null);
 };
 f.workspace.updateStatus({...f.status,runtimeSettings:{chatDefaults:configured}});
 assertControls();assert.equal(f.$('#next-chat-past-chats').value,'on');
 await f.open('a');
 assertControls();assert.equal(f.$('#next-chat-past-chats').value,'off');
 f.workspace.updateStatus({...f.status,runtimeSettings:{chatDefaults:configured}});
 assertControls();assert.equal(f.$('#next-chat-past-chats').value,'off');
 assert.equal(history.directoryActions,'on');assert.equal(history.chatPlanning,'on');
});

test('Action outline stays hidden for new off work and remains available for loaded historical evidence',async t=>{
 const f=await chatFixture(t);
 const launch=[...f.mount.querySelectorAll('button')].find(button=>button.textContent==='Action outline');
 assert.ok(launch);assert.equal(launch.hidden,true);
 const a=f.families.get('a').runs[0],b=f.families.get('b').runs[0];
 Object.assign(a,{directoryActions:'off',chatPlanning:'off'});
 Object.assign(b,{directoryActions:'off',chatPlanning:'off'});
 await f.open('a');assert.equal(launch.hidden,true,'a new off conversation has no outline to advertise');
 const prior=saved('b-prior',undefined,{taskId:'b',directoryActions:'on',chatPlanning:'on'});
 f.families.get('b').runs.unshift(prior);
 f.workspace.openConversationId('b');
 await until(()=>f.workspace.getState().selected==='b'&&f.workspace.getState().runCount===2);
 assert.equal(launch.hidden,false,'prior Directory history remains reachable after an off continuation');
 const receiptRun=saved('c',undefined,{directoryActions:'off',chatPlanning:'on',planningModuleReceipts:[{type:'planning.module',runId:'c',taskId:'c',nodeId:'agent',moduleId:'builtin-decomposition',artifact:'pending-actions',phase:'completed',revision:1,actionId:'inspect'}]});
 f.families.set('c',{rootId:'c',state:'active',runs:[receiptRun]});
 await f.open('c');assert.equal(launch.hidden,false,'actual saved planning receipts also retain the viewer');
 assert.equal(prior.directoryActions,'on');assert.equal(b.directoryActions,'off');
 assert.equal(f.calls.some(call=>call.method==='POST'),false,'view selection does not change execution or history');
});

test('legacy ordinary Chat displays the current Past Chats default and submits only an explicit draft',async t=>{
 const sent=[];
 const f=await chatFixture(t,{continueResponse:({body,families})=>{
   sent.push(body);return families.get(sent.length===1?'a':'b').runs[0];
 }});
 const a=f.families.get('a').runs[0],b=f.families.get('b').runs[0];
 for(const row of [a,b])Object.assign(row.workflow,{id:'mission_chat_'+row.id,description:'A focused task started from Mission.'});
 const status=pastChats=>({...f.status,runtimeSettings:{chatDefaults:{pastChats}}});
 const selector=f.$('#next-chat-past-chats');
 f.workspace.updateStatus(status('off'));await f.open('a');assert.equal(selector.value,'off');
 f.workspace.updateStatus(status('on'));assert.equal(selector.value,'on');
 f.workspace.updateStatus(status('off'));assert.equal(selector.value,'off');
 await f.input('#next-chat-input','Continue without opting in');await f.$('#next-chat-form').dispatch('submit');
 await until(()=>sent.length===1&&f.$('#next-chat-hint').textContent==='Message sent. BLACKICE is working.');
 assert.equal(Object.hasOwn(sent[0],'pastChats'),false);
 await f.open('b');assert.equal(selector.value,'off');
 await f.input('#next-chat-past-chats','on');await selector.dispatch('change');
 await f.open('a');assert.equal(selector.value,'off','A different chat does not inherit the draft.');
 await f.open('b');assert.equal(selector.value,'on');
 await f.input('#next-chat-input','Opt this chat in explicitly');await f.$('#next-chat-form').dispatch('submit');
 await until(()=>sent.length===2);
 assert.equal(sent[1].pastChats,'on');
});

test('live diagnostic events remain quiet and never trigger extra tool calls',async t=>{
  const f=await chatFixture(t);
  await f.open('a');
  const data={revision:1,rows:[{tool:'relay_browser',action:'click',code:'BROWSER_REF_STALE',knownNotDispatched:true,count:1,message:'PRIVATE secret'}]};
  const original=f.calls.length;
  assert.equal(f.$('#next-chat-diagnostic-alarm'),null,'no live diagnostic notification is mounted');
  assert.equal(f.$('#next-chat-diagnostic-message'),null);
  f.emit({type:'diagnostic.alarm',runId:'b',data});
  f.emit({type:'diagnostic.alarm',runId:'a',data});
  f.emit({type:'diagnostic.alarm',runId:'a',data:{...data,revision:2,rows:[{...data.rows[0],count:2}]}});
  f.emit({type:'diagnostic.alarm',runId:'a',data});
  assert.equal(f.$('#next-chat-diagnostic-alarm'),null,'repeated failures never display an alarm');
  assert.doesNotMatch(f.$('#next-chat').textContent,/PRIVATE secret|Browser tool failed/);
  assert.equal(f.calls.length,original,'diagnostics do not initiate recovery or any other tool action');
  // Separate Receipts tests cover durable per-call evidence; this asserts notification behavior only.
});
test('Chat exposes normal and Long Context model choices without a separate settings panel',async t=>{
  const f=await chatFixture(t,{continueResponse:({body,families})=>{
    const next=saved('b-next',body.context,{taskId:'b'});
    families.set('b-next',{rootId:'b',state:'active',runs:[next]});
    families.set('b',{rootId:'b',state:'active',runs:[next]});
    return next;
  }});
  await f.open('b');
  const old=f.families.get('b').runs[0],before=structuredClone(old),defaults=structuredClone(f.status.runtimeSettings.defaultContext);
  assert.equal(f.$('#next-chat-context-heading').hidden,true);
  assert.equal(f.$('#next-chat-context-body').hidden,true);
  assert.ok(f.$('#next-chat-context-meter'),'Usage remains visible beside the composer.');
  const model=f.$('#next-chat-model');
  assert.ok(model.children.some(option=>option.value==='gpt-6-luna'));
  assert.ok(model.children.some(option=>/^GPT-6 Luna.*Long Context$/.test(option.textContent)));
  await chooseChatContextModel(f,'extended');
  assert.match(selectedChatModelLabel(f),/Long Context/);
  assert.equal(JSON.parse(f.storage.get('blackice.next.contextDrafts')).b.preset,'extended');
  assert.deepEqual(f.status.runtimeSettings.defaultContext,defaults);assert.equal(f.calls.some(call=>call.method==='POST'),false);
  await f.input('#next-chat-input','Continue with the supported long context budget');await f.$('#next-chat-form').dispatch('submit');
  await until(()=>f.$('#next-chat-hint').textContent==='Message sent. BLACKICE is working.');
  const sent=f.calls.find(call=>call.route==='/api/runs/b/continue');
  assert.deepEqual(sent.body.context,{preset:'extended',windowTokens:null,autoCompact:true});
  assert.equal(sent.body.model,'gpt-6-luna');
  assert.deepEqual(old,before,'A next-response choice does not rewrite the historical run.');
  assert.deepEqual(f.status.runtimeSettings.defaultContext,defaults);
  await f.open('a');await f.open('b');assert.match(selectedChatModelLabel(f),/Long Context/);
  assert.equal(f.calls.filter(call=>call.method==='POST').length,1);
});

test('long context label follows selected capacity and never invents an unknown maximum',async t=>{
  const f=controls(t),toggle=f.$('#fixture-context-toggle'),preset=f.$('#fixture-context-preset');
  assert.equal(toggle.closest('[hidden]'),null);await f.click('#fixture-context-toggle');
  f.control.update({status:info(),model:'second::gpt-6-luna'});
  const extended=()=>preset.children.find(option=>option.value==='extended');
  assert.equal(extended().textContent,'Long context — 128,000 tokens supported');assert.equal(extended().disabled,false);
  f.control.update({status:{models:[{id:'unknown-native',model:'unknown-native',displayName:'Unknown model'}]},model:'unknown-native'});
  assert.equal(extended().textContent,'Long context — maximum unavailable');assert.equal(extended().disabled,true);
  assert.equal(f.control.read().preset,'model');assert.equal(f.changed.length,0);assert.equal(f.calls.length,0);
});

test('unsent context model choices survive mounted Chat refresh and clear only after successful submission',async t=>{
  const f=await chatFixture(t,{continueResponse:({body,families})=>{
    const next=saved('b-next',body.context,{taskId:'b'});
    for(const key of ['b','b-next'])families.set(key,{rootId:'b',state:'active',runs:[next]});
    return next;
  }});
  await chooseChatContextModel(f,'extended');
  await f.refresh();assert.match(selectedChatModelLabel(f),/Long Context/,'An unsent new-chat choice survives page reload.');
  f.workspace.updateStatus(f.status);assert.match(selectedChatModelLabel(f),/Long Context/,'Default reconciliation retains the explicit draft.');
  await f.open('b');assert.equal(selectedChatModelLabel(f),'GPT-6 Luna');
  await chooseChatContextModel(f,'model');
  await f.refresh();await f.open('b');
  assert.equal(selectedChatModelLabel(f),'GPT-6 Luna');
  assert.equal(JSON.parse(f.storage.get('blackice.next.contextDrafts')).b.preset,'model');
  await f.open('a');assert.match(selectedChatModelLabel(f),/Long Context/);await f.open('b');assert.equal(selectedChatModelLabel(f),'GPT-6 Luna');
  await f.input('#next-chat-input','Save this context choice');await f.$('#next-chat-form').dispatch('submit');
  await until(()=>f.$('#next-chat-hint').textContent==='Message sent. BLACKICE is working.');
  const sent=f.calls.find(call=>call.route==='/api/runs/b/continue');assert.equal(sent.body.context.preset,'model');
  const stored=JSON.parse(f.storage.get('blackice.next.contextDrafts'));assert.equal(Object.hasOwn(stored,'b'),false);assert.equal(stored.new.preset,'extended');
  await f.refresh();await f.open('b');assert.equal(selectedChatModelLabel(f),'GPT-6 Luna');
  assert.equal(Object.hasOwn(JSON.parse(f.storage.get('blackice.next.contextDrafts')),'b'),false,'A committed choice restores from saved conversation state.');
  assert.deepEqual(f.status.runtimeSettings.defaultContext,{preset:'model',autoCompact:true});
  assert.equal(f.calls.filter(call=>call.method==='POST').length,1);
});

test('bounded context draft storage retains the currently edited conversation',async t=>{
  let saved={};const draftStorage={read:()=>structuredClone(saved),write:value=>{saved=structuredClone(value);}};
  const f=controls(t,{draftStorage});
  for(let index=0;index<51;index++){
    f.control.select('chat-'+index,{});
    f.$('#fixture-context-preset').value='extended';await f.$('#fixture-context-preset').dispatch('change');
  }
  f.control.select('chat-0',{});f.$('#fixture-context-preset').value='custom';await f.$('#fixture-context-preset').dispatch('change');
  await f.input('#fixture-context-window','450000');
  assert.equal(Object.keys(saved).length,50);assert.equal(saved['chat-0'].window,'450000');
  const restored=controls(t,{draftStorage});restored.control.select('chat-0',{});
  assert.equal(restored.control.read().windowTokens,450000);assert.equal(restored.control.dirty,true);
});

test('Automatic optional budget controls require numeric entry and preserve deliberate overrides',async t=>{
  const f=controls(t),keys={trigger:'compactAtTokens',recent:'keepRecentTokens',reserve:'outputReserveTokens',headroom:'headroomTokens'};
  f.control.select('entry',{});
  for(const [field,key] of Object.entries(keys)){
    const input=f.$('#fixture-context-'+field);
    assert.equal(input.getAttribute('type'),'text',field+' must not promote Automatic through a native number stepper');
    assert.equal(input.getAttribute('inputmode'),'numeric');
    assert.equal(input.getAttribute('min'),null);
    await f.input('#fixture-context-'+field,'256');assert.equal(f.control.read()[key],256);
    await f.input('#fixture-context-'+field,'');assert.equal(Object.hasOwn(f.control.read(),key),false);
  }
  assert.equal(f.$('#fixture-context-window').getAttribute('type'),'number','Custom window remains an explicit numeric budget.');
  f.$('#fixture-context-preset').value='extended';await f.$('#fixture-context-preset').dispatch('change');
  f.control.update({status:info(),model:'gpt-6-luna'});
  for(const key of Object.values(keys))assert.equal(Object.hasOwn(f.control.read(),key),false);
  for(const value of ['nonnumeric','12.5','255','9007199254740992','0x100','0b100000000','0o400']){
    await f.input('#fixture-context-trigger',value);
    assert.throws(()=>f.control.read(),/Compression trigger must be a whole token count/);
  }
  for(const value of ['256','256.0','2.56e2',' 256 ']){await f.input('#fixture-context-trigger',value);assert.equal(f.control.read().compactAtTokens,256);}
});

test('Defaults Save clears blank optional overrides through the real persistent settings store',async t=>{
  const dataDir=await mkdtemp(path.join(tmpdir(),'blackice-context-default-clear-'));
  const store=await new RuntimeSettingsStore({dataDir}).init();
  t.after(async()=>{await store.close();await rm(dataDir,{recursive:true,force:true});});
  const seeded={preset:'model',autoCompact:true,compactAtTokens:256,keepRecentTokens:1024,outputReserveTokens:4096,headroomTokens:2048};
  await store.update({defaultContext:seeded,defaultEffort:'high',connectedGmail:true});
  await store.update({defaultContext:{preset:'extended'}});
  assert.equal(store.get().defaultContext.compactAtTokens,256,'Partial backend patches retain unrelated overrides.');
  const dom=planningDOM(t),status=info(),calls=[];
  const api=async(route,method='GET',body)=>{
    calls.push({route,method,body});
    if(route==='/api/status')return{...status,runtimeSettings:store.get()};
    if(route==='/api/runtime/settings')return method==='POST'?store.update(body):store.get();
    if(route==='/api/execution/settings')return{maxConcurrentRuns:null};
    throw Error('Unexpected real default-context route '+route);
  };
  const workspace=createSettingsWorkspace({mount:dom.mount,api,getStatus:()=>status,events:{subscribe:()=>()=>{}}});
  t.after(()=>workspace.destroy());workspace.enter();
  await until(()=>dom.$('#next-runtime-idle').value==='5');
  for(const field of ['trigger','recent','reserve','headroom']){
    const input=dom.$('#next-runtime-context-'+field);
    assert.equal(input.disabled,true);
    assert.equal(input.value,'');
  }
  assert.equal(store.get().defaultContext.compactAtTokens,256,'Editing does not save implicitly.');
  await dom.$('#next-runtime-settings-form').dispatch('submit');
  await store.tail;await until(()=>dom.$('#next-runtime-feedback').textContent==='Saved.');
  const sent=calls.find(c=>c.route==='/api/runtime/settings'&&c.method==='POST').body.defaultContext;
  for(const key of ['compactAtTokens','keepRecentTokens','outputReserveTokens','headroomTokens']){
    assert.equal(sent[key],null,key+' must explicitly clear the previous value');
    assert.equal(Object.hasOwn(store.get().defaultContext,key),false);
  }
  assert.equal(store.get().defaultContext.preset,'model');
  assert.equal(store.get().defaultEffort,'high');assert.equal(store.get().connectedGmail,true);
  const disk=JSON.parse(await readFile(store.file,'utf8'));assert.deepEqual(disk.defaultContext,store.get().defaultContext);
  const reloaded=await new RuntimeSettingsStore({dataDir}).init();
  t.after(()=>reloaded.close());assert.deepEqual(reloaded.get().defaultContext,{preset:'model',windowTokens:null,autoCompact:true});
  workspace.leave();workspace.enter();await tick();await tick();
  for(const field of ['trigger','recent','reserve','headroom'])assert.equal(dom.$('#next-runtime-context-'+field).value,'');
});

test('invalid optional numeric drafts remain visible and invalid after refresh',async t=>{
  let saved={};const draftStorage={read:()=>structuredClone(saved),write:value=>{saved=structuredClone(value);}};
  const f=controls(t,{draftStorage});f.control.select('invalid',{});
  f.$('#fixture-context-preset').value='extended';await f.$('#fixture-context-preset').dispatch('change');
  await f.input('#fixture-context-trigger','not a token count');
  assert.throws(()=>f.control.read(),/Compression trigger must be a whole token count/);
  const restored=controls(t,{draftStorage});restored.control.select('invalid',{});
  assert.equal(restored.$('#fixture-context-trigger').value,'not a token count');
  assert.equal(restored.$('#fixture-context-preset').value,'extended');
  assert.throws(()=>restored.control.read(),/Compression trigger must be a whole token count/);
});

test('Antigravity shows Native automatic context before reporting runtime usage, preserves alias context, and allows Compress now', async t => {
  const f=controls(t,{meterOnly:true,automaticCompaction:true,calculatedOnly:true});
  const agyId='google-account::gemini-4-hydrogen', agyAlias='google-account::gemini-4-hydrogen-high';
  const status={...info(),subscriptionProviders:[{id:'google-account',name:'Google Antigravity',type:'subscription-cli',available:true}],models:[
    ...info().models,
    {id:agyId,model:agyId,providerId:'google-account',providerType:'subscription-cli',displayName:'Gemini 4 Hydrogen',available:true,
      reasoningAliases:[{id:agyAlias,effort:'high'}]},
  ]};
  f.control.update({status,model:agyId});
  assert.equal(f.$('#fixture-context-meter-budget').textContent,'Native automatic context');
  const savedTarget={key:'agy:agent',runId:'agy',nodeId:'agent',model:agyAlias,reason:''};
  f.control.update({status,model:agyId,target:savedTarget,contextStatus:{measuredInputTokens:2400,estimatedInputTokens:2400,nativeObservedWindowTokens:1048576,effectiveWindowTokens:1048576,inputBudgetTokens:1032192,nativeWindowBasis:'runtime-usage',remainingIsEstimate:false}});
  assert.match(f.$('#fixture-context-usage').textContent,/2,400 tokens measured/);
  assert.equal(f.$('#fixture-context-meter-budget').textContent,'1,032,192-token input budget');
  assert.equal(f.$('#fixture-context-compress-now').disabled,false);
  assert.equal(f.control.compress().accepted,true);
  await tick();
  assert.equal(f.calls.length,1);
  assert.equal(f.calls[0][0],'/api/runs/agy/compact');
});

test('Chat shows when history is summarized and offers presets for it',t=>{
  const f=controls(t,{meterOnly:true,automaticCompaction:true,calculatedOnly:true});
  f.control.select('saved-chat',{preset:'model'});
  f.control.update({status:info(),model:'gpt-6-luna'});
  assert.equal(f.$('#fixture-context-meter-summary-point').hidden,false);
  assert.match(f.$('#fixture-context-meter-point').innerHTML,/\(default\)/);
  assert.equal(f.control.read().compactAtTokens,undefined);
  f.control.select('other-chat',{preset:'model',compactAtTokens:64000});
  assert.equal(f.control.read().compactAtTokens,64000,'A chosen preset is kept with the conversation.');
  f.control.update({lastCompaction:{beforeTokens:160273,afterTokens:107592}});
  assert.equal(f.$('#fixture-context-meter-last').textContent,'Last summarized 160,273 → 107,592');
});

test('summary presets fit the model and default to what the server does',async()=>{
  const {summaryPointChoices,DEFAULT_SUMMARY_TOKENS,UNKNOWN_CAPACITY_SUMMARY_TOKENS}=await import('../public/next/core/context-controls.mjs');
  const server=await import('../lib/context.mjs');
  assert.equal(DEFAULT_SUMMARY_TOKENS,server.DEFAULT_COMPACT_AT_TOKENS);
  assert.equal(UNKNOWN_CAPACITY_SUMMARY_TOKENS,server.UNRESOLVED_CAPACITY_COMPACT_AT_TOKENS);
  assert.equal(summaryPointChoices(1032192)[0].label,'512,000 tokens (default)');
  assert.deepEqual(summaryPointChoices(1032192).map(choice=>choice.value),['','64000','128000','256000','825753','1032192']);
  assert.deepEqual(summaryPointChoices(100000).map(choice=>choice.value),['','64000','100000']);
});
