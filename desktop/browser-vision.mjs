import { randomUUID } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';
import { captureHiddenPage, acquireFrameSubscription } from './browser-capture.mjs';

function sanitizePublicState(st) {
  if (!st || typeof st !== 'object') return st;
  if (!st.mask?.blocked) return st;
  const { blocked: _blocked, ...maskSummary } = st.mask;
  return { ...st, mask: maskSummary };
}

function buildControllerState(st, meta = null) {
  if (!st) return null;
  const out = {
    frame: st.frame,
    tsMs: st.tsMs,
    elapsedMs: meta ? meta.elapsedMs : 0,
    dtMs: meta ? meta.dtMs : 0,
    loopFrame: meta ? meta.loopFrame : 0,
    held: meta ? meta.held : { keys: [], buttons: [] },
    roi: st.roi || null,
    templates: st.templates || {},
    motion: st.motion || [],
    colors: st.colors || {},
    regions: st.regions || {},
    scroll: st.scroll || null,
  };
  if (st.mask) {
    const { gridW, gridH, blockedCount, totalCells, blockedRatio, blocked } = st.mask;
    const roi = st.roi;
    const toCell = (x, y) => {
      if (!roi || !roi.width || !roi.height || !blocked) return null;
      const gx = Math.max(0, Math.min(gridW - 1, Math.floor(((x - roi.x) / roi.width) * gridW)));
      const gy = Math.max(0, Math.min(gridH - 1, Math.floor(((y - roi.y) / roi.height) * gridH)));
      return { gx, gy };
    };
    out.mask = {
      gridW, gridH, blockedCount, totalCells, blockedRatio,
      isBlocked(x, y) {
        const c = toCell(x, y);
        return c ? Boolean(blocked[c.gy * gridW + c.gx]) : false;
      },
      lineClear(x1, y1, x2, y2) {
        const a = toCell(x1, y1), b = toCell(x2, y2);
        if (!a || !b) return true;
        const steps = Math.max(Math.abs(b.gx - a.gx), Math.abs(b.gy - a.gy), 1);
        for (let i = 1; i < steps; i++) {
          const gx = Math.round(a.gx + ((b.gx - a.gx) * i) / steps);
          const gy = Math.round(a.gy + ((b.gy - a.gy) * i) / steps);
          if (blocked[gy * gridW + gx]) return false;
        }
        return true;
      },
    };
  }
  return out;
}

function compileVisionController(code) {
  if (typeof code !== 'string' || !code.trim()) return null;
  if (code.length > 16000) throw fail('Vision controller code exceeds 16000 characters.', 'BROWSER_VALIDATION');
  const sandbox = Object.create(null);
  Object.assign(sandbox, {
    Math, Number, String, Boolean, Array, Object, Map, Set, JSON,
    isFinite, isNaN, parseInt, parseFloat,
    __state: null, __mem: null, __fn: null,
  });
  const ctx = vm.createContext(sandbox);
  const setup = new vm.Script(`__fn = (function(state, memory) {\n${code}\n});`, { filename: 'vision-controller.js' });
  setup.runInContext(ctx, { timeout: 100 });
  const runner = new vm.Script('__fn(__state, __mem)', { filename: 'vision-controller-tick.js' });
  return {
    invoke(state, memory) {
      sandbox.__state = state;
      sandbox.__mem = memory;
      try {
        return runner.runInContext(ctx, { timeout: 25 });
      } finally {
        sandbox.__state = null;
      }
    },
  };
}

function snapshotControllerMemory(mem) {
  try {
    const raw = JSON.stringify(mem);
    if (!raw) return {};
    if (raw.length <= 12000) return JSON.parse(raw);
    return { _truncated: true, bytes: raw.length, keys: Object.keys(mem || {}).slice(0, 64) };
  } catch {
    return { _unserializable: true };
  }
}

const NAMED_KEYS = {
  Space: { key: ' ', code: 'Space', vk: 32, text: ' ' },
  ' ': { key: ' ', code: 'Space', vk: 32, text: ' ' },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
  Enter: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
  Escape: { key: 'Escape', code: 'Escape', vk: 27 },
  Tab: { key: 'Tab', code: 'Tab', vk: 9 },
  Backspace: { key: 'Backspace', code: 'Backspace', vk: 8 },
  Shift: { key: 'Shift', code: 'ShiftLeft', vk: 16 },
  Control: { key: 'Control', code: 'ControlLeft', vk: 17 },
  Alt: { key: 'Alt', code: 'AltLeft', vk: 18 },
};

const NAMED_KEYS_LOWER = Object.freeze({
  space: NAMED_KEYS.Space, ' ': NAMED_KEYS.Space, spacebar: NAMED_KEYS.Space,
  arrowup: NAMED_KEYS.ArrowUp, up: NAMED_KEYS.ArrowUp,
  arrowdown: NAMED_KEYS.ArrowDown, down: NAMED_KEYS.ArrowDown,
  arrowleft: NAMED_KEYS.ArrowLeft, left: NAMED_KEYS.ArrowLeft,
  arrowright: NAMED_KEYS.ArrowRight, right: NAMED_KEYS.ArrowRight,
  enter: NAMED_KEYS.Enter, return: NAMED_KEYS.Enter,
  escape: NAMED_KEYS.Escape, esc: NAMED_KEYS.Escape,
  tab: NAMED_KEYS.Tab,
  backspace: NAMED_KEYS.Backspace,
  shift: NAMED_KEYS.Shift, shiftleft: NAMED_KEYS.Shift,
  control: NAMED_KEYS.Control, ctrl: NAMED_KEYS.Control, controlleft: NAMED_KEYS.Control,
  alt: NAMED_KEYS.Alt, altleft: NAMED_KEYS.Alt,
});

function normalizeKeyName(rawKey) {
  const s = String(rawKey || '');
  if (NAMED_KEYS[s]) return s === ' ' ? 'Space' : s;
  const lower = s.toLowerCase();
  const alias = NAMED_KEYS_LOWER[lower];
  if (alias) return alias.code === 'ShiftLeft' ? 'Shift' : alias.code === 'ControlLeft' ? 'Control' : alias.code === 'AltLeft' ? 'Alt' : alias.code;
  return s;
}

function resolveCdpKey(rawKey, type) {
  const s = String(rawKey || '');
  const named = NAMED_KEYS[s] || NAMED_KEYS_LOWER[s.toLowerCase()];
  if (named) {
    return {
      type,
      key: named.key,
      code: named.code,
      windowsVirtualKeyCode: named.vk,
      nativeVirtualKeyCode: named.vk,
      ...(type === 'keyDown' && named.text ? { text: named.text, unmodifiedText: named.text } : {}),
    };
  }
  if (/^[a-zA-Z]$/.test(s)) {
    const upper = s.toUpperCase();
    const vk = upper.charCodeAt(0);
    return {
      type,
      key: s,
      code: `Key${upper}`,
      windowsVirtualKeyCode: vk,
      nativeVirtualKeyCode: vk,
      ...(type === 'keyDown' ? { text: s, unmodifiedText: s } : {}),
    };
  }
  if (/^[0-9]$/.test(s)) {
    const vk = s.charCodeAt(0);
    return {
      type,
      key: s,
      code: `Digit${s}`,
      windowsVirtualKeyCode: vk,
      nativeVirtualKeyCode: vk,
      ...(type === 'keyDown' ? { text: s, unmodifiedText: s } : {}),
    };
  }
  return { type, key: s, code: s };
}

function heldButtonsMask(session) {
  let mask = 0;
  if (session.heldButtons.has('left')) mask |= 1;
  if (session.heldButtons.has('right')) mask |= 2;
  if (session.heldButtons.has('middle')) mask |= 4;
  return mask;
}

const WORKER_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'browser-vision-worker.mjs');
const fail = (message, code = 'BROWSER_VISION_ERROR') => Object.assign(new Error(message), { code });
const tabContents = (tab) => tab?.contents || tab?.window?.webContents || null;

function resolveEntity(state, ref) {
  if (!state || !ref) return null;
  if (typeof ref === 'object' && Number.isFinite(ref.x) && Number.isFinite(ref.y)) {
    return { cx: ref.x, cy: ref.y, vx: 0, vy: 0, angleDeg: 0 };
  }
  const key = String(ref);
  const tplList = state.templates?.[key];
  if (Array.isArray(tplList) && tplList.length) return tplList[0];
  if (key === 'motion' && state.motion?.length) return state.motion[0];
  const byId = state.motion?.find(m => m.id === key);
  if (byId) return byId;
  return null;
}

function compareOp(actual, op, expected) {
  if (!Number.isFinite(actual) || !Number.isFinite(expected)) return false;
  if (op === '<') return actual < expected;
  if (op === '<=') return actual <= expected;
  if (op === '>') return actual > expected;
  if (op === '>=') return actual >= expected;
  if (op === '==') return actual === expected;
  return false;
}

export function evaluateVisualCondition(state, cond, nowMs = null) {
  if (!state || !cond || typeof cond !== 'object') return false;
  if (Array.isArray(cond.all)) return cond.all.every(c => evaluateVisualCondition(state, c, nowMs));
  if (Array.isArray(cond.any)) return cond.any.some(c => evaluateVisualCondition(state, c, nowMs));
  if (cond.not) return !evaluateVisualCondition(state, cond.not, nowMs);

  switch (cond.kind) {
    case 'region_settled': {
      const r = state.regions?.[cond.region];
      if (!r) return false;
      const quietBonus = (nowMs != null && !r.changed && Number.isFinite(state.tsMs)) ? Math.max(0, nowMs - state.tsMs) : 0;
      return (r.settledMs + quietBonus) >= (cond.minMs ?? 300);
    }
    case 'region_changed': {
      const r = state.regions?.[cond.region];
      return Boolean(r && (cond.minDelta !== undefined ? r.delta >= cond.minDelta : r.changed));
    }
    case 'region_fill': {
      const r = state.regions?.[cond.region];
      return Boolean(r && compareOp(r.fillRatio, cond.op || '<=', cond.value));
    }
    case 'template_found':
      return Boolean((state.templates?.[cond.name]?.length || 0) >= (cond.minCount ?? 1));
    case 'template_lost':
      return (state.templates?.[cond.name]?.length || 0) === 0;
    case 'motion_settled':
      return (state.motion?.length || 0) <= (cond.maxCount ?? 0);
    case 'distance': {
      const a = resolveEntity(state, cond.from);
      const b = resolveEntity(state, cond.to);
      if (!a || !b) return false;
      const d = Math.hypot(a.cx - b.cx, a.cy - b.cy);
      return compareOp(d, cond.op || '<=', cond.px);
    }
    case 'angle_error': {
      const a = resolveEntity(state, cond.from);
      const b = resolveEntity(state, cond.to);
      if (!a || !b) return false;
      const desired = ((Math.atan2(b.cy - a.cy, b.cx - a.cx) * 180) / Math.PI + 360) % 360;
      const diff = Math.abs((((a.angleDeg ?? 0) - desired + 540) % 360) - 180);
      return compareOp(diff, cond.op || '<=', cond.deg);
    }
    default:
      return false;
  }
}

function drawRectOnBgra(bgra, width, height, rect, color, thickness = 2) {
  const x0 = Math.max(0, Math.floor(rect.x));
  const y0 = Math.max(0, Math.floor(rect.y));
  const x1 = Math.min(width - 1, Math.floor(rect.x + rect.w));
  const y1 = Math.min(height - 1, Math.floor(rect.y + rect.h));
  const [r, g, b] = color;
  const set = (x, y) => {
    if (x < 0 || x >= width || y < 0 || y >= height) return;
    const p = (y * width + x) * 4;
    bgra[p] = b; bgra[p + 1] = g; bgra[p + 2] = r; bgra[p + 3] = 255;
  };
  for (let t = 0; t < thickness; t++) {
    for (let x = x0; x <= x1; x++) { set(x, y0 + t); set(x, y1 - t); }
    for (let y = y0; y <= y1; y++) { set(x0 + t, y); set(x1 - t, y); }
  }
}

export class BrowserVisionService {
  constructor({ driver, nativeImage } = {}) {
    this.driver = driver;
    this.nativeImage = nativeImage;
    this.sessions = new Map();
  }

  getSession(visionId, tabId) {
    if (visionId) {
      const s = this.sessions.get(visionId);
      if (!s) throw fail(`Vision session "${visionId}" not found.`, 'BROWSER_VISION_NOT_FOUND');
      return s;
    }
    if (tabId) {
      for (const s of this.sessions.values()) if (s.tabId === tabId) return s;
    }
    throw fail('Supply an active visionId or tabId.', 'BROWSER_VISION_NOT_FOUND');
  }

  async stopForTab(tabId) {
    const matches = [...this.sessions.values()].filter(s => s.tabId === tabId);
    for (const s of matches) await this.stopSession(s.visionId).catch(() => {});
  }

  async stopAll() {
    for (const id of [...this.sessions.keys()]) await this.stopSession(id).catch(() => {});
  }

  async releaseAllInputs(session) {
    const tab = session.tab;
    const contents = tabContents(tab);
    const releasedKeys = [...session.heldKeys];
    const releasedButtons = [...session.heldButtons];
    if (!tab || !contents || contents.isDestroyed?.()) {
      session.heldKeys.clear();
      session.heldButtons.clear();
      return { keys: releasedKeys, buttons: releasedButtons };
    }
    for (const key of releasedKeys) {
      session.heldKeys.delete(key);
      await this.driver.cdp(tab, 'Input.dispatchKeyEvent', resolveCdpKey(key, 'keyUp')).catch(() => {});
    }
    for (const btn of releasedButtons) {
      session.heldButtons.delete(btn);
      const pt = session.lastPointer || { x: 0, y: 0 };
      await this.driver.cdp(tab, 'Input.dispatchMouseEvent', {
        type: 'mouseReleased', x: pt.x, y: pt.y, button: btn, buttons: heldButtonsMask(session), clickCount: 1,
      }).catch(() => {});
    }
    return { keys: releasedKeys, buttons: releasedButtons };
  }

  async stopSession(visionId) {
    const s = this.sessions.get(visionId);
    if (!s) return { visionId, status: 'stopped', releasedInputs: { keys: [], buttons: [] } };
    this.sessions.delete(visionId);
    s.stopped = true;
    const releasedInputs = await this.releaseAllInputs(s);
    try {
      if (typeof s.releaseSubscription === 'function') {
        s.releaseSubscription();
        s.releaseSubscription = null;
      }
      s.subscriptionActive = false;
    } catch {}
    await s.worker.terminate().catch(() => {});
    return { visionId, tabId: s.tabId, status: 'stopped', framesProcessed: s.framesProcessed, releasedInputs };
  }

  renderAnnotatedPreview(session) {
    if (!this.nativeImage || !session.lastBitmap || !session.lastState) return null;
    const { buffer, width, height, dpr } = session.lastBitmap;
    const copy = Buffer.from(buffer);
    const st = session.lastState;
    for (const hits of Object.values(st.templates || {})) {
      for (const h of hits) {
        drawRectOnBgra(copy, width, height, { x: h.x * dpr, y: h.y * dpr, w: h.w * dpr, h: h.h * dpr }, [0, 230, 118], 2);
      }
    }
    for (const m of (st.motion || [])) {
      drawRectOnBgra(copy, width, height, { x: m.x * dpr, y: m.y * dpr, w: m.w * dpr, h: m.h * dpr }, [255, 196, 0], 2);
    }
    for (const blobs of Object.values(st.colors || {})) {
      for (const b of blobs) {
        drawRectOnBgra(copy, width, height, { x: b.x * dpr, y: b.y * dpr, w: b.w * dpr, h: b.h * dpr }, [232, 121, 249], 2);
      }
    }
    for (const reg of (session.config?.regions || [])) {
      drawRectOnBgra(copy, width, height, { x: reg.rect.x * dpr, y: reg.rect.y * dpr, w: reg.rect.width * dpr, h: reg.rect.height * dpr }, [56, 189, 248], 2);
    }
    const img = this.nativeImage.createFromBitmap(copy, { width, height });
    return `data:image/png;base64,${img.toPNG().toString('base64')}`;
  }

  sendWorkerFrame(session, image) {
    if (session.stopped || session.workerBusy) return;
    const size = image?.getSize?.();
    if (!size?.width || !size?.height) return;
    const now = Date.now();
    if (now - session.lastFrameSentMs < session.minIntervalMs) return;
    session.lastFrameSentMs = now;
    const bitmap = image.toBitmap();
    if (!bitmap?.length) return;
    const dpr = session.dpr || 1;
    session.lastBitmap = { buffer: bitmap, width: size.width, height: size.height, dpr };
    const copy = new Uint8Array(bitmap).buffer;
    session.workerBusy = true;
    session.worker.postMessage({ type: 'frame', buffer: copy, width: size.width, height: size.height, tsMs: now, dpr }, [copy]);
  }

  async execute(args, { tab, signal } = {}) {
    const op = args.operation || 'state';
    if (op === 'start') {
      const contents = tabContents(tab);
      if (!contents || contents.isDestroyed?.()) throw fail('Browser tab is unavailable.', 'BROWSER_CLOSED');
      await this.stopForTab(tab.id);
      const visionId = `vis_${randomUUID()}`;
      const fps = Math.max(5, Math.min(60, Number(args.fps) || 30));
      const dpr = await contents.executeJavaScript('window.devicePixelRatio || 1').catch(() => 1);
      const worker = new Worker(WORKER_PATH);
      const session = {
        visionId, tabId: tab.id, tab, worker, fps, dpr,
        minIntervalMs: Math.floor(1000 / fps),
        lastFrameSentMs: 0,
        workerBusy: false,
        stopped: false,
        subscriptionActive: false,
        framesProcessed: 0,
        lastState: null,
        lastBitmap: null,
        config: { roi: args.roi || null, regions: [] },
        heldKeys: new Set(),
        heldButtons: new Set(),
        lastPointer: null,
        controllerMemory: {},
        listeners: new Set(),
        pendingReq: new Map(),
      };
      worker.on('message', (msg) => {
        if (msg.type === 'state') {
          session.workerBusy = false;
          session.framesProcessed++;
          session.lastState = msg.state;
          for (const fn of session.listeners) fn(msg.state);
        } else if (msg.reqId && session.pendingReq.has(msg.reqId)) {
          const { resolve, reject } = session.pendingReq.get(msg.reqId);
          session.pendingReq.delete(msg.reqId);
          if (msg.type === 'error') reject(fail(msg.message));
          else resolve(msg);
        }
      });
      worker.on('error', () => { session.workerBusy = false; });
      if (args.roi) worker.postMessage({ type: 'configure', config: { roi: args.roi } });

      // Seed immediately with one frame BEFORE starting persistent subscription
      // (captureHiddenPage calls endFrameSubscription in its finally block).
      try {
        const cap = await captureHiddenPage(contents, { signal, timeoutMs: 2500 });
        if (cap?.image) this.sendWorkerFrame(session, cap.image);
      } catch {}

      // Tap shared ref-counted native compositor stream so concurrent screenshots/snapshots cannot terminate it
      if (typeof contents.beginFrameSubscription === 'function') {
        session.releaseSubscription = acquireFrameSubscription(contents, (image) => this.sendWorkerFrame(session, image));
        session.subscriptionActive = true;
      }

      this.sessions.set(visionId, session);
      return { visionId, tabId: tab.id, fps, dpr, roi: args.roi || null, status: 'running' };
    }

    if (op === 'stop') {
      const s = this.getSession(args.visionId, args.tabId);
      return this.stopSession(s.visionId);
    }

    const session = this.getSession(args.visionId, args.tabId);

    if (op === 'watch') {
      // Refresh seed frame if no frame processed yet (use capturePage directly so subscription stays active)
      if (!session.lastBitmap) {
        const contents = tabContents(session.tab);
        const image = contents && !contents.isDestroyed?.() ? await contents.capturePage().catch(() => null) : null;
        if (image) {
          this.sendWorkerFrame(session, image);
          await new Promise(r => setTimeout(r, 80));
        }
      }
      const reqId = randomUUID();
      const config = {
        ...(args.roi !== undefined ? { roi: args.roi } : {}),
        ...(args.templates !== undefined ? { templates: args.templates } : {}),
        ...(args.regions !== undefined ? { regions: args.regions } : {}),
        ...(args.colors !== undefined ? { colors: args.colors } : {}),
        ...(args.motion !== undefined ? { motion: args.motion } : {}),
        ...(args.mask !== undefined ? { mask: args.mask } : {}),
        ...(args.scroll !== undefined ? { scroll: args.scroll } : {}),
      };
      if (args.regions) session.config.regions = args.regions;
      await new Promise((resolve, reject) => {
        session.pendingReq.set(reqId, { resolve, reject });
        session.worker.postMessage({ type: 'configure', reqId, config });
      });
      // Await one fresh post-configuration frame so watch returns populated detections & matching preview
      await new Promise((resolve) => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          session.listeners.delete(onState);
          resolve();
        };
        const onState = () => done();
        const timer = setTimeout(done, 450);
        session.listeners.add(onState);
        if (session.lastBitmap && !session.workerBusy) {
          const copy = new Uint8Array(session.lastBitmap.buffer).buffer;
          session.workerBusy = true;
          session.worker.postMessage({
            type: 'frame', buffer: copy,
            width: session.lastBitmap.width, height: session.lastBitmap.height,
            tsMs: Date.now(), dpr: session.dpr,
          }, [copy]);
        }
      });
      const imageUrl = args.preview ? this.renderAnnotatedPreview(session) : null;
      return {
        visionId: session.visionId,
        tabId: session.tabId,
        status: 'configured',
        state: sanitizePublicState(session.lastState),
        ...(imageUrl ? { imageUrl } : {}),
      };
    }

    if (op === 'state') {
      const imageUrl = args.preview ? this.renderAnnotatedPreview(session) : null;
      return {
        visionId: session.visionId,
        tabId: session.tabId,
        framesProcessed: session.framesProcessed,
        state: sanitizePublicState(session.lastState),
        ...(imageUrl ? { imageUrl } : {}),
      };
    }

    if (op === 'wait_for') {
      const timeoutMs = Math.max(50, Math.min(30000, Number(args.timeoutMs) || 10000));
      const start = Date.now();
      if (session.lastState && evaluateVisualCondition(session.lastState, args.condition, start)) {
        return { visionId: session.visionId, matched: true, elapsedMs: 0, state: sanitizePublicState(session.lastState) };
      }
      return await new Promise((resolve) => {
        let done = false;
        const finish = (matched) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          clearInterval(quietPoll);
          session.listeners.delete(onState);
          signal?.removeEventListener('abort', onAbort);
          resolve({ visionId: session.visionId, matched, elapsedMs: Date.now() - start, state: sanitizePublicState(session.lastState) });
        };
        const onState = (st) => { if (evaluateVisualCondition(st, args.condition, Date.now())) finish(true); };
        const onAbort = () => finish(false);
        const timer = setTimeout(() => finish(false), timeoutMs);
        // Also check wall-clock quiet time for static pages where compositor stops firing dirty frames
        const quietPoll = setInterval(() => {
          if (session.lastState && evaluateVisualCondition(session.lastState, args.condition, Date.now())) finish(true);
        }, 50);
        session.listeners.add(onState);
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    }

    if (op === 'loop') {
      try { const wc = tabContents(session.tab); if (wc && !wc.isDestroyed() && typeof wc.focus === 'function') wc.focus(); } catch {}
      const maxDurationMs = Math.max(100, Math.min(30000, Number(args.maxDurationMs) || 5000));
      const rules = Array.isArray(args.rules) ? args.rules : [];
      let controller = null;
      if (args.controller) {
        controller = compileVisionController(args.controller);
        session.lastController = controller;
      } else if (!rules.length && session.lastController) {
        controller = session.lastController;
      }
      if (args.memory && typeof args.memory === 'object' && !Array.isArray(args.memory)) {
        Object.assign(session.controllerMemory, args.memory);
      }
      const wakeOn = args.wakeOn || null;
      const start = Date.now();
      let framesEvaluated = 0;
      let inputsDispatched = 0;
      let wakeReason = 'timeout';
      let lastDebug;
      let controllerError = null;

      const orderedRules = [
        ...rules.filter(r => r?.action === 'pointer'),
        ...rules.filter(r => r?.action !== 'pointer'),
      ];
      const ruleLastPulse = new Map();
      const pulseTimers = new Set();
      const pulsingKeys = new Set();
      const pulsingButtons = new Set();
      const schedulePulseUp = (fn, delayMs) => {
        const t = setTimeout(() => {
          pulseTimers.delete(t);
          fn();
        }, delayMs);
        pulseTimers.add(t);
      };
      const movePointer = async (rawX, rawY) => {
        const x = Math.round(rawX), y = Math.round(rawY);
        if (!Number.isFinite(x) || !Number.isFinite(y)) return;
        const prev = session.lastPointer;
        const moved = !prev || Math.abs(prev.x - x) >= 1 || Math.abs(prev.y - y) >= 1;
        if (!moved) return;
        const buttons = heldButtonsMask(session);
        if (!prev || Math.hypot(x - prev.x, y - prev.y) > 4) {
          await this.driver.cdp(session.tab, 'Input.dispatchMouseEvent', {
            type: 'mouseMoved', x: Math.max(0, x - 1), y, button: 'none', buttons,
          }).catch(() => {});
        }
        session.lastPointer = { x, y };
        await this.driver.cdp(session.tab, 'Input.dispatchMouseEvent', {
          type: 'mouseMoved', x, y, button: 'none', buttons,
        }).catch(() => {});
        inputsDispatched++;
      };
      const triggerPulseKey = async (pulseId, rawKey, intervalMsRaw, pulseMsRaw, now) => {
        const key = normalizeKeyName(rawKey);
        const intervalMs = Math.max(50, Number(intervalMsRaw) || 250);
        const pulseMs = Math.max(20, Math.min(Math.floor(intervalMs * 0.45), Number(pulseMsRaw) || 80));
        const last = ruleLastPulse.get(pulseId) || 0;
        if (now - last < intervalMs || session.heldKeys.has(key)) return;
        ruleLastPulse.set(pulseId, now);
        session.heldKeys.add(key);
        pulsingKeys.add(key);
        await this.driver.cdp(session.tab, 'Input.dispatchKeyEvent', resolveCdpKey(key, 'keyDown')).catch(() => {});
        inputsDispatched++;
        schedulePulseUp(() => {
          if (!pulsingKeys.has(key)) return; // promoted to continuously held key
          pulsingKeys.delete(key);
          if (!session.heldKeys.has(key)) return;
          session.heldKeys.delete(key);
          this.driver.cdp(session.tab, 'Input.dispatchKeyEvent', resolveCdpKey(key, 'keyUp')).catch(() => {});
        }, pulseMs);
      };
      const triggerPulseButton = async (pulseId, btn, intervalMsRaw, pulseMsRaw, now) => {
        const intervalMs = Math.max(50, Number(intervalMsRaw) || 250);
        const pulseMs = Math.max(20, Math.min(Math.floor(intervalMs * 0.45), Number(pulseMsRaw) || 80));
        const last = ruleLastPulse.get(pulseId) || 0;
        if (now - last < intervalMs || session.heldButtons.has(btn)) return;
        ruleLastPulse.set(pulseId, now);
        session.heldButtons.add(btn);
        pulsingButtons.add(btn);
        const pt = session.lastPointer || { x: 0, y: 0 };
        await this.driver.cdp(session.tab, 'Input.dispatchMouseEvent', {
          type: 'mousePressed', x: pt.x, y: pt.y, button: btn, buttons: heldButtonsMask(session), clickCount: 1,
        }).catch(() => {});
        inputsDispatched++;
        schedulePulseUp(() => {
          if (!pulsingButtons.has(btn)) return;
          pulsingButtons.delete(btn);
          if (!session.heldButtons.has(btn)) return;
          session.heldButtons.delete(btn);
          const upPt = session.lastPointer || { x: 0, y: 0 };
          this.driver.cdp(session.tab, 'Input.dispatchMouseEvent', {
            type: 'mouseReleased', x: upPt.x, y: upPt.y, button: btn, buttons: heldButtonsMask(session), clickCount: 1,
          }).catch(() => {});
        }, pulseMs);
      };

      let lastEvalTs = start;
      const applyRules = async (state) => {
        const loopFrame = framesEvaluated++;
        const now = Date.now();
        const dtMs = loopFrame === 0 ? 0 : Math.max(0, now - lastEvalTs);
        lastEvalTs = now;
        if (controller) {
          let out;
          try {
            const meta = {
              elapsedMs: Math.max(0, now - start),
              dtMs,
              loopFrame,
              held: { keys: [...session.heldKeys], buttons: [...session.heldButtons] },
            };
            out = controller.invoke(buildControllerState(state, meta), session.controllerMemory);
          } catch (err) {
            controllerError = String(err?.message || err);
            return { wake: true, wakeReason: 'controller_error' };
          }
          if (out && typeof out === 'object') {
            if (out.debug !== undefined) lastDebug = out.debug;
            if (out.wake === true) {
              return { wake: true, wakeReason: typeof out.wakeReason === 'string' && out.wakeReason ? out.wakeReason : 'controller_wake' };
            }
            if (out.pointer && Number.isFinite(out.pointer.x) && Number.isFinite(out.pointer.y)) {
              await movePointer(out.pointer.x, out.pointer.y);
            }
            // When controller returns an object, omitted keys/buttons default to [] so state transitions never leave old inputs stuck down
            const desiredKeys = new Set(Array.isArray(out.keys) ? out.keys.map(normalizeKeyName).filter(Boolean) : []);
            const keyUps = [];
            for (const k of [...session.heldKeys]) {
              if (!desiredKeys.has(k) && !pulsingKeys.has(k)) {
                session.heldKeys.delete(k);
                keyUps.push(this.driver.cdp(session.tab, 'Input.dispatchKeyEvent', resolveCdpKey(k, 'keyUp')).catch(() => {}));
                inputsDispatched++;
              }
            }
            if (keyUps.length) await Promise.all(keyUps);
            const keyDowns = [];
            for (const k of desiredKeys) {
              if (pulsingKeys.has(k)) pulsingKeys.delete(k); // promote pulsing key to continuously held
              if (!session.heldKeys.has(k)) {
                session.heldKeys.add(k);
                keyDowns.push(this.driver.cdp(session.tab, 'Input.dispatchKeyEvent', resolveCdpKey(k, 'keyDown')).catch(() => {}));
                inputsDispatched++;
              }
            }
            if (keyDowns.length) await Promise.all(keyDowns);
            if (Array.isArray(out.tapKeys) && out.tapKeys.length) {
              const tapPromises = [];
              for (const item of out.tapKeys) {
                const spec = typeof item === 'string' ? { key: item } : item;
                if (spec?.key) {
                  const nk = normalizeKeyName(spec.key);
                  tapPromises.push(triggerPulseKey(`ctrl_k_${nk}`, nk, spec.intervalMs, spec.pulseMs, now));
                }
              }
              if (tapPromises.length) await Promise.all(tapPromises);
            }
            const desiredButtons = new Set(Array.isArray(out.buttons) ? out.buttons.map(String).filter(b => b === 'left' || b === 'right' || b === 'middle') : []);
            for (const b of [...session.heldButtons]) {
              if (!desiredButtons.has(b) && !pulsingButtons.has(b)) {
                session.heldButtons.delete(b);
                const pt = session.lastPointer || { x: 0, y: 0 };
                await this.driver.cdp(session.tab, 'Input.dispatchMouseEvent', {
                  type: 'mouseReleased', x: pt.x, y: pt.y, button: b, buttons: heldButtonsMask(session), clickCount: 1,
                }).catch(() => {});
                inputsDispatched++;
              }
            }
            for (const b of desiredButtons) {
              if (pulsingButtons.has(b)) pulsingButtons.delete(b);
              if (!session.heldButtons.has(b)) {
                session.heldButtons.add(b);
                const pt = session.lastPointer || { x: 0, y: 0 };
                await this.driver.cdp(session.tab, 'Input.dispatchMouseEvent', {
                  type: 'mousePressed', x: pt.x, y: pt.y, button: b, buttons: heldButtonsMask(session), clickCount: 1,
                }).catch(() => {});
                inputsDispatched++;
              }
            }
            if (Array.isArray(out.tapButtons)) {
              for (const item of out.tapButtons) {
                const spec = typeof item === 'string' ? { button: item } : item;
                const btn = spec?.button || 'left';
                if (btn === 'left' || btn === 'right' || btn === 'middle') {
                  await triggerPulseButton(`ctrl_b_${btn}`, btn, spec.intervalMs, spec.pulseMs, now);
                }
              }
            }
          }
          if (!orderedRules.length) return null;
        }
        for (let idx = 0; idx < orderedRules.length; idx++) {
          const rule = orderedRules[idx];
          if (rule.when && !evaluateVisualCondition(state, rule.when)) {
            if ((rule.action === 'hold_key' || rule.action === 'tap_key') && session.heldKeys.has(rule.key)) {
              session.heldKeys.delete(rule.key);
              await this.driver.cdp(session.tab, 'Input.dispatchKeyEvent', resolveCdpKey(rule.key, 'keyUp')).catch(() => {});
              inputsDispatched++;
            } else if ((rule.action === 'hold_button' || rule.action === 'tap_button') && session.heldButtons.has(rule.button || 'left')) {
              const btn = rule.button || 'left';
              session.heldButtons.delete(btn);
              const pt = session.lastPointer || { x: 0, y: 0 };
              await this.driver.cdp(session.tab, 'Input.dispatchMouseEvent', {
                type: 'mouseReleased', x: pt.x, y: pt.y, button: btn, buttons: heldButtonsMask(session), clickCount: 1,
              }).catch(() => {});
              inputsDispatched++;
            }
            continue;
          }
          if (rule.action === 'pointer') {
            const target = resolveEntity(state, rule.target);
            if (!target) continue;
            const lead = Number(rule.leadSec) || 0;
            await movePointer(
              target.cx + (target.vx || 0) * lead + (Number(rule.offsetX) || 0),
              target.cy + (target.vy || 0) * lead + (Number(rule.offsetY) || 0),
            );
          } else if ((rule.action === 'tap_key' || (rule.action === 'hold_key' && Number(rule.intervalMs) > 0)) && rule.key) {
            await triggerPulseKey(idx, rule.key, rule.intervalMs, rule.pulseMs, now);
          } else if (rule.action === 'hold_key' && rule.key && !session.heldKeys.has(rule.key)) {
            session.heldKeys.add(rule.key);
            await this.driver.cdp(session.tab, 'Input.dispatchKeyEvent', resolveCdpKey(rule.key, 'keyDown')).catch(() => {});
            inputsDispatched++;
          } else if (rule.action === 'tap_button' || (rule.action === 'hold_button' && Number(rule.intervalMs) > 0)) {
            await triggerPulseButton(idx, rule.button || 'left', rule.intervalMs, rule.pulseMs, now);
          } else if (rule.action === 'hold_button') {
            const btn = rule.button || 'left';
            if (!session.heldButtons.has(btn)) {
              session.heldButtons.add(btn);
              const pt = session.lastPointer || { x: 0, y: 0 };
              await this.driver.cdp(session.tab, 'Input.dispatchMouseEvent', {
                type: 'mousePressed', x: pt.x, y: pt.y, button: btn, buttons: heldButtonsMask(session), clickCount: 1,
              }).catch(() => {});
              inputsDispatched++;
            }
          }
        }
        return null;
      };

      let releasedInputs = { keys: [], buttons: [] };
      try {
        await new Promise((resolve) => {
          let done = false;
          let busy = false;
          const finish = (reason) => {
            if (done) return;
            done = true;
            wakeReason = reason;
            clearTimeout(timer);
            session.listeners.delete(onState);
            signal?.removeEventListener('abort', onAbort);
            resolve();
          };
          const onState = (st, isPreLoopFrame = false) => {
            if (done || busy) return;
            if (!isPreLoopFrame && wakeOn && evaluateVisualCondition(st, wakeOn)) { finish('wake_condition'); return; }
            busy = true;
            applyRules(st).then((res) => {
              if (res?.wake) finish(res.wakeReason || 'controller_wake');
            }).finally(() => { busy = false; });
          };
          const onAbort = () => finish('aborted');
          const timer = setTimeout(() => finish('timeout'), maxDurationMs);
          session.listeners.add(onState);
          signal?.addEventListener('abort', onAbort, { once: true });
          // Evaluate immediately against the latest state so unconditional rules fire on frame 0 even on static/paused canvases
          if (session.lastState) onState(session.lastState, true);
        });
      } finally {
        for (const t of pulseTimers) clearTimeout(t);
        pulseTimers.clear();
        pulsingKeys.clear();
        pulsingButtons.clear();
        releasedInputs = await this.releaseAllInputs(session);
      }

      const imageUrl = args.preview ? this.renderAnnotatedPreview(session) : null;
      return {
        visionId: session.visionId,
        tabId: session.tabId,
        wakeReason,
        durationMs: Date.now() - start,
        framesEvaluated,
        inputsDispatched,
        releasedInputs,
        ...(controller ? {
          memory: snapshotControllerMemory(session.controllerMemory),
          ...(lastDebug !== undefined ? { debug: lastDebug } : {}),
          ...(controllerError ? { controllerError } : {}),
        } : {}),
        state: sanitizePublicState(session.lastState),
        ...(imageUrl ? { imageUrl } : {}),
      };
    }

    throw fail(`Unsupported vision operation "${op}".`, 'BROWSER_VALIDATION');
  }
}
