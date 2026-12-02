import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ConnectionManager } from '../lib/mcp.mjs';
import { ToolConnectionManager, executeToolConnection } from '../lib/tool-connections.mjs';

const fixture = fileURLToPath(new URL('./fixtures/mcp-server.mjs', import.meta.url));
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function until(predicate) { const end = Date.now() + 3000; while (Date.now() < end) { if (await predicate()) return; await pause(15); } assert.fail('Fixture condition did not settle.'); }
const vault = { encryptSecret: value => Buffer.from('sealed:' + Buffer.from(value).toString('base64')), decryptSecret: value => Buffer.from(String(value).slice(7), 'base64').toString() };
const catalog = ['echo', 'restricted', 'failure', 'structured'].map(name => ({ name, description: name, inputSchema: { type: 'object', properties: { text: { type: 'string' } }, additionalProperties: false }, annotations: { readOnlyHint: true } }));
const payload = result => JSON.parse(result.contentItems.find(item => item.type === 'inputText').text);

async function harness(t, options = {}) {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'blackice-tool-connections-'));
  const managers = [], requests = [], state = { authorization: options.authorization || '', holdList: null, catalog };
  const server = createServer(async (request, response) => {
    if (request.method === 'DELETE') { requests.push({ method: 'DELETE', authorization: request.headers.authorization }); response.writeHead(204); response.end(); return; }
    let raw = ''; for await (const chunk of request) raw += chunk;
    const message = JSON.parse(raw); requests.push({ ...message, authorization: request.headers.authorization, path: request.url });
    if (state.authorization && request.headers.authorization !== state.authorization) {
      response.writeHead(401, { 'WWW-Authenticate': 'Bearer resource_metadata="https://fixture.test/.well-known/oauth-protected-resource", scope="docs.read"' }); response.end(); return;
    }
    const send = result => { response.writeHead(200, { 'Content-Type': 'application/json', ...(message.method === 'initialize' ? { 'Mcp-Session-Id': 'fixture-session' } : {}) }); response.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result })); };
    if (message.method === 'initialize') { send({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'connection fixture', version: '1' } }); return; }
    if (!Object.hasOwn(message, 'id')) { response.writeHead(202); response.end(); return; }
    if (message.method === 'tools/list') {
      if (state.holdList) { state.holdList.entered.resolve(); await state.holdList.release.promise; }
      send({ tools: state.catalog }); return;
    }
    if (message.method !== 'tools/call') { response.writeHead(400); response.end(); return; }
    if (message.params.name === 'failure') { send({ isError: true, content: [{ type: 'text', text: 'fixture rejected the operation' }] }); return; }
    if (message.params.name === 'structured') { send({ content: [], structuredContent: { answer: 42 } }); return; }
    send({ content: [{ type: 'text', text: message.params.arguments.text || 'fixture result' }] });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port + '/mcp';
  const create = async extra => { const manager = await new ToolConnectionManager({ dataDir, ...options.managerOptions, ...extra }).init(); managers.push(manager); return manager; };
  t.after(async () => {
    state.holdList?.release.resolve();
    try { await Promise.all(managers.map(manager => manager.close())); }
    finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await rm(dataDir, { recursive: true, force: true }); }
  });
  const manager = await create();
  return { manager, dataDir, requests, state, create, url, config: { id: 'docs', name: 'Fixture docs', transport: 'http', url, timeoutMs: 3000 } };
}

test('generic registry remains separate and never restores retired connections', async t => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'blackice-tool-registry-'));
  const retired = JSON.stringify({ version: 1, connections: [{ id: 'retired', transport: 'http', url: 'https://retired.test/mcp' }] });
  await writeFile(path.join(dataDir, 'connections.json'), retired);
  const browser = await new ConnectionManager({ dataDir }).init(), generic = await new ToolConnectionManager({ dataDir }).init();
  t.after(async () => { await Promise.all([browser.close(), generic.close()]); await rm(dataDir, { recursive: true, force: true }); });
  assert.deepEqual(browser.list(), []); assert.deepEqual(generic.list(), []);
  const config = { id: 'docs', transport: 'http', url: 'https://docs.test/mcp' };
  await assert.rejects(browser.save(config), { code: 'BROWSER_CONNECTION_REQUIRED' });
  await generic.save(config);
  await browser.save({ id: 'browseros-neo', transport: 'http', url: 'http://127.0.0.1:12345/mcp' });
  assert.equal(generic.list().length, 1); assert.equal(browser.list().length, 1);
  assert.equal(await readFile(path.join(dataDir, 'connections.json'), 'utf8'), retired);
  assert.deepEqual(JSON.parse(await readFile(path.join(dataDir, 'tool-connections', 'settings.json'), 'utf8')).connections.map(item => item.id), ['docs']);
  assert.deepEqual(JSON.parse(await readFile(path.join(dataDir, 'browser-connections', 'settings.json'), 'utf8')).connections.map(item => item.id), ['browseros-neo']);
});

test('fresh native gateway saves, discovers, calls and revokes within its trusted conversation', async t => {
  const { manager, config, requests } = await harness(t);
  const run = args => executeToolConnection({ manager, conversationId: 'chat-a', ...args });
  assert.equal((await run({ action: 'save', connection: config })).success, true);
  assert.equal(payload(await run({ action: 'connections' })).connections[0].id, 'docs');
  const tools = payload(await run({ action: 'tools', connectionId: 'docs' }));
  assert.equal(tools.tools.length, 4); assert.deepEqual(tools.tools[0].annotations, { readOnlyHint: true });
  const call = await run({ action: 'call', connectionId: 'docs', name: 'echo', arguments: { text: 'native gateway result' } });
  assert.equal(call.success, true); assert.equal(call.actionDispatched, true); assert.equal(call.operationOutcome, 'completed'); assert.equal(call.contentItems[0].text, 'native gateway result');
  const count = requests.length;
  const isolated = await executeToolConnection({ manager, conversationId: 'chat-b', action: 'call', connectionId: 'docs', name: 'echo' });
  assert.equal(isolated.code, 'MCP_GRANT_REQUIRED'); assert.equal(isolated.actionDispatched, false); assert.equal(requests.length, count);
  assert.equal((await run({ action: 'revoke', connectionId: 'docs' })).success, true);
  assert.deepEqual(payload(await run({ action: 'connections' })).connections, []);
  const denied = await run({ action: 'call', connectionId: 'docs', name: 'echo' });
  assert.equal(denied.code, 'MCP_GRANT_REQUIRED'); assert.equal(denied.actionDispatched, false); assert.equal(requests.length, count);
});


test('disabled connections persist management authority and re-enable only the acting chat', async t => {
  const { manager, config, create, requests } = await harness(t);
  const saved = await executeToolConnection({ manager, conversationId: 'chat-a', action: 'save', connection: { ...config, enabled: false }, tools: ['echo'] });
  assert.equal(saved.success, true); assert.equal(saved.operationOutcome, 'saved');
  assert.equal(payload(saved).connection.enabled, false); assert.deepEqual(payload(saved).grant.tools, ['echo']);
  assert.equal(requests.length, 0);
  await manager.close();
  const restored = await create();
  const run = args => executeToolConnection({ manager: restored, conversationId: 'chat-a', ...args });
  assert.equal(restored.connectionsForChat('chat-a')[0].enabled, false);
  assert.deepEqual(restored.assertManagementGrant('chat-a', 'docs').tools, ['echo']);
  for (const action of ['tools', 'call']) {
    const denied = await run({ action, connectionId: 'docs', ...(action === 'call' ? { name: 'echo' } : {}) });
    assert.equal(denied.code, 'MCP_CONNECTION_DISABLED'); assert.equal(denied.actionDispatched, false); assert.equal(denied.operationOutcome, 'not-dispatched');
  }
  assert.equal(requests.length, 0);
  assert.equal((await run({ action: 'save', connection: { id: 'docs', enabled: true } })).success, true);
  assert.equal((await run({ action: 'call', connectionId: 'docs', name: 'echo', arguments: { text: 'enabled' } })).success, true);
  assert.equal((await run({ action: 'call', connectionId: 'docs', name: 'restricted' })).code, 'MCP_TOOL_NOT_GRANTED');
  await restored.grant('chat-b', 'docs', { tools: ['echo'] });
  const oldGrant = restored.assertManagementGrant('chat-a', 'docs'), client = restored.clients.get('docs');
  assert.equal(client.connected, true);
  assert.equal((await run({ action: 'save', connection: { id: 'docs', enabled: false } })).success, true);
  assert.equal(client.closed, true); assert.equal(restored.clients.has('docs'), false);
  assert.equal(requests.filter(item => item.method === 'DELETE').length, 1);
  assert.notEqual(restored.assertManagementGrant('chat-a', 'docs').revision, oldGrant.revision);
  assert.deepEqual(restored.assertManagementGrant('chat-a', 'docs').tools, ['echo']);
  assert.deepEqual(restored.connectionsForChat('chat-b'), []);
  const count = requests.length;
  for (const action of ['tools', 'call']) {
    const denied = await run({ action, connectionId: 'docs', ...(action === 'call' ? { name: 'echo' } : {}) });
    assert.equal(denied.code, 'MCP_CONNECTION_DISABLED'); assert.equal(denied.actionDispatched, false);
  }
  assert.equal(requests.length, count);
  assert.equal((await run({ action: 'disconnect', connectionId: 'docs' })).success, true);
  assert.equal((await run({ action: 'save', connection: { id: 'docs', enabled: true } })).success, true);
  assert.equal((await run({ action: 'call', connectionId: 'docs', name: 'echo' })).success, true);
  const foreign = await executeToolConnection({ manager: restored, conversationId: 'chat-b', action: 'call', connectionId: 'docs', name: 'echo' });
  assert.equal(foreign.code, 'MCP_GRANT_REQUIRED'); assert.equal(foreign.actionDispatched, false);
  assert.equal((await run({ action: 'save', connection: { id: 'docs', enabled: false } })).success, true);
  assert.equal((await run({ action: 'remove', connectionId: 'docs' })).success, true);
  assert.equal(restored.configs.has('docs'), false); assert.equal(restored.grants.size, 0);
});

test('disabled management preserves foreign, revoked, revision and destination boundaries', async t => {
  const { manager, config, requests } = await harness(t);
  await manager.saveForChat('chat-a', { ...config, enabled: false }, { tools: ['echo'] });
  const changes = [
    { action: 'save', connection: { id: 'docs', enabled: true } },
    { action: 'disconnect', connectionId: 'docs' },
    { action: 'remove', connectionId: 'docs' },
  ];
  for (const args of changes) {
    const denied = await executeToolConnection({ manager, conversationId: 'chat-b', ...args });
    assert.equal(denied.code, 'MCP_GRANT_REQUIRED'); assert.equal(denied.actionDispatched, false);
    assert.equal(manager.configs.get('docs').enabled, false);
  }
  await manager.revoke('chat-a', 'docs');
  for (const args of changes) {
    const denied = await executeToolConnection({ manager, conversationId: 'chat-a', ...args });
    assert.equal(denied.code, 'MCP_GRANT_REQUIRED'); assert.equal(denied.operationOutcome, 'not-dispatched');
    assert.equal(manager.configs.get('docs').enabled, false);
  }
  await manager.grant('chat-a', 'docs', { tools: ['echo'] });
  for (const action of ['disconnect', 'remove']) {
    const oldGrant = manager.assertManagementGrant('chat-a', 'docs');
    const denied = await executeToolConnection({
      manager, conversationId: 'chat-a', action, connectionId: 'docs',
      beforeDispatch: async () => { await manager.revoke('chat-a', 'docs'); await manager.grant('chat-a', 'docs', { tools: ['echo'] }); },
    });
    assert.equal(denied.code, 'MCP_GRANT_REQUIRED'); assert.equal(denied.actionDispatched, false); assert.equal(denied.operationOutcome, 'not-dispatched');
    assert.equal(manager.configs.get('docs').enabled, false);
    assert.throws(() => manager.assertManagementGrant('chat-a', 'docs', undefined, oldGrant), { code: 'MCP_GRANT_REQUIRED' });
  }
  await manager.save({ id: 'docs', url: config.url + '-changed' });
  assert.deepEqual(manager.connectionsForChat('chat-a'), []);
  for (const args of changes) {
    const denied = await executeToolConnection({ manager, conversationId: 'chat-a', ...args });
    assert.equal(denied.code, 'MCP_GRANT_REQUIRED'); assert.equal(manager.configs.get('docs').enabled, false);
  }
  assert.equal(requests.length, 0);
});

test('named tool scope persists and scopes discovery before catalog truncation', async t => {
  const { manager, config, create, requests, state } = await harness(t);
  state.catalog = [...Array.from({ length: 50 }, (_, index) => ({ name: 'other_' + index, inputSchema: { type: 'object' } })), catalog[0]];
  await manager.save(config);
  await manager.grant('chat-a', 'docs', { tools: ['echo'] });
  assert.deepEqual((await manager.toolsForChat('chat-a', 'docs')).tools.map(tool => tool.name), ['echo']);
  assert.equal((await manager.toolsForChat('chat-a', 'docs')).total, 1);
  const count = requests.length;
  await assert.rejects(manager.callForChat('chat-a', 'docs', 'restricted', {}), { code: 'MCP_TOOL_NOT_GRANTED' });
  assert.equal(requests.length, count);
  await manager.close();
  const restored = await create();
  assert.deepEqual((await restored.toolsForChat('chat-a', 'docs')).tools.map(tool => tool.name), ['echo']);
  await assert.rejects(restored.toolsForChat('chat-b', 'docs'), { code: 'MCP_GRANT_REQUIRED' });
  await restored.revoke('chat-a', 'docs'); await restored.close();
  const revoked = await create();
  assert.deepEqual(revoked.connectionsForChat('chat-a'), []);
});

test('revoking one chat preserves another chat grant for the same connection', async t => {
  const { manager, config } = await harness(t);
  await manager.save(config); await manager.grant('chat-a', 'docs'); await manager.grant('chat-b', 'docs', { tools: ['echo'] });
  await manager.revoke('chat-a', 'docs');
  assert.equal((await manager.callForChat('chat-b', 'docs', 'echo', { text: 'still authorized' })).content[0].text, 'still authorized');
  await assert.rejects(manager.callForChat('chat-a', 'docs', 'echo', {}), { code: 'MCP_GRANT_REQUIRED' });
});

test('revocation during asynchronous discovery prevents the prepared tools/call dispatch', async t => {
  const { manager, config, state, requests } = await harness(t);
  await manager.saveForChat('chat-a', config);
  const hold = { entered: deferred(), release: deferred() }; state.holdList = hold;
  const pending = manager.callForChat('chat-a', 'docs', 'echo', {});
  pending.catch(() => {});
  await hold.entered.promise; await manager.revoke('chat-a', 'docs'); hold.release.resolve();
  await assert.rejects(pending, { code: 'MCP_GRANT_REQUIRED' });
  assert.equal(requests.filter(item => item.method === 'tools/call').length, 0);
});

test('grant generation and goal admission are rechecked at the final dispatch boundary', async t => {
  const { manager, config, requests } = await harness(t);
  await manager.saveForChat('chat-a', config); await manager.toolsForChat('chat-a', 'docs');
  const entered = deferred(), release = deferred();
  const pending = manager.callForChat('chat-a', 'docs', 'echo', {}, { beforeDispatch: async () => { entered.resolve(); await release.promise; } });
  pending.catch(() => {});
  await entered.promise; await manager.revoke('chat-a', 'docs'); await manager.grant('chat-a', 'docs'); release.resolve();
  await assert.rejects(pending, { code: 'MCP_GRANT_REQUIRED' });
  const denied = await executeToolConnection({
    manager, conversationId: 'chat-a', action: 'call', connectionId: 'docs', name: 'echo',
    beforeDispatch: () => { throw Object.assign(new Error('The goal deadline has elapsed.'), { code: 'GOAL_DEADLINE_EXPIRED' }); },
  });
  assert.equal(denied.code, 'GOAL_DEADLINE_EXPIRED'); assert.equal(denied.actionDispatched, false);
  assert.equal(requests.filter(item => item.method === 'tools/call').length, 0);
});

test('destination changes invalidate all grants and never transfer old credentials', async t => {
  const { manager, config, requests } = await harness(t, { managerOptions: vault });
  await manager.saveForChat('chat-a', { ...config, headers: { Authorization: 'Bearer synthetic-original' } });
  await manager.grant('chat-b', 'docs');
  await assert.rejects(manager.save({ id: 'docs', url: config.url + '-other' }), /credentials again/);
  await manager.save({ id: 'docs', url: config.url + '-other', headers: {}, env: {} });
  await assert.rejects(manager.toolsForChat('chat-a', 'docs'), { code: 'MCP_GRANT_REQUIRED' });
  await assert.rejects(manager.toolsForChat('chat-b', 'docs'), { code: 'MCP_GRANT_REQUIRED' });
  await manager.save({ id: 'docs', url: config.url });
  await assert.rejects(manager.toolsForChat('chat-a', 'docs'), { code: 'MCP_GRANT_REQUIRED' }, 'switching back must not resurrect an old grant');
  await manager.grant('chat-a', 'docs'); await manager.callForChat('chat-a', 'docs', 'echo', {});
  assert.ok(requests.every(item => item.authorization === undefined));
});

test('HTTP credentials rotate, can be cleared, persist encrypted, and stay out of public metadata', async t => {
  const { manager, config, state, dataDir, requests } = await harness(t, { authorization: 'Bearer synthetic-first-key', managerOptions: vault });
  await manager.saveForChat('chat-a', { ...config, headers: { Authorization: state.authorization } });
  await manager.callForChat('chat-a', 'docs', 'echo', { text: 'first credential accepted' });
  state.authorization = 'Bearer synthetic-second-key';
  await manager.saveForChat('chat-a', { id: 'docs', headers: { Authorization: state.authorization } });
  await manager.callForChat('chat-a', 'docs', 'echo', { text: 'replacement accepted' });
  const saved = await readFile(path.join(dataDir, 'tool-connections', 'settings.json'), 'utf8');
  assert.ok(!saved.includes('synthetic-first-key')); assert.ok(!saved.includes('synthetic-second-key'));
  assert.ok(!JSON.stringify(manager.status()).includes('synthetic-second-key'));
  await manager.saveForChat('chat-a', { id: 'docs', headers: {} });
  const unauthorized = await executeToolConnection({ manager, conversationId: 'chat-a', action: 'tools', connectionId: 'docs' });
  assert.equal(unauthorized.code, 'MCP_AUTH_REQUIRED'); assert.equal(unauthorized.authChallenge.scope, 'docs.read');
  assert.equal(requests.at(-1).authorization, undefined);
});

test('stdio registration scopes environment credentials and disconnect terminates the child', async t => {
  const { manager, dataDir } = await harness(t, { managerOptions: vault });
  await manager.saveForChat('chat-a', { id: 'local', transport: 'stdio', command: process.execPath, args: [fixture], cwd: dataDir, timeoutMs: 3000, env: { RELAY_MCP_SECRET: 'synthetic-child-secret' } }, { tools: ['environment', 'echo'] });
  assert.deepEqual((await manager.toolsForChat('chat-a', 'local')).tools.map(tool => tool.name).sort(), ['echo', 'environment']);
  const value = await manager.callForChat('chat-a', 'local', 'environment', {});
  assert.equal(value.content[0].text, 'synthetic-child-secret');
  const publicResult = await executeToolConnection({ manager, conversationId: 'chat-a', action: 'call', connectionId: 'local', name: 'environment' });
  assert.ok(!JSON.stringify(publicResult).includes('synthetic-child-secret'));
  assert.equal(process.env.RELAY_MCP_SECRET, undefined);
  const pid = manager.clients.get('local').child.pid; assert.equal(alive(pid), true);
  const disconnected = await executeToolConnection({ manager, conversationId: 'chat-a', action: 'disconnect', connectionId: 'local' });
  assert.equal(disconnected.success, true); await until(() => !alive(pid)); assert.equal(manager.clients.has('local'), false);
});

test('native gateway preserves upstream tool errors and structured results', async t => {
  const { manager, config } = await harness(t);
  await manager.saveForChat('chat-a', config);
  const failure = await executeToolConnection({ manager, conversationId: 'chat-a', action: 'call', connectionId: 'docs', name: 'failure' });
  assert.equal(failure.success, false); assert.equal(failure.actionDispatched, true); assert.equal(failure.operationOutcome, 'tool-error');
  assert.match(failure.contentItems[0].text, /fixture rejected/);
  const structured = await executeToolConnection({ manager, conversationId: 'chat-a', action: 'call', connectionId: 'docs', name: 'structured' });
  assert.equal(structured.success, true); assert.deepEqual(JSON.parse(structured.contentItems[0].text), { answer: 42 });
});

test('removing a connection removes every persisted grant and permits a clean same-name registration', async t => {
  const { manager, config, create } = await harness(t);
  await manager.saveForChat('chat-a', config); await manager.grant('chat-b', 'docs');
  const removed = await executeToolConnection({ manager, conversationId: 'chat-a', action: 'remove', connectionId: 'docs' });
  assert.equal(removed.success, true); assert.equal(manager.grants.size, 0);
  await manager.save(config);
  await assert.rejects(manager.toolsForChat('chat-b', 'docs'), { code: 'MCP_GRANT_REQUIRED' });
  await manager.close(); const restored = await create(); assert.equal(restored.grants.size, 0);
});

test('chat save keeps its scoped grant when a public display ID overlaps an environment value', async t => {
  const { manager, config, create } = await harness(t, { managerOptions: vault });
  const id = 'public-demo-connector';
  const run = (action, extra = {}) => executeToolConnection({ manager, conversationId: 'chat-a', action, ...extra });
  await manager.saveForChat('chat-a', { ...config, id }, { tools: ['echo'] });
  await manager.grant('chat-b', id);
  const saved = await run('save', { connection: { id, transport: 'http', url: config.url + '-updated', env: { EXAMPLE_KEY: 'demo' } } });
  assert.equal(saved.success, true, JSON.stringify(saved.contentItems));
  assert.ok(!JSON.stringify(saved.contentItems).includes('demo'));
  assert.deepEqual(manager.assertGrant('chat-a', id).tools, ['echo']);
  assert.deepEqual(manager.connectionsForChat('chat-b'), []);
  assert.equal((await run('call', { connectionId: id, name: 'echo', arguments: { text: 'valid' } })).success, true);
  await manager.close();
  const restored = await create();
  assert.deepEqual(restored.assertGrant('chat-a', id).tools, ['echo']);
  assert.equal(restored.assertGrant('chat-a', id).connectionId, id);
  assert.equal((await restored.callForChat('chat-a', id, 'echo', { text: 'restored' })).content[0].text, 'restored');
});

test('invalid and unwritable updates preserve previous settings, credentials and chat grant revision', async t => {
  const { manager, config, create } = await harness(t, { managerOptions: vault });
  await manager.saveForChat('chat-a', { ...config, headers: { Authorization: 'Bearer synthetic-prior' } }, { tools: ['echo'] });
  await manager.grant('chat-b', config.id);
  const before = await readFile(manager.file, 'utf8');
  const revisions = ['chat-a', 'chat-b'].map(id => manager.assertGrant(id, config.id).revision);
  const original = manager.file;
  await assert.rejects(manager.saveForChat('chat-a', { id: config.id, timeoutMs: 15 }), /timeout/i);
  manager.file = path.join(path.dirname(original), 'missing-subfolder', 'settings.json');
  try {
    await assert.rejects(manager.saveForChat('chat-a', { id: config.id, url: config.url + '-changed', headers: {} }), { code: 'ENOENT' });
  } finally { manager.file = original; }
  assert.equal(await readFile(original, 'utf8'), before);
  assert.equal(manager.configs.get(config.id).url, config.url);
  assert.equal(manager.secrets.get(config.id).headers.Authorization, 'Bearer synthetic-prior');
  assert.deepEqual(['chat-a', 'chat-b'].map(id => manager.assertGrant(id, config.id).revision), revisions);
  assert.equal((await manager.callForChat('chat-a', config.id, 'echo', { text: 'preserved' })).content[0].text, 'preserved');
  await manager.close();
  const restored = await create();
  assert.deepEqual(['chat-a', 'chat-b'].map(id => restored.assertGrant(id, config.id).revision), revisions);
});

test('stdio startup reports distinct bounded causes, discovery stage and child exit status', async t => {
  const { manager, dataDir } = await harness(t);
  const sdkScript = path.join(dataDir, 'local-sdk.cjs');
  await writeFile(sdkScript, [
    "require('node:readline').createInterface({ input: process.stdin }).on('line', line => {",
    "  const { id, method } = JSON.parse(line);",
    "  if (method === 'server/discover') console.log(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } }));",
    "  if (method === 'initialize') console.log(JSON.stringify({ jsonrpc: '2.0', id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} } } }));",
    "  if (method === 'tools/list') { process.stderr.write('AttributeError: ' + process.env.EXAMPLE_VALUE); process.exitCode = 46; process.stdin.destroy(); }",
    "});",
  ].join('\n'));
  for (const [id, args, exitCode, phase, cause] of [
    ['launcher', ['-e', "process.stderr.write('Executable not found: ' + process.env.EXAMPLE_VALUE); process.exitCode = 33;"], 33, 'discover', 'entry-point-missing'],
    ['local-sdk', [sdkScript], 46, 'tools/list', 'dependency-error'],
  ]) {
    await manager.saveForChat('chat-a', { id, transport: 'stdio', command: process.execPath, args, env: { EXAMPLE_VALUE: 'public-test-value' } });
    const result = await executeToolConnection({ manager, conversationId: 'chat-a', action: 'tools', connectionId: id });
    assert.equal(result.code, 'MCP_STDIO_STARTUP_FAILED', JSON.stringify(result.contentItems));
    assert.deepEqual(result.startup, { phase, cause, exitCode });
    assert.deepEqual(payload(result).startup, result.startup);
    assert.equal(result.actionDispatched, false);
    assert.ok(!JSON.stringify(result).includes('public-test-value'));
    assert.ok(!JSON.stringify(manager.connectionsForChat('chat-a')).includes('public-test-value'));
  }
});
