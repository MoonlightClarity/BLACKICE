import test from 'node:test';
import assert from 'node:assert/strict';
import { BrowserSurfaceHost } from '../desktop/browser-surface.mjs';
import { createNativeBrowserWorkspace } from '../public/next/workspaces/browser-native.mjs';
import { createBrowserWorkspace } from '../public/next/workspaces/browser.mjs';
import { planningDOM } from './fixture-planning-dom.mjs';

const settle = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
async function until(read) {
  for (let i = 0; i < 80; i++) { if (read()) return; await settle(); }
  throw Error('Browser lifecycle fixture did not settle.');
}
const bounds = { x: 20, y: 100, width: 700, height: 450 };
function surfaceFixture({ activate = async () => {}, save = async () => {} } = {}) {
  const effects = [], pages = new Map(['first', 'second'].map(id => [id, {
    id, window: { liveSurface: true, isDestroyed: () => false,
      attach: () => effects.push(['attach', id]), hide: () => effects.push(['hide', id]) },
  }]));
  const driver = {
    tab(id) { const tab = pages.get(id); if (!tab) throw Error('Missing tab.'); return tab; },
    activate, async setHumanSurface(tab, enabled) { tab.humanSurface = enabled; },
    persist() {}, savedStatus: save, emit() {},
  };
  const surface = new BrowserSurfaceHost(driver);
  const host = { isDestroyed: () => false, isVisible: () => true, getContentSize: () => [1000, 800] };
  return { surface, host, effects, pages };
}

test('a superseded activation error cannot replace the successfully attached newer tab outcome', async () => {
  const first = deferred(), f = surfaceFixture({ activate: tab => tab.id === 'first' ? first.promise : Promise.resolve() });
  const old = f.surface.perform(f.host, { action: 'attach', tabId: 'first', bounds })
    .then(result => ({ result }), error => ({ error }));
  await f.surface.perform(f.host, { action: 'attach', tabId: 'second', bounds });
  first.reject(Error('The old browser page could not be found.'));
  const outcome = await old;
  assert.equal(outcome.error, undefined, 'An obsolete request is not a current attachment failure.');
  assert.equal(outcome.result.tabId, 'second');
  assert.equal(f.surface.status().tabId, 'second');
  assert.deepEqual(f.effects.filter(effect => effect[0] === 'attach'), [['attach', 'second']]);
  f.surface.hide();
});

test('hiding a pending activation also makes its late rejection obsolete', async () => {
  const first = deferred(), f = surfaceFixture({ activate: () => first.promise });
  const old = f.surface.perform(f.host, { action: 'attach', tabId: 'first', bounds })
    .then(result => ({ result }), error => ({ error }));
  f.surface.hide(); first.reject(Error('The old browser page closed.'));
  assert.deepEqual(await old, { result: { attached: false, tabId: null, bounds: null } });
  assert.deepEqual(f.effects.filter(effect => effect[0] === 'attach'), []);
});

test('current activation and post-attachment save errors remain failures', async () => {
  for (const phase of ['activate', 'save']) {
    const failure = Error('Current ' + phase + ' failed.');
    const f = surfaceFixture({ [phase]: async () => { throw failure; } });
    await assert.rejects(f.surface.perform(f.host, { action: 'attach', tabId: 'first', bounds }), error => error === failure);
    assert.equal(f.surface.status().attached, false);
    assert.equal(f.pages.get('first').humanSurface, false);
  }
});

function browserDOM(t) {
  const dom = planningDOM(t);
  dom.document.defaultView = globalThis.window;
  dom.document.createDocumentFragment = () => dom.element('fragment');
  const prototype = Object.getPrototypeOf(dom.mount);
  prototype.replaceChildren = function(...children) {
    for (const child of this.children) child.parentElement = null;
    this.children = []; this.rawText = ''; this.markup = ''; this.append(...children);
  };
  return dom;
}
async function nativeFixture(t) {
  const dom = browserDOM(t), first = deferred(), calls = [], notifications = [];
  const frames = new Map(), timers = new Map(); let nextId = 0;
  Object.assign(window, {
    innerWidth: 1000, innerHeight: 800,
    requestAnimationFrame(callback) { const id = ++nextId; frames.set(id, callback); return id; },
    cancelAnimationFrame(id) { frames.delete(id); },
    setTimeout(callback) { const id = ++nextId; timers.set(id, callback); return id; },
    clearTimeout(id) { timers.delete(id); },
    relayDesktop: { browserSurface(request) {
      calls.push(request);
      if (request.action === 'attach' && request.tabId === 'first') return first.promise;
      return Promise.resolve({ attached: request.action === 'attach' || request.action === 'bounds', tabId: request.tabId || 'second' });
    } },
  });
  const state = { tabs: [{ tabId: 'first', browser: 'relay', contained: true,
    visible: true, url: 'https://fixture.invalid/first', title: 'First' }], activeTab: 'first' };
  const workspace = createNativeBrowserWorkspace({
    mount: dom.mount, events: { subscribe: () => () => {} },
    notify(message, error) { notifications.push({ message, error }); },
    api: async route => { assert.ok(route.startsWith('/api/browser/status')); return structuredClone(state); },
  });
  t.after(() => workspace.destroy());
  const paint = async () => {
    const pending = [...frames.values()]; frames.clear();
    for (const callback of pending) callback();
    await settle();
  };
  workspace.enter(); await settle(); await paint();
  assert.equal(calls.filter(call => call.action === 'attach' && call.tabId === 'first').length, 1);
  return { ...dom, state, first, calls, notifications, workspace, paint,
    async refresh() { workspace.openConversationId('fixture'); await settle(); } };
}

for (const replacement of ['popup', 'closed selected tab']) {
  test('status selection revokes an old attachment before the next paint: ' + replacement, async t => {
    const f = await nativeFixture(t);
    const next = { tabId: 'second', browser: 'relay', contained: true, visible: true,
      url: 'https://fixture.invalid/second', title: 'Second',
      ...(replacement === 'popup' ? { parentTabId: 'first' } : {}) };
    if (replacement === 'popup') f.state.tabs.push(next);
    else { f.state.tabs = [next]; f.state.activeTab = 'second'; }
    await f.refresh();
    assert.equal(f.$('.next-browser-tab[aria-selected="true"]').dataset.tabId, 'second');
    // The old request rejects after selection changed, before geometry attaches the replacement.
    f.first.reject(Error('The old browser page could not be found.'));
    await settle(); await f.paint();
    assert.ok(f.calls.some(call => call.action === 'attach' && call.tabId === 'second'));
    assert.equal(f.$('#next-browser-native-page').dataset.attached, 'true');
    assert.notEqual(f.$('#next-browser-status').dataset.error, 'true');
    assert.deepEqual(f.notifications, [], 'An old page error must not become the replacement page status or toast.');
  });
}

test('a current native attachment error still reaches the page status and notification', async t => {
  const f = await nativeFixture(t);
  f.first.reject(Error('The current browser page is unavailable.'));
  await settle(); await f.paint();
  assert.equal(f.$('#next-browser-status').dataset.error, 'true');
  assert.match(f.$('#next-browser-status').textContent, /current browser page/);
  assert.deepEqual(f.notifications, [{ message: 'The current browser page is unavailable.', error: true }]);
  assert.equal(f.calls.filter(call => call.action === 'attach').length, 1, 'Passive painting must not replay a failed attachment.');
});

async function fallbackFixture(t) {
  const dom = browserDOM(t), pending = deferred(), calls = [], notifications = [];
  const page = { browser: 'relay', visible: false, tabId: 'first',
    url: 'https://fixture.invalid/first', documentId: 'first:1', title: 'First' };
  const workspace = createBrowserWorkspace({
    mount: dom.mount, events: { subscribe: () => () => {} },
    notify(message, error) { notifications.push({ message, error }); },
    api: async (route, method = 'GET', body) => {
      calls.push({ route, method, body });
      if (route.startsWith('/api/browser/status')) return { tabs: [page], activeTab: page.tabId };
      assert.equal(route, '/api/browser/action');
      if (body.action === 'screenshot') return { ...page, width: 1280, height: 900, imageUrl: 'data:image/png;base64,aGVsbG8=' };
      assert.equal(body.action, 'read'); return pending.promise;
    },
  });
  t.after(() => workspace.destroy()); workspace.enter();
  await until(() => dom.$('#next-browser-image') && !dom.$('#next-browser-inspect').disabled);
  await dom.click('#next-browser-inspect');
  await until(() => calls.some(call => call.body?.action === 'read'));
  return { ...dom, workspace, pending, calls, notifications };
}

test('a fallback operation error from a departed lifecycle does not become the reentered page error', async t => {
  const f = await fallbackFixture(t);
  f.workspace.leave(); f.workspace.enter(); await settle();
  f.pending.reject(Error('The old browser page could not be found.'));
  await settle();
  assert.deepEqual(f.notifications, [], 'Returning to Browser must not publish a previous lifecycle error.');
  assert.notEqual(f.$('#next-browser-status').dataset.error, 'true');
  assert.equal(f.calls.filter(call => call.body?.action === 'read').length, 1, 'Suppressing an obsolete notice never retries input.');
});

test('a current fallback operation failure remains visible', async t => {
  const f = await fallbackFixture(t);
  f.pending.reject(Error('The current browser page is unavailable.'));
  await settle();
  assert.equal(f.$('#next-browser-status').dataset.error, 'true');
  assert.match(f.$('#next-browser-status').textContent, /current browser page/);
  assert.deepEqual(f.notifications, [{ message: 'The current browser page is unavailable.', error: true }]);
});
