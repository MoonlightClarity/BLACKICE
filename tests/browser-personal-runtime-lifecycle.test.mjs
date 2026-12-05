import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BrowserAddons } from '../desktop/browser-addons.mjs';
import { createBrowserPersonalRuntime } from '../desktop/browser-personal-runtime.mjs';

class Contents extends EventEmitter {
  constructor(id, session) { super(); this.id = id; this.session = session; this.destroyed = false; }
  isDestroyed() { return this.destroyed; }
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit('destroyed');
  }
}

// The pinned 4.10 shim calls this void callback both for chrome.tabs.remove and
// after WebContents destruction. It does not consume a returned Promise.
class CallbackShim extends EventEmitter {
  constructor(options) {
    super(); this.options = options; this.tabs = new Set(); this.hosts = new Map(); this.active = new Map();
  }
  addTab(contents, host) {
    if (this.tabs.has(contents)) return;
    this.tabs.add(contents); this.hosts.set(contents, host);
    // 4.10 observes every registered tab as created AND activated.
    this.selectTab(contents);
    contents.once('destroyed', () => this.removeTab(contents));
  }
  removeTab(contents) {
    if (this.failNextRemove) {
      const error = this.failNextRemove; this.failNextRemove = null; throw error;
    }
    if (!this.tabs.has(contents)) return;
    const host = this.hosts.get(contents);
    this.tabs.delete(contents); this.hosts.delete(contents);
    this.options.removeTab?.(contents, host);
  }
  selectTab(contents) {
    const host = this.hosts.get(contents);
    if (!host || this.active.get(host) === contents) return;
    this.active.set(host, contents); this.options.selectTab?.(contents, host);
  }
}

async function fixture(t, count = 1) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'blackice-tab-removal-'));
  const calls = { close: [], persist: 0, savedStatus: 0, callback: [], rejected: [], selections: [] };
  const pending = [], injected = new WeakSet();
  const originalInit = BrowserAddons.prototype.init;
  t.mock.method(BrowserAddons.prototype, 'init', function () {
    if (!injected.has(this)) {
      injected.add(this);
      this.runtimeFactory = async () => ({
        ElectronChromeExtensions: CallbackShim,
        installChromeWebStore: async () => {},
      });
      const remove = this.removeBrowserTab;
      this.removeBrowserTab = (...args) => {
        const record = { contentsId: args[0].id, returned: undefined, threw: null };
        calls.callback.push(record);
        try {
          record.returned = remove(...args);
          if (record.returned && typeof record.returned.then === 'function') {
            // Observe a broken async contract without leaking it into node:test.
            // The assertions still reject every returned Promise.
            pending.push(Promise.resolve(record.returned).catch(error => { calls.rejected.push(error); }));
          }
          return record.returned;
        } catch (error) { record.threw = error; throw error; }
      };
    }
    return originalInit.call(this);
  });
  const extensions = Object.assign(new EventEmitter(), {
    getExtension: () => undefined, getAllExtensions: () => [], removeExtension() {},
  });
  const session = { extensions };
  const makeHost = id => ({
    id, isDestroyed: () => false, getContentSize: () => [1200, 800],
    webContents: { id: id + 1000, send: (...message) => calls.selections.push(message), getZoomFactor: () => 1 },
  });
  let host = makeHost(10), closeFailure = null;
  const driver = Object.assign(new EventEmitter(), {
    session, tabs: new Map(), closed: false, activeTab: null, surface: { current: null },
    liveTabs() { return [...this.tabs.values()].filter(tab => tab.window && !tab.window.isDestroyed()); },
    persist() { calls.persist++; },
    async savedStatus() { calls.savedStatus++; return { saved: true }; },
    closeTab(tab) {
      calls.close.push(tab.id);
      if (closeFailure) throw closeFailure;
      if (tab.closing) return;
      tab.closing = true;
      tab.suspending = false;
      tab.window?.webContents.destroy();
      if (this.tabs.has(tab.id)) this.tabs.delete(tab.id);
      this.persist();
      this.emit('changed');
    },
  });
  const tabs = [], contents = [];
  for (let index = 0; index < count; index++) {
    const wc = new Contents(index + 1, session);
    const tab = { id: 'tab-' + (index + 1), url: 'about:blank', title: 'Fixture',
      window: { webContents: wc, isDestroyed: () => wc.isDestroyed() } };
    tabs.push(tab); contents.push(wc); driver.tabs.set(tab.id, tab);
    // The real native wrapper installs this listener before add-on registration.
    wc.once('destroyed', () => {
      tab.window = null;
      if (!tab.suspending) driver.tabs.delete(tab.id);
      if (driver.activeTab === tab.id) driver.activeTab = [...driver.tabs.keys()][0] || null;
      driver.surface.current = driver.tabs.get(driver.activeTab) || null;
      driver.persist(); driver.emit('changed');
    });
  }
  driver.activeTab = tabs[0].id; driver.surface.current = tabs[0];
  const router = { activeTab: driver.activeTab };
  let runtime;
  t.after(async () => {
    runtime?.dispose();
    await Promise.all(pending);
    for (const wc of contents) wc.destroy();
    await Promise.all(pending);
    await fs.rm(directory, { recursive: true, force: true });
  });
  runtime = await createBrowserPersonalRuntime({
    driver, router, dataDir: directory, getHostWindow: () => host, shell: {}, dialog: {},
  });
  await runtime.addonsReady;
  runtime.synchronize();
  assert.equal(runtime.addons.shim.tabs.size, count, 'Every native fixture tab was registered.');
  calls.close.length = 0; calls.persist = 0; calls.savedStatus = 0;
  calls.callback.length = 0; calls.rejected.length = 0;
  const assertVoid = async () => {
    await Promise.all(pending);
    assert.ok(calls.callback.every(call => call.returned === undefined), 'The shim callback must return void, never a Promise.');
    assert.deepEqual(calls.rejected, [], 'Normal removal must not leave a rejected callback.');
  };
  return { runtime, addons: runtime.addons, shim: runtime.addons.shim, driver, calls,
    tab: tabs[0], contents: contents[0], tabs, allContents: contents, assertVoid,
    replaceHost: () => { host = makeHost(host.id + 1); return host; },
    failClose: error => { closeFailure = error; } };
}

test('registration and host mirroring preserve selection while an extension request selects once', async t => {
  const f = await fixture(t, 2);
  assert.equal(f.driver.activeTab, f.tab.id);
  assert.deepEqual(f.calls.selections, []);
  const host = f.shim.hosts.get(f.contents);
  assert.equal(f.shim.active.get(host), f.contents);

  const background = new Contents(30, f.driver.session);
  const tab = { id: 'background', owner: { taskId: 'background-run' },
    window: { webContents: background, isDestroyed: () => background.isDestroyed() } };
  f.driver.tabs.set(tab.id, tab);
  f.driver.emit('tab-materialized');
  f.driver.emit('changed');
  assert.equal(f.shim.tabs.has(background), true);
  assert.equal(f.driver.activeTab, f.tab.id);
  assert.equal(f.shim.active.get(host), f.contents);
  assert.deepEqual(f.calls.selections, []);

  f.shim.selectTab(background);
  assert.equal(f.driver.activeTab, tab.id);
  assert.deepEqual(f.calls.selections, [['relay:browser-tab-selected', tab.id]]);
});

test('native destruction after driver retirement does not request another close', async t => {
  const f = await fixture(t, 2);
  f.contents.destroy();
  assert.equal(f.tab.window, null);
  assert.equal(f.driver.tabs.has(f.tab.id), false);
  assert.deepEqual(f.calls.close, []);
  assert.equal(f.calls.callback.length, 1);
  assert.equal(f.shim.tabs.has(f.contents), false);
  assert.equal(f.driver.tabs.get(f.tabs[1].id), f.tabs[1]);
  assert.equal(f.allContents[1].isDestroyed(), false);
  await f.assertVoid();
});

test('repeated destruction remains a completed native notification', async t => {
  const f = await fixture(t);
  f.contents.destroy(); f.contents.destroy(); f.shim.removeTab(f.contents);
  assert.deepEqual(f.calls.close, []);
  assert.equal(f.calls.callback.length, 1);
  await f.assertVoid();
});

test('an already-closing live tab does not receive another close request', async t => {
  const f = await fixture(t);
  f.tab.closing = true;
  f.shim.removeTab(f.contents);
  assert.deepEqual(f.calls.close, []);
  assert.equal(f.contents.isDestroyed(), false);
  await f.assertVoid();
});

test('an explicit removal still closes a live suspending tab and removes its saved identity', async t => {
  const f = await fixture(t);
  f.tab.suspending = true;
  f.shim.removeTab(f.contents);
  assert.deepEqual(f.calls.close, [f.tab.id]);
  assert.equal(f.tab.suspending, false);
  assert.equal(f.contents.isDestroyed(), true);
  assert.equal(f.driver.tabs.has(f.tab.id), false);
  assert.ok(f.calls.persist > 0);
  await f.assertVoid();
});

test('native suspension destruction preserves the driver-owned saved tab', async t => {
  const f = await fixture(t);
  f.tab.suspending = true;
  f.contents.destroy();
  assert.equal(f.tab.window, null);
  assert.equal(f.driver.tabs.get(f.tab.id), f.tab);
  assert.deepEqual(f.calls.close, []);
  await f.assertVoid();
});

test('runtime disposal unregisters tabs without consuming remaining saved pages', async t => {
  const f = await fixture(t, 2);
  f.runtime.dispose(); f.runtime.dispose();
  assert.deepEqual(f.calls.close, []);
  assert.equal(f.calls.callback.length, 0);
  assert.deepEqual([...f.driver.tabs.keys()], f.tabs.map(tab => tab.id));
  assert.ok(f.allContents.every(wc => !wc.isDestroyed()));
  assert.equal(f.shim.tabs.size, 0);
  for (const wc of f.allContents) wc.destroy();
  await f.assertVoid();
});

test('driver shutdown does not turn a late shim notification into a new close', async t => {
  const f = await fixture(t);
  f.driver.closed = true;
  f.shim.removeTab(f.contents);
  assert.deepEqual(f.calls.close, []);
  assert.equal(f.contents.isDestroyed(), false);
  await f.assertVoid();
});

test('a live extension removal closes once using the ordinary driver persistence contract', async t => {
  const f = await fixture(t);
  f.shim.removeTab(f.contents); f.shim.removeTab(f.contents);
  assert.deepEqual(f.calls.close, [f.tab.id]);
  assert.equal(f.contents.isDestroyed(), true);
  assert.equal(f.driver.tabs.size, 0);
  assert.ok(f.calls.persist > 0, 'The normal driver close persists its result.');
  assert.equal(f.calls.savedStatus, 0, 'The void shim callback must not create an unowned persistence Promise.');
  await f.assertVoid();
});

test('a genuinely missing live reference remains an observable synchronous error', async t => {
  const f = await fixture(t);
  f.driver.tabs.delete(f.tab.id);
  assert.throws(() => f.shim.removeTab(f.contents), /The add-on selected a browser tab that has closed/);
  assert.deepEqual(f.calls.close, []);
  assert.equal(f.contents.isDestroyed(), false);
  assert.equal(f.calls.callback.length, 1);
  assert.ok(f.calls.callback[0].threw instanceof Error);
  await f.assertVoid();
});

test('a genuine synchronous close failure is returned to the extension caller', async t => {
  const f = await fixture(t), failure = new Error('Native close failed');
  f.failClose(failure);
  assert.throws(() => f.shim.removeTab(f.contents), error => error === failure);
  assert.deepEqual(f.calls.close, [f.tab.id]);
  assert.equal(f.contents.isDestroyed(), false);
  assert.equal(f.driver.tabs.get(f.tab.id), f.tab);
  await f.assertVoid();
});

test('host re-registration keeps the live page and releases the unregister guard', async t => {
  const f = await fixture(t);
  const replacement = f.replaceHost();
  f.runtime.synchronize();
  assert.equal(f.shim.hosts.get(f.contents), replacement);
  assert.equal(f.addons.registeredTabs.get(f.contents.id).host, replacement);
  assert.deepEqual(f.calls.close, []);
  assert.equal(f.calls.callback.length, 0, 'Internal unregistration must not forward an extension removal request.');
  assert.equal(f.contents.isDestroyed(), false);
  assert.equal(f.driver.tabs.get(f.tab.id), f.tab);
  f.shim.removeTab(f.contents);
  assert.deepEqual(f.calls.close, [f.tab.id], 'The following real request must not remain guarded.');
  await f.assertVoid();
});

test('an unregister failure releases its scoped guard before the next real request', async t => {
  const f = await fixture(t), failure = new Error('Shim unregister failed');
  f.shim.failNextRemove = failure;
  const replacement = f.replaceHost();
  assert.throws(() => f.addons.registerTab(f.contents, replacement), error => error === failure);
  assert.deepEqual(f.calls.close, []);
  assert.equal(f.contents.isDestroyed(), false);
  f.shim.removeTab(f.contents);
  assert.deepEqual(f.calls.close, [f.tab.id]);
  await f.assertVoid();
});

test('disposing only the add-on manager does not close the runtime-owned live page', async t => {
  const f = await fixture(t);
  f.addons.dispose(); f.addons.dispose();
  assert.deepEqual(f.calls.close, []);
  assert.equal(f.calls.callback.length, 0);
  assert.equal(f.contents.isDestroyed(), false);
  assert.equal(f.driver.tabs.get(f.tab.id), f.tab);
  assert.equal(f.shim.tabs.size, 0);
  f.driver.closeTab(f.tab);
  assert.deepEqual(f.calls.close, [f.tab.id]);
  await f.assertVoid();
});
