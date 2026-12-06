import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { ownsTab } from '../lib/browser-tab-selection.mjs';

const activeStates = new Set(['starting', 'recording', 'stopping']);
const identity = value => typeof value === 'string' && /^[a-zA-Z0-9_.:-]{1,200}$/.test(value);
const fileIdentity = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,119}$/.test(value);
const plain = value => value && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const fail = (message, code = 'BROWSER_RECORDING_ARGUMENTS', data) => Object.assign(new Error(message), { code, ...(data ? { data } : {}) });
const copy = value => structuredClone(value);
const errorInfo = error => ({ code: error.code || 'BROWSER_RECORDING_STORAGE', message: String(error.message || error) });
const fields = {
  start: ['tabId', 'durationMs'], stop: ['recordingId'], status: ['recordingId'],
  events: ['recordingId', 'after', 'limit'], frame: ['recordingId', 'atMs'], review: ['recordingId', 'eventSequence'], delete: ['recordingId'],
};
export const BROWSER_RECORDING_RETENTION = Object.freeze({ maxAgeMs: 86400000, maxRecords: 32, maxBytes: 256 * 1024 * 1024 });

const reviewableInputs = new Set(['click', 'hover', 'fill', 'type', 'select', 'press', 'scroll', 'upload', 'interaction',
  'navigate', 'back', 'forward', 'reload']);

// Correlate request and outcome from one call. A dropped edge or different call
// cannot supply the other side, even if its action and timing look similar.
function reviewInterval(events, eventSequence) {
  const selected = eventSequence === undefined
    ? events.findLast(event => reviewableInputs.has(event.action))
    : events.find(event => event.sequence === eventSequence);
  if (!selected || !reviewableInputs.has(selected.action))
    return { status: eventSequence === undefined ? 'no-recorded-input' : 'input-not-found' };
  const wanted = ['callId', 'jobId', 'requestId', 'operationId'].find(key => identity(selected[key]));
  if (!wanted) return { status: 'incomplete-input', eventSequence: selected.sequence };
  const sameCall = events.filter(event => event[wanted] === selected[wanted] && event.action === selected.action);
  const start = sameCall.find(event => event.phase === 'requested');
  const end = sameCall.find(event => event.phase === 'returned' || event.phase === 'error');
  if (!start || !end || end.sequence <= start.sequence || !Number.isFinite(start.elapsedMs) ||
      !Number.isFinite(end.elapsedMs) || start.elapsedMs < 0 || end.elapsedMs < start.elapsedMs)
    return { status: 'incomplete-input', eventSequence: selected.sequence };
  return { status: 'matched', action: start.action, requestSequence: start.sequence, outcomeSequence: end.sequence,
    outcomePhase: end.phase, ...(typeof end.success === 'boolean' ? { success: end.success } : {}),
    ...(identity(end.code) ? { code: end.code } : {}),
    requestMs: start.elapsedMs, outcomeMs: end.elapsedMs };
}

function savedOwner(owner) {
  if (owner == null) return null;
  if (!plain(owner) || !identity(owner.taskId) || !identity(owner.nodeId)) throw fail('The browser task identity is unavailable.', 'BROWSER_TAB_OWNERSHIP');
  return { taskId: owner.taskId, nodeId: owner.nodeId, ...(identity(owner.runId) ? { runId: owner.runId } : {}) };
}
function receiptMetadata(args, context) {
  const result = { tool: 'relay_browser', operation: args.operation };
  for (const key of ['tool', 'callId', 'operationId', 'requestId', 'jobId']) {
    const value = context?.[key] ?? (key === 'requestId' ? args.requestId : undefined);
    if (identity(value)) result[key] = value;
  }
  return result;
}
function actionEvent(value) {
  if (!plain(value) || !identity(value.action) || !identity(value.phase)) throw fail('A browser recording event needs an action and phase.');
  const event = { action: value.action, phase: value.phase };
  for (const key of ['tabId', 'code', 'callId', 'operationId', 'requestId', 'jobId']) if (identity(value[key])) event[key] = value[key];
  for (const key of ['success', 'actionDispatched', 'inputDispatched']) if (typeof value[key] === 'boolean') event[key] = value[key];
  return event;
}

/** Ordinary browser capture. The existing browser owner rules apply to both live
 * tabs and retained clips; no developer access or prior error is required. */
export function createBrowserRecordingService({ getDriver, createRecorder, outputDirectory,
  now = Date.now, makeId = randomUUID, retention = {} } = {}) {
  if (typeof getDriver !== 'function' || typeof createRecorder !== 'function' || typeof outputDirectory !== 'function')
    throw new TypeError('Browser recording needs its native driver, recorder factory and owned directory.');
  const policy = { ...BROWSER_RECORDING_RETENTION, ...retention };
  for (const key of ['maxAgeMs', 'maxRecords', 'maxBytes']) if (!Number.isSafeInteger(policy[key]) || policy[key] < 1)
    throw new TypeError('Recording retention limits must be positive integers.');
  const records = new Map(), active = new Map(), readers = new Set();
  // One bounded historical PNG. The recording and timeline are checked again
  // on every read, including a cache hit.
  let lastReview;
  const maxReviewImageChars = 4 * 1024 * 1024;
  let directory, indexPath, initializing, initialized = false, closed = false, closing, tail = Promise.resolve();
  const instant = () => new Date(now()).toISOString();
  const serial = operation => {
    const pending = tail.then(operation); tail = pending.catch(() => {}); return pending;
  };
  const paths = row => {
    const outputPath = path.join(directory, 'browser-tab-' + row.recordingId + '.webm');
    return { outputPath, timelinePath: outputPath + '.json', partialPath: outputPath + '.partial' };
  };
  const canRead = (row, owner) => ownsTab({ owner: row.owner }, owner);
  const isActive = row => active.has(row.recordingId);
  const describe = row => ({ ...copy(row.recording), recordingId: row.recordingId,
    expiresAt: row.expiresAt, ...(row.storageError ? { storageError: copy(row.storageError) } : {}) });
  function sync(row, recorder) {
    const wasActive = activeStates.has(row.recording.status);
    row.recording = copy(recorder.status());
    if (row.recording.recordingId !== row.recordingId) throw fail('The native recorder changed its capture identity.', 'BROWSER_RECORDING_IDENTITY');
    if (wasActive && !activeStates.has(row.recording.status)) {
      const stopped = Date.parse(row.recording.stoppedAt);
      row.expiresAt = new Date((Number.isFinite(stopped) ? stopped : now()) + policy.maxAgeMs).toISOString();
    }
    return describe(row);
  }
  async function persist() {
    await fs.mkdir(directory, { recursive: true });
    const temporary = indexPath + '.' + randomUUID() + '.tmp';
    let owned = false;
    try {
      const handle = await fs.open(temporary, 'wx', 0o600); owned = true;
      try { await handle.writeFile(JSON.stringify({ version: 1, records: [...records.values()] }, null, 2) + '\n'); await handle.sync(); }
      finally { await handle.close(); }
      await fs.rename(temporary, indexPath);
    } finally { if (owned) await fs.unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
  }
  async function regular(file, optional = false) {
    try {
      const stat = await fs.lstat(file);
      if (!stat.isFile() || stat.isSymbolicLink()) throw fail('A recording artifact is not a regular owned file.', 'BROWSER_RECORDING_STORAGE');
      return stat;
    } catch (error) { if (optional && error.code === 'ENOENT') return null; throw error; }
  }
  async function timeline(row, optional = false) {
    const file = paths(row).timelinePath;
    if (!await regular(file, optional)) return null;
    const bytes = await fs.readFile(file), descriptor = row.recording.timelineArtifact;
    if (!isActive(row) && descriptor && (bytes.length !== descriptor.bytes || createHash('sha256').update(bytes).digest('hex') !== descriptor.sha256))
      throw fail('The saved recording timeline no longer matches its artifact receipt.', 'BROWSER_RECORDING_ARTIFACT_CHANGED');
    const value = JSON.parse(bytes.toString('utf8'));
    if (value.version !== 1 || value.recordingId !== row.recordingId || value.tabId !== row.recording.tabId
      || value.outputPath !== paths(row).outputPath
      || value.artifact && (value.artifact.path !== paths(row).outputPath || !/^[a-f0-9]{64}$/.test(value.artifact.sha256 || '')
        || !Number.isSafeInteger(value.artifact.bytes) || value.artifact.bytes < 0))
      throw fail('The saved recording timeline has a different identity.', 'BROWSER_RECORDING_STORAGE');
    return { value, bytes };
  }
  async function initialize() {
    if (initializing) return initializing;
    initializing = (async () => {
      directory = outputDirectory();
      if (typeof directory !== 'string' || !path.isAbsolute(directory)) throw fail('The recording directory is unavailable.', 'BROWSER_RECORDING_STORAGE');
      indexPath = path.join(directory, 'index.json');
      if (!await regular(indexPath, true)) return;
      const index = JSON.parse(await fs.readFile(indexPath, 'utf8'));
      if (index.version !== 1 || !Array.isArray(index.records)) throw fail('The saved recording index needs repair.', 'BROWSER_RECORDING_STORAGE');
      for (const row of index.records) {
        if (!plain(row) || !fileIdentity(row.recordingId) || records.has(row.recordingId)
          || !plain(row.recording) || row.recording.recordingId !== row.recordingId || !identity(row.recording.tabId)
          || !['starting', 'recording', 'stopping', 'completed', 'failed'].includes(row.recording.status)
          || !Number.isFinite(Date.parse(row.createdAt)) || !Number.isFinite(Date.parse(row.expiresAt)))
          throw fail('The saved recording index contains an invalid entry.', 'BROWSER_RECORDING_STORAGE');
        row.owner = savedOwner(row.owner);
        const expected = paths(row);
        for (const key of ['outputPath', 'timelinePath', 'partialPath']) if (row.recording[key] && row.recording[key] !== expected[key])
          throw fail('The saved recording path does not belong to this capture.', 'BROWSER_RECORDING_STORAGE');
        for (const [key, filename] of [['artifact', expected.outputPath], ['timelineArtifact', expected.timelinePath]]) {
          const item = row.recording[key];
          if (item && (item.path !== filename || !/^[a-f0-9]{64}$/.test(item.sha256 || '') || !Number.isSafeInteger(item.bytes) || item.bytes < 0))
            throw fail('The saved recording artifact needs repair.', 'BROWSER_RECORDING_STORAGE');
        }
        records.set(row.recordingId, row);
      }
      let changed = false;
      for (const row of records.values()) if (activeStates.has(row.recording.status)) {
        const saved = await timeline(row, true), value = saved?.value;
        if (value && ['completed', 'failed'].includes(value.status)) {
          row.recording = { ...row.recording, status: value.status, stoppedAt: value.stoppedAt,
            stopReason: value.stopReason, elapsedMs: value.elapsedMs, error: value.error,
            ...(value.artifact ? { artifact: value.artifact, bytes: value.artifact.bytes } : {}),
            timelineArtifact: { path: paths(row).timelinePath, bytes: saved.bytes.length,
              sha256: createHash('sha256').update(saved.bytes).digest('hex'), mimeType: 'application/json' } };
          if (Number.isFinite(Date.parse(value.stoppedAt))) row.expiresAt = new Date(Date.parse(value.stoppedAt) + policy.maxAgeMs).toISOString();
        } else {
          const partial = await regular(expectedPartial(row), true);
          row.recording = { ...row.recording, status: 'failed', stoppedAt: instant(), stopReason: 'process-ended',
            error: row.recording.error || { code: 'BROWSER_RECORDING_INTERRUPTED', message: 'The previous process ended before this capture finalized.' },
            ...(partial?.size ? { partialPath: expectedPartial(row), bytes: partial.size } : {}) };
          delete row.recording.timelineArtifact;
        }
        changed = true;
      }
      if (changed) await persist();
    })().then(() => { initialized = true; });
    return initializing;
  }
  const expectedPartial = row => paths(row).partialPath;
  async function bytesFor(row) {
    let bytes = 0;
    for (const filename of Object.values(paths(row))) bytes += (await regular(filename, true))?.size || 0;
    return bytes;
  }
  async function remove(row) {
    if (lastReview?.recordingId === row.recordingId) lastReview = null;
    for (const filename of Object.values(paths(row))) if (await regular(filename, true)) await fs.unlink(filename);
    records.delete(row.recordingId); await persist();
  }
  async function prune(protectId) {
    for (const row of [...records.values()]) if (!isActive(row) && Date.parse(row.expiresAt) <= now()) await remove(row);
    const completed = [...records.values()].filter(row => !isActive(row)).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
    const sizes = new Map(await Promise.all(completed.map(async row => [row.recordingId, await bytesFor(row)])));
    let bytes = [...sizes.values()].reduce((sum, value) => sum + value, 0), count = completed.length;
    const newest = [...completed].reverse().find(row => row.recording.artifact || row.recording.partialPath) || completed.at(-1);
    for (const row of completed) {
      if (count <= policy.maxRecords && bytes <= policy.maxBytes) break;
      if (row === newest || row.recordingId === protectId) continue;
      await remove(row); count--; bytes -= sizes.get(row.recordingId);
    }
    return { ...policy, completedRecords: count, completedBytes: bytes,
      activeRecords: active.size, overBudget: count > policy.maxRecords || bytes > policy.maxBytes,
      note: 'Active captures and the newest usable result are protected. Completed captures expire after 24 hours by default; temporary-data cleanup also removes them.' };
  }
  function requireRecord(id, owner) {
    if (!identity(id)) throw fail('Choose the recordingId returned by the browser.');
    const row = records.get(id);
    if (!row || !canRead(row, owner)) throw fail('This recording is unavailable to the current browser task or has expired.', 'BROWSER_RECORDING_NOT_FOUND');
    return row;
  }
  function currentTarget({ driver, tab, contents, owner }) {
    return getDriver() === driver && driver.tabs?.get(tab.id) === tab && ownsTab(tab, owner)
      && !tab.closing && tab.purpose !== 'chat-mode' && !tab.providerKeyProtected && !tab.protectedContent
      && tab.window?.webContents === contents && !tab.window.isDestroyed?.() && !contents.isDestroyed?.();
  }
  function unwatch(value) {
    value.recorder.off('changed', value.changed);
    value.driver.off?.('changed', value.targetChanged);
    active.delete(value.row.recordingId);
  }
  function watch(row, recorder, target) {
    const value = { row, recorder, driver: target.driver, revoked: false };
    const changed = () => {
      void serial(async () => {
        if (!records.has(row.recordingId) || active.get(row.recordingId) !== value) return;
        sync(row, recorder);
        if (!activeStates.has(row.recording.status)) {
          unwatch(value); await recorder.dispose();
        }
        await persist(); await prune(row.recordingId);
      }).catch(error => { row.storageError = errorInfo(error); });
    };
    const targetChanged = () => {
      if (value.revoked || active.get(row.recordingId) !== value
          || !activeStates.has(recorder.status().status) || currentTarget(target)) return;
      value.revoked = true;
      // Ownership changes retain the same WebContents. Stop immediately on the
      // driver's synchronous notification, before queued persistence or new input.
      // Disposing a starting helper also trips the recorder's existing startup guards.
      const work = [];
      try {
        const starting = recorder.status().status === 'starting';
        work.push(recorder.stop({ tool: 'relay_browser', reason: 'capture-target-changed', invokedAt: instant() }));
        if (starting) work.push(recorder.dispose());
      } catch (error) { work.push(Promise.reject(error)); }
      void Promise.allSettled(work).then(results => {
        const failed = results.find(result => result.status === 'rejected');
        if (failed && !recorder.status().error) row.storageError = errorInfo(failed.reason);
        changed();
      });
    };
    Object.assign(value, { changed, targetChanged });
    active.set(row.recordingId, value);
    recorder.on('changed', changed); target.driver.on?.('changed', targetChanged);
  }
  function validate(args) {
    if (!plain(args) || args.action !== 'recording' || !fields[args.operation]) throw fail('Choose browser recording start, stop, status, events, frame, review or delete.');
    const allowed = new Set(['action', 'operation', 'browser', 'requestId', ...fields[args.operation]]);
    if (Object.keys(args).some(key => !allowed.has(key)) || args.browser && args.browser !== 'relay')
      throw fail('Use the fields for the chosen recording operation; arbitrary paths and page input are not accepted.');
  }
  async function execute(args, { owner = null, signal, receiptContext } = {}) {
    validate(args);
    if (closed) throw fail('The browser recording service has closed.', 'BROWSER_RECORDING_CLOSED');
    return serial(async () => {
      if (closed) throw fail('The browser recording service has closed.', 'BROWSER_RECORDING_CLOSED');
      if (signal?.aborted) throw Object.assign(fail('Recording was cancelled before dispatch.', 'ABORT_ERR'), { actionDispatched: false });
      await initialize();
      const policyState = await prune();
      const envelope = (operation, row, extra = {}, retained = policyState) => ({
        action: 'recording', operation, ...(row ? { recording: describe(row) } : {}), ...extra, retention: retained,
      });
      if (args.operation === 'start') {
        if (!identity(args.tabId)) throw fail('Start recording with an explicit current tabId.');
        const durationMs = args.durationMs ?? 60000;
        if (!Number.isSafeInteger(durationMs) || durationMs < 1000 || durationMs > 300000) throw fail('Record for 1000–300000 milliseconds; the default is 60000.');
        const driver = getDriver(), tab = driver?.tabs?.get(args.tabId), contents = tab?.window?.webContents;
        if (!tab || !ownsTab(tab, owner)) throw fail('Choose a tab owned by this browser task.', 'BROWSER_TAB_OWNERSHIP');
        if (tab.purpose === 'chat-mode' || tab.providerKeyProtected || tab.protectedContent)
          throw fail('This reserved browser page is masked for tools and cannot be recorded.', 'BROWSER_HUMAN_CHAT_RESERVED');
        if (tab.closing || !contents || tab.window.isDestroyed?.() || contents.isDestroyed?.())
          throw fail('Open the selected browser tab before recording it.', 'BROWSER_RECORDING_TAB_UNAVAILABLE');
        const existing = [...active.values()].find(value => value.row.recording.tabId === args.tabId);
        if (existing) throw fail('This tab already has an active recording.', 'BROWSER_RECORDING_ACTIVE',
          canRead(existing.row, owner) ? { recording: sync(existing.row, existing.recorder) } : undefined);
        const id = makeId();
        if (!fileIdentity(id) || records.has(id)) throw fail('The new recording identity is unavailable.', 'BROWSER_RECORDING_STORAGE');
        const createdAt = instant(), row = { recordingId: id, owner: savedOwner(owner), createdAt,
          expiresAt: new Date(now() + policy.maxAgeMs).toISOString(),
          recording: { recordingId: id, tabId: args.tabId, status: 'starting', requestedAt: createdAt, durationMs, bytes: 0, error: null } };
        row.recording = { ...row.recording, ...paths(row) }; delete row.recording.partialPath;
        records.set(id, row);
        try { await persist(); } catch (error) { records.delete(id); throw error; }
        const target = { driver, tab, contents, owner: owner ? copy(owner) : null };
        let recorder;
        try {
          if (!currentTarget(target)) throw fail('The recording target changed before capture began.', 'BROWSER_RECORDING_TARGET_CHANGED');
          recorder = createRecorder(); watch(row, recorder, target);
          await recorder.start({ recordingId: id, tabId: args.tabId, webContents: contents,
            outputPath: paths(row).outputPath, durationMs,
            metadata: { ...receiptMetadata(args, receiptContext), owner: row.owner, expiresAt: row.expiresAt, invokedAt: createdAt } });
          sync(row, recorder); await persist();
          return envelope('start', row, {}, await prune(id));
        } catch (error) {
          if (recorder?.status().recordingId === id) sync(row, recorder);
          else row.recording = { ...row.recording, status: 'failed', error: errorInfo(error), stoppedAt: instant() };
          if (recorder && !activeStates.has(row.recording.status)) {
            const value = active.get(id); if (value) unwatch(value);
            await recorder.dispose().catch(cleanup => { row.storageError = errorInfo(cleanup); });
          }
          try { await persist(); } catch (storage) { row.storageError = errorInfo(storage); }
          error.data = { ...(error.data || {}), recording: describe(row) }; throw error;
        }
      }
      if (args.operation === 'status' && args.recordingId === undefined) {
        for (const value of active.values()) sync(value.row, value.recorder);
        return envelope('status', null, { recordings: [...records.values()].filter(row => canRead(row, owner)).map(describe) });
      }
      const row = requireRecord(args.recordingId, owner), running = active.get(row.recordingId);
      if (running) sync(row, running.recorder);
      if (args.operation === 'status') return envelope('status', row);
      if (args.operation === 'stop') {
        if (running) {
          try { await running.recorder.stop({ ...receiptMetadata(args, receiptContext), invokedAt: instant() }); }
          catch (error) { sync(row, running.recorder); await persist().catch(storage => { row.storageError = errorInfo(storage); }); error.data = { ...(error.data || {}), recording: describe(row) }; throw error; }
          sync(row, running.recorder); unwatch(running);
          await running.recorder.dispose(); await persist();
        }
        if (row.recording.status === 'failed') throw fail(row.recording.error?.message || 'This recording failed.', row.recording.error?.code || 'BROWSER_RECORDING_FAILED', { recording: describe(row) });
        return envelope('stop', row, {}, await prune(row.recordingId));
      }
      if (args.operation === 'delete') {
        if (running) throw fail('Stop this active recording before deleting it.', 'BROWSER_RECORDING_ACTIVE');
        await remove(row);
        return envelope('delete', null, { recordingId: row.recordingId, deleted: true }, await prune());
      }
      if (args.operation === 'events') {
        const after = args.after ?? 0, limit = args.limit ?? 100;
        if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 256)
          throw fail('Choose a nonnegative event cursor and a limit from 1 to 256.');
        const saved = await timeline(row, true);
        const all = (saved?.value.events || []).map(event => ({ ...actionEvent(event),
          sequence: event.sequence, at: event.at, elapsedMs: event.elapsedMs }));
        const events = all.filter(event => event.sequence > after).slice(0, limit), nextAfter = events.at(-1)?.sequence ?? after;
        return envelope('events', row, { events, nextAfter, hasMore: all.some(event => event.sequence > nextAfter),
          dropped: saved?.value.eventsDropped || 0,
          timing: saved?.value.timing || { correlation: 'approximate' } });
      }
      let review;
      if (args.operation === 'review') {
        if (args.eventSequence !== undefined && (!Number.isSafeInteger(args.eventSequence) || args.eventSequence < 1))
          throw fail('Select a positive recording event sequence.');
        if (row.recording.status === 'failed') throw fail(row.recording.error?.message || 'The recording failed.',
          row.recording.error?.code || 'BROWSER_RECORDING_FAILED', { recording: describe(row) });
        const saved = await timeline(row);
        const interval = reviewInterval(saved.value.events || [], args.eventSequence);
        const basis = { interval, timing: 'Recording-relative request and outcome times. Pixel changes alone do not confirm an external effect.' };
        if (running) return envelope('review', row, { review: { ...basis, status: 'recording-in-progress',
          hint: 'Continue using the live page while capture runs. After the action, stop the recording to review immediately or let its bounded duration finish.',
          stopCall: { action: 'recording', operation: 'stop', recordingId: row.recordingId } } });
        if (interval.status !== 'matched') return envelope('review', row, { review: { ...basis, status: interval.status,
          hint: 'Inspect the recording events for an action captured with its request and outcome.' } });
        review = basis;
      }
      const atMs = review ? Math.max(0, Math.floor(review.interval.requestMs) - 150) : (args.atMs ?? 0);
      if (!Number.isSafeInteger(atMs) || atMs < 0 || (!review && atMs > 300000)) throw fail('Choose a playback position from 0 to 300000 milliseconds.');
      if (running || !row.recording.artifact) throw fail('Stop and finalize this recording before reading its frames.', 'BROWSER_RECORDING_NOT_FINALIZED', { recording: describe(row) });
      const file = paths(row).outputPath, stat = await regular(file), bytes = await fs.readFile(file);
      if (stat.size !== row.recording.artifact.bytes || createHash('sha256').update(bytes).digest('hex') !== row.recording.artifact.sha256) {
        if (lastReview?.recordingId === row.recordingId) lastReview = null;
        throw fail('The saved recording no longer matches its artifact receipt.', 'BROWSER_RECORDING_ARTIFACT_CHANGED');
      }
      const reviewKey = review && row.recording.timelineArtifact && JSON.stringify([row.recordingId, row.recording.artifact.sha256,
        row.recording.timelineArtifact.sha256, review.interval.requestSequence, review.interval.outcomeSequence]);
      if (reviewKey && lastReview?.key === reviewKey) return envelope('review', row, { imageUrl: lastReview.imageUrl,
        review: { ...copy(lastReview.review), reusedFrames: true,
          hint: 'These are the same verified recording samples. For a closer view, use the detailCall on the relevant panel.' } });
      const decoder = createRecorder(); readers.add(decoder);
      let frameError, completedReview;
      try {
        const reviewAtMs = review && [atMs, Math.round((review.interval.requestMs + review.interval.outcomeMs) / 2),
          Math.ceil(review.interval.outcomeMs) + 150, Math.ceil(review.interval.outcomeMs) + 900];
        const { imageUrl, ...frame } = await decoder.frame({ filePath: file, atMs, ...(review ? { reviewAtMs } : {}) });
        if (review) {
          if (!Array.isArray(frame.positions) || !frame.positions.length || frame.positions.length > 4 ||
              !frame.positions.every(position => Number.isFinite(position.actualTimeMs)))
            throw fail('The decoder did not return the historical recording positions.', 'BROWSER_RECORDING_DECODE_FAILED');
          const before = frame.positions[0], after = frame.positions.at(-1);
          if (after.actualTimeMs <= before.actualTimeMs || after.actualTimeMs < review.interval.outcomeMs)
            return envelope('review', row, { review: { ...review, status: 'clip-does-not-cover-outcome', positions: frame.positions } });
          const positions = frame.positions.map(position => ({ ...position,
            ...(Number.isSafeInteger(position.actualTimeMs) && position.actualTimeMs >= 0 && position.actualTimeMs <= 300000
              ? { detailCall: { action: 'recording', operation: 'frame', recordingId: row.recordingId, atMs: position.actualTimeMs } } : {}) }));
          completedReview = { imageUrl, review: { ...review, status: 'reviewed', frame: { ...frame, positions },
            coverage: after.actualTimeMs < reviewAtMs.at(-1) ? 'ends-before-later-sample' : 'full-sample-window',
            hint: 'Read samples in time order. If a detail is unclear or conflicts with the requested value, use the relevant panel’s detailCall for a full-resolution frame. Other page activity may be visible. Use current page evidence for further input.' } };
        } else return envelope('frame', row, { imageUrl, frame });
      } catch (error) { frameError = error; throw error; }
      finally {
        readers.delete(decoder);
        try { await decoder.dispose(); } catch (cleanup) {
          if (frameError) throw new AggregateError([frameError, cleanup], 'Recording frame decoding and cleanup failed.');
          throw cleanup;
        }
      }
      lastReview = !closed && reviewKey && completedReview.imageUrl.length <= maxReviewImageChars
        ? { key: reviewKey, recordingId: row.recordingId, imageUrl: completedReview.imageUrl, review: copy(completedReview.review) } : null;
      return envelope('review', row, completedReview);
    });
  }
  function recordEvent(value, { owner = null } = {}) {
    if (!active.size || value?.action === 'recording') return Promise.resolve({ recorded: 0 });
    return serial(async () => {
      const event = actionEvent(value);
      let recorded = 0;
      for (const { row, recorder, revoked } of active.values()) {
        if (revoked || event.tabId !== row.recording.tabId || !canRead(row, owner) || recorder.status().status !== 'recording') continue;
        if (await recorder.recordEvent(event)) recorded++;
      }
      return { recorded };
    });
  }
  function close() {
    if (closing) return closing;
    closed = true;
    lastReview = null;
    for (const decoder of readers) void decoder.dispose().catch(() => {});
    closing = serial(async () => {
      const errors = [];
      for (const value of [...active.values()]) {
        const { row, recorder } = value; unwatch(value);
        try { await recorder.dispose(); } catch (error) { errors.push(error); }
        try { sync(row, recorder); } catch (error) { errors.push(error); }
      }
      if (initialized && directory && records.size) {
        try { await persist(); await prune(); } catch (error) { errors.push(error); }
      }
      if (errors.length === 1) throw errors[0];
      if (errors.length) throw new AggregateError(errors, 'Browser recording shutdown failed.');
    });
    return closing;
  }
  return { execute, recordEvent, close };
}
