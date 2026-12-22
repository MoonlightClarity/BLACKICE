import test from 'node:test';
import assert from 'node:assert/strict';
import { BrowserVisionService } from '../desktop/browser-vision.mjs';
import { BROWSER_TOOL } from '../lib/browser.mjs';
import { capabilityGuidance } from '../lib/tool-routing.mjs';
import { hasBundledSkill, readBundledSkill } from '../lib/skill-library.mjs';

test('vision loop supports simultaneous multi-key, case-insensitive aliases, pulse-to-hold promotion, state-transition release, timing fields, and stale wakeOn suppression', async () => {
  const cdpLog = [];
  const mockDriver = {
    async cdp(_tab, method, params) {
      cdpLog.push({ method, params, at: Date.now() });
      return {};
    },
  };
  const mgr = new BrowserVisionService({ driver: mockDriver });
  const session = {
    visionId: 'vis_unit_1',
    tabId: 'tab_1',
    tab: { contents: { isDestroyed: () => false, focus: () => {} } },
    listeners: new Set(),
    heldKeys: new Set(),
    heldButtons: new Set(),
    lastPointer: { x: 100, y: 100 },
    controllerMemory: {},
    lastState: { frame: 1, tsMs: Date.now() - 5000, roi: { x: 0, y: 0, width: 640, height: 480 }, templates: {}, motion: [], colors: {}, regions: { r1: { changed: true } } },
    framesProcessed: 1,
  };
  mgr.sessions.set(session.visionId, session);

  const feed = setInterval(() => {
    const st = { frame: ++session.framesProcessed, tsMs: Date.now(), roi: session.lastState.roi, templates: {}, motion: [], colors: {}, regions: { r1: { changed: false } } };
    session.lastState = st;
    for (const fn of [...session.listeners]) fn(st);
  }, 40);

  try {
    const res = await mgr.execute({
      operation: 'loop',
      visionId: session.visionId,
      maxDurationMs: 320,
      wakeOn: { kind: 'region_changed', region: 'r1' },
      controller: `
        memory.seen = (memory.seen || []);
        memory.seen.push({ f: state.loopFrame, e: state.elapsedMs, dt: state.dtMs, hk: state.held.keys, hb: state.held.buttons });
        if (state.loopFrame === 0) return { keys: ['ArrowUp', 'space'], tapKeys: [{ key: 'z', intervalMs: 200, pulseMs: 60 }] };
        if (state.loopFrame === 1) return { keys: ['ArrowUp', 'Space', 'z'] };
        if (state.loopFrame === 2) return { buttons: ['left'] };
        if (state.loopFrame === 3) return null;
        return { buttons: ['left'] };
      `,
    });

    assert.equal(res.wakeReason, 'timeout');
    assert.ok(res.framesEvaluated >= 4);
    assert.equal(res.memory.seen[0].f, 0);
    assert.equal(res.memory.seen[1].f, 1);
    assert.ok(res.memory.seen[2].e > 0);

    const downs = cdpLog.filter(e => e.method === 'Input.dispatchKeyEvent' && e.params.type === 'keyDown');
    assert.ok(downs.some(e => e.params.code === 'ArrowUp' && e.params.windowsVirtualKeyCode === 38));
    assert.ok(downs.some(e => e.params.code === 'Space' && e.params.windowsVirtualKeyCode === 32 && e.params.key === ' '));
    assert.ok(downs.some(e => e.params.code === 'KeyZ' && e.params.windowsVirtualKeyCode === 90));

    assert.deepEqual(res.memory.seen[3].hk, []);
    assert.deepEqual(res.memory.seen[3].hb, ['left']);
    assert.deepEqual(res.releasedInputs.buttons, ['left']);
    assert.deepEqual(res.releasedInputs.keys, []);
  } finally {
    clearInterval(feed);
  }
});

test('vision loop reuses last compiled controller when controller and rules are omitted', async () => {
  const mockDriver = { async cdp() { return {}; } };
  const mgr = new BrowserVisionService({ driver: mockDriver });
  const session = {
    visionId: 'vis_unit_reuse',
    tabId: 'tab_1',
    tab: { contents: { isDestroyed: () => false, focus: () => {} } },
    listeners: new Set(),
    heldKeys: new Set(),
    heldButtons: new Set(),
    lastPointer: { x: 100, y: 100 },
    controllerMemory: {},
    lastState: { frame: 1, tsMs: Date.now(), roi: { x: 0, y: 0, width: 640, height: 480 }, templates: {}, motion: [], colors: {}, regions: {} },
    framesProcessed: 1,
  };
  mgr.sessions.set(session.visionId, session);

  const r1 = await mgr.execute({
    operation: 'loop',
    visionId: session.visionId,
    maxDurationMs: 120,
    memory: { mode: 'attack' },
    controller: 'memory.runs = (memory.runs || 0) + 1; return { keys: memory.mode === "flee" ? ["ArrowDown"] : ["ArrowUp"], debug: memory.mode };',
  });
  assert.equal(r1.debug, 'attack');
  assert.deepEqual(r1.releasedInputs.keys, ['ArrowUp']);

  const r2 = await mgr.execute({
    operation: 'loop',
    visionId: session.visionId,
    maxDurationMs: 120,
    memory: { mode: 'flee' },
  });
  assert.equal(r2.debug, 'flee');
  assert.deepEqual(r2.releasedInputs.keys, ['ArrowDown']);
  assert.ok(r2.memory.runs >= 2);
});

test('tool routing advertises action:"vision" and library-unfamiliar-interactive-app skill is bundled', async () => {
  const guidance = capabilityGuidance([BROWSER_TOOL]);
  assert.ok(guidance.includes('action:"vision"'));
  assert.ok(guidance.includes('300000'));
  assert.equal(await hasBundledSkill('library-unfamiliar-interactive-app'), true);
  const skill = await readBundledSkill('library-unfamiliar-interactive-app');
  assert.equal(skill?.id, 'library-unfamiliar-interactive-app');
  assert.ok((skill?.body || skill?.content || '').length > 500);
});
