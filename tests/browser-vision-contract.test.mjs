import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { BrowserWorkspace, createBrowserToolHandler } from '../lib/browser.mjs';
import { DirectExecutionAPI, validDirectArguments } from '../lib/direct-execution-api.mjs';

const client = { id: 'vision-contract-client', label: 'Vision contract', kind: 'chatgpt',
  scopes: ['read', 'browser:read', 'browser:write'] };
const identity = { tabId: 'one', url: 'https://example.test/visual', documentId: 'one:1' };
// Transport fixture only; actual capture pixels and CSS scaling have native-driver coverage.
const imageUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
const geometry = { width: 3200, height: 2250,
  viewport: { width: 1280, height: 900, devicePixelRatio: 2.5 },
  imageScale: { x: 2.5, y: 2.5 } };
const jobBody = job => JSON.parse(job.result.text.text);
const modelBody = result => JSON.parse(result.contentItems.find(item => item.type === 'inputText').text);

async function fixture(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'blackice-browser-vision-'));
  const calls = [], wheels = [];
  const driver = {
    status: () => ({ available: true, contained: true, activeTab: 'one',
      tabs: [{ ...identity, folderId: 'personal' }], folders: [{ id: 'personal', kind: 'user' }] }),
    async perform(args) {
      calls.push(structuredClone(args));
      if (args.action === 'screenshot') return { ...identity, ...structuredClone(geometry), imageUrl };
      if (args.action === 'scroll') {
        if (args.deltaX !== undefined || args.deltaY !== undefined)
          wheels.push({ x: args.x, y: args.y, deltaX: args.deltaX, deltaY: args.deltaY });
        return { ...identity, actionDispatched: true, inputDispatched: true, receipt: { scrolled: true } };
      }
      if (['click', 'hover'].includes(args.action))
        return { ...identity, actionDispatched: true, inputDispatched: true, receipt: { [args.action]: true } };
      throw Error('Unexpected vision fixture action: ' + args.action);
    },
    async close() {},
  };
  const browser = new BrowserWorkspace({ driver });
  const settings = { dataDir: directory, allowedRoot: directory, browser };
  let api = new DirectExecutionAPI(settings);
  await api.init();
  t.after(async () => { await api.close(); await browser.close(); await rm(directory, { recursive: true, force: true }); });
  return { browser, directory, calls, wheels, get api() { return api; },
    async restart() { await api.close(); api = new DirectExecutionAPI(settings); await api.init(); } };
}

async function settled(api, jobId, who = client) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const job = await api.getJob(jobId, who, { includeImages: true });
    if (job.settled || job.status === 'awaiting_input') return job;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw Error('The vision fixture job did not settle.');
}
async function observe(f, requestId) {
  const admitted = await f.api.call('blackice_browser_read',
    { requestId, action: 'screenshot', tabId: 'one' }, client);
  const job = await settled(f.api, admitted.jobId);
  assert.equal(job.status, 'succeeded', JSON.stringify(job.error));
  return { job, page: jobBody(job) };
}
const guards = page => ({ tabId: page.tabId, expectedUrl: page.url,
  expectedDocumentId: page.documentId,
  ...(page.observationReceipt ? { observationReceipt: page.observationReceipt } : {}) });

test('direct coordinate wheel accepts signed axes and replays a durable request without repeating input', async t => {
  const f = await fixture(t), { page } = await observe(f, 'wheel-image');
  const request = { requestId: 'coordinate-wheel', action: 'scroll', ...guards(page),
    x: 1600 / page.imageScale.x, y: 1125 / page.imageScale.y, deltaX: -32.5, deltaY: 180.75 };
  const write = f.api.tools().find(tool => tool.name === 'blackice_browser_action');
  const read = f.api.tools().find(tool => tool.name === 'blackice_browser_read');
  assert.equal(validDirectArguments(request, write.inputSchema), true,
    'The external write catalog must admit the existing native coordinate wheel.');
  assert.equal(validDirectArguments(request, read.inputSchema), false);
  const admitted = await f.api.call('blackice_browser_action', request, client);
  const done = await settled(f.api, admitted.jobId);
  assert.equal(done.status, 'succeeded', JSON.stringify(done.error));
  assert.deepEqual(done.requiredScopes, ['browser:write']);
  assert.equal(done.interaction, null);
  assert.deepEqual(f.calls.filter(call => call.action === 'scroll'), [{
    action: 'scroll', browser: 'relay', tabId: 'one', expectedUrl: identity.url,
    expectedDocumentId: identity.documentId, x: 640, y: 450, deltaX: -32.5, deltaY: 180.75,
  }]);
  assert.deepEqual(f.wheels, [{ x: 640, y: 450, deltaX: -32.5, deltaY: 180.75 }]);
  await f.restart();
  const replay = await f.api.call('blackice_browser_action', request, client);
  assert.equal(replay.existing, true); assert.equal(replay.jobId, admitted.jobId);
  assert.equal((await settled(f.api, replay.jobId)).status, 'succeeded');
  assert.equal(f.wheels.length, 1, 'Saved request recovery must not send another wheel event.');
  const reader = { ...client, scopes: ['read', 'browser:read'] };
  await assert.rejects(f.api.call('blackice_browser_action', { ...request, requestId: 'reader-wheel' }, reader),
    { code: 'DIRECT_SCOPE_REQUIRED' });
  await assert.rejects(f.api.call('blackice_browser_read', { ...request, requestId: 'read-wheel' }, reader),
    { code: 'DIRECT_REQUEST_INVALID' });
  assert.equal(f.wheels.length, 1);
});

test('guarded directional scroll and coordinate click or hover keep their existing direct routes', async t => {
  const f = await fixture(t);
  const inputs = [
    { action: 'scroll', direction: 'down', amount: 120 },
    { action: 'click', x: 640, y: 450 },
    { action: 'hover', x: 320.5, y: 225.25 },
  ];
  for (const [index, input] of inputs.entries()) {
    const { page } = await observe(f, 'compatible-image-' + index);
    const admitted = await f.api.call('blackice_browser_action',
      { requestId: 'compatible-input-' + index, ...input, ...guards(page) }, client);
    const done = await settled(f.api, admitted.jobId);
    assert.equal(done.status, 'succeeded', JSON.stringify(done.error));
  }
  assert.deepEqual(f.calls.filter(call => call.action !== 'screenshot'), inputs.map(input => ({
    ...input, browser: 'relay', tabId: 'one', expectedUrl: identity.url, expectedDocumentId: identity.documentId,
  })));
});

test('malformed coordinate wheels are rejected before durable admission or browser dispatch', async t => {
  const f = await fixture(t);
  const base = { action: 'scroll', tabId: 'one', expectedUrl: identity.url, expectedDocumentId: identity.documentId,
    x: 120, y: 90, deltaX: -12.5, deltaY: 80.25 };
  const without = key => Object.fromEntries(Object.entries(base).filter(([name]) => name !== key));
  const invalid = [
    without('expectedUrl'), without('expectedDocumentId'), without('tabId'), without('deltaX'), without('deltaY'),
    { ...base, expectedUrl: '' }, { ...base, expectedDocumentId: '' },
    { ...base, expectedUrl: 'https://[' }, { ...base, expectedDocumentId: {} },
    { ...base, deltaX: NaN }, { ...base, deltaY: Infinity }, { ...base, deltaY: -Infinity },
    { ...base, x: NaN }, { ...base, y: Infinity }, { ...base, x: -1 },
    { ...base, deltaX: 0, deltaY: 0 },
    { ...base, ref: 'old-control' }, { ...base, direction: 'down' }, { ...base, amount: 120 },
    { ...base, action: 'hover' },
  ];
  for (const [index, args] of invalid.entries())
    await assert.rejects(f.api.call('blackice_browser_action', { requestId: 'invalid-wheel-' + index, ...args }, client),
      { code: 'DIRECT_REQUEST_INVALID' });
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.wheels, []);
  assert.equal((await f.api.listJobs(client)).total, 0);
});

test('ordinary screenshots retain native geometry beside the model image and durable direct image', async t => {
  const f = await fixture(t);
  const handler = createBrowserToolHandler({ browser: f.browser, cwd: f.directory });
  const result = await handler({ name: 'relay_browser', callId: 'ordinary-vision-image',
    arguments: { action: 'screenshot', browser: 'relay', tabId: 'one' } });
  assert.equal(result.success, true, JSON.stringify(result));
  const metadata = modelBody(result);
  for (const [key, value] of Object.entries({ ...identity, ...geometry })) assert.deepEqual(metadata[key], value);
  assert.deepEqual(result.contentItems.filter(item => item.type === 'inputImage'), [{ type: 'inputImage', imageUrl }]);
  assert.equal(Object.hasOwn(metadata, 'imageUrl'), false);
  const { job, page } = await observe(f, 'direct-vision-image');
  for (const [key, value] of Object.entries({ ...identity, ...geometry })) assert.deepEqual(page[key], value);
  assert.equal(job.result.imageCount, 1);
  assert.equal(job.result.images[0].imageUrl, imageUrl);
  assert.deepEqual(f.calls.map(call => call.action), ['screenshot', 'screenshot']);
});
