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
  const dataDir = await mkdtemp(path.join(tmpdir(), 'blackice-free-retry-'));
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
  return { bodies, run: prompt => runtime.runAgent({ cwd: dataDir, model: 'router::' + model, prompt: prompt || 'Say done.' }) };
}

test('an OpenRouter free model rides out momentary rejections within the same turn', async t => {
  const { run, bodies } = await harness(t, [
    () => rejection(429, 'Provider returned error'),
    () => rejection(504, 'Provider returned error'),
    () => rejection(429, 'Provider returned error', { 'retry-after': '0.01' }),
    done,
  ]);
  assert.equal((await run()).output, 'Done.');
  assert.equal(bodies.length, 4);
  assert.equal(new Set(bodies).size, 1);
});

test('retries stop after three, and a rejected request is not repeated', async t => {
  const limited = await harness(t, [() => rejection(429, 'Provider returned error')]);
  await assert.rejects(limited.run(), { code: 'PROVIDER_RATE_LIMIT' });
  assert.equal(limited.bodies.length, 4);
  const invalid = await harness(t, [() => rejection(400, 'Provider returned error')]);
  await assert.rejects(invalid.run(), { code: 'PROVIDER_HTTP' });
  assert.equal(invalid.bodies.length, 1);
});

test('daily quotas, long waits and paid models are not retried', async t => {
  for (const [response, model] of [
    [() => rejection(429, 'Rate limit exceeded: free-models-per-day-high-balance.')],
    [() => rejection(429, 'Provider returned error', { 'retry-after': '600' })],
    [() => rejection(429, 'Provider returned error'), 'vendor/model'],
  ]) {
    const { run, bodies } = await harness(t, [response], model);
    await assert.rejects(run(), { code: 'PROVIDER_RATE_LIMIT' });
    assert.equal(bodies.length, 1);
  }
});

test('text cut through an emoji is sent as valid JSON', async t => {
  const { run, bodies } = await harness(t, [done]);
  await run('Summarize this: ' + 'ok 😀'.slice(0, 4));
  assert.doesNotMatch(bodies[0], /\\ud[89a-f][0-9a-f]{2}/i);
  assert.match(bodies[0], /ok �/);
});
