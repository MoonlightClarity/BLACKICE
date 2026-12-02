// Deterministic stdio wire fixture; official SDK interoperability lives in the ignored qualification fixture.
import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';
const mode = process.argv[2] || 'modern';
const protocol = '2026-07-28';
let era, calls = 0;
const log = event => { if (process.env.MCP_TEST_LOG) appendFileSync(process.env.MCP_TEST_LOG, JSON.stringify({ pid: process.pid, ...event }) + '\n'); };
const write = message => process.stdout.write(JSON.stringify(message) + '\n');
const reply = (id, result) => write({ jsonrpc: '2.0', id, result });
const failure = (id, code, message, data) => write({ jsonrpc: '2.0', id, error: { code, message, ...(data ? { data } : {}) } });
const complete = result => era === 'modern' ? { resultType: 'complete', ...result } : result;
log({ event: 'start' });
createInterface({ input: process.stdin }).on('line', raw => {
  const message = JSON.parse(raw);
  log({ event: 'message', message });
  if (!message.method) return;
  if (message.method === 'server/discover') {
    if (mode === 'legacy-exit') return process.exit(23);
    if (mode === 'legacy-silent') return;
    if (mode === 'legacy-version') return failure(message.id, -32022, 'Use an advertised legacy version.', { supported: ['2025-06-18'], requested: protocol });
    if (mode.startsWith('legacy')) return failure(message.id, -32602, 'Initialize first.');
    era = 'modern';
    return reply(message.id, { resultType: 'complete', supportedVersions: [mode === 'unsupported' ? '2099-01-01' : protocol], capabilities: { tools: {} }, _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'Modern deterministic fixture', version: '1' } } });
  }
  if (message.method === 'initialize') {
    if (!mode.startsWith('legacy') && mode !== 'dual') return failure(message.id, -32601, 'Only MCP 2026-07-28 is available.');
    era = 'legacy';
    return reply(message.id, { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'Legacy deterministic fixture', version: '1' } });
  }
  if (message.method === 'notifications/initialized' || message.method === 'notifications/cancelled') return;
  if (!era && !mode.startsWith('legacy') && message.params?._meta?.['io.modelcontextprotocol/protocolVersion'] === protocol) era = 'modern';
  if (era === 'modern') {
    if (message.params?._meta?.['io.modelcontextprotocol/protocolVersion'] !== protocol) return failure(message.id, -32022, 'Wrong protocol.', { supported: [protocol], requested: message.params?._meta?.['io.modelcontextprotocol/protocolVersion'] });
    if (JSON.stringify(message.params?._meta?.['io.modelcontextprotocol/clientCapabilities']) !== '{}') return failure(message.id, -32021, 'Unexpected client capabilities.');
  }
  if (!era) return failure(message.id, -32602, 'Initialize first.');
  if (message.method === 'tools/list') return reply(message.id, complete({ tools: ['echo', 'input', 'unknown', 'missing', 'wait', 'ping'].map(name => ({ name, description: name, inputSchema: { type: 'object', properties: { text: { type: 'string' } } } })) }));
  if (message.method !== 'tools/call') return failure(message.id, -32601, 'Method not found.');
  calls++;
  if (message.params.name === 'wait') return;
  if (message.params.name === 'input') return reply(message.id, { resultType: 'input_required', inputRequests: { confirm: { method: 'elicitation/create', params: {} } }, requestState: 'fixture-state' });
  if (message.params.name === 'unknown') return reply(message.id, { resultType: 'working', content: [] });
  if (message.params.name === 'missing') return reply(message.id, { content: [] });
  if (message.params.name === 'ping') write({ jsonrpc: '2.0', id: 'server-ping', method: 'ping', params: {} });
  return reply(message.id, complete({ content: [{ type: 'text', text: message.params.arguments?.text || 'echo' }], structuredContent: { calls, pid: process.pid, era } }));
});
