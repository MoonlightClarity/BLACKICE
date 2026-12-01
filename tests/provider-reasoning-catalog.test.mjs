import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeCatalogModelMetadata, providerModelMetadata } from '../lib/provider-model-metadata.mjs';
import { normalizeProvider } from '../lib/provider-store.mjs';
import { createProviderModelSelection } from '../public/connection-models.mjs';

const router = { id: 'router', type: 'compatible', baseUrl: 'https://openrouter.ai/api/v1' };
const observed = (entry, provider = router) => {
  const { model } = normalizeCatalogModelMetadata({ id: 'example', ...entry }, provider);
  return { id: model.id, ...providerModelMetadata(model, { reported: true }) };
};

test('OpenRouter keeps declared effort order, its reported default, and mandatory reasoning', () => {
  const row = observed({ reasoning: { supported_efforts: ['high', 'low', 'none', 'low'], default_effort: 'low', mandatory: true, default_enabled: true } });
  assert.deepEqual(row.supportedReasoningEfforts, ['high', 'low']);
  assert.equal(row.supportsReasoningSelection, true);
  assert.equal(row.defaultReasoningEffort, 'low');
  assert.equal(row.reasoningDefaultEnabled, true);
  const off = observed({ reasoning: { supported_efforts: ['high', 'low'], default_enabled: false, default_effort: 'high' } });
  assert.equal(off.reasoningDefaultEnabled, false);
  assert.equal(off.defaultReasoningEffort, 'high', 'effort when enabled is separate from whether omission enables reasoning');
});

test('OpenRouter distinguishes all gateway levels, no effort selection, and no catalog information', () => {
  const all = observed({ reasoning: { supported_efforts: null } });
  assert.deepEqual(all.supportedReasoningEfforts, ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
  assert.equal(all.supportsReasoningSelection, true);
  assert.equal(observed({ reasoning: { supports_max_tokens: true } }).supportsReasoningSelection, false);
  assert.equal(observed({ reasoning: { supported_efforts: [] } }).supportsReasoningSelection, false);
  assert.equal(observed({ reasoning: { supported_efforts: 'invalid' } }).supportsReasoningSelection, null);
  assert.equal(observed({}).supportsReasoningSelection, null);
  assert.equal(observed({}).defaultReasoningEffort, null);
  assert.equal(observed({ reasoning: { mandatory: true, default_effort: 'none' } }).defaultReasoningEffort, null);
});

test('other compatible endpoints do not inherit the OpenRouter reasoning schema', () => {
  const raw = { reasoning: { default_effort: 'high', supported_efforts: null }, supported_parameters: ['temperature'] };
  for (const prov of [{ ...router, baseUrl: 'https://example.com/v1' }, { ...router, endpoints: { models: '/other/models' } }]) {
    const row = observed(raw, prov);
    assert.equal(row.defaultReasoningEffort, undefined);
    assert.equal(row.supportsReasoningSelection, undefined);
    assert.deepEqual(row.supportedParameters, ['temperature']);
  }
});

test('saved selection, discovery refresh and a changed endpoint preserve current capability provenance', () => {
  const previous = observed({ reasoning: { default_enabled: true, default_effort: 'high', supported_efforts: ['low', 'high'] }, supported_parameters: ['reasoning'] });
  const configured = normalizeProvider({ ...router, models: [previous] });
  assert.equal(configured.models[0].defaultReasoningEffort, 'high');
  const editor = createProviderModelSelection(configured.models);
  assert.deepEqual(editor.forSave()[0].supportedReasoningEfforts, ['low', 'high']);
  editor.setPage([observed({})]);
  const fresh = normalizeProvider({ ...router, models: editor.forSave() }, configured);
  assert.equal(fresh.models[0].defaultReasoningEffort, null);
  assert.equal(fresh.models[0].supportsReasoningSelection, null);
  assert.equal(fresh.models[0].supportedParameters, null);
  const changed = normalizeProvider({ ...configured, baseUrl: 'https://example.com/v1' }, configured);
  assert.equal(changed.models[0].defaultReasoningEffort, undefined);
  assert.equal(changed.models[0].supportedParameters, undefined);
  const legacy = normalizeProvider({ ...router, models: ['old-model'] });
  assert.equal(legacy.models[0].defaultReasoningEffort, undefined);
  assert.equal(legacy.models[0].supportsReasoningSelection, undefined);
});
