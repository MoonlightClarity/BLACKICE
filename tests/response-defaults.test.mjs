import test from 'node:test';
import assert from 'node:assert/strict';
import {createResponseDefaults,renderResponseDefaults} from '../public/response-defaults.mjs';
import nativeLuna from './fixtures/native-luna-speed-catalog.json' with { type: 'json' };
const initial={defaultEffort:'default',defaultContext:{preset:'model',windowTokens:null,autoCompact:true,headroomTokens:2000},codexHistory:'relay'};
const target=(key,value)=>({dataset:{responseDefault:key},value});
test('response defaults save only dirty fields and preserve advanced context preferences',async()=>{
 const calls=[];let current=structuredClone(initial),saved;
 const editor=createResponseDefaults({getSettings:()=>current,api:async(url,method,patch)=>{calls.push({url,method,patch});if(patch)current={...current,...patch};return structuredClone(current);},onSaved:value=>{saved=value;}});
 await editor.setOpen(true);editor.input(target('defaultEffort','ultra'));await editor.save();assert.deepEqual(calls[1].patch,{defaultEffort:'ultra'});assert.equal(saved.codexHistory,'relay');
 editor.input(target('preset','900k'));editor.input({dataset:{responseDefault:'autoCompact'},checked:false});await editor.save();assert.deepEqual(calls[2].patch,{defaultContext:{preset:'900k',windowTokens:900000,autoCompact:false}});assert.equal(editor.state.dirty,false);assert.equal(editor.state.receipt,'Defaults saved.');
});

test('Fast defaults save independently and rendering never changes preferences', async () => {
  const calls = []; let current = { ...initial, defaultEffort: 'max', defaultServiceTier: 'default' };
  const editor = createResponseDefaults({ getSettings: () => current, api: async (url, method, patch) => { calls.push({ url, method, patch }); if (patch) current = { ...current, ...patch }; return structuredClone(current); } });
  const status = { runtimeSettings: current, defaultModel: 'native', models: [{ id: 'native', serviceTiers: [{ id: 'fast' }] }] };
  assert.match(renderResponseDefaults(status), /Fast mode[\s\S]*New chats only\. Reasoning stays unchanged/); assert.equal(calls.length, 0);
  await editor.setOpen(true); editor.input(target('defaultServiceTier', 'fast')); await editor.save();
  assert.deepEqual(calls[1].patch, { defaultServiceTier: 'fast' }); assert.equal(editor.state.draft.defaultEffort, 'max');
  editor.input(target('defaultServiceTier', 'default')); await editor.save(); assert.deepEqual(calls[2].patch, { defaultServiceTier: 'default' });
  editor.input(target('defaultServiceTier', 'priority')); assert.match(editor.state.error, /Standard or Fast/); assert.equal(calls.length, 3);
  assert.match(renderResponseDefaults({ defaultModel: 'remote::model', models: [{ id: 'remote::model' }] }), /value="fast" disabled>Fast · unavailable/);
});

test('actual native Luna priority metadata leaves the Fast default selectable', () => {
  const html = renderResponseDefaults({ defaultModel: nativeLuna.id, models: [nativeLuna], runtimeSettings: { defaultServiceTier: 'fast', defaultEffort: 'max' } });
  assert.match(html, /<option value="fast" selected>Fast<\/option>/);
  assert.doesNotMatch(html, /Fast · unavailable/);
});
test('reasoning preferences show unavailable saved levels and disable a fixed model’s only choice',()=>{
 const status={defaultModel:'fixed',models:[{id:'fixed',providerId:'google-account',fixedEffort:'high',supportsReasoningSelection:false}]};
 const fixed=renderResponseDefaults(status);
 assert.match(fixed,/data-response-default="defaultEffort" disabled>.*?<option value="default" selected>[^<]*high/i);
 const saved=renderResponseDefaults({...status,runtimeSettings:{defaultEffort:'low'}});
 assert.match(saved,/data-response-default="defaultEffort" disabled>/);
 assert.doesNotMatch(saved,/value="low"/);
 const unknown=renderResponseDefaults({defaultModel:'api::custom',models:[{id:'api::custom'}]});
 assert.match(unknown,/value="medium" selected>Medium<\/option>/);
 assert.doesNotMatch(unknown,/Automatic|No override|Use application preference/);
});

test('invalid context input never reaches API and a failed save keeps the draft editable',async()=>{
 let requests=0;const editor=createResponseDefaults({getSettings:()=>initial,api:async()=>{requests++;throw Error('Endpoint offline');}});
 editor.input(target('preset','custom'));editor.input(target('windowTokens','4095'));await editor.save();assert.equal(requests,0);assert.match(editor.state.error,/4,096/);
 editor.input(target('windowTokens','900000'));await editor.save();assert.equal(requests,1);assert.equal(editor.state.dirty,true);assert.equal(editor.state.saving,false);assert.equal(editor.state.draft.defaultContext.windowTokens,'900000');assert.equal(editor.state.error,'Endpoint offline');
});
test('closing defaults prevents late responses from mutating the destroyed editor',async()=>{
 let resolve,changes=0;const editor=createResponseDefaults({getSettings:()=>initial,api:()=>new Promise(done=>{resolve=done;}),onChange:()=>changes++});
 const pending=editor.setOpen(true);assert.equal(editor.state.loading,true);editor.close();const before=changes;resolve({defaultEffort:'ultra'});await pending;assert.equal(changes,before);assert.equal(editor.state.draft,null);
});
test('rerendered open disclosures do not reload saved defaults indefinitely',async()=>{
 let requests=0;const editor=createResponseDefaults({getSettings:()=>initial,api:async()=>{requests++;return initial;}});
 await editor.setOpen(true);await editor.setOpen(true);await editor.setOpen(true);assert.equal(requests,1);assert.equal(editor.state.loading,false);
 editor.setOpen(false);await editor.setOpen(true);assert.equal(requests,2);
});
test('toggling compression sends only that preference and retains concurrently changed context',async()=>{
 let current=structuredClone(initial),patch;const editor=createResponseDefaults({getSettings:()=>current,api:async(url,method,value)=>{if(value){patch=value;current={...current,defaultContext:{...current.defaultContext,...value.defaultContext}};}return structuredClone(current);}});
 await editor.setOpen(true);current.defaultContext={preset:'900k',windowTokens:900000,autoCompact:true,headroomTokens:3000};
 editor.input({dataset:{responseDefault:'autoCompact'},checked:false});await editor.save();assert.deepEqual(patch,{defaultContext:{autoCompact:false}});assert.deepEqual(editor.state.draft.defaultContext,{preset:'900k',windowTokens:900000,autoCompact:false,headroomTokens:3000});
});
test('defaults retain unsupported selected effort and explain effective model capacity compactly',()=>{
 const html=renderResponseDefaults({defaultModel:'text',models:[{id:'text',supportedReasoningEfforts:['low']}]},{draft:{defaultEffort:'ultra',defaultContext:{preset:'900k',windowTokens:900000,autoCompact:true}},dirty:true});
 assert.match(html,/value="ultra" selected/);assert.match(html,/doesn't increase a model's supported capacity/);assert.match(html,/routine context compaction automatically/);assert.match(html,/Save preferences/);
});

test('response defaults omit retired subagent preferences and save only visible choices',async()=>{
 let current={...structuredClone(initial),subagentsEnabled:false,maxSubagents:1},patch;
 const editor=createResponseDefaults({getSettings:()=>current,api:async(url,method,value)=>{if(value){patch=value;current={...current,...value};}return structuredClone(current);}});
 await editor.setOpen(true);
 const html=renderResponseDefaults({runtimeSettings:current},editor.state);
 assert.doesNotMatch(html,/Response length/);
 assert.doesNotMatch(html,/subagents|Parallel workers|parallel agents|one agent/i);
 assert.equal(Object.hasOwn(editor.state.draft,'subagentsEnabled'),false);
 assert.equal(Object.hasOwn(editor.state.draft,'maxSubagents'),false);
 assert.equal(editor.input({dataset:{responseDefault:'subagentsEnabled'},checked:false}),false);
 assert.equal(editor.input(target('maxSubagents','4')),false);
 assert.equal(editor.state.dirty,false);
 assert.equal(editor.input(target('verbosity','detailed')),false);
 editor.input(target('defaultEffort','high'));await editor.save();
 assert.deepEqual(patch,{defaultEffort:'high'});
 assert.equal(Object.hasOwn(editor.state.draft,'verbosity'),false);
});
