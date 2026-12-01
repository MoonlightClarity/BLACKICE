import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { BrowserTabRecorder, recordingDurationMs } from '../desktop/browser-recording.mjs';

const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
async function until(callback, message = 'Expected state was not reached.') {
  const end = Date.now() + 3000;
  while (!callback()) { if (Date.now() > end) throw Error(message); await wait(5); }
}
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }
class Contents extends EventEmitter {
  constructor() { super(); this.destroyed = false; this.mainFrame = {}; }
  isDestroyed() { return this.destroyed; }
  close() { this.destroyed = true; this.emit('destroyed'); }
}
async function fixture(t, options = {}) {
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'blackice-recording-test-'));
  const target = new Contents(), handlers = new Map(), windows = [], sessions = [];
  let runtimeCalls = 0;
  const ipcMain = { handle: (name, handler) => handlers.set(name, handler), removeHandler: name => handlers.delete(name) };
  const session = { fromPartition: name => {
    const value = { name, handler: null, setDisplayMediaRequestHandler(handler) { this.handler = handler; } };
    sessions.push(value); return value;
  } };
  class BrowserWindow {
    constructor(settings) {
      this.settings = settings; this.webContents = new Contents(); this.destroyed = false; this.stopCalls = 0;
      this.channel = settings.webPreferences.additionalArguments?.[0]?.split('=').slice(1).join('=');
      this.webContents.setWindowOpenHandler = () => {};
      this.webContents.executeJavaScript = async expression => {
        if (expression.includes('.start(')) {
          if (options.startGate) await options.startGate.promise;
          return { startedAt: new Date().toISOString(), mimeType: 'video/webm;codecs=vp8', settings: { width: 640, height: 480 } };
        }
        if (expression.includes('.frame(')) {
          if (options.frameGate) await options.frameGate.promise;
          if (options.frameError) throw options.frameError;
          return { imageUrl: 'data:image/png;base64,AA==', width: 640, height: 480, requestedTimeMs: 200, actualTimeMs: 200 };
        }
        this.stopCalls++;
        if (options.stopGate) await options.stopGate.promise;
        await this.chunk([0x1a, 0x45, 0xdf, 0xa3, 1, 2], 0, 0);
        await this.chunk([3, 4, 5, 6], 1, 1000);
        return { stoppedAt: new Date().toISOString(), rendererElapsedMs: 1010 };
      };
      windows.push(this);
    }
    async chunk(bytes, sequence, timecodeMs) {
      return handlers.get(this.channel)({ sender: this.webContents }, { type: 'chunk', sequence, timecodeMs,
        rendererElapsedMs: timecodeMs + 5, emittedAt: new Date().toISOString(), data: Uint8Array.from(bytes).buffer });
    }
    loadFile() { return Promise.resolve(); }
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; this.webContents.close(); }
  }
  const runtime = async () => {
    runtimeCalls++;
    if (options.runtimeGate) await options.runtimeGate.promise;
    return { BrowserWindow, session, ipcMain };
  };
  const recorder = new BrowserTabRecorder({ runtime, startupTimeoutMs: options.timeoutMs || 1000, stopTimeoutMs: options.timeoutMs || 1000, eventLimit: options.eventLimit || 1000 });
  const file = path.join(directory, 'clip.webm');
  t.after(async () => { await recorder.dispose().catch(() => {}); await fs.rm(directory, { recursive: true, force: true }); });
  return { recorder, target, directory, file, windows, sessions, handlers, runtimeCalls: () => runtimeCalls,
    start: values => recorder.start({ tabId: 'selected-tab', webContents: target, outputPath: file, ...values }) };
}

test('Recording is explicit and duration defaults and bounds are enforced', async t => {
  const f = await fixture(t);
  assert.equal(f.recorder.status().status, 'idle'); assert.equal(f.runtimeCalls(), 0);
  assert.equal(recordingDurationMs(), 60000); assert.equal(recordingDurationMs(300000), 300000);
  for (const duration of [0, 999, 300001, 1.5, NaN, '1000']) assert.throws(() => recordingDurationMs(duration));
  await assert.rejects(f.start({ durationMs: 999 }), /duration/);
  assert.equal(f.runtimeCalls(), 0);
});

test('Stop publishes ordered video bytes and a timeline containing receipt identities and approximate clocks', async t => {
  const f = await fixture(t), metadata = { requestId: 'start-1', jobId: 'job-start-1' };
  const started = await f.start({ metadata });
  metadata.jobId = 'mutated';
  assert.equal(started.status, 'recording');
  assert.equal(started.timelinePath, f.file + '.json');
  assert.equal(JSON.parse(await fs.readFile(started.timelinePath, 'utf8')).status, 'recording');
  assert.equal(Object.hasOwn(started, 'timelineArtifact'), false);
  assert.equal(Object.hasOwn(f.recorder.status(), 'timelineArtifact'), false);
  const session = f.sessions[0], helper = f.windows[0];
  assert.ok(!session.name.startsWith('persist:'));
  let denied = 'unset', granted;
  session.handler({ frame: f.target.mainFrame, audioRequested: false }, value => { denied = value; });
  session.handler({ frame: helper.webContents.mainFrame, audioRequested: false }, value => { granted = value; });
  assert.equal(denied, null); assert.equal(granted.video, f.target.mainFrame);
  const completed = await f.recorder.stop({ requestId: 'stop-1', jobId: 'job-stop-1' });
  assert.equal(completed.status, 'completed'); assert.equal(completed.stopReason, 'requested');
  const bytes = await fs.readFile(f.file);
  assert.deepEqual([...bytes], [0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4, 5, 6]);
  assert.equal(completed.artifact.sha256, createHash('sha256').update(bytes).digest('hex'));
  const timelineBytes = await fs.readFile(completed.timelinePath);
  const timeline = JSON.parse(timelineBytes);
  assert.equal(completed.timelineArtifact.sha256, createHash('sha256').update(timelineBytes).digest('hex'));
  assert.equal(timeline.startMetadata.jobId, 'job-start-1'); assert.equal(timeline.stopMetadata[0].jobId, 'job-stop-1');
  assert.equal(timeline.timing.correlation, 'approximate'); assert.match(timeline.timing.note, /not individual frame/);
  assert.deepEqual(timeline.chunks.map(chunk => chunk.timecodeMs), [0, 1000]);
  assert.ok(timeline.chunks.every(chunk => Number.isFinite(chunk.receivedElapsedMs) && Date.parse(chunk.receivedAt)));
  assert.ok(Date.parse(timeline.stoppedAt) >= Date.parse(timeline.startedAt));
  assert.equal(session.handler, null); assert.equal(f.handlers.size, 0); assert.equal(helper.destroyed, true);
  assert.equal(f.target.listenerCount('destroyed'), 0);
  const repeated = await f.recorder.stop({ requestId: 'stop-again' });
  assert.equal(repeated.recordingId, started.recordingId); assert.equal(helper.stopCalls, 1);
  assert.deepEqual(repeated.timelineArtifact, completed.timelineArtifact);
  assert.deepEqual(f.recorder.status().timelineArtifact, completed.timelineArtifact);
  assert.deepEqual(await fs.readFile(completed.timelinePath), timelineBytes);
  assert.deepEqual(await fs.readFile(f.file), bytes);
  await assert.rejects(fs.stat(f.file + '.partial'), { code: 'ENOENT' });
});

test('A second start and a foreign renderer cannot change the active recording', async t => {
  const f = await fixture(t); await f.start();
  await assert.rejects(f.start({ outputPath: path.join(f.directory, 'other.webm') }), { code: 'BROWSER_RECORDING_ACTIVE' });
  await assert.rejects(f.handlers.values().next().value({ sender: new Contents() }, { type: 'ended' }), /does not belong/);
  assert.equal(f.recorder.status().tabId, 'selected-tab'); assert.equal(f.recorder.status().status, 'recording');
  await f.recorder.stop();
});

for (const suffix of ['', '.partial']) test('An existing ' + (suffix ? 'partial file' : 'video') + ' is preserved on start failure', async t => {
  const f = await fixture(t), original = Buffer.from('unrelated existing content');
  await fs.writeFile(f.file + suffix, original);
  await assert.rejects(f.start());
  assert.deepEqual(await fs.readFile(f.file + suffix), original);
  assert.equal(f.recorder.status().status, 'failed'); assert.equal(f.windows.length, 0);
  await assert.rejects(fs.stat(f.file + '.json'), { code: 'ENOENT' });
});

test('The duration timer stops and finalizes the active clip', async t => {
  const f = await fixture(t); await f.start({ durationMs: 1000 });
  await until(() => f.recorder.status().timelineArtifact);
  assert.equal(f.recorder.status().status, 'completed');
  assert.equal(f.recorder.status().stopReason, 'duration-limit'); assert.equal(f.windows[0].stopCalls, 1);
});

test('Closing the bound tab finalizes capture and releases the helper', async t => {
  const f = await fixture(t); await f.start(); f.target.close();
  await until(() => f.recorder.status().timelineArtifact);
  assert.equal(f.recorder.status().status, 'completed');
  assert.equal(f.recorder.status().stopReason, 'tab-closed'); assert.equal(f.windows[0].destroyed, true);
});

test('Disposal finalizes a running recording and prohibits a new one', async t => {
  const f = await fixture(t); await f.start();
  const result = await f.recorder.dispose();
  assert.equal(result.status, 'completed'); assert.equal(result.stopReason, 'app-disposal');
  await assert.rejects(f.start(), { code: 'BROWSER_RECORDING_CLOSED' }); assert.equal(f.handlers.size, 0);
});

test('Disposing during deferred runtime loading prevents late media handlers and windows', async t => {
  const gate = deferred(), f = await fixture(t, { runtimeGate: gate });
  const rejection = assert.rejects(f.start(), { code: 'BROWSER_RECORDING_CLOSED' });
  await until(() => f.runtimeCalls() === 1);
  const disposing = f.recorder.dispose(); gate.resolve();
  await rejection; await disposing;
  assert.equal(f.windows.length, 0); assert.equal(f.sessions.length, 0); assert.equal(f.handlers.size, 0);
  await assert.rejects(fs.stat(f.file + '.partial'), { code: 'ENOENT' });
});

test('A stalled encoder has a bounded failure and releases media resources', async t => {
  const f = await fixture(t, { startGate: deferred(), timeoutMs: 30 });
  await assert.rejects(f.start(), { code: 'BROWSER_RECORDING_TIMEOUT' });
  assert.equal(f.recorder.status().status, 'failed');
  assert.equal(f.windows[0].destroyed, true); assert.equal(f.sessions[0].handler, null); assert.equal(f.handlers.size, 0);
});

test('A destination publication conflict preserves the unrelated path and reports the retained partial clip', async t => {
  const f = await fixture(t); await f.start(); await fs.mkdir(f.file);
  await assert.rejects(f.recorder.stop());
  const result = f.recorder.status();
  assert.equal(result.status, 'failed'); assert.ok(result.error); assert.equal(result.artifact, undefined);
  assert.equal((await fs.stat(f.file)).isDirectory(), true);
  assert.ok((await fs.stat(result.partialPath)).size > 0);
  const timelineBytes = await fs.readFile(result.timelinePath), timeline = JSON.parse(timelineBytes);
  assert.equal(timeline.status, 'failed'); assert.ok(timeline.error);
  assert.equal(result.timelineArtifact.sha256, createHash('sha256').update(timelineBytes).digest('hex'));
  assert.equal(result.timelineArtifact.bytes, timelineBytes.length);
  assert.deepEqual((await f.recorder.stop()).timelineArtifact, result.timelineArtifact);
  assert.deepEqual(f.recorder.status().timelineArtifact, result.timelineArtifact);
  assert.deepEqual(await fs.readFile(result.timelinePath), timelineBytes);
  assert.equal(f.windows[0].destroyed, true); assert.equal(f.handlers.size, 0);
});

test('A terminal timeline write failure never publishes a stale artifact descriptor', async t => {
  const f = await fixture(t), started = await f.start();
  await fs.unlink(started.timelinePath); await fs.mkdir(started.timelinePath);
  await assert.rejects(f.recorder.stop());
  const result = f.recorder.status();
  assert.equal(result.status, 'failed'); assert.ok(result.error.timelineError);
  assert.equal(Object.hasOwn(result, 'timelineArtifact'), false);
  assert.equal(Object.hasOwn(await f.recorder.stop(), 'timelineArtifact'), false);
  assert.equal((await fs.stat(started.timelinePath)).isDirectory(), true);
  assert.equal(f.windows[0].destroyed, true); assert.equal(f.handlers.size, 0);
});

test('Frame decoding reads an existing clip without starting capture and always releases the playback helper', async t => {
  const f = await fixture(t); await fs.writeFile(f.file, Buffer.from([1, 2, 3]));
  const frame = await f.recorder.frame({ filePath: f.file, atMs: 200 });
  assert.equal(frame.requestedTimeMs, 200); assert.equal(frame.actualTimeMs, 200); assert.equal(frame.width, 640);
  assert.equal(f.recorder.status().status, 'idle'); assert.equal(f.windows[0].stopCalls, 0);
  assert.equal(f.handlers.size, 0); assert.equal(f.windows[0].destroyed, true);
  assert.ok(f.sessions[0].name.startsWith('blackice-tab-playback-'));
  await assert.rejects(f.recorder.frame({ filePath: f.file, atMs: -1 }), /nonnegative/);
  await assert.rejects(f.recorder.frame({ filePath: path.join(f.directory, 'missing.webm'), atMs: 0 }), { code: 'ENOENT' });
});

test('Frame decode errors release their helper and leave recording state idle', async t => {
  const f = await fixture(t, { frameError: Error('The saved media could not be decoded.') });
  await fs.writeFile(f.file, 'invalid test clip');
  await assert.rejects(f.recorder.frame({ filePath: f.file, atMs: 0 }), /could not be decoded/);
  assert.equal(f.windows[0].destroyed, true); assert.equal(f.recorder.status().status, 'idle');
});

test('Disposal aborts an outstanding frame decode without starting or retaining a recorder', async t => {
  const f = await fixture(t, { frameGate: deferred() }); await fs.writeFile(f.file, 'test clip');
  const rejection = assert.rejects(f.recorder.frame({ filePath: f.file, atMs: 0 }), { code: 'BROWSER_RECORDING_CLOSED' });
  await until(() => f.windows.length === 1);
  await f.recorder.dispose(); await rejection;
  assert.equal(f.windows[0].destroyed, true); assert.equal(f.recorder.frames.size, 0);
  assert.equal(f.recorder.status().status, 'idle');
  await assert.rejects(f.recorder.frame({ filePath: f.file, atMs: 0 }), { code: 'BROWSER_RECORDING_CLOSED' });
});

test('Action timeline writes are ordered, bounded, and retain the exact capture identity', async t => {
  const f = await fixture(t, { eventLimit: 2 });
  const started = await f.start({ recordingId: 'capture-action-timeline' });
  assert.equal(started.recordingId, 'capture-action-timeline');
  const results = await Promise.all([
    f.recorder.recordEvent({ action: 'fill', phase: 'requested', operationId: 'fill-one' }),
    f.recorder.recordEvent({ action: 'fill', phase: 'returned', operationId: 'fill-one', inputDispatched: true }),
    f.recorder.recordEvent({ action: 'click', phase: 'error', operationId: 'submit-one', code: 'OBSERVATION_FAILED', inputDispatched: true }),
  ]);
  assert.deepEqual(results.map(value => value.sequence), [1, 2, 3]);
  const active = JSON.parse(await fs.readFile(started.timelinePath, 'utf8'));
  assert.deepEqual(active.events.map(value => value.sequence), [2, 3]);
  assert.equal(active.eventsDropped, 1); assert.equal(active.eventSequence, 3);
  assert.ok(active.events.every(value => Number.isFinite(value.elapsedMs) && Date.parse(value.at)));
  assert.equal(f.recorder.status().timelineArtifact, undefined);
  const completed = await f.recorder.stop({ operationId: 'stop-one' });
  const bytes = await fs.readFile(completed.timelinePath), final = JSON.parse(bytes);
  assert.equal(final.status, 'completed'); assert.deepEqual(final.events, active.events);
  assert.equal(completed.timelineArtifact.sha256, createHash('sha256').update(bytes).digest('hex'));
  assert.equal(await f.recorder.recordEvent({ action: 'fill', phase: 'requested' }), null);
  assert.deepEqual(await fs.readFile(completed.timelinePath), bytes);
});
