import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeCatalogModelMetadata, modelLimitMetadata } from '../lib/provider-model-metadata.mjs';

// OpenScale-style catalog row (schema 2.x): limits live on the text modality objects.
const openScaleRow = {
  schema_version: '2.4', id: 'deepseek/deepseek-v4.1-flash', name: 'DeepSeek: DeepSeek V4.1 Flash',
  input_modalities: [{ type: 'text', supported_inputs: { max_context_length: { value: 1048568, unit: 'token' } } }, { type: 'image' }],
  output_modalities: [{ type: 'text', max_length: { value: 384000, unit: 'token' }, supported_parameters: { max_tokens: { type: 'integer', min: 1, max: 384000, unit: 'token' } } }],
};
const config = { id: 'openscale', name: 'OpenScale', type: 'compatible', preset: 'compatible', baseUrl: 'https://api.openscale.so/v1' };

test('a catalog that publishes limits on modality objects is read as the endpoint limits', () => {
  const { model } = normalizeCatalogModelMetadata(openScaleRow, config);
  const limits = modelLimitMetadata(model, { reported: true, reportedAt: '2026-12-18T23:00:00.000Z' });
  assert.equal(limits.contextWindowTokens, 1048568);
  assert.equal(limits.maxOutputTokens, 384000);
  assert.equal(limits.maxOutputTokensSource, 'provider-reported');
  assert.deepEqual(model.architecture.input_modalities, ['text', 'image']);
  assert.deepEqual(model.architecture.output_modalities, ['text']);
});

test('max_tokens.max is used when the text output has no max_length', () => {
  const row = { ...openScaleRow, output_modalities: [{ type: 'text', supported_parameters: { max_tokens: { max: 65536 } } }] };
  const { model } = normalizeCatalogModelMetadata(row, config);
  assert.equal(modelLimitMetadata(model, { reported: true }).maxOutputTokens, 65536);
});

test('a fresh report does not restamp an older value it did not carry as provider-reported', () => {
  const previous = { id: 'deepseek/deepseek-v4.1-flash', maxOutputTokens: 943718, maxOutputTokensSource: 'model-reference', maxOutputObservedAt: '2026-12-18T22:00:00.000Z',
    maxOutputEvidence: { label: 'OpenRouter published model reference; configured endpoint unconfirmed', url: 'https://openrouter.ai/api/v1/models', endpointSpecific: false } };
  const carried = modelLimitMetadata({ id: previous.id }, { reported: true, reportedAt: '2026-12-18T23:05:00.000Z', previous });
  assert.equal(carried.maxOutputTokens, 943718);
  assert.equal(carried.maxOutputTokensSource, 'model-reference');
  assert.equal(carried.maxOutputObservedAt, '2026-12-18T22:00:00.000Z');
  const unknown = modelLimitMetadata({ id: previous.id }, { reported: true, reportedAt: '2026-12-18T23:05:00.000Z', previous: { id: previous.id, maxOutputTokens: 943718 } });
  assert.notEqual(unknown.maxOutputTokensSource, 'provider-reported');
  const supplied = modelLimitMetadata({ id: previous.id, max_output_tokens: 384000 }, { reported: true, reportedAt: '2026-12-18T23:05:00.000Z', previous });
  assert.equal(supplied.maxOutputTokens, 384000);
  assert.equal(supplied.maxOutputTokensSource, 'provider-reported');
});

test('a borrowed model-reference output limit is never sent as max_tokens', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../lib/providers.mjs', import.meta.url), 'utf8');
  assert.match(source, /this\.reportedOutputSource\(state\)==='model-reference'\?null:this\.reportedOutputLimit\(state\)/);
});
