import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MCPClient, ConnectionManager, mcpAuthenticationChallenge, normalizeConnection, executeConnectedBrowser } from '../lib/mcp.mjs';
import { ToolConnectionManager, executeToolConnection } from '../lib/tool-connections.mjs';

const endpoint = 'https://fixture.test/mcp';
const challenge = 'Bearer resource_metadata="https://fixture.test/.well-known/oauth-protected-resource", scope="docs.read", error="invalid_token"';
const response = (status, value = challenge) => new Response('', { status, headers: { 'WWW-Authenticate': value } });
const config = normalizeConnection({ id: 'docs', transport: 'http', url: endpoint, timeoutMs: 1000 });

test('Bearer challenge preserves actionable OAuth fields without opaque header forwarding', () => {
  const value = mcpAuthenticationChallenge(response(401), endpoint);
  assert.deepEqual(value, {
    type: 'oauth', scheme: 'Bearer', statusCode: 401, resourceUrl: endpoint, action: 'reauthorize', actionSupported: false, interactiveOAuthSupported: false,
    resourceMetadataUrl: 'https://fixture.test/.well-known/oauth-protected-resource', scope: 'docs.read', error: 'invalid_token',
  });
  assert.equal(mcpAuthenticationChallenge(response(401, 'Basic realm="account", Bearer resource_metadata="https://fixture.test/resource", scope="docs.read docs.write"'), endpoint).scope, 'docs.read docs.write');
  assert.equal(mcpAuthenticationChallenge(response(401, 'Bearer'), endpoint).action, 'sign_in');
  assert.equal(mcpAuthenticationChallenge(response(403), endpoint).action, 'reauthorize');
  assert.equal(mcpAuthenticationChallenge(response(500), endpoint), null);
  assert.equal(mcpAuthenticationChallenge(response(401, 'Basic realm="account"'), endpoint), null);
});

test('invalid credential-bearing metadata URL is not exposed as a sign-in destination', () => {
  for (const url of ['javascript:alert(1)', 'https://name:password@fixture.test/resource', 'https://fixture.test/resource#fragment', 'relative']) {
    const value = mcpAuthenticationChallenge(response(401, 'Bearer resource_metadata="' + url + '"'), endpoint);
    assert.equal(value.resourceMetadataUrl, undefined); assert.equal(value.action, 'sign_in'); assert.equal(value.metadataError, 'invalid_resource_metadata');
  }
});

test('MCPClient preserves an initial auth challenge and retains ordinary HTTP failures', async t => {
  const client = new MCPClient({ config, fetchImpl: async () => response(401) }); t.after(() => client.close());
  await assert.rejects(client.start(), error => error.code === 'MCP_AUTH_REQUIRED' && error.status === 401 && error.authChallenge.resourceMetadataUrl.endsWith('oauth-protected-resource'));
  assert.equal(client.closed, true);
  const ordinary = new MCPClient({ config, fetchImpl: async () => response(401, 'Basic realm="account"') }); t.after(() => ordinary.close());
  await assert.rejects(ordinary.start(), { code: 'MCP_HTTP' });
});

test('generic registry and native gateway retain typed auth through their catch boundaries', async t => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'blackice-mcp-auth-'));
  let header = challenge;
  const manager = await new ToolConnectionManager({ dataDir, fetchImpl: async () => response(401, header) }).init();
  t.after(async () => { await manager.close(); await rm(dataDir, { recursive: true, force: true }); });
  await manager.saveForChat('chat-a', config);
  await assert.rejects(manager.connect('docs'), error => error.code === 'MCP_AUTH_REQUIRED' && error.status === 401 && error.authChallenge.action === 'reauthorize');
  const result = await executeToolConnection({ manager, conversationId: 'chat-a', action: 'tools', connectionId: 'docs' });
  assert.equal(result.success, false); assert.equal(result.code, 'MCP_AUTH_REQUIRED'); assert.equal(result.actionDispatched, false);
  assert.equal(result.authChallenge.connectionId, 'docs'); assert.equal(result.authChallenge.scope, 'docs.read');
  assert.ok(result.contentItems.some(item => item.type === 'inputText' && item.text.includes('resourceMetadataUrl')));
  for (const [action, reason] of [['reauthorize', /renewed authorization/], ['sign_in', /requires authentication/]]) {
    header = action === 'sign_in' ? 'Bearer' : challenge;
    const denied = await executeToolConnection({ manager, conversationId: 'chat-a', action: 'tools', connectionId: 'docs' });
    const { message, authChallenge } = JSON.parse(denied.contentItems[0].text);
    assert.match(message, reason);
    assert.match(message, /Client-bound interactive OAuth is unavailable/);
    assert.match(message, /If the provider accepts a separately issued Authorization header/);
    assert.equal(authChallenge.action, action);
    assert.equal(authChallenge.actionSupported, false);
    assert.equal(authChallenge.interactiveOAuthSupported, false);
    assert.deepEqual(authChallenge.alternative, { condition: 'provider-accepts-separately-issued-authorization-header',
      tool: 'relay_mcp', action: 'save', field: 'connection.headers.Authorization', afterSave: { action: 'tools', connectionId: 'docs' } });
  }
});

test('specialized browser catches preserve the same typed challenge without broadening registration', async t => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'blackice-browser-auth-'));
  const manager = await new ConnectionManager({ dataDir, fetchImpl: async () => response(401) }).init();
  t.after(async () => { await manager.close(); await rm(dataDir, { recursive: true, force: true }); });
  await manager.save({ id: 'browseros-neo', transport: 'http', url: 'http://127.0.0.1:12345/mcp' });
  const result = await executeConnectedBrowser({ manager, action: 'tools', connectionId: 'browseros-neo' });
  assert.equal(result.success, false); assert.equal(result.authChallenge.scope, 'docs.read'); assert.equal(result.receipt.code, 'MCP_AUTH_REQUIRED');
  await assert.rejects(manager.save(config), { code: 'BROWSER_CONNECTION_REQUIRED' });
});

test('auth returned after initialization survives the call catch and secret values stay redacted', async t => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'blackice-call-auth-')), secret = 'synthetic-auth-value';
  const manager = await new ToolConnectionManager({
    dataDir,
    fetchImpl: async (_url, options) => {
      if (options.method === 'DELETE') return new Response(null, { status: 204 });
      const message = JSON.parse(options.body);
      if (!Object.hasOwn(message, 'id')) return new Response(null, { status: 202 });
      if (message.method === 'tools/call') return response(403, 'Bearer resource_metadata="https://fixture.test/resource", scope="' + secret + '", error="insufficient_scope"');
      const result = message.method === 'initialize' ? { protocolVersion: '2025-06-18', capabilities: { tools: {} } } : { tools: [{ name: 'echo', inputSchema: { type: 'object' } }] };
      return Response.json({ jsonrpc: '2.0', id: message.id, result });
    },
  }).init();
  t.after(async () => { await manager.close(); await rm(dataDir, { recursive: true, force: true }); });
  await manager.saveForChat('chat-a', { ...config, headers: { Authorization: 'Bearer ' + secret } });
  const result = await executeToolConnection({ manager, conversationId: 'chat-a', action: 'call', connectionId: 'docs', name: 'echo' });
  assert.equal(result.code, 'MCP_AUTH_REQUIRED'); assert.equal(result.authChallenge.action, 'reauthorize');
  assert.equal(result.authChallenge.scope, '[redacted]'); assert.ok(!JSON.stringify(result).includes(secret));
});

test('HTTP redirect cannot forward a configured bearer to a second origin', async t => {
  const received = [];
  const target = createServer((request, res) => { received.push(request.headers.authorization); res.writeHead(401); res.end(); });
  await new Promise(resolve => target.listen(0, '127.0.0.1', resolve));
  const source = createServer((_request, res) => { res.writeHead(302, { Location: 'http://127.0.0.1:' + target.address().port + '/mcp' }); res.end(); });
  await new Promise(resolve => source.listen(0, '127.0.0.1', resolve));
  const client = new MCPClient({ config: normalizeConnection({ ...config, url: 'http://127.0.0.1:' + source.address().port + '/mcp' }), secrets: { headers: { Authorization: 'Bearer synthetic-redirect-secret' } } });
  t.after(async () => { await client.close(); source.closeAllConnections(); target.closeAllConnections(); await Promise.all([new Promise(resolve => source.close(resolve)), new Promise(resolve => target.close(resolve))]); });
  await assert.rejects(client.start(), /fetch failed|redirect/i); assert.deepEqual(received, []);
});
