import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { createBrowserRecordingService } from '../desktop/browser-recording-service.mjs';
import { BrowserWorkspace, createBrowserToolHandler } from '../lib/browser.mjs';
import { browserBlockerInterruption } from '../lib/browser-signin.mjs';

const owner = { taskId: 'form-task', nodeId: 'worker-one', runId: 'run-one' };
const foreign = { taskId: 'other-task', nodeId: 'worker-one', runId: 'run-two' };
const args = (operation, rest = {}) => ({ action: 'recording', operation, ...rest });
const context = extra => ({ owner, receiptContext: { tool: 'relay_browser', callId: 'call-one', operationId: 'operation-one' }, ...extra });
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

async function fixture(t, options = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'blackice-recording-service-'));
  const calls = [], instances = [], services = [];
  let clock = Date.parse('2026-12-01T00:00:00Z'), ids = 0, decodeError = null, finalizeError = null, factoryError = null, disposeError = null;
  const driver = Object.assign(new EventEmitter(), { tabs: new Map(), activate() { throw Error('Recording must not activate a page.'); } });
  for (const id of ['first', 'second']) driver.tabs.set(id, { id, owner, window: { isDestroyed: () => false,
    webContents: { id: id === 'first' ? 31 : 32, isDestroyed: () => false } } });
  class Recorder extends EventEmitter {
    constructor() { super(); this.state = { status: 'idle', recordingId: null }; this.events = []; this.disposed = false; instances.push(this); }
    status() { return structuredClone(this.state); }
    async timeline() {
      const value = { version: 1, recordingId: this.state.recordingId, tabId: this.state.tabId, status: this.state.status,
        outputPath: this.state.outputPath, requestedAt: this.state.requestedAt, startedAt: this.state.startedAt,
        stoppedAt: this.state.stoppedAt, stopReason: this.state.stopReason, elapsedMs: 1000,
        artifact: this.state.artifact || null, error: this.state.error || null, startMetadata: this.metadata,
        stopMetadata: this.stopMetadata || [], events: this.events, eventsDropped: 0,
        timing: { correlation: 'approximate' } };
      const bytes = Buffer.from(JSON.stringify(value));
      await fs.writeFile(this.state.timelinePath, bytes);
      if (['completed', 'failed'].includes(this.state.status)) this.state.timelineArtifact = {
        path: this.state.timelinePath, sha256: digest(bytes), bytes: bytes.length, mimeType: 'application/json' };
    }
    async start(input) {
      calls.push(['start', input]); this.metadata = structuredClone(input.metadata);
      this.state = { recordingId: input.recordingId, tabId: input.tabId, status: options.startGate ? 'starting' : 'recording',
        outputPath: input.outputPath, timelinePath: input.outputPath + '.json',
        requestedAt: new Date(clock).toISOString(), startedAt: new Date(clock).toISOString(),
        durationMs: input.durationMs, bytes: options.videoBytes || 16, error: null };
      options.onStart?.();
      if (options.startGate) {
        await options.startGate;
        if (this.disposed) {
          const error = Object.assign(Error('The browser recorder has closed.'), { code: 'BROWSER_RECORDING_CLOSED' });
          this.state.status = 'failed'; this.state.error = { code: error.code, message: error.message };
          this.state.stoppedAt = new Date(clock).toISOString(); this.emit('changed', this.status()); throw error;
        }
        this.state.status = 'recording';
      }
      this.mediaStarted = true;
      await fs.writeFile(input.outputPath + '.partial', Buffer.alloc(this.state.bytes, 7), { flag: 'wx' });
      await this.timeline(); this.emit('changed', this.status()); return this.status();
    }
    async recordEvent(event) {
      const entry = { ...structuredClone(event), sequence: this.events.length + 1, at: new Date(clock).toISOString(), elapsedMs: this.events.length * 10 };
      this.events.push(entry); calls.push(['event', entry]); await this.timeline(); return structuredClone(entry);
    }
    stop(metadata) {
      if (this.stopPromise) return this.stopPromise;
      if (this.state.status !== 'recording') return Promise.resolve(this.status());
      calls.push(['stop', metadata]); this.stopMetadata = [metadata];
      return this.stopPromise = (async () => {
      this.state.stoppedAt = new Date(clock).toISOString(); this.state.stopReason = 'requested';
      if (finalizeError) {
        this.state.status = 'failed'; this.state.error = { code: finalizeError.code, message: finalizeError.message };
        this.state.partialPath = this.state.outputPath + '.partial';
        await this.timeline(); this.emit('changed', this.status()); throw finalizeError;
      }
      const bytes = await fs.readFile(this.state.outputPath + '.partial');
      await fs.rename(this.state.outputPath + '.partial', this.state.outputPath);
      this.state.status = 'completed'; this.state.artifact = { path: this.state.outputPath,
        bytes: bytes.length, sha256: digest(bytes), mimeType: 'video/webm' };
      await this.timeline(); this.emit('changed', this.status()); return this.status();
      })();
    }
    async frame(input) {
      calls.push(['frame', input]); if (decodeError) throw decodeError;
      return { filePath: input.filePath, requestedTimeMs: input.atMs, actualTimeMs: input.atMs,
        durationMs: 1000, width: 800, height: 600, timeBasis: 'approximate',
        ...(input.reviewAtMs === undefined ? {} : { positions: input.reviewAtMs.map(requestedTimeMs =>
          ({ requestedTimeMs, actualTimeMs: Math.min(options.decodedDurationMs ?? 1000, requestedTimeMs) })) }),
        imageUrl: options.reviewImageUrl ?? 'data:image/png;base64,iVBORw0KGgo=' };
    }
    async dispose() { this.disposed = true; calls.push(['dispose']); if (this.state.status === 'recording') await this.stop({ reason: 'app-disposal' }); if (this.state.status === 'idle' && disposeError) throw disposeError; }
  }
  const create = () => {
    const service = createBrowserRecordingService({ getDriver: () => driver, createRecorder: () => { if (factoryError) throw factoryError; return new Recorder(); },
      outputDirectory: () => directory, now: () => clock, makeId: () => 'capture-' + (++ids), retention: options.retention });
    services.push(service); return service;
  };
  const service = create();
  t.after(async () => { for (const item of services) await item.close().catch(() => {}); await fs.rm(directory, { recursive: true, force: true }); });
  return { service, create, directory, driver, calls, instances, tick: value => { clock += value; },
    decodeError: value => { decodeError = value; }, finalizeError: value => { finalizeError = value; },
    factoryError: value => { factoryError = value; }, disposeError: value => { disposeError = value; } };
}
const start = (f, tabId = 'first', ctx = context()) => f.service.execute(args('start', { tabId }), ctx);
const stop = (f, id, ctx = context()) => f.service.execute(args('stop', { recordingId: id }), ctx);

test('ordinary recording is proactive, binds the owned page, and exposes real frame images and receipt identities', async t => {
  const f = await fixture(t);
  const status = await f.service.execute(args('status'), context());
  assert.deepEqual(status.recordings, []); assert.equal(f.instances.length, 0);
  const started = await start(f), id = started.recording.recordingId;
  assert.equal(started.recording.status, 'recording');
  assert.equal(f.calls[0][1].webContents, f.driver.tabs.get('first').window.webContents);
  assert.equal(f.calls[0][1].durationMs, 60000);
  assert.equal(f.calls[0][1].metadata.callId, 'call-one');
  assert.equal(f.calls[0][1].metadata.operationId, 'operation-one');
  assert.equal(f.calls[0][1].metadata.tool, 'relay_browser');
  const completed = await stop(f, id);
  assert.equal(completed.recording.status, 'completed'); assert.ok(completed.recording.artifact.sha256);
  const frame = await f.service.execute(args('frame', { recordingId: id, atMs: 250 }), context());
  assert.match(frame.imageUrl, /^data:image\/png;base64,/); assert.equal(frame.frame.actualTimeMs, 250);
  assert.equal(frame.tabId, undefined); assert.equal(frame.observationReceipt, undefined); assert.equal(frame.frame.ref, undefined);
  assert.equal(f.calls.filter(([type]) => type === 'start').length, 1);
});

test('a sign-in blocker preserves owned recording metadata, deletion, and explicit ordinary tab cleanup', async t => {
  const f = await fixture(t), closed = [];
  const signIn = { status: 'awaiting-user', reason: 'sign-in', origin: 'https://login.example.com', hostname: 'login.example.com' };
  const tabs = new Map([
    ['first', { tabId: 'first', owner, url: 'https://work.example.net/result' }],
    ['second', { tabId: 'second', owner, url: signIn.origin + '/login' }],
    ['protected', { tabId: 'protected', owner, protectedContent: true, url: signIn.origin }],
    ['marked', { tabId: 'marked', owner, inUse: true, url: signIn.origin }],
  ]);
  const driver = {
    status: () => ({ contained: true, tabs: [...tabs.values()] }),
    perform: async request => {
      assert.equal(request.action, 'close');
      closed.push(request.tabId); tabs.delete(request.tabId);
      return driver.status();
    },
  };
  const browser = new BrowserWorkspace({ driver, recordings: f.service });
  t.after(() => browser.close());
  async function perform(request, who = owner) {
    const pause = browserBlockerInterruption(signIn, request, browser.status());
    assert.equal(pause, null, pause);
    return browser.perform(request, { owner: who });
  }
  const ids = [];
  for (const tabId of ['first', 'second']) {
    const id = (await start(f, tabId)).recording.recordingId;
    await assert.rejects(perform(args('delete', { recordingId: id })), { code: 'BROWSER_RECORDING_ACTIVE' });
    await stop(f, id); ids.push(id);
  }
  // The work tab is now blank. A historical recording has no live page target.
  tabs.get('first').url = 'about:blank';
  assert.deepEqual((await perform(args('status'))).recordings.map(recording => recording.recordingId), ids);
  assert.deepEqual((await perform(args('status'), foreign)).recordings, []);
  for (const recordingId of ids) {
    for (const operation of ['status', 'events', 'delete']) {
      await assert.rejects(perform(args(operation, { recordingId }), foreign), { code: 'BROWSER_RECORDING_NOT_FOUND' });
    }
    assert.equal((await perform(args('status', { recordingId }))).recording.status, 'completed');
    assert.deepEqual((await perform(args('events', { recordingId }))).events, []);
    assert.equal((await perform(args('delete', { recordingId }))).deleted, true);
  }
  assert.deepEqual((await perform(args('status'))).recordings, []);
  for (const request of [args('start', { tabId: 'second' }), args('frame', { recordingId: ids[1] }),
    args('stop', { recordingId: ids[1] }), { action: 'click', tabId: 'second' },
    { action: 'close' }, { action: 'close', tabId: 'protected' }]) {
    assert.match(browserBlockerInterruption(signIn, request, browser.status()), /sign-in was reported/);
  }
  await assert.rejects(perform({ action: 'close', tabId: 'marked' }), { code: 'BROWSER_TAB_IN_USE' });
  for (const tabId of ['first', 'second']) {
    await assert.rejects(perform({ action: 'close', tabId }, foreign), { code: 'BROWSER_TAB_OWNERSHIP' });
    await perform({ action: 'close', tabId });
  }
  assert.deepEqual(closed, ['first', 'second']);
});

test('ordinary action events retain causal IDs and outcome booleans without page inputs or content', async t => {
  const f = await fixture(t); const id = (await start(f)).recording.recordingId;
  await f.service.recordEvent({ action: 'fill', phase: 'requested', tabId: 'first', callId: 'fill-one', operationId: 'input-one',
    text: 'PRIVATE FORM VALUE', ref: 'private-ref', url: 'https://secret.invalid', args: { password: 'PRIVATE PASSWORD' } }, { owner });
  await f.service.recordEvent({ action: 'click', phase: 'error', tabId: 'first', callId: 'submit-one', operationId: 'input-two',
    actionDispatched: true, inputDispatched: true, success: false, code: 'POST_ACTION_OBSERVATION_FAILED', message: 'PRIVATE PAGE TEXT' }, { owner });
  await f.service.recordEvent({ action: 'fill', phase: 'requested', tabId: 'first', text: 'FOREIGN' }, { owner: foreign });
  const first = await f.service.execute(args('events', { recordingId: id, limit: 1 }), context());
  assert.equal(first.events.length, 1); assert.equal(first.hasMore, true); assert.equal(first.nextAfter, 1);
  const next = await f.service.execute(args('events', { recordingId: id, after: first.nextAfter }), context());
  assert.equal(next.events[0].code, 'POST_ACTION_OBSERVATION_FAILED'); assert.equal(next.events[0].inputDispatched, true);
  assert.equal(next.events[0].success, false); assert.equal(next.events[0].callId, 'submit-one');
  const bytes = await fs.readFile(path.join(f.directory, 'browser-tab-' + id + '.webm.json'), 'utf8');
  for (const privateValue of ['PRIVATE', 'private-ref', 'secret.invalid', 'FOREIGN']) assert.equal(bytes.includes(privateValue), false);
});

test('no active recording means event collection does not initialize storage or create a recorder', async t => {
  const f = await fixture(t);
  assert.deepEqual(await f.service.recordEvent({ action: 'fill', phase: 'requested', tabId: 'first' }, { owner }), { recorded: 0 });
  assert.deepEqual(await fs.readdir(f.directory), []); assert.equal(f.instances.length, 0);
});

test('separate owned tabs may record concurrently; same-tab start never replaces a capture', async t => {
  const f = await fixture(t);
  const first = await start(f), second = await start(f, 'second');
  assert.notEqual(first.recording.recordingId, second.recording.recordingId);
  await assert.rejects(start(f), error => error.code === 'BROWSER_RECORDING_ACTIVE' &&
    error.data.recording.recordingId === first.recording.recordingId);
  assert.equal(f.calls.filter(([type]) => type === 'start').length, 2);
  await assert.rejects(f.service.execute(args('delete', { recordingId: first.recording.recordingId }), context()), { code: 'BROWSER_RECORDING_ACTIVE' });
  await stop(f, first.recording.recordingId); await stop(f, second.recording.recordingId);
});

test('normal ownership applies at start and retained review survives tab closure and process restart', async t => {
  const f = await fixture(t);
  await assert.rejects(start(f, 'first', context({ owner: foreign })), { code: 'BROWSER_TAB_OWNERSHIP' });
  assert.equal(f.instances.length, 0);
  const id = (await start(f)).recording.recordingId; await stop(f, id); await f.service.close();
  f.driver.tabs.clear(); const reopened = f.create();
  const laterTurn = { ...owner, runId: 'later-run' };
  const frame = await reopened.execute(args('frame', { recordingId: id, atMs: 0 }), { owner: laterTurn });
  assert.match(frame.imageUrl, /^data:image\/png/);
  await assert.rejects(reopened.execute(args('frame', { recordingId: id }), { owner: foreign }), { code: 'BROWSER_RECORDING_NOT_FOUND' });
  assert.deepEqual((await reopened.execute(args('status'), { owner: foreign })).recordings, []);
  const shared = await reopened.execute(args('status', { recordingId: id }), { owner: { ...owner, nodeId: 'conversation' } });
  assert.equal(shared.recording.recordingId, id);
  assert.equal(f.calls.filter(([type]) => type === 'start').length, 1);
});

test('invalid arguments, cancellation and arbitrary paths cannot create a recording', async t => {
  const f = await fixture(t), signal = AbortSignal.abort();
  for (const invalid of [
    args('start'), args('start', { tabId: 'first', durationMs: 999 }), args('start', { tabId: 'first', durationMs: 300001 }),
    args('start', { tabId: 'first', path: 'C:\\private.webm' }), args('frame', { path: 'C:\\private.webm', atMs: 0 }),
    args('stop'), args('status', { tabId: 'first' }), args('unknown')
  ]) await assert.rejects(f.service.execute(invalid, context()));
  await assert.rejects(f.service.execute(args('start', { tabId: 'first' }), context({ signal })), { code: 'ABORT_ERR' });
  assert.equal(f.instances.length, 0);
});

test('failed finalization preserves the original error and the useful partial clip', async t => {
  const f = await fixture(t), id = (await start(f)).recording.recordingId;
  const original = Object.assign(Error('Encoder stopped after input'), { code: 'ENCODER_STOPPED' }); f.finalizeError(original);
  await assert.rejects(stop(f, id), error => error === original && error.data.recording.status === 'failed');
  const current = await f.service.execute(args('status', { recordingId: id }), context());
  assert.equal(current.recording.error.code, 'ENCODER_STOPPED');
  assert.ok((await fs.stat(current.recording.partialPath)).size > 0);
  await assert.rejects(f.service.execute(args('frame', { recordingId: id }), context()), { code: 'BROWSER_RECORDING_NOT_FINALIZED' });
});

test('event persistence failure stays a separate real failure while capture remains active', async t => {
  const f = await fixture(t), id = (await start(f)).recording.recordingId;
  const original = Object.assign(Error('Timeline storage failed'), { code: 'TIMELINE_WRITE_FAILED' });
  f.instances[0].recordEvent = async () => { throw original; };
  await assert.rejects(f.service.recordEvent({ action: 'click', phase: 'returned', tabId: 'first', success: true, inputDispatched: true }, { owner }), error => error === original);
  assert.equal((await f.service.execute(args('status', { recordingId: id }), context())).recording.status, 'recording');
  await stop(f, id);
});

test('retention expires completed captures, protects an active clip, and leaves unrelated files intact', async t => {
  const f = await fixture(t, { retention: { maxAgeMs: 1000 } });
  const sentinel = path.join(f.directory, 'unrelated.webm'); await fs.writeFile(sentinel, 'keep me');
  const first = (await start(f)).recording.recordingId; await stop(f, first);
  const active = (await start(f, 'second')).recording.recordingId;
  f.tick(1001);
  const state = await f.service.execute(args('status'), context());
  assert.deepEqual(state.recordings.map(row => row.recordingId), [active]);
  await assert.rejects(fs.stat(path.join(f.directory, 'browser-tab-' + first + '.webm')), { code: 'ENOENT' });
  assert.equal(await fs.readFile(sentinel, 'utf8'), 'keep me');
  const completed = await stop(f, active);
  assert.ok(Date.parse(completed.recording.expiresAt) > Date.parse(completed.recording.stoppedAt), 'a just-finished active clip remains reviewable');
  const frame = await f.service.execute(args('frame', { recordingId: active }), context());
  assert.match(frame.imageUrl, /^data:image\/png/);
});

test('completed count and byte policies evict older owned files and disclose protected over-budget results', async t => {
  const f = await fixture(t, { videoBytes: 1024, retention: { maxRecords: 2, maxBytes: 1 } });
  const sentinel = path.join(f.directory, 'sentinel.txt'); await fs.writeFile(sentinel, 'untouched');
  let latest;
  for (let n = 0; n < 3; n++) { f.tick(10); latest = (await start(f)).recording.recordingId; await stop(f, latest); }
  const state = await f.service.execute(args('status'), context());
  assert.deepEqual(state.recordings.map(row => row.recordingId), [latest]); assert.equal(state.retention.overBudget, true);
  assert.equal(state.retention.activeRecords, 0); assert.equal(await fs.readFile(sentinel, 'utf8'), 'untouched');
  const names = await fs.readdir(f.directory);
  assert.equal(names.filter(name => name.endsWith('.webm')).length, 1);
  await f.service.execute(args('delete', { recordingId: latest }), context());
  assert.deepEqual((await f.service.execute(args('status'), context())).recordings, []);
  assert.equal(await fs.readFile(sentinel, 'utf8'), 'untouched');
});

test('one model call reviews a matched control transition from an owned clip and supplies no live input receipt', async t => {
  const f = await fixture(t), id = (await start(f)).recording.recordingId;
  const event = (action, phase, callId) => f.service.recordEvent({ action, phase, callId, tabId: 'first' }, { owner });
  await event('snapshot', 'requested', 'page');
  await event('click', 'requested', 'open-menu'); await event('click', 'returned', 'open-menu');
  await event('fill', 'requested', 'edit'); await event('fill', 'error', 'edit');
  const review = args('review', { recordingId: id, eventSequence: 2 });
  const active = await f.service.execute(review, context());
  assert.equal(active.review.status, 'recording-in-progress');
  assert.equal(active.review.interval.requestSequence, 2); assert.equal(active.imageUrl, undefined);
  assert.equal(f.calls.some(([name]) => name === 'stop' || name === 'frame'), false);
  await stop(f, id);
  // Task handler uses the actual recording service. Review operates on the clip
  // even after the original tab is no longer attached.
  const driver = { status: () => ({ contained: true, available: true, tabs: [] }), perform: () => assert.fail('Replay must not control a tab.'), async close() {} };
  const workspace = new BrowserWorkspace({ driver, recordings: f.service }); t.after(() => workspace.close());
  const handler = createBrowserToolHandler({ browser: workspace, owner });
  const result = await handler({ name: 'relay_browser', callId: 'inspect-menu', arguments: review });
  assert.equal(result.success, true, JSON.stringify(result));
  const [info, image] = result.contentItems, value = JSON.parse(info.text);
  assert.equal(value.review.status, 'reviewed'); assert.equal(value.review.interval.action, 'click');
  assert.equal(value.review.interval.outcomeSequence, 3);
  assert.deepEqual(value.review.frame.positions.map(position => position.actualTimeMs), [0, 15, 170, 920]);
  assert.equal(result.contentItems.length, 2); assert.equal(image.type, 'inputImage');
  assert.match(image.imageUrl, /^data:image\/png;base64,/);
  assert.equal(value.observationReceipt, undefined); assert.equal(value.documentId, undefined);
  assert.equal(f.calls.filter(([op]) => op === 'frame').length, 1);
  const repeated = await f.service.execute({ ...review, eventSequence: 3 }, context());
  assert.equal(repeated.review.reusedFrames, true); assert.equal(repeated.imageUrl, image.imageUrl);
  assert.equal(f.calls.filter(([op]) => op === 'frame').length, 1);
  const detailCall = repeated.review.frame.positions[1].detailCall;
  assert.deepEqual(detailCall, args('frame', { recordingId: id, atMs: 15 }));
  await f.service.execute(detailCall, context());
  await assert.rejects(f.service.execute(review, context({ owner: foreign })), { code: 'BROWSER_RECORDING_NOT_FOUND' });
  assert.equal(f.calls.filter(([op]) => op === 'frame').length, 2);
  const latest = await f.service.execute(args('review', { recordingId: id }), context());
  assert.equal(latest.review.reusedFrames, undefined); assert.equal(f.calls.filter(([op]) => op === 'frame').length, 3);
  assert.equal(latest.review.interval.action, 'fill'); assert.equal(latest.review.interval.outcomePhase, 'error');
  const missing = await f.service.execute({ ...review, eventSequence: 99 }, context());
  assert.equal(missing.review.status, 'input-not-found'); assert.equal(missing.imageUrl, undefined);
  await fs.writeFile(latest.recording.outputPath, 'changed after caching');
  await assert.rejects(f.service.execute(args('review', { recordingId: id }), context()), { code: 'BROWSER_RECORDING_ARTIFACT_CHANGED' });
  assert.equal(f.calls.filter(([op]) => op === 'frame').length, 3);
  const readOnly = await f.service.execute({ ...review, eventSequence: 1 }, context());
  assert.equal(readOnly.review.status, 'input-not-found');
  await f.service.execute(args('delete', { recordingId: id }), context());
  await assert.rejects(f.service.execute(review, context()), { code: 'BROWSER_RECORDING_NOT_FOUND' });
  await assert.rejects(f.service.execute(review, context({ owner: foreign })), { code: 'BROWSER_RECORDING_NOT_FOUND' });
});

test('cached review validates its timeline and oversized image results remain uncached', async t => {
  for (const oversized of [false, true]) {
    const f = await fixture(t, oversized ? { reviewImageUrl: 'data:image/png;base64,' + 'A'.repeat(4 * 1024 * 1024) } : {});
    const id = (await start(f)).recording.recordingId;
    for (const phase of ['requested', 'returned'])
      await f.service.recordEvent({ action: 'click', phase, callId: 'action', tabId: 'first' }, { owner });
    await stop(f, id);
    const review = args('review', { recordingId: id });
    const first = await f.service.execute(review, context());
    const again = await f.service.execute(review, context());
    assert.equal(again.review.reusedFrames === true, !oversized);
    const decodes = f.calls.filter(([name]) => name === 'frame').length;
    assert.equal(decodes, oversized ? 2 : 1);
    await fs.appendFile(first.recording.timelinePath, ' ');
    await assert.rejects(f.service.execute(review, context()), { code: 'BROWSER_RECORDING_ARTIFACT_CHANGED' });
    assert.equal(f.calls.filter(([name]) => name === 'frame').length, decodes);
  }
});

test('review preserves incomplete, missing and uncovered action evidence without invented pixels', async t => {
  const f = await fixture(t, { decodedDurationMs: 2 }), id = (await start(f)).recording.recordingId;
  await f.service.recordEvent({ action: 'click', phase: 'requested', callId: 'orphan', tabId: 'first' }, { owner });
  await f.service.recordEvent({ action: 'click', phase: 'requested', callId: 'other', tabId: 'first' }, { owner });
  await f.service.recordEvent({ action: 'click', phase: 'returned', callId: 'other', tabId: 'first' }, { owner });
  await stop(f, id);
  const missing = await f.service.execute(args('review', { recordingId: id, eventSequence: 1 }), context());
  assert.equal(missing.review.status, 'incomplete-input'); assert.equal(missing.imageUrl, undefined);
  const tooShort = await f.service.execute(args('review', { recordingId: id }), context());
  assert.equal(tooShort.review.status, 'clip-does-not-cover-outcome'); assert.equal(tooShort.imageUrl, undefined);
  const empty = (await start(f)).recording.recordingId; await stop(f, empty);
  assert.equal((await f.service.execute(args('review', { recordingId: empty }), context())).review.status, 'no-recorded-input');
});

test('tampered completed video is rejected before frame decode and decoder failures retain their original error', async t => {
  const f = await fixture(t), id = (await start(f)).recording.recordingId; const stopped = await stop(f, id);
  const original = Object.assign(Error('Invalid media'), { code: 'DECODE_FAILED' }); f.decodeError(original);
  await assert.rejects(f.service.execute(args('frame', { recordingId: id }), context()), error => error === original);
  const count = f.calls.filter(([type]) => type === 'frame').length;
  await fs.writeFile(stopped.recording.outputPath, 'different bytes');
  await assert.rejects(f.service.execute(args('frame', { recordingId: id }), context()), { code: 'BROWSER_RECORDING_ARTIFACT_CHANGED' });
  assert.equal(f.calls.filter(([type]) => type === 'frame').length, count);
});

test('corrupt saved index remains unchanged and close finalizes active captures exactly once', async t => {
  const f = await fixture(t), id = (await start(f)).recording.recordingId;
  const closing = f.service.close(); assert.equal(f.service.close(), closing); await closing;
  assert.equal(f.calls.filter(([type]) => type === 'stop').length, 1);
  const saved = JSON.parse(await fs.readFile(path.join(f.directory, 'index.json'), 'utf8'));
  assert.equal(saved.records[0].recording.recordingId, id); assert.equal(saved.records[0].recording.status, 'completed');
  await fs.writeFile(path.join(f.directory, 'index.json'), '{"broken":');
  const reopened = f.create();
  await assert.rejects(reopened.execute(args('status'), context()));
  assert.equal(await fs.readFile(path.join(f.directory, 'index.json'), 'utf8'), '{"broken":');
});

test('completed-count retention is enforced independently of its byte quota', async t => {
  const f = await fixture(t, { retention: { maxRecords: 2, maxBytes: 1024 * 1024 } }), ids = [];
  for (let n = 0; n < 3; n++) { f.tick(1); const id = (await start(f)).recording.recordingId; ids.push(id); await stop(f, id); }
  const state = await f.service.execute(args('status'), context());
  assert.deepEqual(state.recordings.map(row => row.recordingId), ids.slice(1));
  assert.equal(state.retention.completedRecords, 2); assert.equal(state.retention.overBudget, false);
});

test('a partially invalid index is not rewritten by cleanup after a failed load', async t => {
  const f = await fixture(t), id = (await start(f)).recording.recordingId; await stop(f, id); await f.service.close();
  const file = path.join(f.directory, 'index.json'), index = JSON.parse(await fs.readFile(file, 'utf8'));
  index.records.push({ recordingId: '../unrelated', recording: {} });
  const malformed = JSON.stringify(index); await fs.writeFile(file, malformed);
  const reopened = f.create();
  await assert.rejects(reopened.execute(args('status'), context()), { code: 'BROWSER_RECORDING_STORAGE' });
  await reopened.close();
  assert.equal(await fs.readFile(file, 'utf8'), malformed);
});

test('recorder construction failure becomes durable failed capture evidence without masking the original error', async t => {
  const f = await fixture(t), original = Object.assign(Error('Native media unavailable'), { code: 'MEDIA_UNAVAILABLE' });
  f.factoryError(original);
  await assert.rejects(start(f), error => error === original && error.data.recording.status === 'failed');
  f.factoryError(null);
  const state = await f.service.execute(args('status'), context());
  assert.equal(state.recordings.length, 1); assert.equal(state.recordings[0].error.code, 'MEDIA_UNAVAILABLE');
  assert.equal(f.calls.filter(([type]) => type === 'start').length, 0);
});

test('simultaneous frame and cleanup failures retain both original causes', async t => {
  const f = await fixture(t), id = (await start(f)).recording.recordingId; await stop(f, id);
  const original = Error('Frame decode failed'), cleanup = Error('Playback cleanup failed');
  f.decodeError(original); f.disposeError(cleanup);
  await assert.rejects(f.service.execute(args('frame', { recordingId: id }), context()),
    error => error instanceof AggregateError && error.errors[0] === original && error.errors[1] === cleanup);
});

test('existing protected provider-key and reserved page classification prevents capture before media starts', async t => {
  const f = await fixture(t), tab = f.driver.tabs.get('first');
  for (const field of ['providerKeyProtected', 'protectedContent']) {
    tab[field] = true;
    await assert.rejects(start(f), { code: 'BROWSER_HUMAN_CHAT_RESERVED' });
    delete tab[field];
  }
  tab.purpose = 'chat-mode';
  await assert.rejects(start(f), { code: 'BROWSER_HUMAN_CHAT_RESERVED' });
  assert.equal(f.instances.length, 0);
  assert.equal(f.calls.filter(([type]) => type === 'start').length, 0);
});

test('terminal event evidence is verified against its saved timeline receipt and cursor limits match browser tools', async t => {
  const f = await fixture(t), id = (await start(f)).recording.recordingId;
  await f.service.recordEvent({ action: 'fill', phase: 'returned', tabId: 'first', success: true }, { owner });
  await assert.rejects(f.service.execute(args('events', { recordingId: id, limit: 257 }), context()));
  const stopped = await stop(f, id), file = stopped.recording.timelinePath;
  const value = JSON.parse(await fs.readFile(file, 'utf8')); value.events[0].success = false;
  await fs.writeFile(file, JSON.stringify(value));
  await assert.rejects(f.service.execute(args('events', { recordingId: id }), context()), { code: 'BROWSER_RECORDING_ARTIFACT_CHANGED' });
});

test('ownership transfer stops active capture immediately and retains only the original owner review', async t => {
  const f = await fixture(t), id = (await start(f)).recording.recordingId;
  const recorder = f.instances[0];
  f.driver.tabs.get('first').owner = foreign;
  f.driver.emit('changed');
  assert.equal(f.calls.filter(([type]) => type === 'stop').length, 1, 'stop is requested before disk queue work');
  f.driver.emit('changed');
  assert.equal(f.calls.filter(([type]) => type === 'stop').length, 1, 'repeated status changes do not repeat stop');
  await recorder.stopPromise;
  const state = await f.service.execute(args('status', { recordingId: id }), context());
  assert.equal(state.recording.status, 'completed');
  assert.equal(recorder.stopMetadata[0].reason, 'capture-target-changed');
  assert.equal(f.driver.listenerCount('changed'), 0);
  assert.match((await f.service.execute(args('frame', { recordingId: id }), context())).imageUrl, /^data:image\/png/);
  await assert.rejects(f.service.execute(args('status', { recordingId: id }), { owner: foreign }), { code: 'BROWSER_RECORDING_NOT_FOUND' });
});

test('shared conversation ownership continues but a reserved page transition stops its capture', async t => {
  for (const field of ['providerKeyProtected', 'protectedContent', 'purpose']) {
    const f = await fixture(t), id = (await start(f)).recording.recordingId, tab = f.driver.tabs.get('first');
    tab.owner = { ...owner, nodeId: 'conversation', runId: 'later-turn' }; f.driver.emit('changed');
    assert.equal(f.calls.filter(([type]) => type === 'stop').length, 0);
    tab[field] = field === 'purpose' ? 'chat-mode' : true; f.driver.emit('changed');
    assert.equal(f.calls.filter(([type]) => type === 'stop').length, 1);
    await f.instances[0].stopPromise;
    assert.equal((await f.service.execute(args('status', { recordingId: id }), context())).recording.status, 'completed');
    assert.equal(f.driver.listenerCount('changed'), 0);
  }
});

test('a replaced native tab identity cannot continue an existing capture and normal close removes its listener', async t => {
  const f = await fixture(t), id = (await start(f)).recording.recordingId, original = f.driver.tabs.get('first');
  f.driver.tabs.set('first', { ...original, window: { ...original.window, webContents: { id: 93, isDestroyed: () => false } } });
  f.driver.emit('changed');
  assert.equal(f.calls.filter(([type]) => type === 'stop').length, 1);
  await f.instances[0].stopPromise;
  await f.service.execute(args('status', { recordingId: id }), context());
  assert.equal(f.driver.listenerCount('changed'), 0);
  await start(f, 'second'); assert.equal(f.driver.listenerCount('changed'), 1);
  await f.service.close(); assert.equal(f.driver.listenerCount('changed'), 0);
});

test('ownership revocation during native startup disposes the helper before media can begin', async t => {
  let release, began;
  const startGate = new Promise(resolve => { release = resolve; }), entered = new Promise(resolve => { began = resolve; });
  const f = await fixture(t, { startGate, onStart: began });
  const starting = start(f).then(value => ({ value }), error => ({ error }));
  await entered;
  f.driver.tabs.get('first').owner = foreign; f.driver.emit('changed');
  const disposedBeforeResume = f.instances[0].disposed;
  release(); const outcome = await starting;
  assert.equal(disposedBeforeResume, true, 'native ensureStarting sees disposal before the awaited startup resumes');
  assert.equal(outcome.error?.code, 'BROWSER_RECORDING_CLOSED');
  assert.equal(f.instances[0].mediaStarted, undefined);
  const state = await f.service.execute(args('status'), context());
  assert.equal(state.recordings[0].status, 'failed');
  assert.equal(state.recordings[0].artifact, undefined);
  assert.equal(f.driver.listenerCount('changed'), 0);
});
