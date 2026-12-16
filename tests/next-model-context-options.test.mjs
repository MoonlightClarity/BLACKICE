import test from 'node:test';
import assert from 'node:assert/strict';
import { modelContextChoices, modelContextSelection } from '../public/next/chat/model-context-options.mjs';
import { chatOptionChoices } from '../public/next/chat/options-model.mjs';
import { browseModels, groupModels } from '../public/model-browser.mjs';

const model = 'gpt-6-luna';
const status = {
  defaultModel: model,
  models: [
    { id: model, displayName: 'GPT-6 Luna', providerId: 'codex', available: true,
      runtimeDefaultContextWindowTokens: 272000, contextWindowTokens: 272000,
      maxContextWindowTokens: 872000, effectiveContextWindowPercent: 95,
      inputModalities: ['text', 'image'] },
    { id: 'api::model', displayName: 'API Model', providerId: 'api', available: true,
      contextWindowTokens: 1000000, maxContextWindowTokens: 2000000 },
  ],
  providers: [{ id: 'api', type: 'compatible', enabled: true, name: 'API' }],
};
const choices = (current = model, context = {}, runtime = status) =>
  modelContextChoices(runtime, chatOptionChoices(runtime, { model: current }), context);
const row = (result, preset, id = model) =>
  result.models.find(item => item.modelId === id && item.contextPreset === preset);

test('known native capacity adds a named display variant with canonical metadata', () => {
  const input = chatOptionChoices(status, { model }), before = structuredClone(input);
  const result = modelContextChoices(status, input, { preset: 'model' });
  const normal = row(result, 'model'), long = row(result, 'extended');
  assert.equal(normal.id, model);
  assert.equal(normal.label, 'GPT-6 Luna');
  assert.equal(long.label, 'GPT-6 Luna Long Context');
  assert.equal(long.displayName, long.label);
  assert.equal(long.available, true, 'Synthetic rows must be selectable without a catalog ID.');
  assert.notEqual(long.id, model);
  assert.equal(long.modelId, model);
  assert.equal(long.contextWindowTokens, 872000);
  assert.deepEqual(long.inputModalities, ['text', 'image']);
  assert.equal(groupModels([long], { defaultProviderId: 'codex' })[0].id, 'codex');
  assert.deepEqual(browseModels([long], { query: 'luna long context', defaultProviderId: 'codex' }), [long]);
  assert.equal(result.selected.model, model);
  assert.equal(result.modelValue, normal.id);
  assert.deepEqual(input, before);
});

test('normal and Long Context selections decode to the same canonical model', () => {
  const result = choices(model, { preset: 'extended' });
  const long = row(result, 'extended');
  assert.equal(result.modelValue, long.id);
  assert.equal(result.selected.model, model);
  assert.deepEqual(modelContextSelection(result, long.id), { model, contextPreset: 'extended' });
  assert.deepEqual(modelContextSelection(result, model), { model, contextPreset: 'model' });
});

test('Default variants keep the existing default sentinel and use its current metadata', () => {
  const result = choices('default', { preset: 'extended' });
  const long = row(result, 'extended', 'default');
  assert.equal(result.modelValue, long.id);
  assert.equal(long.label, 'Default · GPT-6 Luna Long Context');
  assert.deepEqual(modelContextSelection(result, long.id), { model: 'default', contextPreset: 'extended' });
});

test('capacity is derived from runtime metadata and never from a fixed token label', () => {
  for (const maximum of [896000, 1200000]) {
    const runtime = structuredClone(status);
    runtime.models[0].maxContextWindowTokens = maximum;
    const result = choices(model, { preset: 'extended' }, runtime);
    assert.equal(row(result, 'extended').contextWindowTokens, maximum);
    assert.equal(row(result, 'extended').label, 'GPT-6 Luna Long Context');
  }
  for (const maximum of [null, 0, 272000, 100000, Infinity, '872000']) {
    const runtime = structuredClone(status);
    runtime.models[0].maxContextWindowTokens = maximum;
    assert.equal(row(choices(model, {}, runtime), 'extended'), undefined);
  }
  const unknown = structuredClone(status);
  delete unknown.models[0].runtimeDefaultContextWindowTokens;
  delete unknown.models[0].contextWindowTokens;
  assert.equal(row(choices(model, {}, unknown), 'extended'), undefined);
});

test('unavailable, historical, and internal models receive no selectable variants', () => {
  const unavailable = structuredClone(status);
  unavailable.models[0].available = false;
  const result = choices(model, {}, unavailable);
  assert.equal(row(result, 'extended'), undefined);
  assert.throws(() => modelContextSelection(result, model), /available model/);
  const old = modelContextChoices(status, {
    selected: { model }, models: [{ id: model, label: 'Saved model', historical: true }],
  }, { preset: 'extended' });
  assert.equal(row(old, 'extended'), undefined);
  assert.throws(() => modelContextSelection(old, model), /available model/);
  for (const id of ['gpt-reserve', 'codex-auto-review']) {
    const runtime = { ...status, models: [{ ...status.models[0], id }] };
    assert.equal(row(choices(id, {}, runtime), 'extended', id), undefined);
  }
});

test('choosing an API or automatic-only native model returns to its own default context', () => {
  const result = choices('api::model', { preset: 'custom', windowTokens: 64000 });
  const api = result.models.find(item => item.id === 'api::model');
  assert.equal(api.contextPreset, 'model');
  assert.equal(result.models.filter(item => item.modelId === api.id).length, 1);
  assert.deepEqual(modelContextSelection(result, api.id), { model: api.id, contextPreset: 'model' });
  const nativeId = 'mistral-vibe::devstral';
  const runtime = { ...status,
    providers: [...status.providers, { id: 'mistral-vibe', type: 'subscription-cli' }],
    models: [...status.models, { id: nativeId, displayName: 'Vibe', providerId: 'mistral-vibe',
      providerType: 'subscription-cli', contextWindowTokens: 256000, maxContextWindowTokens: 1000000 }],
  };
  const native = choices(nativeId, { preset: 'extended' }, runtime);
  assert.equal(row(native, 'extended', nativeId), undefined);
  assert.deepEqual(modelContextSelection(native, nativeId), { model: nativeId, contextPreset: 'model' });
});

test('saved custom and legacy budgets stay untouched until an explicit named selection', () => {
  for (const preset of ['custom', '900k']) {
    const context = { preset, windowTokens: 900000, autoCompact: false,
      compactAtTokens: 600000, outputReserveTokens: 12000, headroomTokens: 2000 };
    const before = structuredClone(context), result = choices(model, context);
    assert.equal(result.modelValue, model);
    assert.equal(row(result, 'model').label, 'GPT-6 Luna · Saved context');
    assert.equal(row(result, 'extended').label, 'GPT-6 Luna Long Context');
    assert.equal(result.models.find(item => item.id === 'api::model').label, 'API Model');
    assert.deepEqual(context, before);
    assert.deepEqual(modelContextSelection(result, model), { model, contextPreset: 'model' });
  }
});

test('a saved extended choice remains visible when its capacity is temporarily unavailable', () => {
  const runtime = structuredClone(status);
  delete runtime.models[0].maxContextWindowTokens;
  const context = { preset: 'extended', windowTokens: null, autoCompact: true };
  const result = choices(model, context, runtime);
  assert.equal(result.modelValue, model);
  assert.equal(row(result, 'model').label, 'GPT-6 Luna · Saved context');
  assert.equal(row(result, 'extended'), undefined);
  assert.deepEqual(context, { preset: 'extended', windowTokens: null, autoCompact: true });
});

test('generated UI IDs cannot collide with a real model ID or be decoded by suffix', () => {
  const literal = model + '-long-context';
  const runtime = { ...status, models: [...status.models, { id: literal, displayName: 'Literal ID' }] };
  const result = choices(model, { preset: 'extended' }, runtime), long = row(result, 'extended');
  assert.notEqual(long.id, literal);
  assert.equal(new Set(result.models.map(item => item.id)).size, result.models.length);
  assert.deepEqual(modelContextSelection(result, literal), { model: literal, contextPreset: 'model' });
  assert.deepEqual(modelContextSelection(result, long.id), { model, contextPreset: 'extended' });
  assert.throws(() => modelContextSelection(result, literal + '-long-context'), /available model/);
  assert.throws(() => modelContextSelection(result, null), /available model/);
  assert.throws(() => modelContextSelection(chatOptionChoices(status, { model }), model), /available model/);
});
