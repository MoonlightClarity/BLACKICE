import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { ProviderRuntime } from '../lib/providers.mjs';
import { portableTool } from '../lib/portable-tool-schema.mjs';

const composed = value => /"(oneOf|anyOf|allOf|not|if|then|else)":/.test(JSON.stringify(value));

test('alternatives on one object merge into declared fields and written requirements', () => {
  const { description, parameters } = portableTool('Use the page.', {
    type: 'object', properties: { action: { type: 'string', enum: ['open', 'click'] }, url: { type: 'string' }, ref: { type: 'string' } }, required: ['action'],
    oneOf: [
      { type: 'object', properties: { action: { const: 'open' }, url: { type: 'string' } }, required: ['action', 'url'] },
      { type: 'object', properties: { action: { const: 'click' }, ref: { type: 'string' } }, required: ['action', 'ref'] },
    ],
  });
  assert.equal(composed(parameters), false);
  assert.deepEqual(parameters.required, ['action']);
  assert.deepEqual(parameters.properties.action, { type: 'string', enum: ['open', 'click'] });
  assert.equal(description, 'Use the page. Required arguments: action=open requires url; action=click requires ref.');
});

test('fields declared only inside alternatives survive, as an added tool may define them', () => {
  const { parameters } = portableTool('Find.', { anyOf: [
    { type: 'object', properties: { kind: { const: 'id' }, id: { type: 'integer' } }, required: ['kind', 'id'] },
    { type: 'object', properties: { kind: { const: 'name' }, name: { type: 'string' } }, required: ['kind', 'name'] },
  ] });
  assert.equal(composed(parameters), false);
  assert.deepEqual(parameters, { type: 'object', required: ['kind'], properties: {
    kind: { enum: ['id', 'name'] }, id: { type: 'integer' }, name: { type: 'string' } } });
});

test('nullable, nested and name-only alternatives keep a usable type', () => {
  const { description, parameters } = portableTool('', { type: 'object', properties: {
    limit: { anyOf: [{ type: 'integer', minimum: 1 }, { type: 'null' }], description: 'A limit.' },
    value: { anyOf: [{ type: 'string' }, { type: 'number' }] },
    key: { anyOf: [{ type: 'string', pattern: '^a$' }, { type: 'string', not: { pattern: 'b' } }] },
    fields: { type: 'array', items: { type: 'object', properties: { ref: { type: 'string' }, text: { type: 'string' }, paths: { type: 'array' } }, oneOf: [{ required: ['text'] }, { required: ['paths'] }] } },
  }, anyOf: [{ required: ['limit'] }, { required: ['fields'] }] });
  assert.equal(composed(parameters), false);
  assert.deepEqual(parameters.properties.limit, { type: 'integer', minimum: 1, description: 'A limit.' });
  assert.deepEqual(parameters.properties.value, {});
  assert.deepEqual(parameters.properties.key, { type: 'string' });
  assert.equal(parameters.properties.fields.items.description, 'Note: needs one of: text | paths.');
  assert.equal(parameters.required, undefined);
  assert.equal(description, 'Required arguments: needs one of: limit | fields.');
});

test('a plain schema is sent unchanged, including values that look like keywords', () => {
  const schema = { type: 'object', properties: { not: { type: 'string', enum: ['anyOf'] }, options: { type: 'object', default: { oneOf: 1 } } }, additionalProperties: false };
  assert.deepEqual(portableTool('Same.', schema), { description: 'Same.', parameters: schema });
});

class UnavailableCodex extends EventEmitter {
  status() { return { connected: false, authenticated: false, models: [] }; }
  async close() {}
}

test('third-party model APIs receive the portable form of every tool', async t => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'blackice-portable-schema-'));
  const bodies = [];
  const runtime = await new ProviderRuntime({
    codex: new UnavailableCodex(), dataDir, idleTimeoutMs: 5000,
    modelLimitResolver: { enrich: async (_config, models) => models },
    fetchImpl: async (_url, options) => {
      if (!options.body) return new Response('{"data":[]}', { headers: { 'content-type': 'application/json' } });
      bodies.push(JSON.parse(options.body));
      return new Response(JSON.stringify({ choices: [{ index: 0, message: { role: 'assistant', content: 'Done.' }, finish_reason: 'stop' }] }), { headers: { 'content-type': 'application/json' } });
    },
  }).init();
  t.after(async () => { await runtime.close(); await rm(dataDir, { recursive: true, force: true }); });
  await runtime.saveProvider({ id: 'gateway', type: 'compatible', baseUrl: 'https://gateway.example/v1', apiKey: 'test-key', models: ['any-model'], maxTokens: 128 });
  await runtime.runAgent({ cwd: dataDir, model: 'gateway::any-model', prompt: 'Say done.', onToolCall: async () => ({ success: true, contentItems: [] }),
    dynamicTools: [{ name: 'demo', description: 'Demo.', inputSchema: { type: 'object', properties: { a: { type: 'string' } }, oneOf: [{ required: ['a'] }] } }] });
  assert.equal(composed(bodies[0].tools), false);
  assert.equal(bodies[0].tools[0].function.description, 'Demo. Required arguments: needs one of: a.');
});
