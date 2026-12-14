import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { ProviderRuntime } from '../lib/providers.mjs';
import { portableParameters } from '../lib/portable-tool-schema.mjs';

const composed = value => /"(oneOf|anyOf|allOf|not|if|then|else)":/.test(JSON.stringify(value));

test('alternatives on one object merge into declared fields and written requirements', () => {
  const parameters = portableParameters({
    type: 'object', properties: { action: { type: 'string', enum: ['open', 'click'] }, url: { type: 'string' }, ref: { type: 'string' } }, required: ['action'],
    oneOf: [
      { type: 'object', properties: { action: { const: 'open' }, url: { type: 'string' } }, required: ['action', 'url'] },
      { type: 'object', properties: { action: { const: 'click' }, ref: { type: 'string' } }, required: ['action', 'ref'] },
    ],
  });
  assert.equal(composed(parameters), false);
  assert.deepEqual(parameters.required, ['action']);
  assert.deepEqual(parameters.properties.action, { type: 'string', enum: ['open', 'click'] });
  assert.equal(parameters.description, 'Required arguments: action=open requires url; action=click requires ref.');
});

test('fields declared only inside alternatives survive, as an added tool may define them', () => {
  const parameters = portableParameters({ anyOf: [
    { type: 'object', properties: { kind: { const: 'id' }, id: { type: 'integer' } }, required: ['kind', 'id'] },
    { type: 'object', properties: { kind: { const: 'name' }, name: { type: 'string' } }, required: ['kind', 'name'] },
  ] });
  assert.equal(composed(parameters), false);
  assert.deepEqual(parameters, { type: 'object', required: ['kind'], description: 'Required arguments: kind=id requires id; kind=name requires name.', properties: {
    kind: { enum: ['id', 'name'] }, id: { type: 'integer' }, name: { type: 'string' } } });
});

test('nullable, nested and name-only alternatives keep a usable type', () => {
  const parameters = portableParameters({ type: 'object', properties: {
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
  assert.equal(parameters.description, 'Required arguments: needs one of: limit | fields.');
});

test('a plain schema is sent unchanged, including values that look like keywords', () => {
  const schema = { type: 'object', properties: { not: { type: 'string', enum: ['anyOf'] }, options: { type: 'object', default: { oneOf: 1 } } }, additionalProperties: false };
  assert.deepEqual(portableParameters(schema), schema);
});

class UnavailableCodex extends EventEmitter {
  status() { return { connected: false, authenticated: false, models: [] }; }
  async close() {}
}
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const done = () => json(200, { choices: [{ index: 0, message: { role: 'assistant', content: 'Done.' }, finish_reason: 'stop' }] });
const schema = { type: 'object', properties: { a: { type: 'string' } }, oneOf: [{ required: ['a'] }] };

// An endpoint that refuses composed tool schemas with the given status.
async function endpoint(t, baseUrl, status, message = 'Provider returned error') {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'blackice-portable-schema-'));
  const bodies = [];
  const runtime = await new ProviderRuntime({
    codex: new UnavailableCodex(), dataDir, idleTimeoutMs: 5000, freeRetryDelays: [1],
    modelLimitResolver: { enrich: async (_config, models) => models },
    fetchImpl: async (_url, options) => {
      if (!options.body) return json(200, { data: [] });
      const body = JSON.parse(options.body);
      bodies.push(body);
      return composed(body.tools) ? json(status, { error: { message, code: status } }) : done();
    },
  }).init();
  t.after(async () => { await runtime.close(); await rm(dataDir, { recursive: true, force: true }); });
  await runtime.saveProvider({ id: 'gateway', type: 'compatible', baseUrl, apiKey: 'test-key', models: ['any-model'], maxTokens: 128 });
  const run = (inputSchema = schema) => runtime.runAgent({ cwd: dataDir, model: 'gateway::any-model', prompt: 'Say done.', onToolCall: async () => ({ success: true, contentItems: [] }),
    dynamicTools: [{ name: 'demo', description: 'Demo.', inputSchema }] });
  return { bodies, run };
}

test('a rejected tool schema is retried once in portable form and remembered', async t => {
  const { bodies, run } = await endpoint(t, 'https://gateway.example/v1', 400);
  assert.equal((await run()).output, 'Done.');
  assert.deepEqual(bodies.map(body => composed(body.tools)), [true, false]);
  assert.equal(bodies[1].tools[0].function.description, 'Demo.');
  assert.equal(bodies[1].tools[0].function.parameters.description, 'Required arguments: needs one of: a.');
  await run();
  assert.deepEqual(bodies.map(body => composed(body.tools)), [true, false, false]);
});

test('an outage adapts only where an aggregator can hide the rejection', async t => {
  const router = await endpoint(t, 'https://openrouter.ai/api/v1', 503);
  assert.equal((await router.run()).output, 'Done.');
  assert.equal(router.bodies.length, 2);
  const direct = await endpoint(t, 'https://gateway.example/v1', 503);
  await assert.rejects(direct.run(), { code: 'PROVIDER_SERVICE' });
  assert.ok(direct.bodies.every(body => composed(body.tools)));
});

test('a refusal about something else is not repeated', async t => {
  const { bodies, run } = await endpoint(t, 'https://gateway.example/v1', 400, 'This request was blocked by the content policy.');
  await assert.rejects(run(), { code: 'PROVIDER_HTTP' });
  assert.equal(bodies.length, 1);
});

test('a rejection that portable tools cannot change is not repeated', async t => {
  const { bodies, run } = await endpoint(t, 'https://gateway.example/v1', 400);
  const plain = { type: 'object', properties: { a: { type: 'string' } } };
  await run(plain);
  assert.equal(bodies.length, 1);
  assert.deepEqual(bodies[0].tools[0].function.parameters, plain);
});
