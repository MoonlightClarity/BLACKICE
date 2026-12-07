import test from 'node:test';
import assert from 'node:assert/strict';
import {reasoningChoices,reasoningSupport,resolveReasoningEffort} from '../public/reasoning-model.mjs';
import { selectPlanningEffort } from '../public/planning-mode.mjs';
import { renderContextStatus } from '../public/context-ui.mjs';
import {createMissionWorkflow,modelFailure} from '../public/mission-model.mjs';
import {validateWorkflow} from '../lib/engine.mjs';
import {providerModelIssues,renderProviderModelRows} from '../public/connections-ui.mjs';
const status={defaultModel:'deep',models:[{id:'deep',supportedReasoningEfforts:[{reasoningEffort:'max'},{reasoningEffort:'ultra'}]},{id:'fast',displayName:'Fast',supportedReasoningEfforts:['low','medium']}]};
test('binary reasoning shows Off/On, restores legacy aliases and labels account-required thinking', () => {
  const base = 'minimax-account::m:provider:M3:v:', alias = base+'thinking';
  const model = { id:base, reasoningToggle:true, supportsReasoningSelection:true, supportedReasoningEfforts:['none','medium'],
    defaultReasoningEffort:'none', reasoningAliases:[{id:alias,effort:'medium'}] };
  const status = {defaultModel:base, models:[model]};
  assert.deepEqual(reasoningChoices(status,base).map(item => [item.value,item.label,item.available,item.verified]),
    [['none','Off',true,true],['medium','On',true,true]]);
  assert.equal(resolveReasoningEffort(status,base,'default'), 'none');
  assert.equal(resolveReasoningEffort(status,alias,'default'), 'medium');
  assert.equal(resolveReasoningEffort({...status,defaultModel:alias},'default','default'), 'medium');
  assert.equal(reasoningSupport(status,alias,'high').available, false);
  for (const [reasoningDefaultEnabled,label] of [[true,'On (required)'],[false,'Off (not adjustable)']]) {
    const fixed = {models:[{id:'fixed',supportsReasoningSelection:false,reasoningToggle:true,reasoningDefaultEnabled}]};
    assert.deepEqual(reasoningChoices(fixed,'fixed').map(item => item.label), [label]);
    assert.equal(reasoningSupport(fixed,'fixed','none').available, false);
  }
});

test('native provider Default resets a prior grade independently of the application preference', () => {
  const id = 'minimax-account::m:vendor:M4:v:thinking';
  const model = {id, providerDefaultEffort:true, defaultReasoningEffort:'default', supportsReasoningSelection:true,
    supportedReasoningEfforts:['low','medium','high','xhigh','max']};
  const status = {defaultModel:id, models:[model], runtimeSettings:{defaultEffort:'high'}};
  assert.deepEqual(reasoningChoices(status, id).map(({value,label,available,verified}) => [value,label,available,verified]), [
    ['default','Default',true,true], ['low','Low',true,true], ['medium','Medium',true,true],
    ['high','High',true,true], ['xhigh','Extra high',true,true], ['max','Max',true,true],
  ]);
  assert.equal(resolveReasoningEffort(status,id,'inherit'), 'high');
  assert.equal(resolveReasoningEffort(status,id,'default'), 'default');
  assert.equal(resolveReasoningEffort({...status,runtimeSettings:{}},id), 'default');
  const rejected = reasoningChoices(status,id,'ultra').at(-1);
  assert.equal(rejected.value,'ultra');
  assert.equal(rejected.available,false);
  assert.equal(reasoningSupport(status,id,'none').available,false);
});

test('advertised max and ultra are preserved; changing to a narrower model keeps the explicit selection actionable',()=>{
  assert.deepEqual(reasoningChoices(status).map(item=>item.value),['max','ultra']);
  assert.equal(reasoningSupport(status,'deep','ultra').available,true);
  const unsupported=reasoningChoices(status,'fast','ultra').find(item=>item.value==='ultra');
  assert.equal(unsupported.available,false);assert.match(unsupported.error,/Fast.*Ultra/);
  assert.equal(reasoningSupport(status,'fast','default').available,true);
});
test('historical default requests retain their no-override description without restoring default choices',()=>{
  const text=renderContextStatus(null,{effort:'default'});
  assert.match(text,/Reasoning request · No override/);
  assert.doesNotMatch(text,/Not adjustable/);
  assert.equal(reasoningChoices(status,'fast').some(choice=>choice.value==='default'),false);
  assert.equal(reasoningChoices({models:[{id:'fixed',supportsReasoningSelection:false}]},'fixed')[0].label,'Not adjustable');
});
test('unknown API catalogs allow exact levels without claiming provider support',()=>{
  assert.equal(reasoningSupport({},'gateway::custom','ultra').available,true);
  assert.equal(reasoningSupport({},'gateway::custom','ultra').verified,false);
  assert.equal(reasoningSupport({},'gateway::custom','invented').available,false);
});
test('new chat inherits app reasoning while explicit model default, max and ultra survive workflow validation',()=>{
  const graph=effort=>validateWorkflow(createMissionWorkflow({id:'reasoning-fixture',task:'Reason carefully.',model:'deep',...(effort?{effort}:{})}));
  assert.equal(graph().nodes[1].effort,undefined);assert.equal(graph('default').nodes[1].effort,'default');
  for(const effort of ['max','ultra'])assert.equal(graph(effort).nodes[1].effort,effort);
});
test('adjustable choices contain only concrete levels and legacy values resolve consistently', () => {
  const models = [
    { id: 'remote::native', model: 'native', defaultReasoningEffort: 'high' },
    { id: 'native', defaultReasoningEffort: 'medium', supportedReasoningEfforts: ['low', 'medium'] },
    { id: 'unknown', providerType: 'compatible' },
    { id: 'inconsistent', defaultReasoningEffort: 'high', supportedReasoningEfforts: ['low'] },
  ];
  const status = { defaultModel: 'native', models };
  assert.equal(resolveReasoningEffort(status), 'medium');
  assert.equal(resolveReasoningEffort(status, 'remote::native'), 'high');
  assert.equal(resolveReasoningEffort(status, 'inconsistent'), 'low');
  assert.equal(resolveReasoningEffort(status, 'missing'), 'medium');
  assert.equal(resolveReasoningEffort({ models: [{ model: 'legacy', defaultReasoningEffort: 'low' }] }, 'legacy'), 'low');
  for (const id of ['native', 'remote::native', 'unknown', 'inconsistent', 'missing']) {
    const choices = reasoningChoices(status, id);
    assert.ok(choices.length > 0);
    assert.ok(choices.every(choice => !['default', 'inherit'].includes(choice.value)));
    assert.ok(choices.every(choice => !/Automatic|application preference|No override/i.test(choice.label)));
  }
  const preferred = { ...status, runtimeSettings: { defaultEffort: 'low' } };
  assert.equal(resolveReasoningEffort(preferred, 'native', 'default'), 'low');
  assert.equal(resolveReasoningEffort(preferred, 'native', 'inherit'), 'low');
  assert.equal(resolveReasoningEffort(preferred, 'native', 'medium'), 'medium');
  assert.equal(resolveReasoningEffort(preferred, 'native', 'ultra'), 'ultra', 'An explicit unsupported level stays visible for correction.');
  assert.equal(resolveReasoningEffort({ ...status, runtimeSettings: { defaultEffort: 'ultra' } }, 'native'), 'medium');
});

test('fixed and catalog-managed models keep a prior explicit effort visible for correction', () => {
  const models = [
    { id: 'fixed', fixedEffort: 'high' },
    { id: 'disabled', supportsReasoningSelection: false },
    { id: 'limited', providerType: 'compatible', supportedParameters: ['include_reasoning', 'max_tokens'] },
    { id: 'empty', providerType: 'compatible', supportedParameters: [] },
  ];
  for (const model of models) {
    const choices = reasoningChoices({ models }, model.id, 'ultra');
    assert.deepEqual(choices.map(choice => choice.value), ['default', 'ultra']);
    assert.equal(choices[0].label, model.id === 'fixed' ? 'High (fixed)' : 'Not adjustable');
    assert.equal(choices[0].available, true);
    assert.equal(choices[1].available, false);
    assert.match(choices[1].error, /not adjustable/);
  }
});

test('reported reasoning off resolves to concrete None when adjustable and remains read-only otherwise', () => {
  const model = { id: 'gateway', reasoningDefaultEnabled: false, defaultReasoningEffort: 'medium' };
  assert.equal(resolveReasoningEffort({ models: [model] }, model.id), 'none');
  assert.equal(reasoningChoices({ models: [model] }, model.id)[0].label, 'None');
  model.supportsReasoningSelection = false;
  const choices = reasoningChoices({ models: [model] }, model.id);
  assert.equal(choices.length, 1);
  assert.equal(choices[0].label, 'Off (not adjustable)');
  assert.equal(resolveReasoningEffort({ models: [model] }, model.id, 'high'), 'default');
});

test('Messages excludes protocol-incompatible choices and preserves explicit unsupported history', () => {
  const model = { id: 'claude', providerType: 'anthropic' };
  const status = { models: [model] };
  assert.deepEqual(reasoningChoices(status, 'claude').map(choice => choice.value), ['low', 'medium', 'high', 'xhigh', 'max']);
  for (const level of ['ultra', 'minimal', 'none']) assert.equal(reasoningSupport(status, 'claude', level).available, false);
  assert.equal(reasoningChoices(status, 'claude', 'ultra').at(-1).available, false);
  assert.equal(reasoningSupport(status, 'claude', 'medium').verified, false);
  model.supportedReasoningEfforts = ['medium', 'ultra'];
  assert.deepEqual(reasoningChoices(status, 'claude').map(choice => choice.value), ['medium']);
  assert.equal(reasoningSupport(status, 'claude', 'medium').verified, true);
});

test('effort admission clears incompatible application preferences while preserving explicit intent', () => {
  const models = [
    { id: 'fixed', fixedEffort: 'medium' },
    { id: 'claude', providerType: 'anthropic' },
    { id: 'limited', providerType: 'compatible', supportedParameters: ['temperature'] },
    { id: 'local', providerType: 'compatible' },
    { id: 'gateway', providerType: 'compatible', supportedParameters: ['reasoning'] },
  ];
  for (const { id } of models) {
    const input = { status: { models }, model: id, defaultEffort: 'ultra' };
    assert.deepEqual(selectPlanningEffort(input), { effort: ['local', 'gateway'].includes(id) ? 'ultra' : 'default',
      source: 'application-default', requestedEffort: null });
    assert.deepEqual(selectPlanningEffort({ ...input, requestedEffort: 'ultra' }),
      { effort: 'ultra', source: 'request', requestedEffort: 'ultra' });
  }
});

test('request failures stay with their run; model warnings remain isolated and shared failures apply to siblings',()=>{
  const restricted={message:'Restricted model',scope:'model'},request={message:'This input is too long',scope:'request'};
  const provider={id:'gateway',models:[{id:'good'},{id:'restricted'},{id:'long'}],modelChecks:{restricted:{lastFailure:restricted},long:{lastFailure:request},removed:{lastFailure:restricted}}};
  const modelStatus={defaultModel:'gateway::good',providers:[provider]};
  assert.equal(modelFailure(modelStatus),null);assert.equal(modelFailure(modelStatus,'gateway::restricted'),restricted);assert.equal(modelFailure(modelStatus,'gateway::long'),null);
  assert.deepEqual(providerModelIssues(provider).map(([id])=>id),['restricted']);
  provider.lastFailure={message:'Account key expired',scope:'connection'};
  assert.equal(modelFailure(modelStatus),provider.lastFailure);
  const rows=renderProviderModelRows([{id:'restricted',lastFailure:{message:'<untrusted model error>',scope:'model'}}]);
  assert.match(rows,/&lt;untrusted model error&gt;/);assert.ok(!rows.includes('<untrusted'));
});
