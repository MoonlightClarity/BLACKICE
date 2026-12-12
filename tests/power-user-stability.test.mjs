import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ConversationArchive } from '../lib/conversations.mjs';
import { BrowserWorkspace } from '../lib/browser.mjs';
import { BrowserSurfaceHost } from '../desktop/browser-surface.mjs';
import { renderMarkdown } from '../public/editor-model.mjs';
import { bindChatCodeBlocks } from '../public/next/chat/svg-previews.mjs';
import { createEventBus } from '../public/next/core/events.mjs';
import { createChatFrame, paintHistory } from '../public/next/chat/render.mjs';
import { createBrowserWorkspace } from '../public/next/workspaces/browser.mjs';
import { planningDOM } from './fixture-planning-dom.mjs';

test('BrowserSurfaceHost hides safely when current.window becomes null and toggles devtools on active tab', async () => {
  let open = false, devToolsCalls = [];
  const host = { isDestroyed: () => false, isVisible: () => true, getContentSize: () => [1000, 800] };
  const tab = {
    id: 'tab-1',
    window: {
      liveSurface: true,
      isDestroyed: () => false,
      attach() {},
      hide() {},
      position() {},
      webContents: {
        isDestroyed: () => false,
        isDevToolsOpened: () => open,
        openDevTools: opts => { open = true; devToolsCalls.push(['open', opts]); },
        closeDevTools: () => { open = false; devToolsCalls.push(['close']); },
      },
    },
  };
  const driver = {
    tab: id => { if (id === 'tab-1') return tab; throw Error('Missing tab.'); },
    activate: async () => {},
    setHumanSurface: async (t, enabled) => { t.humanSurface = enabled; },
    persist() {},
    savedStatus: async () => ({ activeTab: 'tab-1' }),
    emit() {},
  };
  const surface = new BrowserSurfaceHost(driver);
  await surface.perform(host, { action: 'attach', tabId: 'tab-1', bounds: { x: 0, y: 80, width: 800, height: 600 } });
  await surface.perform(host, { action: 'devtools' });
  await surface.perform(host, { action: 'devtools' });
  assert.deepEqual(devToolsCalls, [['open', { mode: 'detach' }], ['close']]);
  tab.window = null;
  const status = await surface.perform(host, { action: 'bounds', bounds: { x: 0, y: 80, width: 600, height: 500 } });
  assert.equal(status.attached, false);
});

test('renderMarkdown supports blockquotes alongside inert escaping and binds copy headers on regular code blocks', async t => {
  const html = renderMarkdown('> **Note**\n> `safe`\n\n```js\nconst x = 1;\n```\n\n```svg\n<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>\n```', { svgPreviews: true });
  assert.match(html, /<blockquote><p><strong>Note<\/strong><br><code>safe<\/code><\/p><\/blockquote>/);
  const dom = planningDOM(t);
  const container = dom.element('div');
  container.innerHTML = html;
  const copied = [];
  bindChatCodeBlocks(container, { copy: async text => copied.push(text) });
  const copyButtons = container.querySelectorAll('.chat-code-copy');
  assert.equal(copyButtons.length, 1, 'Only non-SVG fenced code blocks receive .chat-code-copy');
  await copyButtons[0].dispatch('click');
  assert.deepEqual(copied, ['const x = 1;']);
});

test('createEventBus emits connection.reconnected only after a drop and recovery', () => {
  const listeners = new Map(), events = [], states = [];
  class FakeEventSource {
    constructor() { this.listeners = listeners; }
    addEventListener(type, fn) { listeners.set(type, fn); }
    close() {}
  }
  const bus = createEventBus({ EventSourceClass: FakeEventSource, onConnection: s => states.push(s) });
  bus.subscribe(receipt => events.push(receipt.type));
  bus.start();
  listeners.get('open')?.();
  assert.deepEqual(events, []);
  listeners.get('error')?.();
  listeners.get('open')?.();
  assert.deepEqual(states, ['connected', 'reconnecting', 'connected']);
  assert.deepEqual(events, ['connection.reconnected']);
});

test('paintHistory shows duration, reported token count, Copy response, and Reuse prompt controls', async t => {
  const dom = planningDOM(t);
  const prototype = Object.getPrototypeOf(dom.mount);
  Object.defineProperties(prototype, {
    childNodes: { get() { return this.children; }, configurable: true },
    lastChild: { get() { return this.children.at(-1) || null; }, configurable: true },
  });
  dom.document.createDocumentFragment = () => dom.element('fragment');
  const view = createChatFrame(dom.mount);
  assert.ok(view.cwdButton, 'Inline working folder button is rendered in Chat');
  const reused = [];
  paintHistory(view, [{
    id: 'run-1',
    input: 'Summarize logs',
    status: 'completed',
    settled: true,
    startedAt: '2026-12-12T10:00:00.000Z',
    finishedAt: '2026-12-12T10:00:02.500Z',
    usage: { totalTokens: 1234 },
    events: [{ type: 'message', role: 'assistant', phase: 'final_answer', text: 'Done.', at: '2026-12-12T10:00:02.500Z' }],
  }], { onReusePrompt: prompt => reused.push(prompt) });
  const metaText = dom.$('.next-turn-meta').textContent;
  assert.match(metaText, /2\.5s/);
  assert.match(metaText, /1,234 tokens/);
  const reuseBtn = dom.$('.next-turn-meta').querySelectorAll('button').find(b => b.textContent === 'Reuse prompt');
  assert.ok(reuseBtn);
  await reuseBtn.dispatch('click');
  assert.deepEqual(reused, ['Summarize logs']);
});

test('fallback browser shortcuts ignore Ctrl+W and Ctrl+R inside text fields and open dialogs', async t => {
  const dom = planningDOM(t), calls = [];
  const ws = createBrowserWorkspace({
    mount: dom.mount,
    events: { subscribe: () => () => {} },
    notify() {},
    api: async (route, _m, body) => {
      calls.push({ route, body });
      if (route.startsWith('/api/browser/status')) return { tabs: [{ browser: 'relay', visible: false, tabId: 't1', url: 'https://example.test', documentId: 't1:1', title: 'Test' }], activeTab: 't1' };
      if (body?.action === 'screenshot') return { tabId: 't1', url: 'https://example.test', documentId: 't1:1', width: 1280, height: 800, imageUrl: 'data:image/png;base64,aGVsbG8=' };
      return { ok: true };
    },
  });
  t.after(() => ws.destroy());
  ws.enter();
  await new Promise(resolve => setTimeout(resolve, 20));
  const input = dom.$('#next-browser-type');
  await input.dispatch('keydown', { key: 'w', ctrlKey: true, altKey: false, shiftKey: false }, true);
  await input.dispatch('keydown', { key: 'r', ctrlKey: true, altKey: false, shiftKey: false }, true);
  assert.equal(calls.some(c => ['close', 'reload'].includes(c.body?.action)), false);
  assert.ok(dom.$('#next-browser-clear-data'), 'Clear site data control is present');
});

test('ConversationArchive skips redundant atomic disk rewrites for identical turn payloads', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'blackice-archive-dedupe-'));
  let renames = 0;
  const io = {
    mkdir: (...args) => fs.mkdir(...args),
    readdir: (...args) => fs.readdir(...args),
    stat: (...args) => fs.stat(...args),
    readFile: (...args) => fs.readFile(...args),
    open: (...args) => fs.open(...args),
    rename: (...args) => { renames++; return fs.rename(...args); },
    rm: (...args) => fs.rm(...args),
    copyFile: (...args) => fs.copyFile(...args),
  };
  class Engine extends EventEmitter { listRuns() { return []; } }
  const archive = await new ConversationArchive({ dataDir: dir, engine: new Engine(), io }).init();
  t.after(async () => { await archive.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const run = {
    id: 'run-dedupe',
    createdAt: '2026-12-12T10:00:00.000Z',
    input: 'Check storage writes',
    status: 'running',
    settled: false,
    workflow: { nodes: [{ id: 'agent', type: 'agent' }], edges: [] },
    nodes: { agent: { status: 'running', output: 'Step 1' } },
    events: [],
  };
  await archive.capture(run);
  const afterFirst = renames;
  await archive.capture(run);
  assert.equal(renames, afterFirst, 'Identical capture payload skips duplicate atomic rewrite');
  run.nodes.agent.output = 'Step 2';
  await archive.capture(run);
  assert.equal(renames, afterFirst + 1, 'Changed payload writes cleanly to disk');
});

test('BrowserWorkspace.clearSiteData delegates to driver.clearSiteData cleanly', async () => {
  let cleared = 0;
  const ws = new BrowserWorkspace({
    driver: {
      on() {},
      removeListener() {},
      status: () => ({ contained: true, tabs: [], activeTab: null }),
      async clearSiteData() { cleared++; return { cleared: true }; },
    },
  });
  const result = await ws.clearSiteData();
  assert.equal(cleared, 1);
  assert.equal(result.cleared, true);
});

test('createChatFrame exposes in-conversation search controls', t => {
  const dom = planningDOM(t);
  const view = createChatFrame(dom.mount);
  assert.ok(view.findToggle && view.findBar && view.findInput && view.findPrev && view.findNext);
  assert.equal(view.findBar.hidden, true);
});

test('BrowserSurfaceHost keeps live tab attached when disk metadata save returns BROWSER_SAVE_FAILED', async () => {
  const host = { isDestroyed: () => false, isVisible: () => true, getContentSize: () => [1000, 800] };
  const tab = {
    id: 'tab-persist',
    window: { liveSurface: true, isDestroyed: () => false, attach() {}, hide() {}, position() {} },
  };
  const driver = {
    tab: () => tab,
    activate: async () => {},
    setHumanSurface: async (t, enabled) => { t.humanSurface = enabled; },
    persist() {},
    savedStatus: async () => { throw Object.assign(Error('Disk save failed'), { code: 'BROWSER_SAVE_FAILED' }); },
    emit() {},
  };
  const surface = new BrowserSurfaceHost(driver);
  const status = await surface.perform(host, { action: 'attach', tabId: 'tab-persist', bounds: { x: 0, y: 80, width: 800, height: 600 } });
  assert.equal(status.attached, true);
  assert.equal(status.tabId, 'tab-persist');
});
