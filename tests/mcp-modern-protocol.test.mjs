import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MCPClient, normalizeConnection } from '../lib/mcp.mjs';
import { MCP_MODERN_PROTOCOL, modernMcpParams, modernMcpHttpHeaders, compileMcpHeaderBindings, canFallbackMcpDiscovery, decodeModernMcpResult, readModernMcpDiscovery } from '../lib/mcp-modern-protocol.mjs';

const fixture = fileURLToPath(new URL('./fixtures/mcp-modern-server.mjs', import.meta.url));
const identity = { name: 'Protocol test client', version: '1' };
const META = 'io.modelcontextprotocol/';
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn, timeout = 4000) { const end = Date.now() + timeout; while (Date.now() < end) { const result = await fn(); if (result) return result; await sleep(15); } throw Error('Fixture observation timed out.'); }
const wire = (method, params = {}) => ({ jsonrpc: '2.0', id: 1, method, params: modernMcpParams(params, identity) });
const discover = { resultType: 'complete', supportedVersions: [MCP_MODERN_PROTOCOL], capabilities: { tools: {} }, _meta: { [META + 'serverInfo']: { name: 'HTTP fixture', version: '1' } } };
const echoTool = { name: 'echo', description: 'echo', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } };
const jsonReply = (message, result, status = 200, headers = {}) => new Response(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }), { status, headers: { 'content-type': 'application/json', ...headers } });

async function stdio(t, mode = 'modern', options = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), 'blackice-mcp-modern-'));
  const logfile = path.join(directory, 'wire.jsonl');
  const client = new MCPClient({ config: normalizeConnection({ id: 'fixture', transport: 'stdio', command: process.execPath, args: [fixture, mode], cwd: directory, timeoutMs: options.timeoutMs || 2500 }), secrets: { env: { MCP_TEST_LOG: logfile } }, protocolNegotiation: options.protocolNegotiation || 'auto' });
  t.after(async () => { await client.close(); await rm(directory, { recursive: true, force: true }); });
  const events = async () => { try { return (await readFile(logfile, 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse); } catch (error) { if (error.code === 'ENOENT') return []; throw error; } };
  return { client, events };
}

function http(t, options = {}) {
  const requests = [], tools = options.tools || [echoTool];
  const fetchImpl = async (url, init) => {
    const message = init.body ? JSON.parse(init.body) : null;
    const entry = { method: init.method, message, headers: Object.fromEntries(new Headers(init.headers)) }; requests.push(entry);
    if (init.method === 'DELETE') return new Response(null, { status: 204 });
    if (message.method === 'server/discover') return options.probe ? options.probe(message, init) : jsonReply(message, discover, 200, { 'mcp-session-id': 'must-not-be-used' });
    if (message.method === 'initialize') return jsonReply(message, { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'Legacy fixture', version: '1' } }, 200, { 'mcp-session-id': 'legacy-session' });
    if (message.method.startsWith('notifications/')) return new Response(null, { status: 202 });
    const modern = message.params?._meta?.[META + 'protocolVersion'] === MCP_MODERN_PROTOCOL;
    if (message.method === 'tools/list') return options.list ? options.list(message, init) : jsonReply(message, { ...(modern ? { resultType: 'complete' } : {}), tools });
    if (message.method === 'tools/call') {
      if (options.call) return options.call(message, init);
      return jsonReply(message, { ...(modern ? { resultType: 'complete' } : {}), content: [{ type: 'text', text: 'called once' }] });
    }
    throw Error('Unexpected fixture method.');
  };
  const client = new MCPClient({ config: normalizeConnection({ id: 'fixture', transport: 'http', url: 'https://mcp.example.test/mcp', timeoutMs: 1000 }), fetchImpl, protocolNegotiation: 'auto' });
  t.after(() => client.close());
  return { client, requests };
}

test('modern envelopes describe only implemented host capabilities and preserve unrelated metadata', () => {
  const params = { name: 'echo', arguments: {}, _meta: { trace: 'local', [META + 'clientCapabilities']: { sampling: {} }, [META + 'protocolVersion']: '2099-01-01' } };
  const result = modernMcpParams(params, identity);
  assert.deepEqual(result._meta[META + 'clientCapabilities'], {});
  assert.equal(result._meta[META + 'protocolVersion'], MCP_MODERN_PROTOCOL);
  assert.deepEqual(result._meta[META + 'clientInfo'], identity);
  assert.equal(result._meta.trace, 'local'); assert.equal(params._meta[META + 'protocolVersion'], '2099-01-01');
});

test('modern HTTP headers use exact nested values and reversible sentinel encoding', () => {
  const schema = { type: 'object', properties: { nested: { type: 'object', properties: { region: { type: 'string', 'x-mcp-header': 'Region' }, enabled: { type: 'boolean', 'x-mcp-header': 'Enabled' }, count: { type: 'integer', 'x-mcp-header': 'Count' }, empty: { type: 'string', 'x-mcp-header': 'Empty' }, absent: { type: 'string', 'x-mcp-header': 'Absent' }, nil: { type: 'string', 'x-mcp-header': 'Nil' } } } } };
  const bindings = compileMcpHeaderBindings(schema);
  const message = wire('tools/call', { name: '\u00e9cho', arguments: { nested: { region: ' line\r\n\u4e16\u754c ', enabled: false, count: -9007199254740991, empty: '', nil: null } } });
  const headers = modernMcpHttpHeaders(message, bindings);
  assert.equal(headers['Mcp-Method'], 'tools/call');
  assert.equal(headers['Mcp-Name'], '=?base64?' + Buffer.from('\u00e9cho').toString('base64') + '?=');
  assert.equal(headers['Mcp-Param-Region'], '=?base64?' + Buffer.from(' line\r\n\u4e16\u754c ').toString('base64') + '?=');
  assert.equal(headers['Mcp-Param-Enabled'], 'false'); assert.equal(headers['Mcp-Param-Count'], '-9007199254740991');
  assert.equal(headers['Mcp-Param-Empty'], '=?base64??=');
  assert.ok(!Object.hasOwn(headers, 'Mcp-Param-Absent')); assert.ok(!Object.hasOwn(headers, 'Mcp-Param-Nil'));
  const sentinel = wire('tools/call', { name: '=?base64?literal?=', arguments: {} });
  assert.equal(modernMcpHttpHeaders(sentinel)['Mcp-Name'], '=?base64?' + Buffer.from('=?base64?literal?=').toString('base64') + '?=');
  assert.throws(() => modernMcpHttpHeaders(wire('tools/call', { name: 'echo', arguments: { nested: { count: 9007199254740992 } } }), bindings), { code: 'MCP_ARGUMENTS' });
  assert.throws(() => modernMcpHttpHeaders(wire('tools/call', { name: 'echo', arguments: { nested: { enabled: 'false' } } }), bindings), { code: 'MCP_ARGUMENTS' });
});

test('header annotations exclude invalid reachability, types, names and duplicate routing names', () => {
  const field = { type: 'string', 'x-mcp-header': 'Region' };
  const invalid = [
    { type: 'string', 'x-mcp-header': 'Root' },
    { properties: { value: { type: 'number', 'x-mcp-header': 'Value' } } },
    { properties: { value: { type: ['string', 'null'], 'x-mcp-header': 'Value' } } },
    { properties: { value: { type: 'string', 'x-mcp-header': 'bad\r\nname' } } },
    { properties: { first: field, second: { type: 'string', 'x-mcp-header': 'region' } } },
    ...['items', 'additionalProperties', 'not', 'if', 'then', 'else'].map(key => ({ [key]: field })),
    ...['allOf', 'anyOf', 'oneOf', 'prefixItems'].map(key => ({ [key]: [{ properties: { value: field } }] })),
    ...['$defs', 'definitions', 'patternProperties', 'dependentSchemas'].map(key => ({ [key]: { branch: { properties: { value: field } } } }))
  ];
  for (const schema of invalid) assert.throws(() => compileMcpHeaderBindings(schema), { code: 'MCP_TOOL_SCHEMA' });
  assert.deepEqual(compileMcpHeaderBindings({ type: 'object', examples: [{ 'x-mcp-header': 'example data' }], properties: {} }), []);
});

test('discovery distinguishes supported versions and incomplete results without widening protocol support', () => {
  assert.equal(readModernMcpDiscovery(decodeModernMcpResult(discover, 'server/discover')).protocol, MCP_MODERN_PROTOCOL);
  assert.throws(() => readModernMcpDiscovery({ supportedVersions: ['2099-01-01'], capabilities: {} }), { code: 'MCP_UNSUPPORTED_PROTOCOL' });
  assert.throws(() => decodeModernMcpResult({ resultType: 'input_required', inputRequests: {} }, 'tools/call'), { code: 'MCP_INPUT_REQUIRED' });
  for (const result of [{ content: [] }, { resultType: 'working', content: [] }, { resultType: 'complete' }]) assert.throws(() => decodeModernMcpResult(result, 'tools/call'), { code: 'MCP_PROTOCOL' });
  assert.deepEqual(decodeModernMcpResult({ resultType: 'complete', content: [], isError: true }, 'tools/call'), { content: [], isError: true });
});

test('fallback applies only to discovery evidence and keeps auth, infrastructure and modern errors', () => {
  for (const rpcCode of [-32601, -32602, -32603, -32000]) assert.equal(canFallbackMcpDiscovery({ rpcCode }, 'stdio'), true);
  for (const rpcCode of [-32020, -32021, -32022]) assert.equal(canFallbackMcpDiscovery({ rpcCode }, 'http'), false);
  for (const httpStatus of [401, 403, 408, 429, 500, 503]) assert.equal(canFallbackMcpDiscovery({ httpStatus, rpcCode: -32601 }, 'http'), false);
  assert.equal(canFallbackMcpDiscovery({ code: 'MCP_TIMEOUT' }, 'http'), false);
  assert.equal(canFallbackMcpDiscovery({ code: 'MCP_TIMEOUT' }, 'stdio'), true);
  assert.equal(canFallbackMcpDiscovery({ code: 'ABORT_ERR', rpcCode: -32601 }, 'stdio'), false);
  assert.equal(canFallbackMcpDiscovery({ code: 'MCP_STDIO_STARTUP_FAILED', startup: { cause: 'dependency-error' } }, 'stdio'), false);
  assert.equal(canFallbackMcpDiscovery({ code: 'MCP_STDIO_STARTUP_FAILED', startup: { cause: 'entry-point-missing', spawnError: 'ENOENT' } }, 'stdio'), false);
  assert.equal(canFallbackMcpDiscovery({ code: 'MCP_STDIO_STARTUP_FAILED', startup: { cause: 'process-exited', exitCode: 23 } }, 'stdio'), true);
});

test('modern-only stdio discovers on a retired sibling and calls once without initialize or ping replies', async t => {
  const { client, events } = await stdio(t);
  await client.start(); assert.equal(client.protocol, MCP_MODERN_PROTOCOL);
  assert.equal((await client.call('ping', { text: 'modern works' })).content[0].text, 'modern works');
  await client.close();
  const log = await events(), starts = log.filter(item => item.event === 'start');
  assert.equal(starts.length, 2); assert.notEqual(starts[0].pid, starts[1].pid);
  assert.ok(starts.every(item => !alive(item.pid)), 'both probe and session children are retired');
  const messages = log.filter(item => item.message);
  assert.equal(messages.filter(item => item.message.method === 'server/discover').length, 1);
  assert.ok(!messages.some(item => ['initialize', 'notifications/initialized'].includes(item.message.method)));
  assert.ok(!messages.some(item => item.message.id === 'server-ping'));
  assert.equal(messages.filter(item => item.message.method === 'tools/call').length, 1);
  for (const { message } of messages) assert.deepEqual(message.params._meta[META + 'clientCapabilities'], {});
});

for (const mode of ['legacy-error', 'legacy-exit', 'legacy-silent', 'legacy-version']) test('stdio ' + mode + ' preserves the real child for one legacy handshake', async t => {
  const { client, events } = await stdio(t, mode, { timeoutMs: 1000 });
  await client.start(); assert.equal(client.protocol, '2025-06-18');
  assert.equal((await client.call('echo', { text: 'legacy works' })).content[0].text, 'legacy works');
  await client.close();
  const log = await events(), discovery = log.find(item => item.message?.method === 'server/discover'), initialization = log.find(item => item.message?.method === 'initialize');
  assert.ok(discovery && initialization); assert.notEqual(discovery.pid, initialization.pid);
  assert.equal(log.filter(item => item.message?.method === 'initialize').length, 1);
  assert.ok(!log.some(item => item.pid === initialization.pid && item.message?.method === 'server/discover'));
  assert.ok(log.filter(item => item.event === 'start').every(item => !alive(item.pid)));
});

test('aborting stdio discovery closes the probe without spawning a session child', async t => {
  const { client, events } = await stdio(t, 'legacy-silent', { timeoutMs: 2500 });
  const controller = new AbortController(), pending = client.start({ signal: controller.signal }); pending.catch(() => {});
  await until(async () => (await events()).some(item => item.message?.method === 'server/discover'));
  controller.abort(); await assert.rejects(pending, { code: 'ABORT_ERR' }); await client.close();
  const log = await events(); assert.equal(log.filter(item => item.event === 'start').length, 1);
  assert.ok(!log.some(item => item.message?.method === 'initialize')); assert.ok(log.filter(item => item.event === 'start').every(item => !alive(item.pid)));
});

test('incomplete modern stdio results reject with no automatic tool replay', async t => {
  const { client, events } = await stdio(t); await client.start();
  await assert.rejects(client.call('input', {}), { code: 'MCP_INPUT_REQUIRED' });
  await assert.rejects(client.call('unknown', {}), { code: 'MCP_PROTOCOL' });
  await assert.rejects(client.call('missing', {}), { code: 'MCP_PROTOCOL' });
  const echo = await client.call('echo', {}); assert.equal(echo.structuredContent.calls, 4);
  await client.close(); assert.equal((await events()).filter(item => item.message?.method === 'tools/call').length, 4);
});

test('modern HTTP mirrors catalog headers, omits invalid declarations with reasons, and never uses a session', async t => {
  const valid = { ...echoTool, name: 'routed', inputSchema: { type: 'object', properties: { nested: { type: 'object', properties: { region: { type: 'string', 'x-mcp-header': 'Region' } } } } } };
  const invalid = { ...echoTool, name: 'bad', inputSchema: { properties: { number: { type: 'number', 'x-mcp-header': 'Number' } } } };
  const { client, requests } = http(t, { tools: [valid, invalid] });
  await client.start(); assert.deepEqual(client.tools.map(tool => tool.name), ['routed']);
  assert.ok(client.catalogWarnings?.some(warning => warning.name === 'bad' && /primitive|string, integer|boolean/.test(warning.reason)));
  await client.call('routed', { nested: { region: '\u6771\u4eac' } }); await client.close();
  const call = requests.find(item => item.message?.method === 'tools/call');
  assert.equal(call.headers['mcp-method'], 'tools/call'); assert.equal(call.headers['mcp-name'], 'routed');
  assert.equal(call.headers['mcp-param-region'], '=?base64?' + Buffer.from('\u6771\u4eac').toString('base64') + '?=');
  assert.ok(requests.every(item => !item.headers['mcp-session-id'])); assert.ok(!requests.some(item => item.method === 'DELETE'));
  assert.ok(!requests.some(item => item.message?.method === 'initialize'));
});

test('a modern HTTP catalog with only invalid header declarations is an explicit error', async t => {
  const { client } = http(t, { tools: [{ ...echoTool, inputSchema: { type: 'object', properties: { value: { type: 'number', 'x-mcp-header': 'Value' } } } }] });
  await assert.rejects(client.start(), { code: 'MCP_TOOL_SCHEMA' });
});

test('legacy HTTP discovery rejection falls back once and keeps the original legacy lifecycle', async t => {
  const { client, requests } = http(t, { probe: () => new Response('Initialize required', { status: 400 }) });
  await client.start(); await client.call('echo', {}); await client.close();
  assert.deepEqual(requests.filter(item => item.message).map(item => item.message.method), ['server/discover', 'initialize', 'notifications/initialized', 'tools/list', 'tools/call']);
  assert.equal(requests.filter(item => item.method === 'DELETE').length, 1);
});

for (const shape of ['unrecognized', 'advertised-legacy']) test('valid HTTP discovery ' + shape + ' permits exactly one legacy handshake', async t => {
  const { client, requests } = http(t, { probe: message => jsonReply(message, shape === 'unrecognized' ? {} : { ...discover, supportedVersions: ['2025-06-18'] }) });
  await client.start(); await client.call('echo', {}); await client.close();
  assert.equal(client.protocol, '2025-06-18');
  assert.equal(requests.filter(item => item.message?.method === 'initialize').length, 1);
  assert.equal(requests.filter(item => item.message?.method === 'tools/call').length, 1);
  assert.equal(client.negotiation?.outcome, 'legacy-fallback');
  assert.match(client.negotiation.reason, /^MCP_DISCOVERY_/);
});

for (const httpStatus of [401, 403, 408, 429, 500, 503]) test('HTTP ' + httpStatus + ' discovery failures do not choose legacy', async t => {
  const { client, requests } = http(t, { probe: message => new Response(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'blocked' } }), { status: httpStatus, headers: { 'content-type': 'application/json' } }) });
  await assert.rejects(client.start()); assert.deepEqual(requests.map(item => item.message?.method), ['server/discover']);
});

for (const rpcCode of [-32020, -32021, -32022]) test('modern discovery error ' + rpcCode + ' does not start initialize', async t => {
  const { client, requests } = http(t, { probe: message => new Response(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: rpcCode, message: 'modern rejection', data: { supported: ['2099-01-01'], requested: MCP_MODERN_PROTOCOL } } }), { status: 400, headers: { 'content-type': 'application/json' } }) });
  await assert.rejects(client.start()); assert.deepEqual(requests.map(item => item.message?.method), ['server/discover']);
});

test('modern-only unknown protocol advertisements never become accepted future versions', async t => {
  const { client, requests } = http(t, { probe: message => jsonReply(message, { ...discover, supportedVersions: ['2099-01-01'] }) });
  await assert.rejects(client.start(), { code: 'MCP_UNSUPPORTED_PROTOCOL' });
  assert.deepEqual(requests.map(item => item.message?.method), ['server/discover']);
});

for (const kind of ['non-json', 'empty', 'wrong-id']) test('unusable HTTP success ' + kind + ' remains a connection failure', async t => {
  const { client, requests } = http(t, { probe: message => kind === 'non-json' ? new Response('not json', { headers: { 'content-type': 'application/json' } }) : kind === 'empty' ? new Response(null, { status: 204 }) : jsonReply({ id: message.id + 1 }, discover) });
  await assert.rejects(client.start()); assert.deepEqual(requests.map(item => item.message?.method), ['server/discover']);
});

test('modern HTTP cancellation closes the request without cancellation POST or automatic replay', async t => {
  let entered; const ready = new Promise(resolve => { entered = resolve; });
  const { client, requests } = http(t, { call: (message, init) => new Promise((resolve, reject) => { entered(); init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }); }) });
  await client.start(); const controller = new AbortController(), pending = client.call('echo', {}, { signal: controller.signal }); pending.catch(() => {});
  await ready; controller.abort(); await assert.rejects(pending, { code: 'ABORT_ERR' }); await client.close();
  assert.equal(requests.filter(item => item.message?.method === 'tools/call').length, 1);
  assert.ok(!requests.some(item => item.message?.method === 'notifications/cancelled' || item.method === 'DELETE'));
});

for (const body of ['', 'not JSON', '{"legacy":"initialize first"}']) test('HTTP400 unrecognized JSON error body permits one legacy discovery fallback: ' + JSON.stringify(body), async t => {
  const { client, requests } = http(t, { probe: () => new Response(body, { status: 400, headers: { 'content-type': 'application/json' } }) });
  await client.start(); await client.call('echo', {}); await client.close();
  assert.equal(client.protocol, '2025-06-18');
  assert.equal(requests.filter(item => item.message?.method === 'initialize').length, 1);
  assert.equal(requests.filter(item => item.message?.method === 'tools/call').length, 1);
  assert.equal(client.negotiation?.httpStatus, 400);
});

for (const httpStatus of [404, 405]) test('HTTP' + httpStatus + ' preserves recognized modern errors instead of choosing legacy', async t => {
  const { client, requests } = http(t, { probe: message => new Response(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32022, message: 'Unsupported protocol version', data: { supported: ['2099-01-01'] } } }), { status: httpStatus, headers: { 'content-type': 'application/json' } }) });
  await assert.rejects(client.start(), error => error.rpcCode === -32022 && error.httpStatus === httpStatus);
  assert.deepEqual(requests.map(item => item.message?.method), ['server/discover']);
});

for (const code of [-32602, -32020]) test('HTTP discovery classifies null-ID transport error ' + code + ' without admitting a success', async t => {
  const { client, requests } = http(t, { probe: () => new Response(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code, message: 'transport validation' } }), { status: 400, headers: { 'content-type': 'text/plain' } }) });
  if (code === -32602) {
    await client.start(); await client.call('echo', {});
    assert.equal(requests.filter(item => item.message?.method === 'initialize').length, 1);
  } else {
    await assert.rejects(client.start(), error => error.rpcCode === -32020);
    assert.deepEqual(requests.map(item => item.message?.method), ['server/discover']);
  }
});

test('modern paginated catalogs count rejected definitions toward the existing tool limit', async t => {
  let pages = 0;
  const invalid = { ...echoTool, inputSchema: { type: 'object', properties: { value: { type: 'number', 'x-mcp-header': 'Value' } } } };
  const { client, requests } = http(t, { list: message => {
    pages++;
    if (pages > 3) throw Error('The client requested more than 501 definitions.');
    return jsonReply(message, { resultType: 'complete', tools: Array.from({ length: pages < 3 ? 250 : 1 }, (_, index) => ({ ...invalid, name: 'bad_' + pages + '_' + index })), nextCursor: 'page-' + pages });
  } });
  await assert.rejects(client.start(), /500 tools|500.*catalog|catalog.*500/);
  assert.equal(pages, 3); assert.ok(!requests.some(item => item.message?.method === 'tools/call'));
});

test('modern catalog pagination cannot continue forever through empty unique pages', async t => {
  let pages = 0;
  const { client } = http(t, { list: message => {
    pages++;
    if (pages > 500) throw Error('The client passed the catalog page bound.');
    return jsonReply(message, { resultType: 'complete', tools: [], nextCursor: 'empty-' + pages });
  } });
  await assert.rejects(client.start(), /pagination|500 pages|page limit/i);
  assert.equal(pages, 500);
});

function versionError(message, supported, status = 400) {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32022, message: 'Unsupported protocol version', data: { supported, requested: MCP_MODERN_PROTOCOL } } }), { status, headers: { 'content-type': 'application/json' } });
}

for (const large of [false, true]) test('explicit legacy version rejection permits one handshake even with a ' + (large ? 'large' : 'small') + ' advertised list', async t => {
  const supported = large ? [...Array.from({ length: 80 }, (_, index) => (2100 + index) + '-01-01'), '2025-06-18'] : ['2025-06-18'];
  const { client, requests } = http(t, { probe: message => versionError(message, supported) });
  await client.start(); await client.call('echo', {});
  assert.equal(client.protocol, '2025-06-18');
  assert.equal(requests.filter(item => item.message?.method === 'initialize').length, 1);
  assert.equal(requests.filter(item => item.message?.method === 'tools/call').length, 1);
  assert.equal(client.negotiation?.rpcCode, -32022);
});

for (const large of [false, true]) test('rejecting an already offered modern revision is a typed contradiction with ' + (large ? 'bounded' : 'small') + ' advertised evidence', async t => {
  const supported = large ? [...Array.from({ length: 80 }, (_, index) => (2100 + index) + '-01-01'), MCP_MODERN_PROTOCOL, '2025-06-18'] : [MCP_MODERN_PROTOCOL, '2025-06-18'];
  const { client, requests } = http(t, { probe: message => versionError(message, supported) });
  await assert.rejects(client.start(), error => {
    assert.equal(error.code, 'MCP_PROTOCOL_CONTRADICTION');
    assert.ok(error.supportedProtocols.includes(MCP_MODERN_PROTOCOL));
    assert.ok(error.supportedProtocols.length <= 64);
    return true;
  });
  assert.deepEqual(requests.map(item => item.message?.method), ['server/discover']);
});

test('malformed advertised versions do not authorize a guessed legacy handshake', async t => {
  const { client, requests } = http(t, { probe: message => versionError(message, ['2025-06-18', null]) });
  await assert.rejects(client.start(), { code: 'MCP_UNSUPPORTED_PROTOCOL' });
  assert.deepEqual(requests.map(item => item.message?.method), ['server/discover']);
});

test('a tool-call version rejection never changes era or automatically repeats the application tool', async t => {
  const { client, requests } = http(t, { call: message => versionError(message, ['2025-06-18']) });
  await client.start();
  await assert.rejects(client.call('echo', {}), { code: 'MCP_UNSUPPORTED_PROTOCOL' });
  assert.equal(client.protocol, MCP_MODERN_PROTOCOL);
  assert.equal(requests.filter(item => item.message?.method === 'tools/call').length, 1);
  assert.ok(!requests.some(item => item.message?.method === 'initialize'));
});
