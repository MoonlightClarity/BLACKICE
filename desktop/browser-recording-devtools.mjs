import path from 'node:path';
import { randomUUID } from 'node:crypto';

const fail = (message, code = 'BROWSER_RECORDING_ARGUMENTS', data) => Object.assign(new Error(message), { code, ...(data ? { data } : {}) });
const identity = value => typeof value === 'string' && /^[a-zA-Z0-9_.:-]{1,200}$/.test(value);
const activeStates = new Set(['starting', 'recording', 'stopping']);
const fields = {
  start: new Set(['requestId', 'action', 'operation', 'tabId', 'durationMs']),
  stop: new Set(['requestId', 'action', 'operation', 'recordingId']),
  status: new Set(['requestId', 'action', 'operation', 'recordingId']),
  frame: new Set(['requestId', 'action', 'operation', 'path', 'atMs']),
};

/** Explicit model-callable diagnostics. No recorder or output file exists until start. */
export function createBrowserRecordingDevtools({ getDriver, createRecorder, outputDirectory, makeId = randomUUID } = {}) {
  if (typeof getDriver !== 'function' || typeof createRecorder !== 'function' || typeof outputDirectory !== 'function')
    throw new TypeError('Browser recording needs the native browser, recorder factory and artifact directory.');
  let recorder = null, closed = false, starting = false, closePromise = null;
  const status = () => recorder ? structuredClone(recorder.status()) : { status: 'idle', recordingId: null };
  const cancelled = signal => { if (signal?.aborted) throw Object.assign(new Error('Recording action cancelled before dispatch.'), { code: 'ABORT_ERR', name: 'AbortError', commandDispatched: false }); };
  const metadata = (args, context) => ({
    requestId: args.requestId,
    ...(typeof context?.jobId === 'string' ? { jobId: context.jobId } : {}),
    tool: 'blackice_frontend', operation: args.operation, invokedAt: new Date().toISOString(),
  });
  const result = (operation, recording) => ({ action: 'recording', target: 'browser', operation, recording });
  async function execute(args = {}, { signal, receiptContext } = {}) {
    if (closed) throw fail('Browser recording diagnostics have closed.', 'BROWSER_RECORDING_CLOSED');
    cancelled(signal);
    if (!fields[args.operation] || Object.keys(args).some(key => !fields[args.operation].has(key)))
      throw fail('Use recording start, stop, status or frame with the corresponding tab, recording ID or WebM path. Omit frontend/main target and unrelated arguments.');
    if (!identity(args.requestId)) throw fail('Supply a stable request ID for this recording action.');
    if (args.operation === 'frame') {
      if (typeof args.path !== 'string' || !path.isAbsolute(args.path) || path.extname(args.path).toLowerCase() !== '.webm') throw fail('Use the absolute WebM path from the saved recording artifact.');
      const atMs = args.atMs ?? 0;
      if (!Number.isSafeInteger(atMs) || atMs < 0 || atMs > 300000) throw fail('Choose a video position from 0 to 300000 milliseconds.');
      recorder ||= createRecorder();
      const { imageUrl, ...frame } = await recorder.frame({ filePath: args.path, atMs });
      return { action: 'recording', target: 'browser', operation: 'frame', frame, imageUrl };
    }
    if (args.operation === 'start') {
      if (!identity(args.tabId)) throw fail('Choose an existing browser tab ID before recording.');
      const durationMs = args.durationMs ?? 60000;
      if (!Number.isSafeInteger(durationMs) || durationMs < 1000 || durationMs > 300000) throw fail('Record for 1000–300000 milliseconds; the default is 60000.');
      if (starting || activeStates.has(status().status)) throw fail('A browser recording is active. Inspect it or stop it by recordingId.', 'BROWSER_RECORDING_BUSY', { recording: status() });
      const driver = getDriver(), tab = driver?.tabs?.get(args.tabId);
      const contents = tab?.window?.webContents;
      if (!tab || !contents || tab.window.isDestroyed?.() || contents.isDestroyed?.())
        throw fail('Open the selected browser tab before starting its recording.', 'BROWSER_RECORDING_TAB_UNAVAILABLE');
      const directory = outputDirectory();
      if (typeof directory !== 'string' || !path.isAbsolute(directory)) throw fail('The recording output directory is unavailable.', 'BROWSER_RECORDING_STORAGE');
      const token = makeId();
      if (!identity(token)) throw fail('The recording artifact identity is invalid.', 'BROWSER_RECORDING_STORAGE');
      cancelled(signal);
      recorder ||= createRecorder();
      starting = true;
      try {
        const recording = await recorder.start({ tabId: tab.id, webContents: contents,
          outputPath: path.join(directory, 'browser-tab-' + token + '.webm'), durationMs,
          metadata: metadata(args, receiptContext) });
        if (recording.status === 'failed') throw fail(recording.error?.message || recording.error || 'The recording failed.', 'BROWSER_RECORDING_FAILED', { recording });
        return result('start', recording);
      } finally { starting = false; }
    }
    const current = status();
    if (args.recordingId !== undefined && (!identity(args.recordingId) || args.recordingId !== current.recordingId))
      throw fail('This recording ID is not current in this process. Inspect its saved receipt and artifact paths.', 'BROWSER_RECORDING_NOT_FOUND');
    if (args.operation === 'status') return result('status', current);
    if (!identity(args.recordingId)) throw fail('Stop the exact recordingId returned by start or status.');
    const recording = await recorder.stop(metadata(args, receiptContext));
    if (recording.status === 'failed') throw fail(recording.error?.message || recording.error || 'The recording failed.', 'BROWSER_RECORDING_FAILED', { recording });
    return result('stop', recording);
  }
  function close() {
    if (closePromise) return closePromise;
    closed = true;
    closePromise = Promise.resolve().then(() => recorder?.dispose());
    return closePromise;
  }
  return { execute, status, close };
}
