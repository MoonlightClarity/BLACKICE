import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { ProviderRuntime } from '../lib/providers.mjs';

class UnavailableCodex extends EventEmitter {
  status() { return { connected: false, authenticated: false, models: [] }; }
  async close() {}
}
const reply = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const done = () => reply(200, { choices: [{ index: 0, message: { role: 'assistant', content: 'Done.' }, finish_reason: 'stop' }] });
const rejection = (status, message, headers) => reply(status, { error: { message, code: status } }, headers);

async function harness(t, responses, model = 'vendor/model:free') {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'blackice-muse-schema-'));
  const bodies = [];
  const runtime = await new ProviderRuntime({
    codex: new UnavailableCodex(), dataDir, idleTimeoutMs: 5000, freeRetryDelays: [1, 1, 1],
    modelLimitResolver: { enrich: async (_config, models) => models },
    fetchImpl: async (_url, options) => {
      if (!options.body) return reply(200, { data: [] });
      bodies.push(options.body);
      return responses[Math.min(bodies.length, responses.length) - 1]();
    },
  }).init();
  t.after(async () => { await runtime.close(); await rm(dataDir, { recursive: true, force: true }); });
  await runtime.saveProvider({ id: 'router', type: 'compatible', baseUrl: 'https://openrouter.ai/api/v1', apiKey: 'test-key', models: [model], maxTokens: 128 });
  return { bodies, run: options => runtime.runAgent({ cwd: dataDir, model: 'router::' + model, prompt: 'Say done.', onToolCall: async () => ({ success: true, contentItems: [] }), ...options }) };
}

const schema = { type: 'object', properties: { action: { type: 'string', enum: ['a', 'b'] }, anyOf: { type: 'string' }, list: { type: 'array', items: { type: 'object', properties: { x: { type: 'string' } }, anyOf: [{ required: ['x'] }] } } },
  required: ['action'], oneOf: [{ required: ['list'] }], not: { required: ['x'] } };
const sent = async (t, model) => {
  const { bodies, run } = await harness(t, [done], model);
  await run({ dynamicTools: [{ name: 'demo', description: 'Demo.', inputSchema: schema }] });
  return JSON.parse(bodies[0]).tools[0].function.parameters;
};

test('Meta Muse tool schemas are sent without combinators and keep every argument', async t => {
  const parameters = await sent(t, 'meta/muse-ember-1.1:free');
  assert.deepEqual(parameters, { type: 'object', properties: { action: { type: 'string', enum: ['a', 'b'] }, anyOf: { type: 'string' }, list: { type: 'array', items: { type: 'object', properties: { x: { type: 'string' } } } } }, required: ['action'] });
});

test('other models receive the declared tool schema unchanged', async t => {
  assert.deepEqual(await sent(t, 'vendor/model:free'), schema);
});
