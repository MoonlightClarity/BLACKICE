import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RuntimeSettingsStore,validateRuntimeSettings } from '../lib/runtime-settings.mjs';
import {normalizePlanningOntology} from '../public/planning-module-policy.mjs';
const defaults = { codexHistory:'codex', runTimeoutMs:null, providerIdleTimeoutMs:300000, defaultEffort:'default', defaultServiceTier:'default', defaultContext:{preset:'model',windowTokens:null,autoCompact:true}, subagentsEnabled:true, maxSubagents:3, connectedGmail:false, executionGuardrails:false, planningOntology:normalizePlanningOntology(), hiddenModelProviders:[], promptGatewayProviders:[], promptGatewayConfig:{}, promptGatewayDefaultConfig:{}, promptGatewayCustomPresets:[], chatDefaults:{directoryActions:'off',chatPlanning:'off',pastChats:'off'} };
const prefs = codexHistory => ({ ...defaults, codexHistory });

async function settingsStore(t,options={}){
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'relay-history-settings-'));
  const store=new RuntimeSettingsStore({dataDir,...options});await store.init();
  t.after(async()=>{await store.close();await fs.rm(dataDir,{recursive:true,force:true});});
  return{store,dataDir};
}
test('simultaneous context preference patches merge atomically without reverting another window',async t=>{
 const {store}=await settingsStore(t);
 await store.update({defaultContext:{preset:'model',headroomTokens:2000}});
 await Promise.all([store.update({defaultContext:{preset:'900k',headroomTokens:3000}}),store.update({defaultContext:{autoCompact:false}})]);
 assert.deepEqual(store.get().defaultContext,{preset:'900k',windowTokens:900000,autoCompact:false,headroomTokens:3000});
 assert.deepEqual(JSON.parse(await fs.readFile(store.file,'utf8')).defaultContext,store.get().defaultContext);
});

test('runtime preferences use persistent native history with no agent deadline and a five-minute API inactivity watchdog',async t=>{
  for(const codexHistory of ['relay','codex'])assert.deepEqual(validateRuntimeSettings({codexHistory}),{codexHistory:'codex'});
  for(const value of [null,undefined,[],{},'relay',{codexHistory:true},{codexHistory:'private'},{codexHistory:'relay',defaultModel:'other'},{maxConcurrentRuns:4}])assert.throws(()=>validateRuntimeSettings(value),error=>error.status===400&&error.code==='RUNTIME_SETTINGS_INVALID');
  const{store,dataDir}=await settingsStore(t);assert.deepEqual(store.get(),prefs('codex'));assert.deepEqual(await fs.readdir(dataDir),[],'ordinary startup does not create or touch provider configuration');
  const exposed=store.get();exposed.codexHistory='relay';assert.deepEqual(store.get(),prefs('codex'),'callers cannot mutate saved preferences through the getter');
});

test('BLACKICE private history is mandatory in exposed settings without rewriting old preferences on startup',async t=>{
  const {store,dataDir}=await settingsStore(t,{nativeHistoryOwner:'relay'});
  assert.equal(store.get().codexHistory,'relay');assert.deepEqual(await fs.readdir(dataDir),[]);
  await store.update({codexHistory:'codex',defaultEffort:'max'});
  assert.equal(store.get().codexHistory,'relay');assert.equal(store.get().defaultEffort,'max');
  const before=await fs.readFile(store.file,'utf8');
  const restarted=await new RuntimeSettingsStore({dataDir,nativeHistoryOwner:'relay'}).init();
  t.after(()=>restarted.close());
  assert.equal(restarted.get().codexHistory,'relay');assert.equal(await fs.readFile(store.file,'utf8'),before);
});

test('legacy history input cannot reactivate temporary sessions and preferences survive restart independently of providers',async t=>{
  const{store,dataDir}=await settingsStore(t),events=[];store.on('updated',value=>events.push(value));
  assert.deepEqual(await store.update(prefs('codex')),prefs('codex'));assert.deepEqual(events,[prefs('codex')]);
  const firstSaved=await fs.readFile(store.file,'utf8');
  assert.deepEqual(JSON.parse(firstSaved),prefs('codex'));assert.deepEqual((await fs.readdir(dataDir)).sort(),['runtime-settings.json','runtime-settings.json.bak']);
  assert.equal(await fs.readFile(store.file+'.bak','utf8'),firstSaved,'first save retains the exact default recovery bytes');
  const restarted=await new RuntimeSettingsStore({dataDir}).init();t.after(()=>restarted.close());assert.deepEqual(restarted.get(),prefs('codex'));
  await restarted.update({...prefs('relay'),defaultEffort:'high'});
  assert.equal(await fs.readFile(store.file+'.bak','utf8'),firstSaved,'compatibility saves retain the previous exact preference bytes');
  const again=await new RuntimeSettingsStore({dataDir}).init();t.after(()=>again.close());assert.deepEqual(again.get(),{...prefs('codex'),defaultEffort:'high'});
});

test('Fast defaults persist independently from reasoning and reject invalid updates without rewriting saved preferences', async t => {
  const {store,dataDir}=await settingsStore(t);
  await store.update({defaultEffort:'max',defaultServiceTier:'fast'});
  const saved=await fs.readFile(store.file,'utf8');
  const restarted=await new RuntimeSettingsStore({dataDir}).init();t.after(()=>restarted.close());
  assert.equal(restarted.get().defaultServiceTier,'fast');assert.equal(restarted.get().defaultEffort,'max');
  for(const value of [null,undefined,true,'priority','auto','ultrafast'])await assert.rejects(store.update({defaultServiceTier:value}),{code:'RUNTIME_SETTINGS_INVALID'});
  assert.equal(await fs.readFile(store.file,'utf8'),saved);
  await store.update({defaultServiceTier:'default'});assert.equal(store.get().defaultEffort,'max');assert.equal(store.get().defaultServiceTier,'default');
});

test('serialized compatibility saves publish each durable preference value and invalid updates cannot poison the queue',async t=>{
  const{store}=await settingsStore(t),events=[];store.on('updated',value=>events.push(value));
  await assert.rejects(store.update({codexHistory:'relay',unexpected:true}),{code:'RUNTIME_SETTINGS_INVALID'});
  const values=await Promise.all([store.update({...prefs('codex'),providerIdleTimeoutMs:61000}),store.update({...prefs('relay'),providerIdleTimeoutMs:62000}),store.update(prefs('codex'))]);
  assert.deepEqual(values,[{...prefs('codex'),providerIdleTimeoutMs:61000},{...prefs('codex'),providerIdleTimeoutMs:62000},prefs('codex')]);assert.deepEqual(events,values);assert.deepEqual(store.get(),prefs('codex'));assert.deepEqual(JSON.parse(await fs.readFile(store.file,'utf8')),prefs('codex'));
});

test('a failed atomic replacement keeps prior preferences and file bytes, cleans staging and permits a later save',async t=>{
  const{store,dataDir}=await settingsStore(t);await store.update(prefs('codex'));const priorFile=store.file,priorBytes=await fs.readFile(priorFile),events=[];store.on('updated',value=>events.push(value));
  const blocked=path.join(dataDir,'blocked-destination');await fs.mkdir(blocked);store.file=blocked;
  await assert.rejects(store.update({...prefs('relay'),defaultEffort:'high'}),error=>error.code==='RUNTIME_SETTINGS_SAVE_FAILED'&&error.status===500);
  assert.deepEqual(store.get(),prefs('codex'));assert.deepEqual(await fs.readFile(priorFile),priorBytes);assert.deepEqual(events,[]);assert.equal((await fs.readdir(dataDir)).some(name=>name.endsWith('.tmp')),false);
  store.file=priorFile;await store.update({...prefs('relay'),defaultEffort:'high'});assert.deepEqual(store.get(),{...prefs('codex'),defaultEffort:'high'});assert.deepEqual(events,[{...prefs('codex'),defaultEffort:'high'}]);
});

test('invalid saved history preferences are quarantined exactly and recovery stays visible without exposing contents',async t=>{
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'relay-history-invalid-'));t.after(()=>fs.rm(dataDir,{recursive:true,force:true}));
  const warnings=[];t.mock.method(console,'warn',(...args)=>warnings.push(args.join(' ')));
  const invalidHistory={codexHistory:'unsupported'},privateSettings={codexHistory:'codex',apiKey:'do-not-read-or-edit'};
  const cases=[
    {contents:'not-json',invalid:invalidHistory},
    {contents:JSON.stringify(invalidHistory),invalid:invalidHistory,backup:JSON.stringify({codexHistory:'codex',defaultEffort:'max'},null,2),backupValid:true,expected:{...prefs('codex'),defaultEffort:'max'}},
    {contents:JSON.stringify(privateSettings),invalid:privateSettings,backup:'PRIVATE_INVALID_BACKUP'},
  ];
  for(const [index,fixture] of cases.entries()){
    const directory=path.join(dataDir,String(index));await fs.mkdir(directory);
    const file=path.join(directory,'runtime-settings.json');await fs.writeFile(file,fixture.contents);
    if(fixture.backup!==undefined)await fs.writeFile(file+'.bak',fixture.backup);
    const store=new RuntimeSettingsStore({dataDir:directory});await store.init();
    try{
      assert.deepEqual(store.get(),fixture.expected||prefs('codex'));
      const quarantined=await Promise.all((await fs.readdir(directory)).filter(name=>name.includes('.corrupt-')).map(name=>fs.readFile(path.join(directory,name),'utf8')));
      assert.deepEqual(quarantined.sort(),[fixture.contents,...(fixture.backup&&!fixture.backupValid?[fixture.backup]:[])].sort(),'every invalid original remains recoverable byte for byte');
      const active=await fs.readFile(file,'utf8'),backup=await fs.readFile(file+'.bak','utf8');
      if(fixture.backupValid)assert.equal(active,fixture.backup,'valid backup recovery preserves its exact stored representation');
      else assert.deepEqual(JSON.parse(active),prefs('codex'));
      assert.equal(backup,fixture.backupValid?fixture.backup:active);
      assert.equal(warnings.length,index+1);assert.equal(warnings.at(-1),'Recovered runtime preferences using '+(fixture.backupValid?'the previous saved settings.':'application defaults.'));
      assert.doesNotMatch(warnings.join('\n'),/not-json|unsupported|do-not-read-or-edit|apiKey|PRIVATE_/);
      assert.throws(()=>validateRuntimeSettings(fixture.invalid),{code:'RUNTIME_SETTINGS_INVALID'});
      await assert.rejects(store.update(fixture.invalid),{code:'RUNTIME_SETTINGS_INVALID'});
      assert.equal(await fs.readFile(file,'utf8'),active);assert.equal(await fs.readFile(file+'.bak','utf8'),backup);
    }finally{await store.close();}
  }
});

test('closing history preferences prevents later writes without altering the saved choice',async t=>{
  const{store}=await settingsStore(t);await store.update(prefs('codex'));await store.close();
  await assert.rejects(store.update(prefs('relay')),error=>error.status===503&&/closing/.test(error.message));assert.deepEqual(store.get(),prefs('codex'));assert.deepEqual(JSON.parse(await fs.readFile(store.file,'utf8')),prefs('codex'));
});

test('legacy history-only preferences gain defaults without rewriting the saved file', async t => {
  const { store, dataDir } = await settingsStore(t); await store.close();
  const file = path.join(dataDir, 'runtime-settings.json'), saved = '{ "codexHistory": "codex" }'; await fs.writeFile(file, saved);
  const restored = await new RuntimeSettingsStore({ dataDir }).init(); t.after(() => restored.close());
  assert.deepEqual(restored.get(), prefs('codex')); assert.equal(await fs.readFile(file, 'utf8'), saved);
});

test('time budgets accept explicit unlimited and long safe integer choices without coercion', async t => {
  const { store } = await settingsStore(t);
  for (const key of ['runTimeoutMs', 'providerIdleTimeoutMs']) {
    for (const value of [null, 1, 30 * 86400000, Number.MAX_SAFE_INTEGER]) {
      assert.deepEqual(validateRuntimeSettings({ [key]: value }), { [key]: value });
      const saved = await store.update({ [key]: value }); assert.equal(saved[key], value);
    }
    for (const value of [undefined, 0, -1, 0.1, '300000', false, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1]) {
      const before = store.get(); await assert.rejects(store.update({ [key]: value }), { code: 'RUNTIME_SETTINGS_INVALID' }); assert.deepEqual(store.get(), before);
    }
  }
});

test('serialized partial changes from different windows preserve unrelated preferences', async t => {
  const { store } = await settingsStore(t);
  const result = await Promise.all([store.update({ runTimeoutMs: 120000 }), store.update({ codexHistory: 'codex' }), store.update({ providerIdleTimeoutMs: null })]);
  assert.deepEqual(result, [
    { ...defaults, runTimeoutMs: 120000 },
    { ...prefs('codex'), runTimeoutMs: 120000 },
    { ...prefs('codex'), runTimeoutMs: 120000, providerIdleTimeoutMs: null },
  ]);
  assert.deepEqual(JSON.parse(await fs.readFile(store.file, 'utf8')), result[2]);
  await store.update({ runTimeoutMs: null }); assert.deepEqual(store.get(), { ...prefs('codex'), runTimeoutMs: null, providerIdleTimeoutMs: null });
});

test('global reasoning and context defaults persist with max, ultra, 900k, and explicit automatic-compression choices', async t => {
  const {store,dataDir}=await settingsStore(t);
  for(const defaultEffort of ['default','none','minimal','low','medium','high','xhigh','max','ultra']) assert.equal((await store.update({defaultEffort})).defaultEffort,defaultEffort);
  await store.update({defaultContext:{preset:'900k',autoCompact:false}});
  const expected={...defaults,defaultEffort:'ultra',defaultContext:{preset:'900k',windowTokens:900000,autoCompact:false}};
  assert.deepEqual(store.get(),expected);
  const exposed=store.get();exposed.defaultContext.autoCompact=true;assert.deepEqual(store.get(),expected);
  const restored=await new RuntimeSettingsStore({dataDir}).init();t.after(()=>restored.close());assert.deepEqual(restored.get(),expected);
  for(const patch of [{defaultEffort:'extreme'},{defaultEffort:null},{defaultContext:null},{defaultContext:{preset:'custom'}},{defaultContext:{autoCompact:'false'}}]) await assert.rejects(store.update(patch),{code:'RUNTIME_SETTINGS_INVALID'});
  assert.deepEqual(store.get(),expected);
});


test('retired subagent preferences load as defaults while explicit internal controls retain capacity limits', async t => {
  const {store,dataDir}=await settingsStore(t);
  assert.equal(store.get().subagentsEnabled,true);
  await store.update({subagentsEnabled:false,maxSubagents:1});
  const original=await fs.readFile(store.file,'utf8');
  const restored=await new RuntimeSettingsStore({dataDir}).init();t.after(()=>restored.close());
  assert.equal(restored.get().subagentsEnabled,true);
  assert.equal(restored.get().maxSubagents,3);
  assert.equal(await fs.readFile(store.file,'utf8'),original,'startup does not rewrite historical preferences');
  await restored.update({runTimeoutMs:64000});
  assert.deepEqual(JSON.parse(await fs.readFile(store.file,'utf8')),{...defaults,runTimeoutMs:64000});
  const updated=await Promise.all([restored.update({subagentsEnabled:false}),restored.update({maxSubagents:4})]);
  assert.equal(updated.at(-1).maxSubagents,4);
  assert.deepEqual({subagentsEnabled:restored.get().subagentsEnabled,maxSubagents:restored.get().maxSubagents},{subagentsEnabled:false,maxSubagents:4});
  assert.deepEqual(validateRuntimeSettings({subagentsEnabled:false,maxSubagents:1}),{subagentsEnabled:false,maxSubagents:1},'runtime capability controls still validate independently');
  const restarted=await new RuntimeSettingsStore({dataDir}).init();t.after(()=>restarted.close());
  assert.deepEqual(restarted.get(),{...defaults,runTimeoutMs:64000});
  for(const patch of [{subagentsEnabled:'true'},{subagentsEnabled:null},{verbosity:'verbose'},{verbosity:0},{maxSubagents:0},{maxSubagents:9},{maxSubagents:'4'},{maxSubagents:2.5}]){
    const prior=restored.get();await assert.rejects(restored.update(patch),{code:'RUNTIME_SETTINGS_INVALID'});assert.deepEqual(restored.get(),prior);
  }
});

test('retired opportunity input stays invalid while saved legacy bytes remain recoverable',async t=>{
  const dataDir=await fs.mkdtemp(path.join(os.tmpdir(),'blackice-retired-opportunity-'));t.after(()=>fs.rm(dataDir,{recursive:true,force:true}));
  const file=path.join(dataDir,'runtime-settings.json'),original=JSON.stringify({maxSubagents:2,subagentOpportunity:{enabled:true}},null,2);await fs.writeFile(file,original);
  const warnings=[];t.mock.method(console,'warn',(...args)=>warnings.push(args.join(' ')));
  const store=await new RuntimeSettingsStore({dataDir}).init();
  try{
    assert.deepEqual(store.get(),prefs('codex'));assert.equal(Object.hasOwn(store.get(),'subagentOpportunity'),false);
    const quarantined=(await fs.readdir(dataDir)).filter(name=>name.startsWith('runtime-settings.json.corrupt-'));
    assert.equal(quarantined.length,1);assert.equal(await fs.readFile(path.join(dataDir,quarantined[0]),'utf8'),original);
    assert.deepEqual(warnings,['Recovered runtime preferences using application defaults.']);
    const active=await fs.readFile(file,'utf8'),backup=await fs.readFile(file+'.bak','utf8');assert.equal(backup,active);
    assert.throws(()=>validateRuntimeSettings({subagentOpportunity:{enabled:true}}),{code:'RUNTIME_SETTINGS_INVALID'});
    await assert.rejects(store.update({subagentOpportunity:{enabled:true}}),{code:'RUNTIME_SETTINGS_INVALID'});
    assert.equal(await fs.readFile(file,'utf8'),active);assert.equal(await fs.readFile(file+'.bak','utf8'),backup);
  }finally{await store.close();}
});

test('Chat defaults are validated, merge independent saves, and reopen without a stored receipt preference',async t=>{
 const {store,dataDir}=await settingsStore(t);
 assert.deepEqual(store.get().chatDefaults,defaults.chatDefaults);
 for(const chatDefaults of [{pastChats:true},{directoryDiagnostics:'maximal'},{planning:'on'},[],{},null]){
  await assert.rejects(store.update({chatDefaults}),{code:'RUNTIME_SETTINGS_INVALID'});
 }
 await Promise.all([store.update({chatDefaults:{directoryActions:'on',chatPlanning:'on'}}),store.update({chatDefaults:{pastChats:'on'}})]);
 const reopened=await new RuntimeSettingsStore({dataDir}).init();
 t.after(()=>reopened.close());
 assert.deepEqual(reopened.get().chatDefaults,{directoryActions:'on',chatPlanning:'on',pastChats:'on'});
 assert.deepEqual((JSON.parse(await fs.readFile(reopened.file,'utf8'))).chatDefaults,reopened.get().chatDefaults);
});
