import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const extensionId = 'a'.repeat(32);
const extensionUrl = 'chrome-extension://' + extensionId + '/popup.html';
const preloadUrl = new URL('../desktop/browser-addon-namespace.cjs', import.meta.url);

function preloadFixture({ isolated = true, type = 'renderer', url = extensionUrl, browser = 'separate',
  identity = extensionId, bridgeFailure = null } = {}) {
  const calls = [], bridges = [];
  const apiFailure = new Error('Existing extension request failed');
  const optionsResult = Object.freeze({ opened: 'existing-options-route' });
  const permissions = Object.freeze({
    contains: async request => { calls.push(['contains', request]); return false; },
    request: async () => { throw apiFailure; },
    onRemoved: Object.freeze({ addListener: listener => { calls.push(['listener', listener]); } }),
  });
  const chrome = Object.freeze({
    runtime: Object.freeze({ ...(identity === undefined ? {} : { id: identity }),
      openOptionsPage: async () => { calls.push(['options']); return optionsResult; } }),
    permissions,
  });
  const nativeBrowser = Object.freeze({ runtime: Object.freeze({ id: identity }), nativeOnly: true });
  const scope = { chrome };
  if (url) scope.location = new URL(url);
  if (browser !== 'absent') scope.browser = browser === 'shared' ? chrome : nativeBrowser;
  const main = vm.createContext(scope);
  vm.runInContext('globalThis.self = globalThis;', main);
  if (type !== 'service-worker') vm.runInContext('globalThis.window = globalThis;', main);
  const contextBridge = {
    executeInMainWorld({ func, args = [] }) {
      bridges.push({ func, args });
      if (bridgeFailure) throw bridgeFailure;
      // Electron serializes this callback: it cannot borrow preload closures.
      main.__bridgeArgs = args;
      try { return vm.runInContext('(' + func.toString() + ')(...__bridgeArgs)', main, { timeout: 1000 }); }
      finally { delete main.__bridgeArgs; }
    },
  };
  const preload = isolated ? vm.createContext({ ...(url ? { location: new URL(url) } : {}) }) : main;
  preload.process = { contextIsolated: isolated, type };
  preload.require = name => { assert.equal(name, 'electron'); return { contextBridge }; };
  vm.runInContext('globalThis.self = globalThis;', preload);
  if (type !== 'service-worker') vm.runInContext('globalThis.window = globalThis;', preload);
  return { main, chrome, nativeBrowser, calls, bridges, apiFailure, optionsResult,
    run: () => vm.runInContext(readFileSync(preloadUrl, 'utf8'), preload, { filename: preloadUrl.pathname, timeout: 1000 }) };
}

test('Isolated extension frames reuse the exact patched API and preserve method results and failures', async () => {
  const f = preloadFixture();
  f.run();
  assert.equal(f.bridges.length, 1);
  assert.equal(f.main.browser, f.chrome);
  assert.equal(f.main.browser.runtime.openOptionsPage, f.chrome.runtime.openOptionsPage);
  assert.equal(f.main.browser.permissions, f.chrome.permissions);
  assert.equal(await f.main.browser.runtime.openOptionsPage(), f.optionsResult);
  const request = { origins: ['https://example.test/*'] };
  assert.equal(await f.main.browser.permissions.contains(request), false, 'aliasing cannot grant a denied permission');
  const listener = () => {};
  f.main.browser.permissions.onRemoved.addListener(listener);
  assert.deepEqual(f.calls, [['options'], ['contains', request], ['listener', listener]]);
  await assert.rejects(f.main.browser.permissions.request(request), cause => cause === f.apiFailure);
});

test('Service-worker preloads alias the patched main-world namespace without a DOM', () => {
  const f = preloadFixture({ type: 'service-worker', url: null });
  f.run();
  assert.equal(f.bridges.length, 1);
  assert.equal(f.main.window, undefined);
  assert.equal(f.main.browser, f.chrome);
  assert.equal(f.main.browser.permissions.onRemoved, f.chrome.permissions.onRemoved);
});

test('Non-isolated extension preloads run directly without crossing the context bridge', () => {
  const f = preloadFixture({ isolated: false });
  f.run();
  assert.equal(f.bridges.length, 0);
  assert.equal(f.main.browser, f.chrome);
});

test('Absent or shared namespaces, ordinary pages, and missing extension identities remain unchanged', () => {
  for (const options of [
    { browser: 'absent' },
    { browser: 'shared' },
    { url: 'https://example.test/', identity: extensionId },
    { identity: '' },
    { identity: null },
    { type: 'service-worker', url: null, identity: '' },
  ]) {
    const f = preloadFixture(options), before = f.main.browser;
    f.run();
    assert.equal(f.main.browser, before, JSON.stringify(options));
  }
});

test('A genuine context-bridge failure remains visible to the preload caller', () => {
  const failure = new Error('Main-world execution was unavailable');
  const f = preloadFixture({ bridgeFailure: failure });
  assert.throws(f.run, cause => cause === failure);
  assert.equal(f.main.browser, f.nativeBrowser);
});
