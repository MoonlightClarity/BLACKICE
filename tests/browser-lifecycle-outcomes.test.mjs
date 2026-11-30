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

test('a superseded activation error remains observable without replacing the newer tab', async () => {
  const first = deferred(), f = surfaceFixture({ activate: tab => tab.id === 'first' ? first.promise : Promise.resolve() });
  const old = f.surface.perform(f.host, { action: 'attach', tabId: 'first', bounds })
    .then(result => ({ result }), error => ({ error }));
  await f.surface.perform(f.host, { action: 'attach', tabId: 'second', bounds });
  const failure = Error('The old browser page could not be found.');
  first.reject(failure);
  const outcome = await old;
  assert.equal(outcome.error, failure, 'Preserve the original error for the IPC diagnostic boundary.');
  assert.equal(outcome.result, undefined);
  assert.equal(f.surface.status().tabId, 'second');
  assert.deepEqual(f.effects.filter(effect => effect[0] === 'attach'), [['attach', 'second']]);
  f.surface.hide();
});

test('hiding pending activation preserves its late error without restoring a view', async () => {
  const first = deferred(), f = surfaceFixture({ activate: () => first.promise });
  const old = f.surface.perform(f.host, { action: 'attach', tabId: 'first', bounds })
    .then(result => ({ result }), error => ({ error }));
  const failure = Error('The old browser page closed.');
  f.surface.hide(); first.reject(failure);
  assert.deepEqual(await old, { error: failure });
  assert.deepEqual(f.surface.status(), { attached: false, tabId: null, bounds: null });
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
async function nativeFixture(t, { action, status = state => structuredClone(state) } = {}) {
  const dom = browserDOM(t), first = deferred(), calls = [], notifications = [], ordered = [];
  const frames = new Map(), timers = new Map(); let nextId = 0, firstRequested = false, attachedTab = null, addonSelection = null;
  Object.assign(window, {
    innerWidth: 1000, innerHeight: 800,
    requestAnimationFrame(callback) { const id = ++nextId; frames.set(id, callback); return id; },
    cancelAnimationFrame(id) { frames.delete(id); },
    setTimeout(callback) { const id = ++nextId; timers.set(id, callback); return id; },
    clearTimeout(id) { timers.delete(id); },
    relayDesktop: {
      onBrowserTabSelected(handler) { addonSelection = handler; return () => { addonSelection = null; }; },
      browserSurface(request) {
      calls.push(request); ordered.push({ kind: 'surface', request, selectedTab: dom.$('.next-browser-tab[aria-selected="true"]')?.dataset.tabId });
      if (request.action === 'hide') attachedTab = null;
      if (request.action === 'attach') {
        attachedTab = request.tabId;
        if (request.tabId === 'first' && !firstRequested) { firstRequested = true; return first.promise; }
      }
      return Promise.resolve({ attached: request.action === 'attach' || request.action === 'bounds', tabId: request.tabId || attachedTab });
    } },
  });
  const state = { tabs: [{ tabId: 'first', browser: 'relay', contained: true,
    visible: true, url: 'https://fixture.invalid/first', title: 'First' }], activeTab: 'first' };
  const workspace = createNativeBrowserWorkspace({
    mount: dom.mount, events: { subscribe: () => () => {} },
    notify(message, error) { notifications.push({ message, error }); },
    api: async (route, method = 'GET', body) => {
      ordered.push({ kind: 'api', route, method, body });
      if (route.startsWith('/api/browser/status')) return status(state);
      assert.equal(typeof action, 'function', 'The fixture must declare every action.');
      return action({ route, method, body, state });
    },
  });
  t.after(() => workspace.destroy());
  const paint = async () => {
    const pending = [...frames.values()]; frames.clear();
    for (const callback of pending) callback();
    await settle();
  };
  workspace.enter(); await settle(); await paint();
  assert.equal(calls.filter(call => call.action === 'attach' && call.tabId === 'first').length, 1);
  return { ...dom, state, first, calls, notifications, ordered, workspace, paint,
    selectAddon(tabId) { assert.equal(typeof addonSelection, 'function'); addonSelection(tabId); },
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

const survivingTab = () => ({ tabId: 'second', browser: 'relay', contained: true, visible: true,
  url: 'https://fixture.invalid/second', title: 'Second' });

for (const kind of ['close-error', 'close-detached', 'bulk-error']) {
  test('explicit close revokes obsolete display work before status arrives: ' + kind, async t => {
    const closing = deferred(); let closes = 0;
    const bulk = kind.startsWith('bulk');
    const f = await nativeFixture(t, { action: async ({ route, method, body, state }) => {
      assert.equal(method, 'POST');
      assert.equal(route, bulk ? '/api/browser/close-all' : '/api/browser/action');
      if (!bulk) assert.deepEqual(body, { action: 'close', browser: 'relay', tabId: 'first' });
      closes++; await closing.promise;
      state.tabs = state.tabs.filter(tab => tab.tabId !== 'first'); state.activeTab = 'second';
      return bulk ? { closed: 1, failedTabs: [], skippedInUseIds: ['second'], remainingTabIds: ['second'] } : { tabId: 'first', closed: true };
    } });
    f.state.tabs.push({ ...survivingTab(), ...(bulk ? { inUse: true } : {}) }); await f.refresh();
    window.confirm = () => true;
    const start = f.ordered.length;
    await f.click(bulk ? '#next-browser-close-all' : '.next-browser-tab-close'); await settle();
    if (kind.endsWith('detached')) f.first.resolve({ attached: false, tabId: null });
    else f.first.reject(Error('The closing browser page is gone.'));
    await settle(); await f.refresh(); await f.paint();
    const duringClose = f.ordered.slice(start).filter(item => item.kind === 'surface'), noticesDuringClose = [...f.notifications];
    closing.resolve(); await until(() => f.state.tabs.length === 1); await settle(); await f.paint(); await settle();
    const sequence = f.ordered.slice(start), post = sequence.findIndex(item => item.kind === 'api' && item.method === 'POST');
    assert.ok(post > 0 && sequence.slice(0, post).some(item => item.kind === 'surface' && item.request.action === 'hide'),
      'Revoke the selected display before dispatching close.');
    assert.equal(duringClose.some(({ request, selectedTab }) => request.action === 'attach' && request.tabId === 'first'
      || request.action === 'bounds' && selectedTab === 'first'), false,
      'Stale status and geometry cannot dispatch display work for the closing tab; a survivor may already be displayed.');
    assert.deepEqual(noticesDuringClose, []);
    assert.equal(closes, 1);
    assert.equal(f.$('.next-browser-tab[aria-selected="true"]').dataset.tabId, 'second');
    assert.equal(f.$('#next-browser-native-page').dataset.attached, 'true');
    assert.equal(f.notifications.some(notice => notice.error), false);
  });
}

for (const effect of ['survived', 'closed']) test('a failed close retains its error and reconciles the actual page without replay: ' + effect, async t => {
  const closing = deferred(), failure = Error('The browser could not close this tab.'); let closes = 0;
  const f = await nativeFixture(t, { action: async ({ body }) => {
    assert.equal(body.action, 'close'); closes++; return closing.promise;
  } });
  f.state.tabs.push(survivingTab()); await f.refresh();
  await f.click('.next-browser-tab-close'); await settle();
  f.first.resolve({ attached: false, tabId: null }); await settle(); await f.paint();
  if (effect === 'closed') { f.state.tabs = [f.state.tabs[1]]; f.state.activeTab = 'second'; }
  closing.reject(failure); await settle(); await f.paint(); await settle();
  assert.equal(closes, 1);
  assert.equal(f.$('.next-browser-tab[aria-selected="true"]').dataset.tabId, effect === 'closed' ? 'second' : 'first');
  assert.equal(f.$('#next-browser-native-page').dataset.attached, 'true');
  assert.deepEqual(f.notifications, [{ message: failure.message, error: true }]);
  assert.equal(f.$('#next-browser-status').textContent, failure.message);
  assert.equal(f.$('#next-browser-status').dataset.error, 'true');
});

test('closing a background tab does not detach the displayed selected page', async t => {
  const closing = deferred(); let closes = 0;
  const f = await nativeFixture(t, { action: async ({ body, state }) => {
    assert.equal(body.action, 'close'); assert.equal(body.tabId, 'second'); closes++; await closing.promise;
    state.tabs = state.tabs.filter(tab => tab.tabId !== 'second'); return { tabId: 'second', closed: true };
  } });
  f.first.resolve({ attached: true, tabId: 'first' }); await settle();
  f.state.tabs.push(survivingTab()); await f.refresh(); await f.paint();
  const start = f.calls.length;
  await f.click(f.mount.querySelectorAll('.next-browser-tab-close')[1]); await settle(); await f.paint();
  const duringClose = f.calls.slice(start);
  closing.resolve(); await settle(); await f.paint();
  assert.equal(closes, 1);
  assert.equal(duringClose.some(request => request.action === 'hide' || request.action === 'attach'), false);
  assert.equal(f.$('#next-browser-native-page').dataset.attached, 'true');
  assert.equal(f.$('.next-browser-tab[aria-selected="true"]').dataset.tabId, 'first');
  assert.deepEqual(f.notifications, []);
});

test('a confirmed close stays retired through failed and stale status responses', async t => {
  const closing = deferred(); let closes = 0, statusFailure = null, snapshot = null;
  const f = await nativeFixture(t, {
    status: state => {
      if (statusFailure) { const failure = statusFailure; statusFailure = null; throw failure; }
      return structuredClone(snapshot || state);
    },
    action: async ({ body, state }) => {
      assert.equal(body.action, 'close'); closes++; await closing.promise;
      state.tabs = state.tabs.filter(tab => tab.tabId !== 'first'); state.activeTab = 'second';
      return { tabId: 'first', closed: true };
    },
  });
  f.state.tabs.push(survivingTab()); await f.refresh();
  const beforeClose = structuredClone(f.state);
  f.first.resolve({ attached: true, tabId: 'first' }); await settle(); await f.paint();
  const start = f.ordered.length;
  await f.click('.next-browser-tab-close'); await settle();
  const readFailure = Error('Browser status is temporarily unavailable.');
  statusFailure = readFailure; closing.resolve(); await settle(); await f.paint();
  assert.equal(statusFailure, null, 'The first post-close status read reached the injected failure.');
  assert.ok(f.notifications.some(notice => notice.message === readFailure.message && notice.error));
  snapshot = beforeClose; await f.refresh(); await f.paint();
  assert.equal(f.$('.next-browser-tab[aria-selected="true"]').dataset.tabId, 'second');
  assert.equal(f.$('#next-browser-native-page').dataset.attached, 'true');
  assert.equal(Array.from(f.mount.querySelectorAll('.next-browser-tab')).some(tab => tab.dataset.tabId === 'first'), false,
    'A delayed snapshot cannot restore a tab whose close was confirmed.');
  snapshot = null; await f.refresh(); await f.paint();
  assert.equal(f.ordered.slice(start).some(item => item.kind === 'surface'
    && (item.request.action === 'attach' && item.request.tabId === 'first'
      || item.request.action === 'bounds' && item.selectedTab === 'first')), false);
  assert.equal(closes, 1);
});

test('an uncertain close stays blocked until fresh status restores its surviving tab', async t => {
  const closing = deferred(); let closes = 0, statusFailure = null;
  const closeFailure = Error('The browser close response was unavailable.');
  const readFailure = Error('The browser status response was unavailable.');
  const f = await nativeFixture(t, {
    status: state => {
      if (statusFailure) { const failure = statusFailure; statusFailure = null; throw failure; }
      return structuredClone(state);
    },
    action: async ({ body }) => { assert.equal(body.action, 'close'); closes++; return closing.promise; },
  });
  f.first.resolve({ attached: true, tabId: 'first' }); await settle(); await f.paint();
  const start = f.calls.length;
  await f.click('.next-browser-tab-close'); await settle();
  statusFailure = readFailure; closing.reject(closeFailure); await settle(); await f.paint();
  assert.equal(statusFailure, null);
  assert.equal(f.$('#next-browser-native-page').dataset.attached, 'false');
  assert.equal(f.calls.slice(start).some(request => request.action === 'attach' || request.action === 'bounds'), false,
    'A failed read cannot establish that the cached target is alive.');
  assert.deepEqual(f.notifications, [
    { message: readFailure.message, error: true }, { message: closeFailure.message, error: true },
  ]);
  await f.refresh(); await f.paint();
  assert.equal(f.$('.next-browser-tab[aria-selected="true"]').dataset.tabId, 'first');
  assert.equal(f.$('#next-browser-native-page').dataset.attached, 'true');
  assert.equal(f.$('#next-browser-status').textContent, closeFailure.message);
  assert.equal(closes, 1, 'Reconciliation reads status without replaying close.');
});

for (const selection of ['status', 'add-on']) test('successful replacement retires only the previous display error: ' + selection, async t => {
  const f = await nativeFixture(t), failure = Error('The original browser page could not be displayed.');
  f.first.reject(failure); await settle(); await f.paint();
  assert.equal(f.$('#next-browser-status').textContent, failure.message);
  assert.equal(f.$('#next-browser-status').dataset.error, 'true');
  const originalNotifications = [...f.notifications];
  if (selection === 'add-on') { f.state.tabs.push(survivingTab()); f.selectAddon('second'); await settle(); }
  else { f.state.tabs = [survivingTab()]; f.state.activeTab = 'second'; await f.refresh(); }
  await f.paint(); await settle();
  assert.equal(f.$('.next-browser-tab[aria-selected="true"]').dataset.tabId, 'second');
  assert.equal(f.$('#next-browser-native-page').dataset.attached, 'true');
  assert.equal(f.$('#next-browser-status').textContent, '');
  assert.equal(f.$('#next-browser-status').dataset.error, 'false');
  assert.deepEqual(f.notifications, originalNotifications, 'Retiring the current banner does not erase the original error notification.');
  assert.equal(f.calls.filter(call => call.action === 'attach' && call.tabId === 'first').length, 1);
});

test('a replacement page does not erase an unrelated failed browser operation', async t => {
  const operationFailure = Error('The requested reload failed.');
  const f = await nativeFixture(t, { action: async ({ body }) => {
    assert.equal(body.action, 'reload'); throw operationFailure;
  } });
  f.first.reject(Error('The original display failed.')); await settle(); await f.paint();
  await f.click('#next-browser-reload'); await settle();
  assert.equal(f.$('#next-browser-status').textContent, operationFailure.message);
  f.state.tabs = [survivingTab()]; f.state.activeTab = 'second'; await f.refresh(); await f.paint(); await settle();
  assert.equal(f.$('#next-browser-native-page').dataset.attached, 'true');
  assert.equal(f.$('#next-browser-status').dataset.error, 'true');
  assert.equal(f.$('#next-browser-status').textContent, operationFailure.message);
  assert.ok(f.notifications.some(notice => notice.message === operationFailure.message && notice.error));
});
