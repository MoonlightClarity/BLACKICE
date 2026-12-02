import { uiRegistry, prepareUIExpression } from './frontend-ui-controls.mjs';
import { captureHiddenPage, waitForNativeFrame } from './browser-capture.mjs';
import { Session } from 'node:inspector';
import { performance, monitorEventLoopDelay } from 'node:perf_hooks';

const DEFAULT_EVENT_LIMIT = 1000;
const DEFAULT_EVENT_BYTES = 8 * 1024 * 1024;

// Snapshot and screenshot readers share temporary render demand. The last reader
// restores the owner's setting, even when another reader is cancelled first.
const frontendRenderReaders = new WeakMap();
function acquireFrontendRendering(contents) {
  let entry = frontendRenderReaders.get(contents);
  if (!entry) {
    const throttled = contents.getBackgroundThrottling();
    if (throttled) contents.setBackgroundThrottling(false);
    entry = { readers: 0, throttled };
    frontendRenderReaders.set(contents, entry);
  }
  entry.readers++;
  let released = false;
  return { throttled: entry.throttled, release() {
    if (released) return;
    released = true;
    if (--entry.readers) return;
    frontendRenderReaders.delete(contents);
    if (entry.throttled && !contents.isDestroyed()) contents.setBackgroundThrottling(true);
  } };
}

function failure(message, code) {
  return Object.assign(new Error(message), { code });
}

function limit(value, fallback, name) {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < 0) throw new TypeError(`${name} must be a nonnegative safe integer.`);
  return value;
}

function screenshotPreview(image, original) {
  if (![original.width, original.height].every(value => Number.isSafeInteger(value) && value > 0)) {
    throw failure('The captured screenshot has invalid dimensions.', 'FRONTEND_PREVIEW_DIMENSIONS');
  }
  const scale = Math.min(1, 1600 / original.width, 1000 / original.height);
  let width = Math.max(1, Math.round(original.width * scale));
  let height = Math.max(1, Math.round(original.height * scale));
  for (let attempt = 0; attempt < 4; attempt++) {
    const preview = image.resize({ width, height, quality: 'best' });
    if (preview.isEmpty?.()) throw failure('Screenshot preview resizing returned an empty image.', 'FRONTEND_PREVIEW_EMPTY');
    const bytes = preview.toJPEG(80), size = preview.getSize();
    if (bytes.length && bytes.length <= 1024 * 1024) return {
      mimeType: 'image/jpeg', ...size, originalWidth: original.width, originalHeight: original.height,
      imageUrl: 'data:image/jpeg;base64,' + bytes.toString('base64'),
    };
    width = Math.max(1, Math.floor(width * 0.75));
    height = Math.max(1, Math.floor(height * 0.75));
  }
  throw failure('The screenshot preview could not fit its byte budget. The original capture is retained.', 'FRONTEND_PREVIEW_TOO_LARGE');
}

function snapshotExpression(options = {}) {
  const settings = {
    textLimit: limit(options.textLimit, 50000, 'snapshotOptions.textLimit'),
    controlLimit: limit(options.controlLimit, 500, 'snapshotOptions.controlLimit'),
  };
  return `(${function snapshot({ textLimit, controlLimit }, registry) {
    const sensitive = node => node.type === 'password' || /(?:password|one-time-code)/i.test(node.autocomplete || '');
    const secrets = [...document.querySelectorAll('input,textarea')].filter(sensitive).flatMap(node => [node.value, node.textContent]).filter(value => typeof value === 'string' && value.length);
    const redact = value => secrets.reduce((text, secret) => text.split(secret).join('[redacted]'), String(value || ''));
    const bodyText = redact(document.body?.innerText || '');
    const nodes = [...document.querySelectorAll('button,input,select,textarea,a[href],summary,[role="button"],[role="tab"]')];
    const controls = nodes.slice(0, controlLimit).map(node => {
      const box = node.getBoundingClientRect(), style = getComputedStyle(node);
      let visible = Boolean(box.width && box.height), nativeVisibility = false;
      if (typeof node.checkVisibility === 'function') {
        try {
          visible = visible && node.checkVisibility({ opacityProperty: true, visibilityProperty: true,
            checkOpacity: true, checkVisibilityCSS: true, contentVisibilityAuto: true });
          nativeVisibility = true;
        } catch { /* Older renderers can still use the explicit DOM/style fallback. */ }
      }
      if (!nativeVisibility) visible = visible && !['hidden', 'collapse'].includes(style.visibility);
      for (let ancestor = node; visible && ancestor; ancestor = ancestor.parentElement) {
        if (ancestor !== node && ancestor.tagName === 'DETAILS' && !ancestor.open) {
          const summary = [...ancestor.children].find(child => child.tagName === 'SUMMARY');
          if (!summary?.contains(node)) { visible = false; break; }
        }
        if (!nativeVisibility) {
          const ancestorStyle = ancestor === node ? style : getComputedStyle(ancestor);
          if (ancestorStyle.display === 'none' || Number.parseFloat(ancestorStyle.opacity) === 0 ||
            ancestor !== node && ancestorStyle.contentVisibility === 'hidden') visible = false;
        }
      }
      return {
        ref: registry.ref(node), tag: node.tagName.toLowerCase(), id: node.id || null, name: node.getAttribute('name'),
        type: node.getAttribute('type'), role: node.getAttribute('role'),
        ariaLabel: node.getAttribute('aria-label'), title: node.getAttribute('title'),
        text: sensitive(node) ? '[redacted]' : redact(node.innerText || node.textContent || ''),
        value: 'value' in node ? (sensitive(node) ? '[redacted]' : redact(node.value)) : undefined,
        checked: 'checked' in node ? node.checked : undefined,
        disabled: 'disabled' in node ? node.disabled : undefined,
        ariaSelected: node.getAttribute('aria-selected'), ariaExpanded: node.getAttribute('aria-expanded'),
        href: node.getAttribute('href'),
        visible,
        // Viewport intersection is separate from rendering visibility; it does
        // not claim that another element cannot cover this control.
        inViewport: Boolean(visible && box.right > 0 && box.bottom > 0 && box.left < innerWidth && box.top < innerHeight),
        rect: { x: box.x, y: box.y, width: box.width, height: box.height },
      };
    });
    return {
      documentId: registry.documentId, url: location.href, title: document.title, readyState: document.readyState,
      visibilityState: document.visibilityState,
      viewport: { width: innerWidth, height: innerHeight, devicePixelRatio, scrollX, scrollY },
      text: bodyText.slice(0, textLimit), textCharacters: bodyText.length, textTruncated: bodyText.length > textLimit,
      controls, controlCount: nodes.length, controlsTruncated: nodes.length > controlLimit,
    };
  }.toString()})(${JSON.stringify(settings)}, (${uiRegistry.toString()})())`;
}

/** Native owner developer access. Authorization and durable execution belong to the caller. */
export function createFrontendDevtools({ getWindow, getAppMetrics, browserRecording, inspectorSessionFactory = () => new Session() } = {}) {
  if (typeof getWindow !== 'function') throw new TypeError('Frontend developer access needs getWindow.');
  if (typeof inspectorSessionFactory !== 'function') throw new TypeError('inspectorSessionFactory must be a function.');

  let closed = false, frontend = null, main = null, uiInteractionActive = false;
  let eventLimit = DEFAULT_EVENT_LIMIT, eventByteLimit = DEFAULT_EVENT_BYTES, eventBytes = 0, sequence = 0;
  const events = [], overflow = { totalDropped: 0, frontend: 0, main: 0, lastDroppedSequence: 0, serializationErrors: 0 };
  let lastSerializationError = null;
  const closeController = new AbortController();
  const startedAt = new Date().toISOString(), started = performance.now();
  const initialCpu = process.cpuUsage(), initialElu = performance.eventLoopUtilization();
  const delay = monitorEventLoopDelay({ resolution: 20 });
  delay.enable();

  function discardOldest() {
    const entry = events.shift();
    if (!entry) return;
    eventBytes -= entry.bytes;
    overflow.totalDropped++;
    overflow[entry.value.target]++;
    overflow.lastDroppedSequence = entry.value.sequence;
  }

  function trimEvents() {
    while (events.length > eventLimit || eventBytes > eventByteLimit) discardOldest();
  }

  function record(target, method, params, extra = {}) {
    const value = { sequence: ++sequence, at: new Date().toISOString(), target, method, params, ...extra };
    try {
      // CDP and Inspector notifications are protocol JSON. A byte budget keeps
      // tracing/console payloads from making the diagnostic itself unbounded.
      const bytes = Buffer.byteLength(JSON.stringify(value));
      events.push({ value, bytes });
      eventBytes += bytes;
      trimEvents();
    } catch (error) {
      overflow.totalDropped++;
      overflow[target]++;
      overflow.lastDroppedSequence = value.sequence;
      overflow.serializationErrors++;
      lastSerializationError = String(error.message || error);
    }
  }

  function ensureOpen() {
    if (closed) throw failure('Frontend developer access is closed.', 'FRONTEND_DEVTOOLS_CLOSED');
  }

  function windowOf({ required = true } = {}) {
    const window = getWindow();
    const usable = window && !window.isDestroyed?.() && window.webContents && !window.webContents.isDestroyed?.();
    if (!usable && required) throw failure('The BLACKICE frontend window is unavailable.', 'FRONTEND_WINDOW_UNAVAILABLE');
    return usable ? window : null;
  }

  function metadata(target, window = null) {
    if (target === 'main') return { target, processId: process.pid, processRole: 'electron-main' };
    const contents = (window || windowOf()).webContents;
    return { target, processId: contents.getOSProcessId?.() ?? null, processRole: 'renderer', webContentsId: contents.id };
  }

  function releaseFrontend() {
    const entry = frontend;
    frontend = null;
    if (!entry) return;
    entry.debugger.removeListener('message', entry.onMessage);
    entry.debugger.removeListener('detach', entry.onDetach);
    entry.contents.removeListener?.('destroyed', entry.onDestroyed);
    if (entry.owned && !entry.contents.isDestroyed?.() && entry.debugger.isAttached()) entry.debugger.detach();
  }

  function frontendDebugger(window) {
    const contents = window.webContents;
    if (frontend?.contents !== contents) releaseFrontend();
    if (!frontend) {
      const debug = contents.debugger;
      if (!debug) throw failure('This webContents does not expose the native debugger.', 'FRONTEND_DEBUGGER_UNAVAILABLE');
      const entry = { contents, debugger: debug, owned: false };
      entry.onMessage = (_event, method, params, sessionId) => record('frontend', method, params, {
        webContentsId: contents.id, ...(sessionId ? { sessionId } : {}),
      });
      entry.onDetach = (_event, reason) => {
        entry.owned = false;
        record('frontend', 'Debugger.detached', { reason }, { webContentsId: contents.id });
      };
      entry.onDestroyed = () => {
        // Chromium has already destroyed this target. Release listeners without
        // invoking methods on a now-invalid native debugger wrapper.
        entry.owned = false;
        if (frontend === entry) releaseFrontend();
      };
      debug.on('message', entry.onMessage);
      debug.on('detach', entry.onDetach);
      contents.on?.('destroyed', entry.onDestroyed);
      frontend = entry;
    }
    if (!frontend.debugger.isAttached()) {
      // Electron's debugger is attached once, not once per command. In
      // particular, Profiler.start/stop and tracing can span durable jobs.
      frontend.debugger.attach('1.3');
      frontend.owned = true;
    }
    return frontend.debugger;
  }

  function mainInspector() {
    if (main) return main.session;
    const session = inspectorSessionFactory();
    const onNotification = notification => record('main', notification.method, notification.params, { processId: process.pid });
    session.on('inspectorNotification', onNotification);
    try { session.connect(); }
    catch (error) { session.removeListener('inspectorNotification', onNotification); throw error; }
    main = { session, onNotification };
    return session;
  }

  async function dispatched(operation, { signal, target, method }) {
    const signals = [signal, closeController.signal].filter(Boolean);
    let didDispatch = false, listener;
    const cancelled = () => Object.assign(new Error(didDispatch
      ? 'Caller stopped waiting after dispatch; the command may still be executing.'
      : 'Command cancelled before dispatch.'), {
      name: 'AbortError', code: 'ABORT_ERR', target, method,
      commandDispatched: didDispatch, executionMayContinue: didDispatch,
    });
    if (signals.some(item => item.aborted)) throw cancelled();
    const stopped = new Promise((_, reject) => {
      listener = () => reject(cancelled());
      for (const item of signals) item.addEventListener('abort', listener, { once: true });
    });
    try {
      if (signals.some(item => item.aborted)) throw cancelled();
      didDispatch = true;
      let pending;
      try { pending = Promise.resolve(operation()); }
      catch (error) { pending = Promise.reject(error); }
      return await Promise.race([pending, stopped]);
    } finally {
      for (const item of signals) item.removeEventListener('abort', listener);
    }
  }

  async function command(target, method, params, sessionId, signal) {
    if (typeof method !== 'string' || !method) throw new TypeError('CDP method must be a nonempty string.');
    if (target === 'main' && sessionId !== undefined) {
      throw failure('Node inspector.Session has no out-of-band CDP sessionId transport. Pass the native Node inspector method and its parameters directly.', 'MAIN_INSPECTOR_SESSION_ROUTING_UNAVAILABLE');
    }
    if (signal?.aborted || closeController.signal.aborted) {
      return dispatched(() => {}, { signal, target, method });
    }
    const window = target === 'frontend' ? windowOf() : null;
    const identity = metadata(target, window);
    const transport = target === 'frontend' ? frontendDebugger(window) : mainInspector();
    const result = await dispatched(() => target === 'frontend'
      ? transport.sendCommand(method, params, sessionId)
      : new Promise((resolve, reject) => transport.post(method, params, (error, response) => error ? reject(error) : resolve(response))),
    { signal, target, method });
    return { ...identity, method, ...(sessionId !== undefined ? {
      sessionId, webContentsProcessId: identity.processId, processId: null, processRole: 'frontend-cdp-session',
    } : {}), result: result ?? {} };
  }

  async function interact(args, signal) {
    if ((args.target && args.target !== 'frontend') || args.sessionId) throw failure('UI helpers target the top-level frontend. Use raw CDP for subtargets.', 'FRONTEND_UI_TARGET_REQUIRED');
    const operations = ['click', 'fill', 'press', 'scroll', 'drag'];
    if (!operations.includes(args.operation)) throw new TypeError('Unknown UI operation.');
    if (!args.ref || !args.expectedDocumentId || typeof args.expectedUrl !== 'string') throw new TypeError('UI actions require ref, expectedDocumentId and expectedUrl from a snapshot.');
    if (args.operation === 'fill' && typeof args.text !== 'string') throw new TypeError('fill requires text.');
    if (args.operation === 'drag' && !args.destinationRef) throw new TypeError('drag requires destinationRef.');
    const keys = { Enter: 13, Tab: 9, Escape: 27, Backspace: 8, Delete: 46, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Home: 36, End: 35, PageUp: 33, PageDown: 34, ' ': 32 };
    if (args.operation === 'press' && !Object.hasOwn(keys, args.key)) throw new TypeError('Unsupported key. Use a navigation/editing key or raw CDP.');
    if (args.operation === 'scroll' && (![args.deltaX ?? 0, args.deltaY ?? 0].every(Number.isFinite) || Math.max(Math.abs(args.deltaX ?? 0), Math.abs(args.deltaY ?? 0)) > 10000)) throw new TypeError('Scroll deltas must be finite and at most 10000 pixels.');
    const steps = [];
    let heldKey = null, effectsMayHaveOccurred = false;
    async function observed(ref = args.ref) {
      const receipt = await command('frontend', 'Runtime.evaluate', { expression: prepareUIExpression({ ...args, ref }), returnByValue: true }, undefined, signal);
      const value = receipt.result.result?.value;
      if (!value?.ok) throw failure(value?.error?.message || 'UI target inspection failed.', value?.error?.code || 'FRONTEND_UI_INSPECTION_FAILED');
      return value;
    }
    async function input(method, params) {
      if (signal?.aborted) throw Object.assign(new Error('Cancelled before input.'), { code: 'ABORT_ERR' });
      effectsMayHaveOccurred = true;
      if (method === 'Input.dispatchKeyEvent' && params.type === 'keyDown') heldKey = params;
      await command('frontend', method, params, undefined, signal); steps.push(method);
      if (method === 'Input.dispatchKeyEvent' && params.type === 'keyUp') heldKey = null;
    }
    const before = await observed();
    let mouseDown = false;
    try {
      if (args.operation === 'scroll') {
        await input('Input.dispatchMouseEvent', { type: 'mouseWheel', x: before.x, y: before.y, deltaX: args.deltaX ?? 0, deltaY: args.deltaY ?? 0 });
      } else if (args.operation === 'press') {
        effectsMayHaveOccurred = true;
        await command('frontend', 'Runtime.evaluate', { expression: prepareUIExpression({ ...args, focus: true }), returnByValue: true }, undefined, signal);
        const focused = await observed();
        if (!focused.focused) throw failure('The target did not receive focus; no keyboard input was sent.', 'FRONTEND_UI_FOCUS_FAILED');
        await input('Input.dispatchKeyEvent', { type: 'keyDown', key: args.key, windowsVirtualKeyCode: keys[args.key], ...(args.key === 'Enter' ? { text: '\r', unmodifiedText: '\r' } : {}) });
        await input('Input.dispatchKeyEvent', { type: 'keyUp', key: args.key, windowsVirtualKeyCode: keys[args.key] });
      } else {
        const destination = args.operation === 'drag' ? await observed(args.destinationRef) : before;
        await input('Input.dispatchMouseEvent', { type: 'mouseMoved', x: before.x, y: before.y });
        const current = await observed();
        if (current.x !== before.x || current.y !== before.y) throw failure('The target moved after observation. Take a fresh snapshot.', 'FRONTEND_UI_MOVED');
        mouseDown = true;
        await input('Input.dispatchMouseEvent', { type: 'mousePressed', x: before.x, y: before.y, button: 'left', buttons: 1, clickCount: 1 });
        if (args.operation === 'drag') {
          const currentDestination = await observed(args.destinationRef);
          if (currentDestination.x !== destination.x || currentDestination.y !== destination.y) throw failure('The drag destination moved. Take a fresh snapshot.', 'FRONTEND_UI_MOVED');
          await input('Input.dispatchMouseEvent', { type: 'mouseMoved', x: destination.x, y: destination.y, button: 'left', buttons: 1 });
        }
        await input('Input.dispatchMouseEvent', { type: 'mouseReleased', x: destination.x, y: destination.y, button: 'left', buttons: 0, clickCount: 1 });
        mouseDown = false;
        if (args.operation === 'fill') {
          const focused = await observed();
          if (!focused.focused) throw failure('The target did not receive focus; no keyboard input was sent.', 'FRONTEND_UI_FOCUS_FAILED');
          {
            await input('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', modifiers: 2, windowsVirtualKeyCode: 65 });
            await input('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', modifiers: 2, windowsVirtualKeyCode: 65 });
            const current = await observed();
            if (!current.focused) throw failure('Focus changed before typing.', 'FRONTEND_UI_FOCUS_FAILED');
            if (args.text) await input('Input.insertText', { text: args.text });
            else {
              await input('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', windowsVirtualKeyCode: 8 });
              await input('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', windowsVirtualKeyCode: 8 });
            }
          }
        }
      }
    } catch (error) {
      error.data = { ...(error.data || {}), operation: args.operation, ref: args.ref, dispatchedSteps: steps, effectsMayHaveOccurred };
      throw error;
    } finally {
      if (heldKey) await command('frontend', 'Input.dispatchKeyEvent', { ...heldKey, type: 'keyUp', modifiers: 0 }, undefined, undefined).catch(() => {});
      // Release a held pointer even if cancellation stopped the multi-step gesture.
      if (mouseDown) await command('frontend', 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: before.x, y: before.y, button: 'left', buttons: 0 }, undefined, undefined).catch(() => {});
    }
    let after;
    try { after = await command('frontend', 'Runtime.evaluate', { expression: `({url:location.href, documentId:(${uiRegistry.toString()})().documentId})`, returnByValue: true }, undefined, signal); }
    catch (error) { error.data = { ...(error.data || {}), operation: args.operation, ref: args.ref, dispatchedSteps: steps, effectsMayHaveOccurred }; throw error; }
    return { target: 'frontend', operation: args.operation, ref: args.ref, before, after: after.result.result?.value ?? null,
      dispatchedSteps: steps, inputDispatched: true, applicationEffectVerified: false,
      note: 'Input was dispatched. Inspect the resulting snapshot or screenshot to verify the application outcome.' };
  }

  async function state() {
    const window = windowOf({ required: false }), contents = window?.webContents;
    let metrics = null, metricsError = null;
    try { metrics = getAppMetrics ? await getAppMetrics() : null; }
    catch (error) { metricsError = { name: error.name, message: error.message, code: error.code }; }
    const finite = value => Number.isFinite(value) ? value : null;
    const elapsedMs = performance.now() - started, cpu = process.cpuUsage(initialCpu);
    return {
      at: new Date().toISOString(), startedAt,
      window: window ? {
        id: window.id, webContentsId: contents.id, url: contents.getURL(), title: contents.getTitle(),
        rendererProcessId: contents.getOSProcessId?.() ?? null,
        visible: window.isVisible?.() ?? null, focused: window.isFocused?.() ?? null,
        minimized: window.isMinimized?.() ?? null, bounds: window.getBounds?.() ?? null,
        zoomFactor: contents.getZoomFactor?.() ?? null,
        debuggerAttached: contents.debugger?.isAttached() ?? false,
        debuggerOwned: frontend?.contents === contents && frontend.owned,
      } : null,
      main: {
        processId: process.pid, uptimeSeconds: process.uptime(), memory: process.memoryUsage(),
        cpuMicroseconds: process.cpuUsage(), elapsedMs,
        cpuSinceControllerStartMicroseconds: cpu,
        cpuPercentOfOneCoreSinceControllerStart: elapsedMs > 0 ? (cpu.user + cpu.system) / (elapsedMs * 10) : null,
        eventLoopUtilization: performance.eventLoopUtilization(initialElu),
        eventLoopDelayMs: { min: delay.count ? finite(delay.min / 1e6) : null, max: finite(delay.max / 1e6),
          mean: finite(delay.mean / 1e6), p50: finite(delay.percentile(50) / 1e6), p95: finite(delay.percentile(95) / 1e6),
          p99: finite(delay.percentile(99) / 1e6), samples: delay.count },
        inspectorConnected: Boolean(main),
      },
      appMetrics: metrics, ...(metricsError ? { appMetricsError: metricsError } : {}),
      events: { buffered: events.length, bytes: eventBytes, eventLimit, eventByteLimit, latestSequence: sequence,
        overflow: { ...overflow }, lastSerializationError },
    };
  }

  async function rendered(window, signal, read) {
    const contents = window.webContents, url = contents.getURL();
    const combined = AbortSignal.any([signal, closeController.signal].filter(Boolean));
    const assertCurrent = () => {
      if (windowOf({ required: false }) !== window || window.webContents !== contents || contents.isDestroyed()) {
        throw failure('The BLACKICE frontend changed while it was being inspected.', 'FRONTEND_WINDOW_CHANGED');
      }
      if (contents.getURL() !== url) throw failure('The frontend navigated while it was being inspected. Take a fresh observation.', 'FRONTEND_DOCUMENT_CHANGED');
    };
    assertCurrent();
    const rendering = acquireFrontendRendering(contents);
    const renderState = { windowVisible: window.isVisible?.() ?? null, windowFocused: window.isFocused?.() ?? null,
      backgroundThrottling: rendering.throttled, freshFrame: true };
    try {
      const result = await read({ signal: combined, assertCurrent });
      assertCurrent();
      return { ...result, renderState };
    } finally { rendering.release(); }
  }

  async function execute(args = {}, { signal, receiptContext } = {}) {
    ensureOpen();
    if (signal?.aborted) throw Object.assign(new Error('Command cancelled before dispatch.'), {
      name: 'AbortError', code: 'ABORT_ERR', commandDispatched: false, executionMayContinue: false,
    });
    const target = args.target ?? 'frontend';
    if (target !== 'frontend' && target !== 'main') throw new TypeError('target must be frontend or main.');
    const nextEventLimit = limit(args.eventLimit, eventLimit, 'eventLimit');
    const nextEventByteLimit = limit(args.eventByteLimit, eventByteLimit, 'eventByteLimit');
    eventLimit = nextEventLimit; eventByteLimit = nextEventByteLimit;
    trimEvents();
    switch (args.action ?? 'state') {
      case 'state': return state();
      case 'recording': {
        if (!browserRecording?.execute) throw failure('Browser recording is unavailable in this desktop host.', 'BROWSER_RECORDING_UNAVAILABLE');
        return dispatched(() => browserRecording.execute(args, { signal, receiptContext }), { signal, target: 'browser', method: 'browser.recording.' + args.operation });
      }
      case 'events': {
        const after = limit(args.after, 0, 'after'), count = limit(args.limit, 100, 'limit');
        const available = events.filter(entry => entry.value.target === target && entry.value.sequence > after);
        const selected = available.slice(0, count), values = structuredClone(selected.map(entry => entry.value));
        if (args.clear) {
          const selectedEntries = new Set(selected);
          for (let index = events.length - 1; index >= 0; index--) if (selectedEntries.has(events[index])) {
            eventBytes -= events[index].bytes; events.splice(index, 1);
          }
        }
        return {
          target, after, events: values, nextCursor: values.at(-1)?.sequence ?? after,
          latestSequence: sequence, remaining: available.length - selected.length,
          firstAvailableSequence: available[0]?.value.sequence ?? null,
          cleared: args.clear ? selected.length : 0,
          buffered: events.length, bytes: eventBytes, eventLimit, eventByteLimit,
          overflow: { ...overflow }, lastSerializationError,
        };
      }
      case 'interact': {
        if (uiInteractionActive) throw failure('Another UI interaction is in progress. Inspect its receipt before retrying.', 'FRONTEND_UI_BUSY');
        uiInteractionActive = true;
        try { return await interact(args, signal); } finally { uiInteractionActive = false; }
      }
      case 'cdp': return command(target, args.method, args.params ?? {}, args.sessionId, signal);
      case 'evaluate': {
        const expression = args.expression ?? args.params?.expression;
        if (typeof expression !== 'string') throw new TypeError('evaluate needs an expression string.');
        return command(target, 'Runtime.evaluate', { awaitPromise: true, returnByValue: true, ...args.params, expression }, args.sessionId, signal);
      }
      case 'snapshot': {
        if (target !== 'frontend') throw failure('A DOM snapshot belongs to the frontend renderer. Use evaluate or cdp for the main process.', 'FRONTEND_DOM_TARGET_REQUIRED');
        const window = windowOf();
        return rendered(window, signal, async ({ signal: renderSignal, assertCurrent }) => {
          await waitForNativeFrame(window.webContents, { signal: renderSignal, assertCurrent });
          const receipt = await command(target, 'Runtime.evaluate', {
            expression: snapshotExpression(args.snapshotOptions), awaitPromise: true, returnByValue: true,
          }, args.sessionId, renderSignal);
          if (receipt.result.exceptionDetails) return receipt;
          return { target, processId: receipt.processId, processRole: receipt.processRole, webContentsId: receipt.webContentsId,
            snapshot: receipt.result.result?.value ?? null };
        });
      }
      case 'screenshot': {
        if (target !== 'frontend') throw failure('A screenshot belongs to the frontend renderer.', 'FRONTEND_SCREENSHOT_TARGET_REQUIRED');
        const window = windowOf(), identity = metadata(target, window);
        return rendered(window, signal, async ({ signal: renderSignal, assertCurrent }) => {
          const { image, retries } = await dispatched(() => captureHiddenPage(window.webContents, {
            signal: renderSignal, assertCurrent, rect: args.rect,
          }), { signal: renderSignal, target, method: 'webContents.capturePage' });
          const size = image.getSize();
          return { ...identity, mimeType: 'image/png', ...size, imageUrl: 'data:image/png;base64,' + image.toPNG().toString('base64'),
            captureRetries: retries,
            // Preview the exact frame; never take a later capture for transport.
            createImagePreview: () => screenshotPreview(image, size) };
        });
      }
      default: throw new TypeError('Unknown frontend developer action: ' + args.action);
    }
  }

  function close() {
    if (closed) return;
    closed = true;
    closeController.abort();
    delay.disable();
    const errors = [];
    try { releaseFrontend(); } catch (error) { errors.push(error); }
    if (main) {
      const entry = main; main = null;
      entry.session.removeListener('inspectorNotification', entry.onNotification);
      try { entry.session.disconnect(); } catch (error) { errors.push(error); }
    }
    if (errors.length) throw new AggregateError(errors, 'Could not release all owned developer sessions.');
  }

  return { execute, close };
}
