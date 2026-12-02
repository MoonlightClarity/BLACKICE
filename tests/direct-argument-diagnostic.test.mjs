import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DirectExecutionAPI, validDirectArguments } from '../lib/direct-execution-api.mjs';
import { directArgumentDiagnostic, directArgumentErrorFacts } from '../lib/direct-argument-diagnostic.mjs';
import { toolErrorValue, toolResult, sendRPCResult } from '../lib/chatgpt-mcp-protocol.mjs';
import { WORKSPACE_PDF_READ_FIELDS } from '../lib/workspace-tools.mjs';
import { createDirectExecutionContextTool } from '../lib/direct-execution-context.mjs';

const client = { id: 'diagnostic-fixture', kind: 'chatgpt', scopes: ['read', 'files:read'] };
const objectSchema = properties => ({ type: 'object', properties, additionalProperties: false });
const diagnose = (value, schema) => directArgumentDiagnostic(value, schema, validDirectArguments);
function serialized(error) {
  let body, status;
  const response = { destroyed: false, writeHead(value) { status = value; }, end(value) { body = value; } };
  sendRPCResult(response, { id: 1 }, false, {}, toolResult(toolErrorValue(error), true));
  assert.equal(status, 200);
  return JSON.parse(body);
}
async function harness(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'blackice-argument-diagnostic-'));
  const cwd = path.join(directory, 'workspace'); await mkdir(cwd);
  const api = new DirectExecutionAPI({ dataDir: path.join(directory, 'profile'), allowedRoot: cwd }); await api.init();
  let handlerCalls = 0;
  const execute = api.execute.bind(api);
  api.execute = (...args) => { handlerCalls++; return execute(...args); };
  t.after(async () => { await api.close(); await rm(directory, { recursive: true, force: true }); });
  return { api, cwd, get handlerCalls() { return handlerCalls; } };
}
async function settled(api, jobId) {
  for (let attempt = 0; attempt < 1000; attempt++) {
    const job = await api.getJob(jobId, client);
    if (job.settled) return job;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw Error('Synthetic PDF read did not settle.');
}
function pdf() {
  const content = 'BT /F1 12 Tf 40 740 Td (Synthetic boundary text) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [4 0 R] >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>',
    '<< /Length ' + content.length + ' >>\nstream\n' + content + '\nendstream'
  ];
  let output = '%PDF-1.7\n', offsets = [0];
  for (let i = 0; i < objects.length; i++) { offsets.push(Buffer.byteLength(output)); output += (i + 1) + ' 0 obj\n' + objects[i] + '\nendobj\n'; }
  const xref = Buffer.byteLength(output);
  output += 'xref\n0 6\n0000000000 65535 f \n' + offsets.slice(1).map(value => String(value).padStart(10, '0') + ' 00000 n \n').join('');
  output += 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
  return Buffer.from(output);
}

test('actual direct rejection serializes the PDF range without job admission, handler entry or private input', async t => {
  const h = await harness(t);
  const args = { requestId: 'NEVER_PRINT_REQUEST', action: 'read', path: 'NEVER_PRINT_PRIVATE_PATH.pdf', charCount: 18000 };
  let error;
  await assert.rejects(h.api.call('blackice_workspace_read', args, client), value => { error = value; return value.code === 'DIRECT_REQUEST_INVALID' && value.status === 400; });
  assert.equal((await h.api.status(client)).jobs.total, 0);
  assert.equal(h.handlerCalls, 0); assert.deepEqual(await readdir(h.cwd), []);
  const wire = serialized(error), result = wire.result;
  assert.equal(result.isError, true);
  assert.equal(result.structuredContent.code, 'DIRECT_REQUEST_INVALID');
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
  assert.deepEqual(result.structuredContent.argumentDiagnostic, { version: 1, stage: 'argument-validation', issues: [{
    path: ['charCount'], reason: 'above-maximum', expectedType: 'integer', minimum: 1, maximum: 5000
  }] });
  assert.match(result.structuredContent.error, /charCount.*integer.*1 to 5000/);
  assert.doesNotMatch(JSON.stringify(wire), /NEVER_PRINT|18000/);
  const copy = directArgumentErrorFacts(error); copy.argumentDiagnostic.issues[0].path[0] = 'FORGED_PRIVATE_VALUE';
  assert.doesNotMatch(JSON.stringify(serialized(error)), /FORGED_PRIVATE_VALUE/);
});

test('both PDF boundaries still execute real reads and the descriptor advertises the shared maximum', async t => {
  const h = await harness(t); await writeFile(path.join(h.cwd, 'fixture.pdf'), pdf());
  const definition = h.api.tools(client).find(tool => tool.name === 'blackice_workspace_read');
  assert.equal(definition.inputSchema.properties.charCount.maximum, 5000);
  assert.match(definition.inputSchema.properties.charCount.description, /1 to 5000 inclusive/);
  assert.equal(WORKSPACE_PDF_READ_FIELDS.charCount.maximum, 5000);
  for (const charCount of [1, 5000]) {
    const pending = await h.api.call('blackice_workspace_read', { requestId: 'boundary-' + charCount, action: 'read', path: 'fixture.pdf', charCount }, client);
    const job = await settled(h.api, pending.jobId);
    assert.equal(job.status, 'succeeded', job.result?.text?.text);
    const result = JSON.parse(job.result.text.text);
    const text = result.pages.map(page => page.text).join('');
    assert.ok(text.length > 0 && text.length <= charCount);
  }
  assert.equal(h.handlerCalls, 2);
});

test('wrong types, missing fields and unknown property names stay safe through actual rejection', async t => {
  const h = await harness(t);
  for (const args of [
    null, [], 'NEVER_PRINT_SECRET',
    { action: 'read', path: 'NEVER_PRINT_PATH', charCount: 'NEVER_PRINT_VALUE' },
    { requestId: 'extra', action: 'read', NEVER_PRINT_KEY: 'NEVER_PRINT_SECRET' }
  ]) {
    let error;
    await assert.rejects(h.api.call('blackice_workspace_read', args, client), value => { error = value; return value.code === 'DIRECT_REQUEST_INVALID'; });
    assert.doesNotMatch(JSON.stringify(serialized(error)), /NEVER_PRINT/);
    assert.ok(serialized(error).result.structuredContent.argumentDiagnostic.issues.length);
  }
  assert.equal((await h.api.status(client)).jobs.total, 0); assert.equal(h.handlerCalls, 0);
});

test('canonical nested fields and array item bounds are explained without values or indexes', () => {
  const schema = objectSchema({ payload: objectSchema({ items: { type: 'array', items: objectSchema({ count: { type: 'integer', minimum: 1, maximum: 4 } }) } }) });
  const result = diagnose({ payload: { items: [{ count: 99, NEVER_PRINT_KEY: 'NEVER_PRINT_VALUE' }] } }, schema);
  assert.ok(result.issues.some(issue => issue.path.join('.') === 'payload.items.*.count' && issue.reason === 'above-maximum' && issue.maximum === 4));
  assert.ok(result.issues.some(issue => issue.reason === 'unexpected-fields'));
  assert.doesNotMatch(JSON.stringify(result), /NEVER_PRINT|99/);
});

test('ambiguous or unmatched unions do not invent a branch-specific diagnosis', () => {
  const variants = [{ type: 'string', const: 'NEVER_PRINT_BRANCH_A' }, { type: 'integer', minimum: 5 }];
  for (const schema of [{ oneOf: variants }, { anyOf: variants }, { oneOf: [{ type: 'number' }, { type: 'integer' }] }]) {
    const value = schema.oneOf?.[0].type === 'number' ? 6 : false;
    assert.equal(validDirectArguments(value, schema), false);
    assert.deepEqual(diagnose(value, schema), { version: 1, stage: 'argument-validation', issues: [{ path: [], reason: 'union-constraint' }] });
  }
});

test('malformed diagnostic inputs and bounded inspection preserve uncertainty without exception prose', () => {
  const value = {}; Object.defineProperty(value, 'count', { enumerable: true, get() { throw Error('NEVER_PRINT_EXCEPTION'); } });
  const unknown = diagnose(value, objectSchema({ count: { type: 'integer' } }));
  assert.deepEqual(unknown, { version: 1, stage: 'argument-validation', issues: [{ path: [], reason: 'inspection-unavailable' }] });
  assert.doesNotMatch(JSON.stringify(unknown), /NEVER_PRINT/);
  const properties = Object.fromEntries(Array.from({ length: 40 }, (_, i) => ['field' + i, { type: 'integer', maximum: 0 }]));
  const many = diagnose(Object.fromEntries(Object.keys(properties).map(key => [key, 3])), objectSchema(properties));
  assert.equal(many.issues.length, 8); assert.equal(many.truncated, true);
  assert.equal(diagnose({ count: 1 }, objectSchema({ count: { type: 'integer' } })), null);
});

test('extension errors cannot forge structured diagnostic metadata', () => {
  const error = Object.assign(Error('Synthetic extension failure'), { code: 'DIRECT_REQUEST_INVALID',
    argumentDiagnostic: { version: 1, issues: [{ path: ['NEVER_PRINT_KEY'], actual: 'NEVER_PRINT_SECRET' }] } });
  assert.equal(serialized(error).result.structuredContent.argumentDiagnostic, undefined);
  assert.doesNotMatch(JSON.stringify(serialized(error)), /NEVER_PRINT/);
  Object.defineProperty(error, 'argumentDiagnostic', { get() { throw Error('NEVER_PRINT_GETTER'); } });
  assert.equal(serialized(error).result.structuredContent.argumentDiagnostic, undefined);
});

test('a unique context action reports its actual branch bounds and required fields', () => {
  const schema = createDirectExecutionContextTool().definition.inputSchema;
  const tooMany = { requestId: 'NEVER_PRINT_REQUEST', action: 'skill_search', query: 'NEVER_PRINT_QUERY', limit: 100 };
  assert.equal(validDirectArguments(tooMany, schema), false);
  const result = diagnose(tooMany, schema);
  assert.deepEqual(result.issues, [{ path: ['limit'], reason: 'above-maximum', expectedType: 'integer', minimum: 1, maximum: 50 }]);
  assert.doesNotMatch(JSON.stringify(result), /NEVER_PRINT|100/);
  const missing = diagnose({ requestId: 'read-skill', action: 'skill_read' }, schema);
  assert.ok(missing.issues.some(issue => issue.path.join('.') === 'id' && issue.reason === 'missing-required'));
});

test('a selected browser history branch names forbidden canonical fields without their values', () => {
  const api = new DirectExecutionAPI({ dataDir: path.join(tmpdir(), 'unused-diagnostic-catalog') });
  const schema = api.tools().find(tool => tool.name === 'blackice_browser_action').inputSchema;
  const input = { requestId: 'back-diagnostic', action: 'back', tabId: 'fixture-tab',
    expectedUrl: 'https://NEVER_PRINT.invalid/private', expectedDocumentId: 'NEVER_PRINT_DOCUMENT' };
  assert.equal(validDirectArguments(input, schema), false);
  const result = diagnose(input, schema);
  for (const name of ['expectedUrl', 'expectedDocumentId'])
    assert.ok(result.issues.some(issue => issue.path.join('.') === name && issue.reason === 'unexpected-field'), name);
  assert.doesNotMatch(JSON.stringify(result), /NEVER_PRINT|fixture-tab/);
  assert.equal(validDirectArguments({ requestId: input.requestId, action: input.action, tabId: input.tabId }, schema), true);
});

test('nested discriminated constraints remain specific while ambiguous object unions stay generic', () => {
  const branch = (action, maximum) => ({ type: 'object', required: ['action'], additionalProperties: false,
    properties: { action: { const: action }, payload: objectSchema({ count: { type: 'integer', maximum } }) } });
  const schema = { type: 'object', oneOf: [branch('read', 4), branch('write', 8)] };
  const result = diagnose({ action: 'read', payload: { count: 99 }, NEVER_PRINT_KEY: 'NEVER_PRINT_VALUE' }, schema);
  assert.ok(result.issues.some(issue => issue.path.join('.') === 'payload.count' && issue.maximum === 4));
  assert.ok(result.issues.some(issue => issue.reason === 'unexpected-fields'));
  assert.doesNotMatch(JSON.stringify(result), /NEVER_PRINT|99/);
  for (const ambiguous of [
    { type: 'object', oneOf: [branch('read', 4), branch('read', 8)] },
    { type: 'object', oneOf: [branch('read', 4), { type: 'object', properties: {} }] }
  ]) {
    const input = { action: 'read', payload: { count: 1 } };
    assert.equal(validDirectArguments(input, ambiguous), false);
    assert.deepEqual(diagnose(input, ambiguous).issues, [{ path: [], reason: 'union-constraint', expectedType: 'object' }]);
  }
});
