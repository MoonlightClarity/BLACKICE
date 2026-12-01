import test from 'node:test';
import assert from 'node:assert/strict';
import {reasoningChoices,reasoningSupport} from '../public/reasoning-model.mjs';
import { selectPlanningEffort } from '../public/planning-mode.mjs';
import {createMissionWorkflow,modelFailure} from '../public/mission-model.mjs';
import {validateWorkflow} from '../lib/engine.mjs';
import {providerModelIssues,renderProviderModelRows} from '../public/connections-ui.mjs';
const status={defaultModel:'deep',models:[{id:'deep',supportedReasoningEfforts:[{reasoningEffort:'max'},{reasoningEffort:'ultra'}]},{id:'fast',displayName:'Fast',supportedReasoningEfforts:['low','medium']}]};
test('advertised max and ultra are preserved; changing to a narrower model keeps the explicit selection actionable',()=>{
  assert.deepEqual(reasoningChoices(status).map(item=>item.value),['default','max','ultra']);
  assert.equal(reasoningSupport(status,'deep','ultra').available,true);
  const unsupported=reasoningChoices(status,'fast','ultra').find(item=>item.value==='ultra');
  assert.equal(unsupported.available,false);assert.match(unsupported.error,/Fast.*Ultra/);
  assert.equal(reasoningSupport(status,'fast','default').available,true);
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
test('reasoning labels show only a declared consistent default on the exact model', () => {
  const models = [
    { id: 'remote::native', model: 'native', defaultReasoningEffort: 'high' },
    { id: 'native', defaultReasoningEffort: 'medium', supportedReasoningEfforts: ['low', 'medium'] },
    { id: 'unknown', providerType: 'compatible' },
    { id: 'inconsistent', defaultReasoningEffort: 'high', supportedReasoningEfforts: ['low'] },
  ];
  const status = { defaultModel: 'native', models };
  assert.equal(reasoningChoices(status)[0].label, 'Automatic (Medium)');
  assert.equal(reasoningChoices(status, 'remote::native')[0].label, 'Automatic (High)');
  for (const id of ['unknown', 'inconsistent', 'missing']) assert.equal(reasoningChoices(status, id)[0].label, 'No override');
  assert.equal(reasoningChoices({ models: [{ model: 'legacy', defaultReasoningEffort: 'low' }] }, 'legacy')[0].label, 'Automatic (Low)');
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

test('reported off by default describes the automatic behavior independently of effort controls', () => {
  const model = { id: 'gateway', reasoningDefaultEnabled: false, defaultReasoningEffort: 'medium' };
  assert.equal(reasoningChoices({ models: [model] }, model.id)[0].label, 'Automatic (Off)');
  model.supportsReasoningSelection = false;
  const choices = reasoningChoices({ models: [model] }, model.id);
  assert.equal(choices.length, 1);
  assert.equal(choices[0].label, 'Off by default (no effort control)');
});

test('Messages excludes protocol-incompatible choices and preserves explicit unsupported history', () => {
  const model = { id: 'claude', providerType: 'anthropic' };
  const status = { models: [model] };
  assert.deepEqual(reasoningChoices(status, 'claude').map(choice => choice.value), ['default', 'low', 'medium', 'high', 'xhigh', 'max']);
  for (const level of ['ultra', 'minimal', 'none']) assert.equal(reasoningSupport(status, 'claude', level).available, false);
  assert.equal(reasoningChoices(status, 'claude', 'ultra').at(-1).available, false);
  assert.equal(reasoningSupport(status, 'claude', 'medium').verified, false);
  model.supportedReasoningEfforts = ['medium', 'ultra'];
  assert.deepEqual(reasoningChoices(status, 'claude').map(choice => choice.value), ['default', 'medium']);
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
