import test from 'node:test';
import assert from 'node:assert/strict';
import {MCP_TOOL, createMcpToolHandler, validateMcpArguments} from '../lib/mcp-tools.mjs';
import {readOnlyToolDenial} from '../lib/worker-permissions.mjs';
import {describeHostOperation} from '../lib/operation-descriptors.mjs';
import {inFlightEffectSignature} from '../lib/goal-recovery-policy.mjs';
import {capabilityGuidance} from '../lib/tool-routing.mjs';

const call = arguments_ => ({name: 'relay_mcp', arguments: arguments_});
test('native MCP schema and handler bind a host conversation and forward discovered arguments', async () => {
  let received;
  const expected = {success: true, contentItems: [{type: 'inputText', text: 'fixture'}]};
  const manager = {}, controller = new AbortController(), beforeDispatch = () => {};
  const handler = createMcpToolHandler({manager, conversationId: 'host-chat', beforeDispatch,
    execute: async options => {received = options; return expected;}});
  assert.equal(MCP_TOOL.type, 'function', 'Codex requires the canonical function discriminator alongside its other native tools.');
  assert.equal(MCP_TOOL.inputSchema.type, 'object');
  assert.equal(MCP_TOOL.inputSchema.additionalProperties, false);
  assert.equal(Object.hasOwn(MCP_TOOL.inputSchema.properties, 'conversationId'), false);
  const arguments_ = {action: 'call', connectionId: 'learn', name: 'microsoft_docs_search', arguments: {query: 'Get-ChildItem'}};
  assert.equal(await handler(call(JSON.stringify(arguments_)), {signal: controller.signal}), expected);
  assert.equal(received.manager, manager);
  assert.equal(received.conversationId, 'host-chat');
  assert.equal(received.beforeDispatch, beforeDispatch);
  assert.equal(received.signal, controller.signal);
  assert.deepEqual(received.arguments, {query: 'Get-ChildItem'});
});

test('native MCP rejects action/identity spoofing and malformed arguments before execution', async () => {
  let dispatches = 0;
  const handler = createMcpToolHandler({manager: {}, conversationId: 'host-chat', execute: () => {dispatches++;}});
  const invalid = [
    call({action: 'connections', conversationId: 'another-chat'}),
    call({action: 'connections', connectionId: 'unrelated'}),
    call({action: 'call', connectionId: 'learn'}),
    call({action: 'tools'}),
    call({action: 'grant', connectionId: 'learn', tools: ['*', 'echo']}),
    call({action: 'save', connection: {id: 'learn', transport: 'http', conversationId: 'another-chat'}}),
    call({action: 'save', connection: {id: 'learn', transport: 'http', url: 'https://learn.microsoft.com/api/mcp', enabled: 'true'}}),
    call('{not-json'),
    {...call({action: 'connections'}), namespace: 'remote'},
    call({action: 'unknown'}),
  ];
  for (const input of invalid) {
    const result = await handler(input);
    assert.equal(result.success, false, JSON.stringify(input));
    assert.equal(result.code, 'MCP_VALIDATION');
    assert.equal(result.actionDispatched, false);
    assert.equal(result.operationOutcome, 'not-dispatched');
  }
  assert.equal(dispatches, 0);
});

test('native MCP cancellation stops before executor and combines host/call cancellation', async () => {
  let dispatches = 0, signal;
  const host = new AbortController(), child = new AbortController();
  const handler = createMcpToolHandler({manager: {}, conversationId: 'host-chat', signal: host.signal,
    execute: options => {dispatches++; signal = options.signal; return {success: true};}});
  await handler(call({action: 'connections'}), {signal: child.signal});
  child.abort(new Error('child stopped'));
  assert.equal(signal.aborted, true);
  await assert.rejects(handler(call({action: 'connections'}), {signal: child.signal}), /child stopped/);
  host.abort(new Error('host stopped'));
  await assert.rejects(handler(call({action: 'connections'})), /host stopped/);
  assert.equal(dispatches, 1);
});

test('MCP read-only runtime admits metadata and denies registry mutations and remote tool calls', () => {
  for (const action of ['connections', 'tools']) {
    assert.equal(readOnlyToolDenial(call({action, ...(action === 'tools' ? {connectionId: 'learn'} : {})}), false), null);
    assert.equal(inFlightEffectSignature(call({action})), null);
  }
  for (const action of ['save', 'grant', 'revoke', 'call', 'disconnect', 'remove']) {
    assert.equal(readOnlyToolDenial(call({action}), false).code, 'TASK_PLAN_READ_ONLY');
  }
  assert.ok(readOnlyToolDenial({...call({action: 'tools'}), namespace: 'remote'}, false));
  assert.ok(inFlightEffectSignature(call({action: 'call', connectionId: 'learn', name: 'echo', arguments: {}})));
});

test('operation descriptions separate MCP reads, controls and unknown remote effects', async () => {
  for (const action of ['connections', 'tools']) {
    const descriptor = await describeHostOperation(call({action, connectionId: 'learn'}));
    assert.equal(descriptor.effect, 'observe');
    assert.ok(descriptor.resources.some(resource => resource.key === 'mcp-connection:learn' && resource.access === 'read'));
  }
  for (const action of ['save', 'grant', 'revoke', 'disconnect', 'remove'])
    assert.equal((await describeHostOperation(call({action, connectionId: 'learn'}))).effect, 'control');
  assert.equal((await describeHostOperation(call({action: 'call', connectionId: 'learn'}))).effect, 'opaque');
  const browserDescribe = {name: 'relay_browser', arguments: {action: 'describe'}};
  assert.equal(readOnlyToolDenial(browserDescribe, false), null);
  assert.equal((await describeHostOperation(browserDescribe, {browserObservation: {tabId: 'unrelated', documentId: 'unrelated'}})).effect, 'observe');
});

test('MCP scope validation and routing explain discovery without a separate approval gate', () => {
  const connection = {id: 'learn', transport: 'http', url: 'https://learn.microsoft.com/api/mcp'};
  assert.deepEqual(validateMcpArguments({action: 'save', connection, tools: ['microsoft_docs_search']}), {action: 'save', connection, tools: ['microsoft_docs_search']});
  const guidance = capabilityGuidance([MCP_TOOL], {planningMode: 'off'});
  assert.match(guidance, /relay_mcp/);
  assert.match(guidance, /current schemas before call/);
  assert.match(guidance, /revoke/);
  assert.doesNotMatch(guidance, /ask.*permission|await.*approval/i);
});
