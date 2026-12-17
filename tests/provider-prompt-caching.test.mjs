import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ProviderRuntime } from '../lib/providers.mjs';

const jsonResponse = body => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

async function makeRuntime(t, responder) {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'relay-cache-audit-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const requests = [];
  const fetchImpl = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    if (body) requests.push({ url: String(url), body, headers: init.headers });
    return responder(body, requests.length);
  };
  const codex = { on() {}, status() { return { connected: false }; } };
  const runtime = new ProviderRuntime({ codex, dataDir, fetchImpl });
  await runtime.init();
  return { runtime, requests, cwd: dataDir };
}

test('Anthropic messages sends ephemeral cache_control on system, last tool, and last message without mutating stored messages', async t => {
  const { runtime, requests, cwd } = await makeRuntime(t, () => jsonResponse({
    id: 'msg_1', type: 'message', role: 'assistant',
    content: [{ type: 'text', text: 'Cached ok.' }],
    stop_reason: 'end_turn',
    usage: { input_tokens: 10, cache_read_input_tokens: 90, cache_creation_input_tokens: 0, output_tokens: 5 },
  }));
  await runtime.saveProvider({ id: 'ant', type: 'anthropic', name: 'Anthropic', baseUrl: 'https://api.anthropic.com/v1', apiKey: 'sk-ant-test', enabled: true, models: [{ id: 'claude-sonnet-4-5', supportsTools: true }] });
  const tools = [
    { name: 'tool_a', description: 'A', inputSchema: { type: 'object', properties: {} } },
    { name: 'tool_b', description: 'B', inputSchema: { type: 'object', properties: {} } },
  ];
  const result = await runtime.runAgent({ cwd, model: 'ant::claude-sonnet-4-5', prompt: 'Hello cache', developerInstructions: 'System instructions', dynamicTools: tools, onToolCall: async () => ({ success: true, contentItems: [{ type: 'inputText', text: 'ok' }] }) });
  assert.equal(result.output, 'Cached ok.');
  assert.equal(result.usage.cachedInputTokens, 90);
  assert.equal(result.usage.inputTokens, 100);
  const sent = requests[0].body;
  assert.deepEqual(sent.system, [{ type: 'text', text: 'System instructions', cache_control: { type: 'ephemeral' } }]);
  assert.equal(sent.tools[0].cache_control, undefined);
  assert.deepEqual(sent.tools[1].cache_control, { type: 'ephemeral' });
  assert.deepEqual(sent.messages[0].content, [{ type: 'text', text: 'Hello cache', cache_control: { type: 'ephemeral' } }]);
});

test('OpenAI responses sends stable prompt_cache_key bound to thread id', async t => {
  const { runtime, requests, cwd } = await makeRuntime(t, () => jsonResponse({
    id: 'resp_1', status: 'completed',
    output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Responses ok.' }] }],
    usage: { input_tokens: 100, output_tokens: 5, input_tokens_details: { cached_tokens: 80 } },
  }));
  await runtime.saveProvider({ id: 'oai', type: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-test', enabled: true, models: [{ id: 'gpt-5', supportsTools: true }] });
  const result = await runtime.runAgent({ cwd, model: 'oai::gpt-5', prompt: 'Hello', developerInstructions: 'Sys' });
  assert.equal(result.usage.cachedInputTokens, 80);
  assert.equal(requests[0].body.prompt_cache_key, result.threadId);
});

test('OpenRouter anthropic/* models receive cache_control on system and last message while non-anthropic models remain plain strings', async t => {
  const { runtime, requests, cwd } = await makeRuntime(t, () => jsonResponse({
    id: 'chat_1', choices: [{ message: { role: 'assistant', content: 'OR ok.' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 50, completion_tokens: 4, prompt_tokens_details: { cached_tokens: 40 } },
  }));
  await runtime.saveProvider({ id: 'openrouter', preset: 'openrouter', type: 'compatible', name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', apiKey: 'sk-or-test', enabled: true, models: [{ id: 'anthropic/claude-sonnet-4.5', supportsTools: true }, { id: 'nvidia/nemotron-3.5-lightning:free', supportsTools: true }] });
  await runtime.runAgent({ cwd, model: 'openrouter::anthropic/claude-sonnet-4.5', prompt: 'Hello Claude on OR', developerInstructions: 'Sys OR' });
  await runtime.runAgent({ cwd, model: 'openrouter::nvidia/nemotron-3.5-lightning:free', prompt: 'Hello Nemotron', developerInstructions: 'Sys Nem' });
  assert.deepEqual(requests[0].body.messages[0].content, [{ type: 'text', text: 'Sys OR', cache_control: { type: 'ephemeral' } }]);
  assert.deepEqual(requests[0].body.messages[1].content, [{ type: 'text', text: 'Hello Claude on OR', cache_control: { type: 'ephemeral' } }]);
  assert.equal(requests[1].body.messages[0].content, 'Sys Nem');
  assert.equal(requests[1].body.messages[1].content, 'Hello Nemotron');
});
