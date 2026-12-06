import { EventEmitter } from 'node:events';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';

const fail = (message, code = 'BROWSER_RECORDING_ERROR') => Object.assign(new Error(message), { code });
const plain = value => value && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const timestamp = () => new Date().toISOString();
const rounded = value => Math.round(Math.max(0, value) * 1000) / 1000;
const timingNote = 'UTC labels and monotonic chunk receipt times support approximate correlation with action receipts. BlobEvent timecodes describe encoded chunks, not individual frame capture timestamps; frame-perfect correlation is not claimed.';
function metadataOf(value = {}) {
  if (!plain(value)) throw fail('Recording metadata must be an object.');
  let encoded;
  try { encoded = JSON.stringify(value); } catch { throw fail('Recording metadata must be JSON serializable.'); }
  if (Buffer.byteLength(encoded) > 16384) throw fail('Recording metadata is too large.');
  return JSON.parse(encoded);
}
export function recordingDurationMs(value = 60000) {
  if (!Number.isInteger(value) || value < 1000 || value > 300000) throw fail('Choose a recording duration from 1000 to 300000 milliseconds.');
  return value;
}
function bounded(operation, milliseconds, message, signal) {
  let timer, abort;
  return Promise.race([Promise.resolve(operation), new Promise((_, reject) => {
    timer = setTimeout(() => reject(fail(message, 'BROWSER_RECORDING_TIMEOUT')), milliseconds);
    if (signal) {
      abort = () => reject(fail('The recording operation was cancelled.', 'BROWSER_RECORDING_CLOSED'));
      signal.addEventListener('abort', abort, { once: true }); if (signal.aborted) abort();
    }
  })]).finally(() => { clearTimeout(timer); if (abort) signal.removeEventListener('abort', abort); });
}

/** Decode one finalized local clip without starting a recording or selecting a tab. */
export async function decodeBrowserRecordingFrame({ filePath, atMs = 0, reviewAtMs, runtime = async () => import('electron'), signal, timeoutMs = 15000 } = {}) {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath) || path.extname(filePath).toLowerCase() !== '.webm')
    throw fail('Choose an absolute saved .webm recording path.');
  if (!Number.isFinite(atMs) || atMs < 0) throw fail('Choose a nonnegative playback time in milliseconds.');
  if (reviewAtMs !== undefined && (!Array.isArray(reviewAtMs) || reviewAtMs.length !== 4 || reviewAtMs[0] !== atMs ||
      reviewAtMs.some((time, index) => !Number.isSafeInteger(time) || time < 0 || (index > 0 && time < reviewAtMs[index - 1]))))
    throw fail('A recording review needs four ordered playback positions.');
  const ensureOpen = () => { if (signal?.aborted) throw fail('Recording playback was cancelled.', 'BROWSER_RECORDING_CLOSED'); };
  ensureOpen();
  const stat = await bounded(fs.stat(filePath), timeoutMs, 'The saved recording could not be read.', signal); ensureOpen();
  if (!stat.isFile() || !stat.size) throw fail('The saved recording is empty or is not a file.');
  const electron = await bounded(runtime(), timeoutMs, 'The recording playback runtime did not load.', signal); ensureOpen();
  const helper = new electron.BrowserWindow({
    width: 320, height: 240, show: false, focusable: false, skipTaskbar: true,
    webPreferences: { session: electron.session.fromPartition('blackice-tab-playback-' + randomUUID(), { cache: false }),
      sandbox: true, nodeIntegration: false, contextIsolation: true, backgroundThrottling: false,
      preload: fileURLToPath(new URL('./browser-recording-preload.cjs', import.meta.url)) },
  });
  try {
    helper.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    await bounded(helper.loadFile(fileURLToPath(new URL('../public/browser-recording.html', import.meta.url))),
      timeoutMs, 'The recording playback helper did not load.', signal);
    ensureOpen();
    const input = JSON.stringify({ fileUrl: pathToFileURL(filePath).href, atMs, reviewAtMs });
    const value = await bounded(helper.webContents.executeJavaScript('window.blackiceTabRecorder.frame(' + input + ')', true),
      timeoutMs, 'The saved recording could not be decoded before the frame deadline.', signal);
    ensureOpen();
    if (!value || typeof value.imageUrl !== 'string' || !value.imageUrl.startsWith('data:image/png;base64,')
        || !(value.width > 0) || !(value.height > 0) || !Number.isFinite(value.actualTimeMs))
      throw fail('The saved recording did not return a decoded frame.');
    return { filePath, ...value };
  } finally { if (!helper.isDestroyed()) helper.destroy(); }
}

/** Explicit, bounded debugging capture. The media helper has its own temporary
 * Session; ordinary tabs' media permissions and debugger ownership are unchanged. */
export class BrowserTabRecorder extends EventEmitter {
  constructor({ BrowserWindow, session, ipcMain, runtime, startupTimeoutMs = 15000, stopTimeoutMs = 15000, eventLimit = 1000 } = {}) {
    super();
    this.runtime = runtime || (BrowserWindow && session && ipcMain
      ? async () => ({ BrowserWindow, session, ipcMain }) : async () => import('electron'));
    this.startupTimeoutMs = startupTimeoutMs; this.stopTimeoutMs = stopTimeoutMs;
    if (!Number.isSafeInteger(eventLimit) || eventLimit < 1 || eventLimit > 10000) throw fail('Choose a recording event limit from 1 to 10000.');
    this.eventLimit = eventLimit;
    this.active = null; this.last = null; this.disposed = false; this.frames = new Set();
  }
  status() {
    const value = this.active || this.last;
    if (!value) return { recordingId: null, status: 'idle', tabId: null, outputPath: null,
      timelinePath: null, requestedAt: null, startedAt: null, stopRequestedAt: null,
      stoppedAt: null, durationMs: null, elapsedMs: 0, bytes: 0, error: null };
    return structuredClone({
      recordingId: value.id, status: value.status, tabId: value.tabId, outputPath: value.outputPath,
      timelinePath: value.timelinePath, partialPath: value.status === 'failed' && value.bytes ? value.partialPath : undefined,
      requestedAt: value.requestedAt, startedAt: value.startedAt || null, stopRequestedAt: value.stopRequestedAt || null,
      stoppedAt: value.stoppedAt || null, durationMs: value.durationMs,
      elapsedMs: value.elapsedMs ?? (value.startedMono === undefined ? 0 : rounded(performance.now() - value.startedMono)),
      bytes: value.bytes, stopReason: value.stopReason || null, error: value.error || null,
      ...(value.artifact ? { artifact: value.artifact } : {}),
      ...(value.timelineArtifact ? { timelineArtifact: value.timelineArtifact } : {}),
    });
  }
  changed() { this.emit('changed', this.status()); }
  frame({ filePath, atMs = 0, reviewAtMs } = {}) {
    if (this.disposed) return Promise.reject(fail('The browser recorder has closed.', 'BROWSER_RECORDING_CLOSED'));
    const work = { controller: new AbortController() }; this.frames.add(work);
    work.promise = decodeBrowserRecordingFrame({ filePath, atMs, reviewAtMs, runtime: this.runtime,
      signal: work.controller.signal, timeoutMs: this.startupTimeoutMs }).finally(() => this.frames.delete(work));
    return work.promise;
  }
  ensureStarting(record) {
    if (this.disposed) throw fail('The browser recorder has closed.', 'BROWSER_RECORDING_CLOSED');
    if (this.active !== record || record.contents.isDestroyed()) throw fail('The recorded browser tab has closed.', 'BROWSER_RECORDING_TAB_CLOSED');
  }
  async start({ tabId, webContents, outputPath, metadata = {}, durationMs = 60000, recordingId = randomUUID() } = {}) {
    if (this.disposed) throw fail('The browser recorder has closed.', 'BROWSER_RECORDING_CLOSED');
    if (this.active) throw fail('A browser-tab recording is already active.', 'BROWSER_RECORDING_ACTIVE');
    if (typeof tabId !== 'string' || !tabId || tabId.length > 200 || !webContents || webContents.isDestroyed())
      throw fail('Choose a current browser tab to record.', 'BROWSER_RECORDING_TAB_CLOSED');
    if (typeof recordingId !== 'string' || !/^[a-zA-Z0-9_.:-]{1,200}$/.test(recordingId)) throw fail('Choose a valid recording identity.');
    if (typeof outputPath !== 'string' || !path.isAbsolute(outputPath) || path.extname(outputPath).toLowerCase() !== '.webm')
      throw fail('Use an absolute .webm recording destination.');
    const record = {
      id: recordingId, tabId, contents: webContents, outputPath, timelinePath: outputPath + '.json',
      partialPath: outputPath + '.partial', durationMs: recordingDurationMs(durationMs), startMetadata: metadataOf(metadata),
      stopMetadata: [], requestedAt: timestamp(), requestedMono: performance.now(), status: 'starting',
      chunks: [], bytes: 0, hash: createHash('sha256'), writeTail: Promise.resolve(), timelineTail: Promise.resolve(),
      events: [], eventSequence: 0, eventsDropped: 0,
    };
    this.active = record; this.changed();
    record.startPromise = this.begin(record).catch(async cause => {
      await this.failRecord(record, cause);
      throw Object.assign(cause, { data: { recording: this.status() } });
    });
    return record.startPromise;
  }
  async begin(record) {
    await fs.mkdir(path.dirname(record.outputPath), { recursive: true }); this.ensureStarting(record);
    for (const file of [record.outputPath, record.timelinePath]) {
      try { await fs.stat(file); throw fail('The recording destination already exists: ' + file, 'BROWSER_RECORDING_EXISTS'); }
      catch (cause) { if (cause.code !== 'ENOENT') throw cause; }
    }
    this.ensureStarting(record);
    record.file = await fs.open(record.partialPath, 'wx', 0o600); record.partialOwned = true; this.ensureStarting(record);
    const electron = await this.runtime(); this.ensureStarting(record);
    record.ipcMain = electron.ipcMain;
    record.channel = 'blackice:tab-recording:' + record.id;
    record.mediaSession = electron.session.fromPartition('blackice-tab-recording-' + record.id, { cache: false });
    record.ipcMain.handle(record.channel, (event, message) => this.receive(record, event, message));
    record.helper = new electron.BrowserWindow({
      width: 320, height: 240, show: false, focusable: false, skipTaskbar: true,
      webPreferences: { session: record.mediaSession, sandbox: true, nodeIntegration: false, contextIsolation: true,
        backgroundThrottling: false, preload: fileURLToPath(new URL('./browser-recording-preload.cjs', import.meta.url)),
        additionalArguments: ['--blackice-recording-channel=' + record.channel] },
    });
    record.mediaSession.setDisplayMediaRequestHandler((request, callback) => {
      if (this.active !== record || record.helper.isDestroyed() || record.contents.isDestroyed()
          || request.frame !== record.helper.webContents.mainFrame || request.audioRequested) return callback(null);
      try { callback({ video: record.contents.mainFrame }); } catch { callback(null); }
    });
    record.onTargetClosed = () => { void this.finish(record, 'tab-closed').catch(() => {}); };
    record.onTargetCrashed = () => { void this.finish(record, 'tab-renderer-stopped').catch(() => {}); };
    record.onHelperCrashed = (_event, details) => {
      record.captureError = fail('The recording encoder stopped: ' + (details?.reason || 'renderer unavailable'));
      void this.finish(record, 'encoder-stopped').catch(() => {});
    };
    record.contents.once('destroyed', record.onTargetClosed);
    record.contents.on('render-process-gone', record.onTargetCrashed);
    record.helper.webContents.on('render-process-gone', record.onHelperCrashed);
    record.helper.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    await bounded(record.helper.loadFile(fileURLToPath(new URL('../public/browser-recording.html', import.meta.url))),
      this.startupTimeoutMs, 'The recording helper did not load.');
    this.ensureStarting(record);
    const began = await bounded(record.helper.webContents.executeJavaScript('window.blackiceTabRecorder.start()', true),
      this.startupTimeoutMs, 'The browser did not begin the requested tab recording.');
    this.ensureStarting(record);
    record.startedAt = began.startedAt; record.startedMono = performance.now(); record.mimeType = began.mimeType;
    record.settings = began.settings; record.status = 'recording';
    await this.writeTimeline(record);
    this.ensureStarting(record);
    record.timer = setTimeout(() => { void this.finish(record, 'duration-limit').catch(() => {}); }, record.durationMs);
    this.changed(); return this.status();
  }
  async receive(record, event, message) {
    if (this.active !== record || record.finalized || event.sender !== record.helper?.webContents || !plain(message))
      throw fail('This message does not belong to the active recording.');
    if (message.type === 'ended') {
      queueMicrotask(() => { void this.finish(record, 'tab-stream-ended').catch(() => {}); }); return true;
    }
    if (message.type === 'error') {
      record.captureError = fail(String(message.message || 'The recording encoder failed.').slice(0, 2000));
      queueMicrotask(() => { void this.finish(record, 'encoder-error').catch(() => {}); }); return true;
    }
    if (message.type !== 'chunk' || message.sequence !== record.chunks.length
        || !(message.data instanceof ArrayBuffer) || message.data.byteLength < 1 || message.data.byteLength > 16 * 1024 * 1024
        || !Number.isFinite(message.timecodeMs) || !Number.isFinite(message.rendererElapsedMs)
        || message.timecodeMs < 0 || message.rendererElapsedMs < 0) throw fail('The recording encoder returned an invalid chunk.');
    const bytes = Buffer.from(message.data);
    const chunk = { sequence: message.sequence, timecodeMs: message.timecodeMs, rendererElapsedMs: rounded(message.rendererElapsedMs),
      emittedAt: message.emittedAt, receivedAt: timestamp(), receivedElapsedMs: rounded(performance.now() - record.requestedMono), bytes: bytes.length };
    record.chunks.push(chunk);
    record.writeTail = record.writeTail.then(async () => {
      await record.file.writeFile(bytes); record.hash.update(bytes); record.bytes += bytes.length;
    });
    try { await record.writeTail; }
    catch (cause) { record.captureError = cause; throw cause; }
    return true;
  }
  async recordEvent(detail) {
    const record = this.active;
    if (!record || record.status !== 'recording' || record.finalized) return null;
    const event = { ...metadataOf(detail), sequence: ++record.eventSequence, at: timestamp(),
      elapsedMs: rounded(performance.now() - record.startedMono) };
    record.events.push(event);
    if (record.events.length > this.eventLimit) { record.events.shift(); record.eventsDropped++; }
    await this.writeTimeline(record);
    return structuredClone(event);
  }
  stop(metadata = {}) {
    const detail = metadataOf(metadata), record = this.active;
    if (!record) return Promise.resolve(this.status());
    record.stopMetadata.push(detail);
    return this.finish(record, 'requested');
  }
  finish(record, reason) {
    if (record.finishPromise) return record.finishPromise;
    record.stopRequestedAt ||= timestamp(); record.stopReason = reason;
    record.finishPromise = (async () => {
      try { await record.startPromise; } catch { return this.status(); }
      if (record.finalized) return this.status();
      clearTimeout(record.timer); record.status = 'stopping'; this.changed();
      const ended = await bounded(record.helper.webContents.executeJavaScript('window.blackiceTabRecorder.stop()'),
        this.stopTimeoutMs, 'The recording encoder did not finish before the stop deadline.');
      await bounded(record.writeTail, this.stopTimeoutMs, 'The recording file did not finish writing.');
      if (record.captureError) throw record.captureError;
      if (!record.bytes) throw fail('The recording produced no video data.');
      await record.file.sync(); await record.file.close(); record.file = null;
      // Linking is an atomic exclusive publication: an unrelated existing file is never replaced.
      await fs.link(record.partialPath, record.outputPath); await fs.unlink(record.partialPath);
      record.stoppedAt = ended.stoppedAt || timestamp();
      record.elapsedMs = rounded(performance.now() - record.startedMono);
      record.rendererElapsedMs = ended.rendererElapsedMs;
      record.artifact = { path: record.outputPath, bytes: record.bytes, sha256: record.hash.digest('hex'), mimeType: 'video/webm' };
      record.status = 'completed'; await this.writeTimeline(record);
      this.release(record); return this.status();
    })().catch(async cause => {
      await this.failRecord(record, cause);
      throw Object.assign(cause, { data: { recording: this.status() } });
    });
    return record.finishPromise;
  }
  writeTimeline(record) {
    const pending = record.timelineTail.then(() => this.persistTimeline(record));
    // Recover serialization only; the caller still receives the original failure.
    record.timelineTail = pending.catch(() => {});
    return pending;
  }
  async persistTimeline(record) {
    // A failed rewrite must not expose the hash of an older timeline.
    delete record.timelineArtifact;
    const value = { version: 1, recordingId: record.id, tabId: record.tabId, status: record.status,
      outputPath: record.outputPath, requestedAt: record.requestedAt, startedAt: record.startedAt || null,
      stopRequestedAt: record.stopRequestedAt || null, stoppedAt: record.stoppedAt || null, stopReason: record.stopReason || null,
      durationLimitMs: record.durationMs, elapsedMs: record.elapsedMs ?? null, rendererElapsedMs: record.rendererElapsedMs ?? null,
      mimeType: record.mimeType || null, videoSettings: record.settings || null,
      startMetadata: record.startMetadata, stopMetadata: record.stopMetadata, chunks: record.chunks,
      events: record.events, eventsDropped: record.eventsDropped, eventSequence: record.eventSequence,
      timing: { correlation: 'approximate', note: timingNote, utcFormat: 'ISO 8601', chunkClock: 'BlobEvent.timecode milliseconds',
        receivedElapsedClock: 'main-process performance.now() since start request' },
      artifact: record.artifact || null, error: record.error || null };
    const encoded = Buffer.from(JSON.stringify(value, null, 2) + '\n');
    if (!record.timelineCreated) {
      await fs.writeFile(record.timelinePath, encoded, { flag: 'wx', mode: 0o600 }); record.timelineCreated = true;
    } else {
      const temporary = record.timelinePath + '.' + randomUUID() + '.tmp';
      try { await fs.writeFile(temporary, encoded, { flag: 'wx', mode: 0o600 }); await fs.rename(temporary, record.timelinePath); }
      finally { await fs.unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
    }
    if (value.status === 'completed' || value.status === 'failed') {
      record.timelineArtifact = { path: record.timelinePath, bytes: encoded.length,
        sha256: createHash('sha256').update(encoded).digest('hex'), mimeType: 'application/json' };
    }
  }
  async failRecord(record, cause) {
    if (record.finalized) return;
    clearTimeout(record.timer); record.status = 'failed'; record.stoppedAt = timestamp();
    record.elapsedMs = record.startedMono === undefined ? 0 : rounded(performance.now() - record.startedMono);
    record.error = { code: cause.code || 'BROWSER_RECORDING_ERROR', message: String(cause.message || cause) };
    await record.writeTail.catch(() => {});
    try { await record.file?.close(); } catch {}
    record.file = null;
    if (record.partialOwned && !record.bytes) await fs.unlink(record.partialPath).catch(() => {});
    if (record.partialOwned || record.timelineCreated) {
      try { await this.writeTimeline(record); } catch (error) { record.error.timelineError = error.message; }
    }
    this.release(record);
  }
  release(record) {
    if (record.finalized) return;
    record.finalized = true; clearTimeout(record.timer);
    if (record.onTargetClosed) record.contents.off('destroyed', record.onTargetClosed);
    if (record.onTargetCrashed) record.contents.off('render-process-gone', record.onTargetCrashed);
    record.mediaSession?.setDisplayMediaRequestHandler(null);
    if (record.channel) record.ipcMain?.removeHandler(record.channel);
    if (record.helper && !record.helper.isDestroyed()) {
      record.helper.webContents.off('render-process-gone', record.onHelperCrashed);
      record.helper.destroy();
    }
    this.last = record; if (this.active === record) this.active = null; this.changed();
  }
  async dispose() {
    if (this.disposing) return this.disposing;
    this.disposed = true;
    const frames = [...this.frames];
    for (const work of frames) work.controller.abort();
    const stopping = this.active ? this.finish(this.active, 'app-disposal') : Promise.resolve(this.status());
    this.disposing = Promise.all([Promise.allSettled(frames.map(work => work.promise)), stopping]).then(([, result]) => result);
    return this.disposing;
  }
}
