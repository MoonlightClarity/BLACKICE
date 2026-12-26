import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createWorkspaceToolHandler } from '../lib/workspace-tools.mjs';
import { createSubagentToolHandler, SUBAGENT_TOOL } from '../lib/subagents.mjs';
import { runClaudeCodeAgent } from '../lib/claude-code-account.mjs';
import { createAccountToolBridge } from '../lib/account-acp-tools.mjs';
import { readOnlyToolDenial } from '../lib/worker-permissions.mjs';

const parseReceipt = res => JSON.parse(res.contentItems[0].text);

test('Defect 1: sibling workers in the same run cannot silently overwrite each other', async t => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'blackice-defect1-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const target = path.join(cwd, 'shared.txt');
  await writeFile(target, 'base\n', 'utf8');

  const workerA = createWorkspaceToolHandler({ cwd, runId: 'run-shared-1', nodeId: 'agent:delegate:a' });
  const workerB = createWorkspaceToolHandler({ cwd, runId: 'run-shared-1', nodeId: 'agent:delegate:b' });

  assert.equal((await workerA({ name: 'relay_workspace', arguments: { action: 'read', path: target } })).success, true);
  assert.equal((await workerB({ name: 'relay_workspace', arguments: { action: 'read', path: target } })).success, true);

  const writeB = await workerB({ name: 'relay_workspace', arguments: { action: 'write', path: target, text: 'base\nB finding\n' } });
  assert.equal(writeB.success, true);

  const writeA = await workerA({ name: 'relay_workspace', arguments: { action: 'write', path: target, text: 'base\nA finding\n' } });
  assert.equal(writeA.success, false);
  const bodyA = parseReceipt(writeA);
  assert.equal(bodyA.code, 'WORKSPACE_WRITE_CONFLICT');
  assert.equal(bodyA.actionDispatched, false);
  assert.equal(await readFile(target, 'utf8'), 'base\nB finding\n');
});

test('Defect 2: oversized prerequisite results stay valid JSON with fair budgets and explicit truncation flags', async () => {
  let receivedPrompt = '';
  const handler = createSubagentToolHandler({
    runtime: {
      async runAgent({ prompt }) {
        if (prompt.includes('produce bigA')) return { output: 'A'.repeat(11000) };
        if (prompt.includes('produce bigB')) return { output: 'B'.repeat(11000) };
        receivedPrompt = prompt;
        return { output: 'combined ok' };
      },
    },
    cwd: 'C:\\work',
    maxParallel: 3,
  });

  const raw = await handler({
    name: SUBAGENT_TOOL.name,
    arguments: {
      tasks: [
        { id: 'bigA', prompt: 'produce bigA' },
        { id: 'bigB', prompt: 'produce bigB' },
        { id: 'combine', prompt: 'combine results', dependsOn: ['bigA', 'bigB'] },
      ],
    },
  });
  const res = parseReceipt(raw);
  assert.equal(res.allCompleted, true);
  const combineReceipt = res.results.find(r => r.id === 'combine');
  assert.ok(combineReceipt.prerequisiteTruncation);
  assert.deepEqual(combineReceipt.prerequisiteTruncation.truncatedIds, ['bigA', 'bigB']);
  assert.equal(combineReceipt.prerequisiteTruncation.totalOriginalChars, 22000);

  const match = receivedPrompt.match(/REQUIRED WORKER RESULTS[^\n]*\n(\[[\s\S]*?\])\n\nRETURN LIMIT:/);
  assert.ok(match, 'prerequisite JSON block should be present');
  assert.match(receivedPrompt, /TRUNCATED for bigA, bigB/);
  const parsed = JSON.parse(match[1]);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].id, 'bigA');
  assert.equal(parsed[0].truncated, true);
  assert.equal(parsed[0].originalChars, 11000);
  assert.equal(parsed[1].id, 'bigB');
  assert.equal(parsed[1].truncated, true);
  assert.equal(parsed[1].originalChars, 11000);
  assert.ok(parsed[1].output.length > 5000, 'second prerequisite should receive a fair share');
});

test('Defect 3: Claude Code idle timeout aborts silent stalls but pauses while BLACKICE tools run', async t => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'blackice-defect3-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const catalog = [{ id: 'claude-code-account::sonnet', providerModel: 'sonnet', effort: 'medium' }];

  // Silent stall aborts after providerIdleTimeoutMs
  const started = Date.now();
  await assert.rejects(
    () => runClaudeCodeAgent(
      { model: 'claude-code-account::sonnet', cwd, prompt: 'stall test', providerIdleTimeoutMs: 70 },
      {
        catalog,
        run: ({ signal }) => new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason || new Error('aborted')), { once: true });
        }),
      },
    ),
    err => err?.code === 'PROVIDER_IDLE_TIMEOUT',
  );
  assert.ok(Date.now() - started < 1000, 'stalled turn should abort promptly');

  // Active BLACKICE tool call running longer than providerIdleTimeoutMs must NOT trigger idle timeout
  const out = await runClaudeCodeAgent(
    {
      model: 'claude-code-account::sonnet',
      cwd,
      prompt: 'tool test',
      providerIdleTimeoutMs: 180,
      dynamicTools: [{ name: 'relay_workspace', description: 'Read files.', inputSchema: { type: 'object', properties: {} } }],
      onToolCall: async () => {
        await new Promise(resolve => setTimeout(resolve, 320));
        return { success: true, contentItems: [{ type: 'inputText', text: '{"ok":true}' }] };
      },
    },
    {
      catalog,
      run: async ({ args, signal, onMessage }) => {
        const cfgIdx = args.indexOf('--mcp-config');
        const cfg = JSON.parse(await readFile(args[cfgIdx + 1], 'utf8'));
        const { url, headers } = cfg.mcpServers.blackice;
        const init = await fetch(url, {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }),
        });
        const sid = init.headers.get('mcp-session-id');
        const list = await (await fetch(url, {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json', 'Mcp-Session-Id': sid },
          body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
        })).json();
        const remoteName = list.result.tools[0].name;
        const callRes = await (await fetch(url, {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json', 'Mcp-Session-Id': sid },
          body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: remoteName, arguments: {} } }),
        })).json();
        assert.equal(callRes.result.isError, false);
        assert.equal(signal.aborted, false);
        onMessage({ type: 'result', subtype: 'success', is_error: false, result: 'tool finished cleanly' });
        return { code: 0, stdout: '', stderr: '' };
      },
    },
  );
  assert.equal(out.output, 'tool finished cleanly');
});

test('MCP bridge passes detached bounded-wait context and provider-labeled cancel errors', async t => {
  let seenContext = null;
  let seenAbortMsg = null;
  const bridge = await createAccountToolBridge({
    providerLabel: 'MiniMax Code',
    tools: [{ name: 'relay_delegate', description: 'Delegate tasks.', inputSchema: { type: 'object', properties: {} } }],
    onToolCall: (_call, ctx) => new Promise(resolve => {
      seenContext = ctx;
      ctx.signal.addEventListener('abort', () => {
        seenAbortMsg = ctx.signal.reason?.message;
        resolve({ success: true, contentItems: [{ type: 'inputText', text: '{"detached":true}' }] });
      }, { once: true });
    }),
  });
  t.after(() => bridge.close());

  const headers = Object.fromEntries(bridge.server.headers.map(h => [h.name, h.value]));
  const init = await fetch(bridge.server.url, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }),
  });
  const sid = init.headers.get('mcp-session-id');
  const remoteName = bridge.toolBindings[0].remoteName;

  const callPromise = fetch(bridge.server.url, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json', 'Mcp-Session-Id': sid },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: remoteName, arguments: {} } }),
  });
  for (let i = 0; i < 40 && !seenContext; i++) await new Promise(r => setTimeout(r, 5));
  assert.equal(seenContext.transport, 'mcp');
  assert.equal(seenContext.maxBlockingWaitMs, 45000);
  assert.equal(seenContext.detachOnCallCancel, true);

  await fetch(bridge.server.url, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json', 'Mcp-Session-Id': sid },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 2 } }),
  });
  await callPromise;
  assert.equal(seenAbortMsg, 'The MiniMax Code MCP tool call was cancelled.');
});

test('Defect 8: single follow-up worker depending on a prior batch task is admitted', async () => {
  const handler = createSubagentToolHandler({
    runtime: {
      async runAgent({ prompt }) {
        return { output: `done:${prompt.slice(0, 24)}` };
      },
    },
    cwd: 'C:\\work',
    maxParallel: 3,
  });

  const batch1 = parseReceipt(await handler({
    name: SUBAGENT_TOOL.name,
    arguments: {
      tasks: [
        { id: 'partA', prompt: 'analyze part A' },
        { id: 'partB', prompt: 'analyze part B' },
      ],
    },
  }));
  assert.equal(batch1.allCompleted, true);

  const followup = parseReceipt(await handler({
    name: SUBAGENT_TOOL.name,
    arguments: {
      tasks: [
        { id: 'synth', prompt: 'synthesize A and B', dependsOn: ['partA', 'partB'] },
      ],
    },
  }));
  assert.equal(followup.allCompleted, true);
  assert.equal(followup.results[0].id, 'synth');
  assert.equal(followup.results[0].status, 'completed');
});

test('Defect 9: worker returning empty output fails with SUBAGENT_EMPTY_OUTPUT', async () => {
  const handler = createSubagentToolHandler({
    runtime: {
      async runAgent({ prompt }) {
        if (prompt.includes('empty')) return { output: '   ' };
        return { output: 'valid output' };
      },
    },
    cwd: 'C:\\work',
    maxParallel: 3,
  });

  const res = parseReceipt(await handler({
    name: SUBAGENT_TOOL.name,
    arguments: {
      tasks: [
        { id: 'okTask', prompt: 'produce valid output' },
        { id: 'emptyTask', prompt: 'produce empty output' },
      ],
    },
  }));
  assert.equal(res.allCompleted, false);
  const emptyResult = res.results.find(r => r.id === 'emptyTask');
  assert.equal(emptyResult.status, 'failed');
  assert.match(emptyResult.error, /empty answer/i);
});

test('Defect 13: read-only worker permits relay_code syntax check while blocking save and public check', () => {
  const syntaxAllowed = readOnlyToolDenial(
    { name: 'relay_code', arguments: { action: 'check', check: 'syntax', code: 'const x = 1;' } },
    false,
  );
  assert.equal(syntaxAllowed, null);

  const saveDenied = readOnlyToolDenial(
    { name: 'relay_code', arguments: { action: 'save', path: 'a.js', code: 'const x = 1;' } },
    false,
  );
  assert.ok(saveDenied && saveDenied.success === false);

  const publicDenied = readOnlyToolDenial(
    { name: 'relay_code', arguments: { action: 'check', check: 'public', code: 'const x = 1;' } },
    false,
  );
  assert.ok(publicDenied && publicDenied.success === false);
});

test('Defect 14: worker prompt declares its RETURN LIMIT explicitly', async () => {
  let seenPrompt = '';
  const handler = createSubagentToolHandler({
    runtime: {
      async runAgent({ prompt }) {
        seenPrompt = prompt;
        return { output: 'concise summary' };
      },
    },
    cwd: 'C:\\work',
    maxParallel: 3,
  });

  const res = parseReceipt(await handler({
    name: SUBAGENT_TOOL.name,
    arguments: {
      tasks: [
        { id: 'w1', prompt: 'inspect module A' },
        { id: 'w2', prompt: 'inspect module B' },
      ],
    },
  }));
  assert.equal(res.allCompleted, true);
  assert.match(seenPrompt, /RETURN LIMIT: Your final response is capped at 12000 characters/);
});
