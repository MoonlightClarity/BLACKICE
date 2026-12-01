import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ProviderRuntime } from '../lib/providers.mjs';

const TOTAL = 2052, BATCH = 64;
const json = value => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
const tool = { type: 'function', name: 'relay_budget_work', description: 'Confirm one fixture work item.', inputSchema: {
  type: 'object', properties: { index: { type: 'integer' } }, required: ['index'], additionalProperties: false } };
const receipt = id => ({ success: true, contentItems: [{ type: 'inputText', text: 'Confirmed ' + id }] });
const final = type => type === 'openai'
  ? { status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'All work completed.' }] }] }
  : type === 'anthropic' ? { stop_reason: 'end_turn', content: [{ type: 'text', text: 'All work completed.' }] }
  : { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'All work completed.' } }] };
const callsResponse = (type, calls) => type === 'openai'
  ? { status: 'completed', output: calls.map(c => ({ type: 'function_call', id: 'item-' + c.id, call_id: c.id, name: tool.name, arguments: JSON.stringify(c.args) })) }
  : type === 'anthropic' ? { stop_reason: 'tool_use', content: calls.map(c => ({ type: 'tool_use', id: c.id, name: tool.name, input: c.args })) }
  : { choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: null,
    tool_calls: calls.map(c => ({ id: c.id, type: 'function', function: { name: tool.name, arguments: JSON.stringify(c.args) } })) } }] };
const resultIds = (type, body) => type === 'openai'
  ? body.input.filter(m => m.type === 'function_call_output').map(m => m.call_id)
  : type === 'anthropic' ? body.messages.flatMap(m => Array.isArray(m.content) ? m.content : []).filter(m => m.type === 'tool_result').map(m => m.tool_use_id)
  : body.messages.filter(m => m.role === 'tool').map(m => m.tool_call_id);
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

class Native extends EventEmitter {
  status() { return { connected: false, authenticated: false, models: [] }; }
  async close() {}
}

async function fixture(t, { type = 'compatible', total = TOTAL, batch = BATCH, maxSteps = null } = {}) {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'provider-call-budget-'));
  let next = 0, requests = 0, lastRequest;
  const events = [], dispatched = [], checkpoints = new Set(), records = new Map();
  const runtime = await new ProviderRuntime({ codex: new Native(), dataDir,
    modelLimitResolver: { enrich: async (_config, models) => models },
    fetchImpl: async (url, options = {}) => {
      assert.ok(String(url).startsWith('http://127.0.0.1:45679/'), 'Only the synthetic fixture transport is allowed.');
      if ((options.method || 'GET') === 'GET') return json({ data: [{ id: 'fixture', context_length: 1000000, max_output_tokens: 128000 }] });
      requests++; lastRequest = JSON.parse(options.body);
      if (next >= total) return json(final(type));
      const calls = [];
      for (let end = Math.min(total, next + batch); next < end; next++) calls.push({ id: 'work-' + next, args: { index: next } });
      return json(callsResponse(type, calls));
    } }).init();
  t.after(async () => { await runtime.close(); await rm(dataDir, { recursive: true, force: true }); });
  await runtime.saveProvider({ id: 'fixture', type, baseUrl: 'http://127.0.0.1:45679/v1', models: [{
    id: 'fixture', contextWindowTokens: 1000000, maxOutputTokens: 128000, supportsTools: true }], maxSteps,
    ...(type !== 'compatible' ? { apiKey: 'synthetic-call-budget-fixture' } : {}) });

  // Exercise the actual protocol, admission, checkpoint ordering and settlement
  // paths without rewriting the same growing transcript thousands of times.
  // The final record is written/read through the production disk path below;
  // tool-settlement.test.mjs separately tests real per-effect durable writes.
  const persist = runtime.persistThread.bind(runtime);
  runtime.persistThread = async record => {
    records.set(record.id, record);
    const latest = record.pendingToolResults?.at(-1);
    if (latest) checkpoints.add(latest.call.id);
  };
  const run = (overrides = {}) => {
    const { onToolCall = c => receipt(c.callId), ...rest } = overrides;
    return runtime.runAgent({ cwd: dataDir, model: 'fixture::fixture', prompt: 'Complete every authorized fixture work item.',
      timeoutMs: null, context: { autoCompact: false, enforceKnownCapacityOnly: true }, dynamicTools: [tool],
      onEvent: event => events.push(event), ...rest,
      onToolCall: async (call, options) => {
        assert.equal(checkpoints.size, dispatched.length, 'Confirm the preceding receipt checkpoint before another callback.');
        assert.equal(call.arguments.index, dispatched.length, 'No work item is skipped or replayed.');
        dispatched.push(call.callId);
        return onToolCall(call, options);
      } });
  };
  return { runtime, run, events, dispatched, checkpoints,
    get requests() { return requests; }, get lastRequest() { return lastRequest; },
    async saved() {
      assert.equal(records.size, 1);
      const record = [...records.values()][0];
      await persist(record);
      return runtime.readThread(record.id);
    } };
}

for (const type of ['openai', 'anthropic', 'compatible']) test(type + ': successful tools continue beyond 2048 calls and reach a real final response', async t => {
  const f = await fixture(t, { type });
  const result = await f.run();
  assert.equal(result.output, 'All work completed.');
  const ids = Array.from({ length: TOTAL }, (_, i) => 'work-' + i);
  assert.deepEqual(f.dispatched, ids);
  assert.equal(f.checkpoints.size, TOTAL);
  assert.deepEqual(resultIds(type, f.lastRequest), ids, 'The final inference receives every paired confirmed result.');
  assert.equal(f.requests, Math.ceil(TOTAL / BATCH) + 1);
  assert.equal(f.events.filter(e => e.type === 'tool.result' && e.success).length, TOTAL);
  assert.equal(f.events.filter(e => e.type === 'turn' && e.status === 'completed').length, 1);
  const saved = await f.saved();
  assert.equal(saved.pendingToolCalls, undefined);
  assert.equal(saved.pendingToolResults, undefined);
  assert.equal(f.runtime.active.size, 0);
});

test('an explicitly configured API step budget still stops work with its original code', async t => {
  const f = await fixture(t, { total: 6, batch: 2, maxSteps: 2 });
  await assert.rejects(f.run(), { code: 'PROVIDER_STEP_LIMIT' });
  assert.deepEqual(f.dispatched, ['work-0', 'work-1', 'work-2', 'work-3']);
  assert.equal(f.checkpoints.size, 4);
  assert.equal(f.requests, 2);
  assert.equal(f.events.some(e => e.type === 'turn' && e.status === 'completed'), false);
  const saved = await f.saved();
  assert.equal(saved.pendingToolCalls, undefined);
  assert.deepEqual(resultIds('compatible', { messages: saved.messages }), f.dispatched);
});

test('abort after 2048 calls keeps an admitted callback leased and preserves its actual late result', async t => {
  const f = await fixture(t), entered = deferred(), release = deferred(), controller = new AbortController();
  let settled = false;
  const work = f.run({ signal: controller.signal, onToolCall: async (call, { signal }) => {
    if (call.arguments.index === 2049) { entered.resolve(signal); await release.promise; }
    return receipt(call.callId);
  } });
  const outcome = work.then(value => { settled = true; return { value }; }, error => { settled = true; return { error }; });
  try {
    const toolSignal = await Promise.race([entered.promise, outcome.then(value => { throw value.error || Error('The fixture ended before the held callback.'); })]);
    assert.equal(f.dispatched.length, 2050);
    assert.equal(f.checkpoints.size, 2049);
    controller.abort();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(toolSignal.aborted, true);
    assert.equal(settled, false);
    assert.equal(f.runtime.active.size, 1);
    assert.equal([...f.runtime.active.values()][0].toolCalls.size, 1);
  } finally { release.resolve(); }
  const result = await outcome;
  assert.equal(result.error?.code, 'ABORT_ERR');
  assert.equal(f.runtime.active.size, 0);
  assert.equal(f.dispatched.length, 2050, 'The remaining two calls never dispatch after Stop.');
  assert.equal(f.checkpoints.size, 2050);
  assert.equal(f.requests, Math.ceil(TOTAL / BATCH), 'Stop never starts another inference.');
  assert.equal(f.events.some(e => e.type === 'turn' && e.status === 'completed'), false);
  const late = f.events.find(e => e.type === 'tool.result' && e.callId === 'work-2049');
  assert.equal(late?.success, true);
  assert.equal(late?.duringSettlement, true);
  const saved = await f.saved(), paired = saved.messages.filter(m => m.role === 'tool');
  assert.equal(saved.pendingToolCalls, undefined);
  assert.equal(saved.pendingToolResults, undefined);
  assert.equal(paired.find(m => m.tool_call_id === 'work-2049').content, 'Confirmed work-2049');
  for (const id of ['work-2050', 'work-2051']) assert.match(paired.find(m => m.tool_call_id === id).content, /interrupted before its result could be confirmed/);
});
