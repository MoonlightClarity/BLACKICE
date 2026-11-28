import test from 'node:test';
import assert from 'node:assert/strict';
import { ProviderRuntime } from '../lib/providers.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { TaskExternalContextStore } from '../lib/task-external-context.mjs';
import { CodexRuntime } from '../lib/codex.mjs';
import { BrowserWorkspace, createBrowserToolHandler } from '../lib/browser.mjs';
import { retainToolFailureHistory, projectToolFailureHistory } from '../public/next/chat/tool-failure.mjs';

const secret = 'PRIVATE_DIAGNOSTIC_PAYLOAD_MARKER';
const focus = { targetFocused: false, documentFocused: true, mainFrame: true, offscreenMain: false };
const facts = { code: 'BROWSER_INPUT_FOCUS_CHANGED', inputDispatched: false,
  keyboardStage: 'pre-key-input', keyboardFocus: focus, hostHandlerEntered: true };
const call = { id: 'diagnostic-call', name: 'relay_browser',
  arguments: JSON.stringify({ action: 'fill', browser: 'relay', tabId: 'one', ref: 'field', text: 'fixture' }) };
const redactor = value => String(value ?? '').replaceAll(secret, '[redacted]');

function checkEventAndHistory(events, expected = facts) {
  const result = events.find(event => event.type === 'tool.result');
  assert.ok(result, 'The actual adapter must emit a tool-result receipt.');
  assert.equal(result.success, false); assert.equal(result.code, expected.code);
  assert.equal(result.actionDispatched, expected.actionDispatched);
  assert.equal(result.inputDispatched, expected.inputDispatched);
  assert.equal(result.evidence.keyboardStage, 'pre-key-input');
  assert.deepEqual(result.evidence.keyboardFocus, focus);
  assert.equal(result.evidence.hostHandlerEntered, true);
  const history = retainToolFailureHistory(undefined, {
    at: '2026-11-28T01:00:00.000Z', runId: 'run', nodeId: 'agent', data: result,
  });
  const saved = projectToolFailureHistory(history);
  assert.equal(saved.total, 1); assert.equal(saved.receipts[0].code, expected.code);
  assert.equal(saved.receipts[0].inputDispatched, expected.inputDispatched);
  assert.deepEqual(saved.receipts[0].evidence.keyboardFocus, focus);
  assert.doesNotMatch(JSON.stringify(saved), new RegExp(secret));
}

async function realBrowserFailure(t) {
  const browser = new BrowserWorkspace({ driver: {
    status: () => ({ contained: true, available: true, activeTab: 'one', tabs: [{ tabId: 'one', url: 'https://example.test/form', documentId: 'one:1' }] }),
    perform: async args => {
      if (args.action === 'snapshot') return { tabId: 'one', url: 'https://example.test/form', documentId: 'one:1',
        frames: [{ elements: [{ ref: 'field', role: 'textbox' }] }] };
      throw Object.assign(new Error(secret), facts, { keyboardFocus: { ...focus, secret }, raw: secret });
    }, close: async () => {},
  } }); t.after(() => browser.close());
  const result = await createBrowserToolHandler({ browser })({ name: 'relay_browser', arguments: JSON.parse(call.arguments) });
  assert.equal(result.code, facts.code); assert.equal(result.inputDispatched, false);
  return { ...result, hostHandlerEntered: true };
}

for (const type of ['openai', 'anthropic', 'compatible']) {
  test(type + ' actual tool adapter retains native browser failure facts in emitted and archived receipts', async t => {
    const receipt = await realBrowserFailure(t), events = [];
    const runtime = { store: { redact: redactor }, emitRun(_state, event) { events.push(event); } };
    const state = { controller: new AbortController(), config: { type }, tools: [{ wireName: 'relay_browser', name: 'relay_browser' }],
      toolCalls: new Set(), onToolCall: async () => receipt };
    const result = await ProviderRuntime.prototype.executeTool.call(runtime, state, call);
    assert.equal(result.inputDispatched, false);
    assert.deepEqual(result.keyboardFocus, focus);
    checkEventAndHistory(events);
    assert.equal(result.raw, undefined);
  });

  test(type + ' thrown host tool failure retains only explicit diagnostic facts', async () => {
    const events = [], runtime = { store: { redact: redactor }, emitRun(_state, event) { events.push(event); } };
    const state = { controller: new AbortController(), config: { type }, tools: [{ wireName: 'relay_browser', name: 'relay_browser' }],
      toolCalls: new Set(), onToolCall: async () => { throw Object.assign(new Error(secret), facts, { keyboardFocus: { ...focus, secret }, raw: secret }); } };
    const result = await ProviderRuntime.prototype.executeTool.call(runtime, state, call);
    assert.equal(result.inputDispatched, false); assert.equal(result.actionDispatched, undefined);
    assert.deepEqual(result.keyboardFocus, focus); assert.equal(result.raw, undefined);
    checkEventAndHistory(events);
  });
}

for (const flag of [undefined, false, true]) test('native Codex thrown diagnostic preserves dispatch ' + String(flag), async () => {
  const expected = { ...facts, ...(flag === undefined ? {} : { actionDispatched: flag, inputDispatched: flag }) };
  const state = { turnId: 'turn', dynamicTools: [{ type: 'function', name: 'relay_browser' }],
    toolController: new AbortController(), messages: new Map(), approvalCancels: new Set(), done: false,
    onToolCall: async () => { throw Object.assign(new Error(secret), expected, { keyboardFocus: { ...focus, secret }, raw: secret }); } };
  const events = [], replies = [], child = {};
  const runtime = { child, threads: new Map([['thread', state]]),
    _emitRun(_state, event) { events.push(event); },
    _send(message) { replies.push(message); },
    _cancel() { assert.fail('One diagnostic failure must not cancel this fixture.'); } };
  await CodexRuntime.prototype._dynamicToolCall.call(runtime, { id: 1, params: {
    threadId: 'thread', turnId: 'turn', callId: call.id, tool: 'relay_browser', arguments: JSON.parse(call.arguments),
  } });
  assert.equal(replies.length, 1);
  const result = replies[0].result;
  assert.equal(result.inputDispatched, expected.inputDispatched);
  assert.equal(result.actionDispatched, expected.actionDispatched);
  assert.deepEqual(result.keyboardFocus, focus); assert.equal(result.raw, undefined);
  checkEventAndHistory(events, expected);
});

async function contextReceipt(t, kind) {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'blackice-provider-diagnostic-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const store = new TaskExternalContextStore({ dataDir, taskId: 'provider-diagnostic' });
  const args = { action: 'read', reference: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    ...(kind === 'validation' ? { maxBytes: -1 } : {}) };
  const result = await store.handle({ name: 'relay_context_page', arguments: args });
  assert.equal(result.success, false);
  assert.equal(result.contextDiagnostic.stage, kind === 'validation' ? 'argument-validation' : 'metadata-read');
  return { args, result };
}
function contextHistory(events, expected) {
  const event = events.find(value => value.type === 'tool.result');
  assert.ok(event); assert.equal(event.success, false); assert.equal(event.code, expected.code);
  assert.equal(event.actionDispatched, undefined); assert.equal(event.inputDispatched, undefined);
  assert.deepEqual(event.evidence.contextDiagnostic, expected.contextDiagnostic);
  const history = projectToolFailureHistory(retainToolFailureHistory(undefined, {
    at: '2026-11-28T01:00:00.000Z', runId: 'context-run', nodeId: 'agent', data: event,
  }));
  assert.deepEqual(history.receipts[0].evidence.contextDiagnostic, expected.contextDiagnostic);
  assert.doesNotMatch(JSON.stringify(history), new RegExp(secret));
}
for (const type of ['openai', 'anthropic', 'compatible']) for (const mode of ['return', 'throw'])
  test(type + ' context ' + mode + ' preserves actual rejection evidence through archived receipts', async t => {
    const { args, result: expected } = await contextReceipt(t, mode === 'return' ? 'validation' : 'lookup');
    const annotated = { ...expected, contextDiagnostic: { ...expected.contextDiagnostic, needle: secret, path: secret, actionDispatched: false } };
    const events = [], runtime = { store: { redact: redactor }, emitRun(_state, event) { events.push(event); } };
    const state = { controller: new AbortController(), config: { type },
      tools: [{ wireName: 'relay_context_page', name: 'relay_context_page' }], toolCalls: new Set(),
      onToolCall: async () => {
        if (mode === 'throw') throw Object.assign(new Error(secret), { code: annotated.code, contextDiagnostic: annotated.contextDiagnostic });
        return annotated;
      } };
    const result = await ProviderRuntime.prototype.executeTool.call(runtime, state, {
      id: 'context-adapter', name: 'relay_context_page', arguments: JSON.stringify(args),
    });
    assert.deepEqual(result.contextDiagnostic, expected.contextDiagnostic);
    assert.equal(result.inputDispatched, undefined); assert.equal(result.actionDispatched, undefined);
    contextHistory(events, expected);
  });

for (const kind of ['validation', 'lookup']) test('native Codex context throw preserves ' + kind + ' cause', async t => {
  const { args, result: expected } = await contextReceipt(t, kind);
  const state = { turnId: 'turn', dynamicTools: [{ type: 'function', name: 'relay_context_page' }],
    toolController: new AbortController(), messages: new Map(), approvalCancels: new Set(), done: false,
    onToolCall: async () => { throw Object.assign(new Error(secret), { code: expected.code,
      contextDiagnostic: { ...expected.contextDiagnostic, needle: secret, path: secret } }); } };
  const events = [], replies = [], child = {};
  const runtime = { child, threads: new Map([['thread', state]]),
    _emitRun(_state, event) { events.push(event); }, _send(message) { replies.push(message); },
    _cancel() { assert.fail('One context failure must not cancel this fixture.'); } };
  await CodexRuntime.prototype._dynamicToolCall.call(runtime, { id: 1, params: {
    threadId: 'thread', turnId: 'turn', callId: 'context-native', tool: 'relay_context_page', arguments: args,
  } });
  assert.deepEqual(replies[0].result.contextDiagnostic, expected.contextDiagnostic);
  contextHistory(events, expected);
});
