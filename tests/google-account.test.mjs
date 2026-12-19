import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ProviderRuntime } from '../lib/providers.mjs';
import { parseAntigravityModels } from '../lib/gemini-account-models.mjs';
import {
  GOOGLE_ACCOUNT,
  googlePickerRows,
  isOwnedAntigravityBridgeTool,
  runGoogleAgent,
  compactGoogleAccount,
} from '../lib/google-account-chat.mjs';
import { MINIMAX_ACCOUNT } from '../lib/minimax-account.mjs';

const googleModel = 'gemini-4-hydrogen-low';
const familyModel = 'gemini-4-hydrogen';
const selection = GOOGLE_ACCOUNT + '::' + googleModel;
const familySelection = GOOGLE_ACCOUNT + '::' + familyModel;
const sessionUuid = '00000000-0000-4000-8000-000000000000';
const oldThread = 'google_account_' + googleModel + '_' + sessionUuid;

const SAMPLE_CATALOG = {
  source: 'Google Antigravity',
  models: [
    { id: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
    { id: 'gemini-4-neon-xhigh', name: 'Gemini 4 Neon (XHigh)' },
    { id: 'gemini-4-neon-medium', name: 'Gemini 4 Neon (Medium)' },
    { id: 'gemini-4-neon-low', name: 'Gemini 4 Neon (Low)' },
    { id: 'gemini-4-hydrogen-high', name: 'Gemini 4 Hydrogen (High)' },
    { id: 'gemini-4-hydrogen-xhigh', name: 'Gemini 4 Hydrogen (XHigh)' },
    { id: 'gemini-4-hydrogen-medium', name: 'Gemini 4 Hydrogen (Medium)' },
    { id: 'gemini-4-hydrogen-low', name: 'Gemini 4 Hydrogen (Low)' },
    { id: 'claude-opus-5-5-low', name: 'Claude Opus 5.5 (Low)' },
    { id: 'claude-opus-5-5-medium', name: 'Claude Opus 5.5 (Medium)' },
    { id: 'claude-opus-5-5-high', name: 'Claude Opus 5.5 (High)' },
    { id: 'gemini-pro-orchestrator', name: 'Orchestrator (Carbon)' },
  ],
};

class FakeAcpConnection extends EventEmitter {
  constructor(handler) {
    super();
    this.handler = handler;
  }
  initialize() {
    return this.handler('initialize', {});
  }
  request(method, params) {
    return this.handler(method, params, this);
  }
  async close() {
    return { closed: true, graceful: true, forced: false, exitCode: 0, signal: null };
  }
}

async function fixture(t, config = {}) {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'google-account-'));
  await writeFile(path.join(dataDir, 'providers.json'), JSON.stringify({ version: 1, defaultModel: 'codex', providers: [], ...config }));
  const codex = { status: () => ({ models: [] }), runAgent: assert.fail, close: async () => {} };
  const runtime = await new ProviderRuntime({ dataDir, codex, fetchImpl: assert.fail }).init();
  t.after(async () => { await runtime.close(); await rm(dataDir, { recursive: true, force: true }); });
  return { dataDir, runtime };
}

test('parseAntigravityModels parses leading status lines and tab-delimited choices cleanly', () => {
  const parsed = parseAntigravityModels([
    'Fetching available models...',
    'gemini-4-neon-high\tGemini 4 Neon (High)',
    'gemini-pro-orchestrator\tOrchestrator (Carbon)',
  ].join('\n'));
  assert.deepEqual(parsed, [
    { id: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
    { id: 'gemini-pro-orchestrator', name: 'Orchestrator (Carbon)' },
  ]);
  assert.throws(() => parseAntigravityModels('invalid line'), /Unexpected Antigravity/);
});

test('googlePickerRows groups thinking families and preserves historical reasoning aliases', async t => {
  const rows = googlePickerRows(SAMPLE_CATALOG);
  assert.equal(rows.length, 4);
  const neon = rows.find(r => r.id === 'google-account::gemini-4-neon');
  assert.equal(neon.displayName, 'Gemini 4 Neon');
  assert.deepEqual(neon.supportedReasoningEfforts, ['low', 'medium', 'high', 'xhigh']);
  assert.equal(neon.defaultReasoningEffort, 'high');
  assert.equal(neon.supportsImages, true);

  const opus = rows.find(r => r.id === 'google-account::claude-opus-5-5');
  assert.deepEqual(opus.supportedReasoningEfforts, ['low', 'medium', 'high']);

  const orchestrator = rows.find(r => r.id === 'google-account::gemini-pro-orchestrator');
  assert.equal(orchestrator.supportsReasoningSelection, false);

  const { runtime } = await fixture(t, { defaultModel: selection });
  runtime.nativeAccounts.catalogs.set(GOOGLE_ACCOUNT, SAMPLE_CATALOG);
  assert.equal(runtime.status().nativeAccountIds.includes(GOOGLE_ACCOUNT), true);
  assert.equal(runtime.resolveModel(selection).available, true);
  assert.equal(runtime.resolveModel(familySelection).available, true);
  assert.equal(runtime.nativeAccounts.sameModel(selection, familySelection), true);
  assert.equal(await runtime.savedThreadModel(oldThread), selection);
  await runtime.setDefaultModel(familySelection);
  assert.equal(runtime.status().defaultModelAvailable, true);
});

test('isOwnedAntigravityBridgeTool allows call_mcp_tool bridge bindings and blocks un-owned built-ins', () => {
  const bridge = {
    toolBindings: [{ name: 'relay_workspace', remoteName: 'blackice_relay_workspace_1234', nativeName: 'mcp_blackice.blackice_relay_workspace_1234' }],
  };
  assert.equal(isOwnedAntigravityBridgeTool({
    name: 'call_mcp_tool',
    title: 'MCP Tool blackice_relay_workspace_1234',
    args: { ServerName: 'blackice_abc123', ToolName: 'blackice_relay_workspace_1234' },
  }, bridge), true);
  assert.equal(isOwnedAntigravityBridgeTool({
    name: 'call_mcp_tool',
    title: 'MCP Tool other_tool',
    args: { ServerName: 'other', ToolName: 'other_tool' },
  }, bridge), false);
  assert.equal(isOwnedAntigravityBridgeTool({ name: 'run_command', title: 'Run shell command' }, bridge), false);
});

test('runGoogleAgent configures family/effort, approves call_mcp_tool MCP calls, emits context & streams, and handles continuity', async t => {
  const requests = [], events = [], permissions = [], toolCalls = [];
  let configModel = 'gemini-4-neon', configThought = 'high', onPermRequest, mcpServer, remoteObserveName;
  const open = async ({ onRequest }) => {
    onPermRequest = onRequest;
    return new FakeAcpConnection(async (method, params, conn) => {
      requests.push({ method, params });
      if (method === 'initialize') {
        return {
          protocolVersion: 1,
          agentCapabilities: { loadSession: true, mcpCapabilities: { http: true }, promptCapabilities: { image: true } },
        };
      }
      if (method === 'session/new') {
        mcpServer = params.mcpServers?.[0];
        if (mcpServer) {
          const headers = { 'Content-Type': 'application/json', Authorization: mcpServer.headers[0].value };
          const initRes = await fetch(mcpServer.url, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }) });
          const sid = initRes.headers.get('mcp-session-id');
          const listRes = await fetch(mcpServer.url, { method: 'POST', headers: { ...headers, 'Mcp-Session-Id': sid }, body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) });
          const listJson = await listRes.json();
          remoteObserveName = listJson.result.tools[0].name;
          mcpServer._sessionId = sid;
        }
        return {
          sessionId: sessionUuid,
          configOptions: [
            { id: 'model', type: 'select', currentValue: configModel, options: [{ value: 'gemini-4-neon' }, { value: 'gemini-4-hydrogen' }] },
            { id: 'thought_level', type: 'select', currentValue: configThought, options: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }, { value: 'xhigh' }] },
          ],
        };
      }
      if (method === 'session/set_config_option') {
        if (params.configId === 'model') configModel = params.value;
        if (params.configId === 'thought_level') configThought = params.value;
        return {
          configOptions: [
            { id: 'model', type: 'select', currentValue: configModel, options: [{ value: 'gemini-4-neon' }, { value: 'gemini-4-hydrogen' }] },
            { id: 'thought_level', type: 'select', currentValue: configThought, options: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }, { value: 'xhigh' }] },
          ],
        };
      }
      if (method === 'session/prompt') {
        permissions.push(await onPermRequest('session/request_permission', {
          sessionId: sessionUuid,
          toolCall: { name: 'call_mcp_tool', title: 'MCP Tool ' + remoteObserveName, args: { ServerName: mcpServer.name, ToolName: remoteObserveName } },
          options: [{ kind: 'allow_once', optionId: 'allow' }, { kind: 'reject_once', optionId: 'reject' }],
        }));
        const headers = { 'Content-Type': 'application/json', Authorization: mcpServer.headers[0].value, 'Mcp-Session-Id': mcpServer._sessionId };
        await fetch(mcpServer.url, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: remoteObserveName, arguments: {} } }) });
        permissions.push(await onPermRequest('session/request_permission', {
          sessionId: sessionUuid,
          toolCall: { name: 'run_command', title: 'Run shell command' },
          options: [{ kind: 'allow_once', optionId: 'allow' }, { kind: 'reject_once', optionId: 'reject' }],
        }));
        conn.emit('notification', { method: 'session/update', params: { sessionId: sessionUuid, update: { sessionUpdate: 'usage_update', used: 2500, size: 1048576 } } });
        conn.emit('notification', { method: 'session/update', params: { sessionId: sessionUuid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Checking tool...' } } } });
        conn.emit('notification', { method: 'session/update', params: { sessionId: sessionUuid, update: { sessionUpdate: 'tool_call' } } });
        conn.emit('notification', { method: 'session/update', params: { sessionId: sessionUuid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done.' } } } });
        return { stopReason: 'end_turn', usage: { input_tokens: 2500, output_tokens: 120, total_tokens: 2620 } };
      }
      throw Error('Unexpected method: ' + method);
    });
  };
  const validPng = 'data:image/png;base64,' + Buffer.from([
    137,80,78,71,13,10,26,10, 0,0,0,13,73,72,68,82, 0,0,0,1, 0,0,0,1, 8,2,0,0,0, 144,119,83,222,
    0,0,0,12,73,68,65,84, 8,215,99,248,255,255,63,0, 5,254,2,254, 220,204,89,231, 0,0,0,0,73,69,78,68,174,66,96,130,
  ]).toString('base64');
  const result = await runGoogleAgent({
    model: 'gemini-4-hydrogen',
    effort: 'xhigh',
    cwd: process.cwd(),
    prompt: 'Verify continuity.',
    responseOnly: true,
    inputImages: [{ imageUrl: validPng }],
    continuity: { text: 'Earlier verified fact: ALBATROSS.', transcriptPath: 'transcript.txt', checkpointTokenLimit: 1024, historyBudgetTokens: 4096 },
    dynamicTools: [{ name: 'observe', description: 'Observe.', inputSchema: { type: 'object', properties: {} } }],
    onToolCall: async call => { toolCalls.push(call); return { success: true }; },
    onEvent: event => events.push(event),
  }, { open, catalog: SAMPLE_CATALOG });

  assert.equal(configModel, 'gemini-4-hydrogen');
  assert.equal(configThought, 'xhigh');
  assert.equal(result.effort, 'xhigh');
  assert.equal(result.output, 'Done.');
  assert.equal(result.threadId, 'google_account_gemini-4-hydrogen_' + sessionUuid);
  assert.equal(toolCalls.length, 1);
  assert.deepEqual(permissions.map(p => p.outcome.optionId), ['allow', 'reject']);
  assert.ok(events.some(e => e.type === 'message' && e.phase === 'commentary' && e.text === 'Checking tool...'));
  assert.ok(events.some(e => e.type === 'context' && e.context.modelWindowTokens === 1048576 && e.context.estimatedInputTokens === 2500));
  const promptReq = requests.find(r => r.method === 'session/prompt').params;
  assert.equal(promptReq.prompt.length, 2);
  assert.equal(promptReq.prompt[1].type, 'image');
  assert.match(promptReq.prompt[0].text, /ALBATROSS/);
});

test('compactGoogleAccount sends /compact on session/load and emits refreshed context telemetry', async t => {
  const requests = [], events = [];
  const open = async () => new FakeAcpConnection(async (method, params, conn) => {
    requests.push({ method, params });
    if (method === 'initialize') return { protocolVersion: 1, agentCapabilities: { loadSession: true } };
    if (method === 'session/load') return { sessionId: params.sessionId };
    if (method === 'session/prompt') {
      assert.equal(params.prompt[0].text, '/compact');
      conn.emit('notification', { method: 'session/update', params: { sessionId: sessionUuid, update: { sessionUpdate: 'usage_update', used: 900, size: 1048576 } } });
      return { stopReason: 'end_turn', usage: { input_tokens: 900, output_tokens: 50, total_tokens: 950 } };
    }
    throw Error('Unexpected method: ' + method);
  });
  const res = await compactGoogleAccount({
    threadId: oldThread,
    cwd: process.cwd(),
    onEvent: event => events.push(event),
  }, { open });
  assert.equal(res.compacted, true);
  assert.equal(res.method, 'antigravity-acp-compact');
  assert.equal(res.context.estimatedInputTokens, 900);
  assert.equal(res.context.modelWindowTokens, 1048576);
  assert.ok(events.some(e => e.type === 'context' && e.context.estimatedInputTokens === 900));

  const { runtime } = await fixture(t);
  runtime.nativeAccounts.routes.get(GOOGLE_ACCOUNT).compact = opts => compactGoogleAccount(opts, { open });
  const viaRuntime = await runtime.compactThread(oldThread, { cwd: process.cwd() });
  assert.equal(viaRuntime.compacted, true);
});

test('legacy API connections with a native provider ID never inherit native histories or get replaced during discovery', async t => {
  const miniModel = 'm:minimax:MiniMax-M4:v:';
  const miniThread = 'minimax_account_' + Buffer.from(miniModel).toString('base64url') + '.' + Buffer.from('test-session').toString('base64url');
  const providers = [GOOGLE_ACCOUNT, MINIMAX_ACCOUNT].map(id => ({ id, type: 'compatible', name: 'Saved API', baseUrl: 'http://127.0.0.1:11600/v1', enabled: true, models: [{ id: 'local' }] }));
  const { dataDir, runtime } = await fixture(t, { providers });
  for (const [id, threadId, nativeModel] of [[GOOGLE_ACCOUNT, oldThread, selection], [MINIMAX_ACCOUNT, miniThread, MINIMAX_ACCOUNT + '::' + miniModel]]) {
    assert.equal(runtime.store.get(id).name, 'Saved API');
    assert.equal(await runtime.savedThreadModel(threadId), nativeModel);
    assert.equal(runtime.status().models.find(row => row.id === id + '::local').providerType, 'compatible');
    assert.equal(runtime.resolveModel(id + '::local').available, true);
    await assert.rejects(runtime.nativeAccounts.refresh(id), /saved API connection/i);
    await assert.rejects(runtime.runAgent({ threadId, cwd: dataDir, prompt: 'continue' }), { code: 'PROVIDER_UNAVAILABLE' });
  }
});

test('Antigravity supports optional in-session continuation and honors isStillAdmitted', async t => {
  const { runtime } = await fixture(t);
  runtime.nativeAccounts.catalogs.set(GOOGLE_ACCOUNT, SAMPLE_CATALOG);
  assert.equal(runtime.supportsOptionalFinalAdmission(GOOGLE_ACCOUNT), true);

  const prompts = [], events = [];
  const open = async () => new FakeAcpConnection(async (method, params, conn) => {
    if (method === 'initialize') return { protocolVersion: 1, agentCapabilities: { loadSession: true, mcpCapabilities: { http: true } } };
    if (method === 'session/new') return { sessionId: sessionUuid, configOptions: [{ id: 'model', type: 'select', currentValue: 'gemini-4-neon', options: [{ value: 'gemini-4-neon' }] }] };
    if (method === 'session/prompt') {
      prompts.push(params.prompt[0].text);
      const reply = prompts.length === 1 ? 'Step 1 done.' : 'Goal complete.';
      conn.emit('notification', { method: 'session/update', params: { sessionId: sessionUuid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: reply } } } });
      return { stopReason: 'end_turn', usage: { input_tokens: 100, output_tokens: 20, total_tokens: 120 } };
    }
    throw Error('Unexpected method: ' + method);
  });

  let checks = 0;
  const continued = await runGoogleAgent({
    model: 'gemini-4-neon', cwd: process.cwd(), prompt: 'Run goal.',
    onEvent: e => events.push(e),
    onBeforeFinal: () => ++checks === 1 ? { continue: true, prompt: 'Next step.', isStillAdmitted: () => true } : null,
  }, { open, catalog: SAMPLE_CATALOG });
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /^\[BLACKICE INTERNAL CONTINUATION\]\nNext step\./);
  assert.equal(continued.output, 'Goal complete.');
  assert.equal(events.filter(e => e.type === 'planning.continuation').length, 1);

  prompts.length = 0; events.length = 0;
  const superseded = await runGoogleAgent({
    model: 'gemini-4-neon', cwd: process.cwd(), prompt: 'Run goal.',
    onEvent: e => events.push(e),
    onBeforeFinal: () => ({ continue: true, prompt: 'Should not run.', isStillAdmitted: () => false }),
  }, { open, catalog: SAMPLE_CATALOG });
  assert.equal(prompts.length, 1);
  assert.equal(superseded.output, 'Step 1 done.');
  assert.ok(events.some(e => e.type === 'host.final-review' && e.reviewDecision === 'superseded'));
});

test('Antigravity recovers in-session when built-in tool rejection or pre-tool commentary yields empty end_turn', async t => {
  let promptCount = 0;
  const open = async ({ onRequest }) => new FakeAcpConnection(async (method, params, conn) => {
    if (method === 'initialize') return { protocolVersion: 1, agentCapabilities: { loadSession: true, mcpCapabilities: { http: true } } };
    if (method === 'session/new') return { sessionId: sessionUuid, configOptions: [{ id: 'model', type: 'select', currentValue: 'gemini-4-neon', options: [{ value: 'gemini-4-neon' }] }] };
    if (method === 'session/prompt') {
      promptCount++;
      if (promptCount === 1) {
        const decision = await onRequest('session/request_permission', {
          sessionId: sessionUuid,
          toolCall: { name: 'run_command', title: 'Run shell' },
          options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'reject', kind: 'reject_once' }],
        });
        assert.equal(decision.outcome.optionId, 'reject');
        return { stopReason: 'end_turn', usage: { input_tokens: 100, output_tokens: 10, total_tokens: 110 } };
      }
      if (promptCount === 2) {
        assert.match(params.prompt[0].text, /run_command/);
        conn.emit('notification', { method: 'session/update', params: { sessionId: sessionUuid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Working via MCP...' } } } });
        conn.emit('notification', { method: 'session/update', params: { sessionId: sessionUuid, update: { sessionUpdate: 'tool_call', name: 'call_mcp_tool' } } });
        return { stopReason: 'end_turn', usage: { input_tokens: 120, output_tokens: 20, total_tokens: 140 } };
      }
      assert.match(params.prompt[0].text, /interim commentary/);
      conn.emit('notification', { method: 'session/update', params: { sessionId: sessionUuid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Recovered final answer.' } } } });
      return { stopReason: 'end_turn', usage: { input_tokens: 140, output_tokens: 30, total_tokens: 170 } };
    }
    throw Error('Unexpected method: ' + method);
  });

  const result = await runGoogleAgent({
    model: 'gemini-4-neon',
    cwd: process.cwd(),
    prompt: 'Inspect workspace.',
    dynamicTools: [{ name: 'relay_workspace', description: 'List files', inputSchema: { type: 'object', properties: { action: { type: 'string' } } } }],
    onToolCall: async () => ({ success: true, contentItems: [{ type: 'inputText', text: 'ok' }] }),
  }, { open, catalog: SAMPLE_CATALOG });
  assert.equal(promptCount, 3);
  assert.equal(result.output, 'Recovered final answer.');

  const failingOpen = async ({ onRequest }) => new FakeAcpConnection(async (method) => {
    if (method === 'initialize') return { protocolVersion: 1, agentCapabilities: { loadSession: true, mcpCapabilities: { http: true } } };
    if (method === 'session/new') return { sessionId: sessionUuid, configOptions: [{ id: 'model', type: 'select', currentValue: 'gemini-4-neon', options: [{ value: 'gemini-4-neon' }] }] };
    if (method === 'session/prompt') {
      await onRequest('session/request_permission', {
        sessionId: sessionUuid,
        toolCall: { name: 'find_by_name', title: 'Find files' },
        options: [{ optionId: 'reject', kind: 'reject_once' }],
      });
      return { stopReason: 'end_turn', usage: { input_tokens: 100, output_tokens: 10, total_tokens: 110 } };
    }
    throw Error('Unexpected method: ' + method);
  });
  await assert.rejects(
    runGoogleAgent({ model: 'gemini-4-neon', cwd: process.cwd(), prompt: 'Always fails.' }, { open: failingOpen, catalog: SAMPLE_CATALOG }),
    err => /find_by_name/.test(err.message) && !/\(end_turn\)/.test(err.message),
  );
});

test('an exhausted Antigravity quota notice is a rate limit, not an answer', async () => {
  const { accountLimitNotice } = await import('../lib/google-account-chat.mjs');
  const limit = accountLimitNotice('[BLACKICE agent] ⚠ 5-hour third-party usage limit reached. Switch to Gemini models or wait for your limit to reset. Resets in 4h52m15s.');
  assert.equal(limit.code, 'PROVIDER_RATE_LIMIT');
  assert.match(limit.message, /Wait 17535 seconds before trying again\./);
  assert.equal(accountLimitNotice('The report explains what happens when a usage limit reached state appears.'), null);
  assert.equal(accountLimitNotice('⚠ Build finished with one warning.'), null);
});
