import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { HarnessEngine } from '../lib/engine.mjs';
import { BrowserWorkspace, BROWSER_TOOL, createBrowserToolHandler } from '../lib/browser.mjs';
import { ownsTab } from '../lib/browser-tab-selection.mjs';
import { DirectExecutionAPI, validDirectArguments } from '../lib/direct-execution-api.mjs';
import { ChatGPTConnector } from '../lib/chatgpt-connector.mjs';
import { createMissionWorkflow } from '../public/mission-model.mjs';

const recordingId = '11111111-1111-4111-8111-111111111111';
const client = { id: 'recording-recovery-connection', label: 'Fixture browser client', kind: 'chatgpt', scopes: ['read', 'browser:read', 'browser:write'] };
const owner = { taskId: 'recording-task', runId: 'recording-run', nodeId: 'recording-agent' };
const imageUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
const originalMessage = 'The native response was lost after the form accepted the submission.';
const originalCode = 'BROWSER_RESPONSE_LOST';
const body = result => JSON.parse(result.contentItems.find(item => item.type === 'inputText').text);
const jobBody = result => JSON.parse(result.result.text.text);

// The fake site is independent of the recording transport: its commit counter
// is changed only by actual browser-driver click dispatch, never by receipts.
function fixture({ loseResponse = false, postActionObservation = true, failEvent = false } = {}) {
  const tabs = [], calls = [], order = [], controls = [], hostEvents = [];
  const site = { name: '', submissions: 0, fills: 0 };
  let saved, sequence = 0, closed = false;
  const page = () => ({
    tabId: 'form-tab', documentId: 'form-document', url: 'https://form.example.test/enroll',
    text: site.submissions ? 'Submission accepted' : 'Registration form',
    frames: [{ frameId: 'form-frame', elements: [
      { ref: 'name-field', role: 'textbox', name: 'Name' },
      { ref: 'submit-control', role: 'button', name: 'Submit' },
    ] }],
  });
  const driver = {
    status: () => ({ available: true, contained: true, tabs: structuredClone(tabs), activeTab: tabs[0]?.tabId ?? null }),
    async perform(args, context = {}) {
      calls.push(structuredClone(args)); order.push('browser:' + args.action);
      if (args.action === 'open') {
        tabs.push({ tabId: 'form-tab', documentId: 'form-document', url: args.url, ...(context.owner ? { owner: structuredClone(context.owner) } : {}) });
        return page();
      }
      if (['snapshot', 'read', 'screenshot'].includes(args.action)) return page();
      if (args.action === 'fill') {
        site.name = args.text; site.fills++;
        return { ...(postActionObservation ? page() : { tabId: 'form-tab' }), success: true, actionDispatched: true, inputDispatched: true, receipt: { filled: true } };
      }
      if (args.action === 'click') {
        assert.equal(args.ref, 'submit-control'); site.submissions++;
        if (loseResponse) throw Object.assign(new Error(originalMessage), { code: originalCode, actionDispatched: true, inputDispatched: true });
        return { ...page(), success: true, actionDispatched: true, inputDispatched: true };
      }
      if (args.action === 'close') { tabs.splice(0); return { tabs: [] }; }
      throw new Error('Unexpected website action: ' + args.action);
    },
    async close() {},
  };
  const descriptor = () => ({
    recordingId, status: saved.status, tabId: 'form-tab',
    startedAt: '2026-12-01T00:00:00.000Z', expiresAt: '2026-12-02T00:00:00.000Z',
  });
  const checkOwner = caller => {
    if (!saved || !ownsTab({ owner: saved.owner }, caller)) throw Object.assign(new Error('Recording is not owned by this task.'), { code: 'BROWSER_RECORDING_NOT_FOUND' });
  };
  // This transport seam deliberately does not sanitize the events supplied by
  // the host. Assertions below therefore catch leaking input in host metadata.
  // Native persistence, retention and decoding are exercised by service tests.
  const recordings = {
    async execute(args, context = {}) {
      assert.notEqual(context.signal?.aborted, true);
      controls.push({ args: structuredClone(args), owner: structuredClone(context.owner), receiptContext: structuredClone(context.receiptContext) });
      order.push('recording:' + args.operation);
      if (args.operation === 'start') {
        const tab = tabs.find(tab => tab.tabId === args.tabId);
        assert.ok(tab && ownsTab(tab, context.owner));
        saved = { owner: structuredClone(context.owner), status: 'recording', events: [] };
      } else if (args.operation === 'status' && !args.recordingId) {
        return { action: 'recording', operation: 'status', recordings: saved && ownsTab({ owner: saved.owner }, context.owner) ? [descriptor()] : [] };
      } else checkOwner(context.owner);
      if (args.operation === 'stop') saved.status = 'completed';
      if (args.operation === 'delete') { saved = null; return { action: 'recording', operation: 'delete', recordingId, deleted: true }; }
      const envelope = { action: 'recording', operation: args.operation, recording: descriptor() };
      if (args.operation === 'events') {
        const events = saved.events.filter(event => event.sequence > (args.after ?? 0)).slice(0, args.limit ?? 100);
        return { ...envelope, events: structuredClone(events), nextAfter: events.at(-1)?.sequence ?? args.after ?? 0, hasMore: false, dropped: 0 };
      }
      if (args.operation === 'review') return { ...envelope, imageUrl, review: { status: 'reviewed',
        frame: { positions: [{ actualTimeMs: 0 }, { actualTimeMs: 500 }] } } };
      if (args.operation === 'frame') return {
        ...envelope, imageUrl,
        frame: { requestedTimeMs: args.atMs, actualTimeMs: args.atMs, durationMs: 1000, width: 1, height: 1, timeBasis: 'approximate-recording-relative' },
      };
      return envelope;
    },
    async recordEvent(event, context = {}) {
      hostEvents.push(structuredClone(event));
      if (failEvent && event.action === 'fill' && event.phase === 'returned')
        throw Object.assign(new Error('Recording timeline persistence failed'), { code: 'BROWSER_RECORDING_EVENT_WRITE_FAILED' });
      if (!saved || saved.status !== 'recording' || !ownsTab({ owner: saved.owner }, context.owner) || event.tabId !== 'form-tab') return false;
      saved.events.push({ ...structuredClone(event), sequence: ++sequence, at: new Date(Date.UTC(2026, 11, 1) + sequence * 10).toISOString(), elapsedMs: sequence * 10 });
      return true;
    },
    async close() { closed = true; },
  };
  const browser = new BrowserWorkspace({ driver, recordings });
  return { browser, driver, recordings, site, calls, controls, order, hostEvents, tabs, get closed() { return closed; } };
}

async function directFixture(t, options = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), 'blackice-recording-recovery-'));
  const f = fixture(options);
  const settings = { dataDir: directory, allowedRoot: directory, browser: f.browser, ...(options.inspectBrowserInteraction ? { inspectBrowserInteraction: options.inspectBrowserInteraction } : {}) };
  let api = new DirectExecutionAPI(settings);
  await api.init();
  t.after(async () => { await api.close(); await f.browser.close(); await rm(directory, { recursive: true, force: true }); });
  return {
    ...f, directory, get api() { return api; },
    async restart() { await api.close(); api = new DirectExecutionAPI(settings); await api.init(); },
  };
}
async function waitJob(api, jobId, who = client) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const result = await api.getJob(jobId, who);
    if (result.settled || result.status === 'awaiting_input') return result;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error('The recording fixture job did not settle.');
}
async function directCall(f, name, args, who = client) {
  const admitted = await f.api.call(name, args, who);
  return { admitted, result: await waitJob(f.api, admitted.jobId, who) };
}
function assertHistoricalFrame(result) {
  assert.equal(result.success, true, JSON.stringify(result));
  const value = body(result);
  assert.equal(value.recording.recordingId, recordingId);
  assert.equal(value.frame.requestedTimeMs, 500);
  assert.equal(Object.hasOwn(value, 'tabId'), false);
  assert.equal(Object.hasOwn(value, 'documentId'), false);
  assert.equal(Object.hasOwn(value, 'observationReceipt'), false);
  assert.equal(Object.hasOwn(value, 'frames'), false);
  assert.deepEqual(result.contentItems.filter(item => item.type === 'inputImage'), [{ type: 'inputImage', imageUrl }]);
}

test('ordinary browser discovery separates recording read/write grants without developer commands', async t => {
  const f = await directFixture(t);
  const connector = new ChatGPTConnector({ dataDir: f.directory, execution: f.api, planning: { tools: () => [], call: async () => assert.fail('Discovery must not run a model.') }, oauth: {} });
  assert.ok(BROWSER_TOOL.inputSchema.properties.action.enum.includes('recording'));
  for (const [name, operations, scope] of [
    ['blackice_browser_read', ['status', 'events', 'frame', 'review'], 'browser:read'],
    ['blackice_browser_action', ['start', 'stop', 'delete'], 'browser:write'],
  ]) {
    const tool = f.api.tools().find(tool => tool.name === name);
    const { oneOf, anyOf, ...completeFields } = tool.inputSchema;
    assert.ok(oneOf?.length, 'Canonical recording admission retains its action-specific union.');
    assert.deepEqual(connector.tools().find(tool => tool.name === name).inputSchema, completeFields);
    assert.deepEqual(f.api.tools().find(item => item.name === name).inputSchema, tool.inputSchema,
      'Discovery preserves canonical recording admission.');
    for (const operation of operations) {
      const args = { requestId: 'discovery-' + operation, action: 'recording', operation,
        ...(operation === 'start' ? { tabId: 'form-tab', durationMs: 30000 } : operation === 'status' ? {} : { recordingId }),
        ...(operation === 'frame' ? { atMs: 500 } : {}),
        ...(operation === 'review' ? { eventSequence: 2 } : {}),
        ...(operation === 'events' ? { after: 0, limit: 10 } : {}),
      };
      assert.equal(validDirectArguments(args, tool.inputSchema), true, name + ': ' + operation);
      assert.equal(validDirectArguments({ ...args, path: 'C:/private.webm' }, tool.inputSchema), false, 'Ordinary review accepts saved IDs, not arbitrary paths.');
      await assert.rejects(f.api.call(name, args, { ...client, scopes: ['read'] }), error => error.code === 'DIRECT_SCOPE_REQUIRED' && error.scope === scope);
    }
  }
  assert.equal(f.calls.length, 0);
  assert.equal(f.controls.length, 0);
  assert.equal((await f.api.listJobs(client)).total, 0);
  const status = await directCall(f, 'blackice_browser_read', { requestId: 'ordinary-status', action: 'recording', operation: 'status' }, { ...client, scopes: ['read', 'browser:read'] });
  assert.equal(status.result.status, 'succeeded', JSON.stringify(status.result));
  assert.deepEqual(jobBody(status.result).recordings, []);
  assert.ok(!status.result.requiredScopes.includes('commands:run'));
});

for (const loseResponse of [false, true]) {
  test('model records proactively with debug disabled and ' + (loseResponse ? 'reviews an ambiguous submission without replay' : 'completes the form normally'), { timeout: 30000 }, async t => {
    const directory = await mkdtemp(path.join(tmpdir(), 'blackice-model-recording-'));
    const cwd = path.join(directory, 'workspace'); await mkdir(cwd);
    const f = fixture({ loseResponse });
    let modelTurns = 0, reviewed;
    class Runtime extends EventEmitter {
      status() { return { connected: true, authenticated: true, defaultModel: 'scripted', models: [{ id: 'scripted', model: 'scripted', available: true }] }; }
      async runAgent(options) {
        modelTurns++;
        const exposed = options.dynamicTools.find(tool => tool.name === 'relay_browser');
        assert.ok(exposed?.inputSchema.properties.action.enum.includes('recording'));
        const call = (id, arguments_) => options.onToolCall({ name: 'relay_browser', callId: id, arguments: arguments_ });
        assert.equal((await call('form-open', { action: 'open', browser: 'relay', url: 'https://form.example.test/enroll' })).success, true);
        assert.equal(f.controls.length, 0, 'Opening a page must not automatically start recording.');
        const start = await call('recording-before-form', { action: 'recording', operation: 'start', tabId: 'form-tab', durationMs: 30000 });
        assert.equal(start.success, true, JSON.stringify(start));
        assert.equal(body(start).recording.recordingId, recordingId);
        const observed = body(await call('form-snapshot', { action: 'snapshot', tabId: 'form-tab' }));
        const filled = await call('form-fill', { action: 'fill', tabId: 'form-tab', ref: 'name-field', text: 'private-name-should-not-enter-timeline', observationReceipt: observed.observationReceipt });
        assert.equal(filled.success, true, JSON.stringify(filled));
        const submitted = await call('form-submit', { action: 'click', tabId: 'form-tab', ref: 'submit-control', observationReceipt: body(filled).observationReceipt });
        assert.equal(submitted.success, !loseResponse, JSON.stringify(submitted));
        if (loseResponse) {
          assert.equal(submitted.code, originalCode);
          assert.equal(body(submitted).error, originalMessage);
          assert.equal(body(submitted).actionDispatched, true);
          assert.equal(body(submitted).inputDispatched, true);
        }
        assert.equal(f.site.submissions, 1);
        assert.equal((await call('recording-stop', { action: 'recording', operation: 'stop', recordingId })).success, true);
        const timeline = await call('recording-events', { action: 'recording', operation: 'events', recordingId, after: 0, limit: 100 });
        assert.equal(timeline.success, true, JSON.stringify(timeline)); reviewed = body(timeline).events;
        assertHistoricalFrame(await call('recording-frame', { action: 'recording', operation: 'frame', recordingId, atMs: 500 }));
        return { output: loseResponse ? 'Reviewed the recording and retained the original response error. The form was submitted once; no replay was requested.' : 'Recorded the form interaction and completed one submission.' };
      }
    }
    const engine = new HarnessEngine({ runtime: new Runtime(), dataDir: path.join(directory, 'data'), defaultCwd: cwd, browser: f.browser });
    await engine.init();
    t.after(async () => { await engine.close(); await f.browser.close(); await rm(directory, { recursive: true, force: true }); });
    const task = 'Record this form interaction proactively, submit once, and review evidence if the response is ambiguous.';
    const started = engine.startRun({ workflow: createMissionWorkflow({ task, model: 'scripted', cwd, id: 'recording-recovery', planningMode: 'off' }), input: { task, debugTrace: false } });
    await engine.executions.get(started.id);
    const run = engine.getRun(started.id);
    assert.equal(run.status, 'completed', run.error);
    assert.equal(run.debugTrace, false);
    await assert.rejects(engine.debugTraceExport(started.id), { code: 'DEBUG_TRACE_DISABLED' });
    assert.equal(modelTurns, 1);
    assert.equal(f.site.submissions, 1); assert.equal(f.site.fills, 1);
    assert.ok(f.order.indexOf('recording:start') < f.order.indexOf('browser:fill'));
    assert.equal(f.calls.filter(call => call.action === 'click').length, 1);
    const submitEvents = reviewed.filter(event => event.callId === 'form-submit');
    assert.ok(submitEvents.some(event => event.action === 'click' && event.phase === 'requested'));
    assert.ok(submitEvents.some(event => event.action === 'click' && event.phase === (loseResponse ? 'error' : 'returned')));
    if (loseResponse) assert.ok(submitEvents.some(event => event.code === originalCode));
    assert.ok(reviewed.every(event => Number.isFinite(Date.parse(event.at)) && Number.isFinite(event.elapsedMs)));
    assert.doesNotMatch(JSON.stringify(f.hostEvents), /private-name-should-not-enter-timeline|name-field|form\.example\.test|"text"|"arguments"/);
    assert.ok(f.controls.every(call => call.owner?.taskId && call.owner?.runId && call.owner?.nodeId));
  });
}

test('direct recording receipts survive replay and review remains available after the tab closes', async t => {
  let pending = null, inspections = 0;
  const f = await directFixture(t, { loseResponse: true, inspectBrowserInteraction: () => { inspections++; return pending; } });
  const mutate = args => directCall(f, 'blackice_browser_action', args);
  const read = args => directCall(f, 'blackice_browser_read', args);
  assert.equal((await mutate({ requestId: 'direct-form-open', action: 'open', url: 'https://form.example.test/enroll' })).result.status, 'succeeded');
  const startArgs = { requestId: 'direct-recording-start', action: 'recording', operation: 'start', tabId: 'form-tab', durationMs: 30000 };
  const started = await mutate(startArgs);
  assert.equal(started.result.status, 'succeeded', JSON.stringify(started.result));
  assert.ok(!started.result.requiredScopes.includes('commands:run'));
  assert.equal((await mutate({ requestId: 'direct-form-fill', action: 'fill', tabId: 'form-tab', ref: 'name-field', text: 'Direct fixture name' })).result.status, 'succeeded');
  const observed = await read({ requestId: 'direct-form-snapshot', action: 'snapshot', tabId: 'form-tab' });
  assert.match(jobBody(observed.result).observationReceipt, /^obs-/);
  const submitArgs = { requestId: 'direct-form-submit', action: 'click', tabId: 'form-tab', ref: 'submit-control', observationReceipt: jobBody(observed.result).observationReceipt };
  const submitted = await mutate(submitArgs);
  assert.equal(submitted.result.status, 'failed', JSON.stringify(submitted.result));
  assert.equal(jobBody(submitted.result).code, originalCode);
  assert.equal(f.site.submissions, 1);
  pending = { id: 'browser_input_22222222-2222-4222-8222-222222222222', tabId: 'form-tab', documentId: 'form-document', url: 'https://form.example.test/enroll', kind: 'javascript_dialog', dialogType: 'alert', status: 'pending' };
  const priorInspections = inspections;
  f.browser.quarantine = { reason: 'Fixture native work remains unresolved' };
  try {
  assert.equal(f.browser.status().lifecycle, 'recovering');
  assert.equal(f.browser.status().acceptingActions, false);
  const stopped = await mutate({ requestId: 'direct-recording-stop', action: 'recording', operation: 'stop', recordingId });
  assert.equal(stopped.result.status, 'succeeded', JSON.stringify(stopped.result));
  assert.equal(inspections, priorInspections, 'Stopping a recording must not require answering a page dialog.');
  const priorDispatches = f.calls.length, priorControls = f.controls.length;
  await f.restart();
  for (const [args, prior] of [[startArgs, started], [submitArgs, submitted]]) {
    const replay = await mutate(args);
    assert.equal(replay.admitted.existing, true);
    assert.equal(replay.admitted.jobId, prior.admitted.jobId);
    assert.equal(replay.result.status, prior.result.status);
  }
  assert.equal(f.calls.length, priorDispatches); assert.equal(f.controls.length, priorControls);
  f.tabs.splice(0); // Independent native tab closure, after durable stop.
  const timeline = await read({ requestId: 'direct-review-events', action: 'recording', operation: 'events', recordingId, after: 0, limit: 100 });
  assert.equal(timeline.result.status, 'succeeded', JSON.stringify(timeline.result));
  const event = jobBody(timeline.result).events.find(event => event.phase === 'error' && event.action === 'click');
  assert.equal(event.code, originalCode);
  assert.equal(event.requestId, submitArgs.requestId);
  assert.equal(event.jobId, submitted.admitted.jobId);
  assert.equal(event.operationId, submitted.admitted.jobId);
  assert.ok(Number.isFinite(Date.parse(event.at)));
  const frame = await read({ requestId: 'direct-review-frame', action: 'recording', operation: 'frame', recordingId, atMs: 500 });
  assert.equal(frame.result.status, 'succeeded', JSON.stringify(frame.result));
  assert.equal(Object.hasOwn(jobBody(frame.result), 'observationReceipt'), false);
  assert.equal(Object.hasOwn(jobBody(frame.result), 'tabId'), false);
  const compared = await read({ requestId: 'direct-review-sequence', action: 'recording', operation: 'review',
    recordingId, eventSequence: event.sequence });
  assert.equal(compared.result.status, 'succeeded', JSON.stringify(compared.result));
  assert.equal(jobBody(compared.result).review.status, 'reviewed');
  assert.equal(f.controls.at(-1).args.eventSequence, event.sequence);
  const delivered = await f.api.getJob(compared.admitted.jobId, client, { includeImages: true });
  assert.deepEqual(delivered.result.images, [{ imageUrl }]);
  assert.equal(f.calls.length, priorDispatches, 'Historical review must not reopen or activate the old tab.');
  assert.equal(f.site.submissions, 1);
  assert.equal(inspections, priorInspections, 'Historical evidence remains inspectable during native quarantine and a pending page dialog.');
  } finally { pending = null; f.browser.quarantine = null; }
});

test('historical frames do not renew a consumed live-page observation', async t => {
  const f = fixture({ postActionObservation: false }); t.after(() => f.browser.close());
  const handler = createBrowserToolHandler({ browser: f.browser, owner });
  const call = (callId, arguments_) => handler({ name: 'relay_browser', callId, arguments: arguments_ });
  assert.equal((await call('open', { action: 'open', url: 'https://form.example.test/enroll' })).success, true);
  assert.equal((await call('start', { action: 'recording', operation: 'start', tabId: 'form-tab', durationMs: 30000 })).success, true);
  assert.equal((await call('initial-fill', { action: 'fill', tabId: 'form-tab', ref: 'name-field', text: 'Initial fixture value' })).success, true);
  const observed = body(await call('snapshot', { action: 'snapshot', tabId: 'form-tab' }));
  assert.match(observed.observationReceipt, /^obs-/);
  assert.equal((await call('fill', { action: 'fill', tabId: 'form-tab', ref: 'name-field', text: 'Fixture', observationReceipt: observed.observationReceipt })).success, true);
  assert.equal((await call('stop', { action: 'recording', operation: 'stop', recordingId })).success, true);
  assertHistoricalFrame(await call('frame', { action: 'recording', operation: 'frame', recordingId, atMs: 500 }));
  const comparison = await call('history-review', { action: 'recording', operation: 'review', recordingId });
  assert.equal(body(comparison).review.status, 'reviewed'); assert.equal(body(comparison).observationReceipt, undefined);
  assert.equal(comparison.contentItems.filter(item => item.type === 'inputImage').length, 1);
  const stale = await call('stale-input', { action: 'click', tabId: 'form-tab', ref: 'submit-control', observationReceipt: observed.observationReceipt });
  assert.equal(stale.success, false); assert.equal(stale.code, 'BROWSER_REOBSERVE_REQUIRED');
  assert.equal(f.site.submissions, 0);
  const current = body(await call('current-snapshot', { action: 'snapshot', tabId: 'form-tab' }));
  assert.notEqual(current.observationReceipt, observed.observationReceipt);
  assert.equal((await call('current-input', { action: 'click', tabId: 'form-tab', ref: 'submit-control', observationReceipt: current.observationReceipt })).success, true);
  assert.equal(f.site.submissions, 1);
});

test('recording timeline failure remains visible without changing a completed website action into failure', async t => {
  const f = fixture({ failEvent: true }); t.after(() => f.browser.close());
  const diagnostics = [];
  const handler = createBrowserToolHandler({ browser: f.browser, owner, onEvent: event => diagnostics.push(event) });
  const call = (callId, arguments_) => handler({ name: 'relay_browser', callId, arguments: arguments_ });
  assert.equal((await call('open', { action: 'open', url: 'https://form.example.test/enroll' })).success, true);
  assert.equal((await call('start', { action: 'recording', operation: 'start', tabId: 'form-tab', durationMs: 30000 })).success, true);
  const observed = body(await call('snapshot', { action: 'snapshot', tabId: 'form-tab' }));
  const filled = await call('fill', { action: 'fill', tabId: 'form-tab', ref: 'name-field', text: 'Private fixture value', observationReceipt: observed.observationReceipt });
  assert.equal(filled.success, true, JSON.stringify(filled));
  assert.equal(body(filled).actionDispatched, true); assert.equal(body(filled).inputDispatched, true);
  assert.match(JSON.stringify({ filled, diagnostics }), /BROWSER_RECORDING_EVENT_WRITE_FAILED/);
  assert.equal(f.site.fills, 1); assert.equal(f.site.name, 'Private fixture value');
  assert.equal(f.calls.filter(call => call.action === 'fill').length, 1);
  assert.equal(f.site.submissions, 0);
});
