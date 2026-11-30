import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BrowserAddons, extensionIdFromSource } from '../desktop/browser-addons.mjs';

const id = 'a'.repeat(32);
async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'blackice-addons-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const loaded = new Map(), calls = [], events = new EventEmitter();
  const session = { extensions: Object.assign(events, {
    getExtension: key => loaded.get(key),
    getAllExtensions: () => [...loaded.values()],
    async loadExtension(target) {
      calls.push(['load', target]);
      const manifest = JSON.parse(await fs.readFile(path.join(target, 'manifest.json'), 'utf8'));
      const extension = { id: manifest.testId || id, name: manifest.name, version: manifest.version, path: target, manifest };
      loaded.set(extension.id, extension); events.emit('extension-loaded', {}, extension); return extension;
    },
    removeExtension(key) { const extension = loaded.get(key); loaded.delete(key); if (extension) events.emit('extension-unloaded', {}, extension); },
  }) };
  class Shim extends EventEmitter {
    constructor(options) { super(); this.options = options; this.tabs = new Set(); this.api = { browserAction: { activate: (_event, details) => { calls.push(['action', details]); } } }; }
    addTab(contents) { this.tabs.add(contents); }
    removeTab(contents) { this.tabs.delete(contents); }
    selectTab(contents) { calls.push(['selected', contents.id]); }
  }
  const runtime = {
    ElectronChromeExtensions: Shim,
    installChromeWebStore: async options => { calls.push(['store-setup', options]); },
    installExtension: async (key, options) => {
      const target = path.join(options.extensionsPath, key, '1.0_0');
      await fs.mkdir(target, { recursive: true });
      await fs.writeFile(path.join(target, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'Example add-on',
        version: '1.0', action: { default_popup: 'popup.html' }, options_page: 'options.html', testId: key }));
      return session.extensions.loadExtension(target);
    },
    uninstallExtension: async (key, options) => {
      session.extensions.removeExtension(key); await fs.rm(path.join(options.extensionsPath, key), { recursive: true, force: true });
    },
  };
  const host = { isDestroyed: () => false, getContentSize: () => [1000, 700], webContents: { id: 100 } };
  const createTab = async details => { calls.push(['create', details]); return [{ id: 5 }, host]; };
  const options = { session, extensionsPath: path.join(directory, 'addons'), getHostWindow: () => host, createTab, runtime: async () => runtime };
  const manager = new BrowserAddons(options); t.after(() => manager.dispose());
  await manager.init();
  return { directory, session, loaded, calls, runtime, manager, options };
}

test('Chrome Web Store URLs and IDs resolve without accepting unrelated downloads', () => {
  for (const source of [id, 'https://chromewebstore.google.com/detail/example/' + id + '?hl=en',
    'https://chrome.google.com/webstore/detail/example/' + id]) assert.equal(extensionIdFromSource(source), id);
  for (const source of ['https://example.com/detail/' + id, 'https://chromewebstore.google.com.evil.test/detail/' + id,
    'http://chromewebstore.google.com/detail/' + id, 'https://user:password@chromewebstore.google.com/detail/' + id,
    '../extension', '', 'z'.repeat(32)]) assert.throws(() => extensionIdFromSource(source));
});

test('Store installation persists identity, opens options and removes downloaded files', async t => {
  const { manager, directory, calls } = await fixture(t);
  const added = await manager.install('https://chromewebstore.google.com/detail/example/' + id);
  assert.equal(added.loaded, true); assert.equal(added.enabled, true); assert.equal(added.hasOptions, true); assert.equal(added.hasAction, true);
  const saved = JSON.parse(await fs.readFile(path.join(directory, 'addons/installed.json'), 'utf8'));
  assert.equal(saved.extensions[0].id, id); assert.equal(saved.extensions[0].source, 'store');
  const options = await manager.openOptions(id); assert.equal(options.url, 'chrome-extension://' + id + '/options.html');
  assert.deepEqual(calls.find(call => call[0] === 'create')[1], { url: options.url, active: true });
  await manager.remove(id);
  assert.deepEqual(manager.list(), []);
  assert.equal(await fs.stat(path.join(directory, 'addons/store', id)).then(() => true, e => e.code !== 'ENOENT'), false);
});

test('the pinned Store uninstall helper removes persisted state before the next startup', async t => {
  const { manager, session, options, directory, loaded, calls } = await fixture(t);
  const { createRequire } = await import('node:module'), { existsSync } = await import('node:fs');
  const { uninstallExtension } = createRequire(import.meta.url)('electron-chrome-web-store');
  await manager.install(id);
  const target = manager.records.get(id).path;
  let presentAtUnload = false;
  session.extensions.once('extension-unloaded', () => { presentAtUnload = existsSync(target); });
  await uninstallExtension(id, { session, extensionsPath: manager.storePath });
  await manager.queue;
  assert.equal(presentAtUnload, true, 'The pinned helper unloads before removing its directory.');
  assert.equal(existsSync(target), false); assert.deepEqual(manager.list(), []);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(directory, 'addons/installed.json'), 'utf8')).extensions, []);
  manager.dispose(); loaded.clear();
  const count = calls.filter(call => call[0] === 'load').length;
  const restored = new BrowserAddons(options); t.after(() => restored.dispose()); await restored.init();
  assert.deepEqual(restored.list(), []); assert.equal(calls.filter(call => call[0] === 'load').length, count);
});

test('a Store removal is reconciled while another add-on installation is pending', async t => {
  const { manager, session, runtime, directory } = await fixture(t), other = 'b'.repeat(32);
  const { createRequire } = await import('node:module');
  const { uninstallExtension } = createRequire(import.meta.url)('electron-chrome-web-store');
  await manager.install(id);
  const install = runtime.installExtension;
  let release, entered;
  const gate = new Promise(resolve => { release = resolve; }), started = new Promise(resolve => { entered = resolve; });
  runtime.installExtension = async (key, options) => { if (key === other) { entered(); await gate; } return install(key, options); };
  const installing = manager.install(other); await started;
  await uninstallExtension(id, { session, extensionsPath: manager.storePath });
  release(); await installing; await manager.queue;
  assert.deepEqual(manager.list().map(row => row.id), [other]);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(directory, 'addons/installed.json'), 'utf8')).extensions.map(row => row.id), [other]);
});

test('a reloaded extension and an unknown compatibility unload do not erase saved add-ons', async t => {
  const { manager, session, loaded, directory } = await fixture(t);
  await manager.install(id);
  const extension = loaded.get(id);
  session.extensions.removeExtension(id);
  loaded.set(id, extension); session.extensions.emit('extension-loaded', {}, extension);
  await manager.queue;
  assert.equal(manager.list()[0].id, id); assert.equal(manager.list()[0].loaded, true);
  const file = path.join(directory, 'addons/installed.json'), before = await fs.readFile(file, 'utf8');
  session.extensions.emit('extension-unloaded', {}, { id: 'c'.repeat(32), path: path.join(directory, 'builtin-compatibility') });
  await manager.queue;
  assert.equal(await fs.readFile(file, 'utf8'), before); assert.equal(manager.list()[0].id, id);
});

test('an external uninstall persistence failure is visible', async t => {
  const { manager, session, directory } = await fixture(t);
  await manager.install(id);
  const file = path.join(directory, 'addons/installed.json'), before = await fs.readFile(file, 'utf8');
  manager.persist = async () => { throw Error('Storage unavailable'); };
  session.extensions.removeExtension(id); await manager.queue;
  assert.match(manager.error, /removal could not be saved.*Storage unavailable/);
  assert.equal(await fs.readFile(file, 'utf8'), before);
});

test('Disabled extensions stay disabled when a new manager restores saved state', async t => {
  const { manager, options, loaded, calls } = await fixture(t);
  await manager.install(id); await manager.setEnabled(id, false);
  assert.equal(manager.list()[0].loaded, false); manager.dispose(); loaded.clear();
  const count = calls.filter(call => call[0] === 'load').length;
  const restored = new BrowserAddons(options); t.after(() => restored.dispose()); await restored.init();
  assert.equal(restored.list()[0].enabled, false); assert.equal(restored.list()[0].loaded, false);
  assert.equal(calls.filter(call => call[0] === 'load').length, count);
  await restored.setEnabled(id, true);
  assert.equal(restored.list()[0].loaded, true);
  assert.equal(calls.find(call => call[0] === 'store-setup')[1].loadExtensions, false);
});

test('Enabled extensions reload and a missing source is visible without blocking other add-ons', async t => {
  const { manager, options, directory, loaded } = await fixture(t);
  const unpacked = path.join(directory, 'unpacked'); await fs.mkdir(unpacked);
  await fs.writeFile(path.join(unpacked, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'Local add-on', version: '1.0' }));
  await manager.loadUnpacked(unpacked); manager.dispose(); loaded.clear();
  const restored = new BrowserAddons(options); await restored.init();
  assert.equal(restored.list()[0].loaded, true); restored.dispose(); loaded.clear();
  await fs.rm(unpacked, { recursive: true });
  const missing = new BrowserAddons(options); t.after(() => missing.dispose()); await missing.init();
  assert.equal(missing.list()[0].enabled, true); assert.equal(missing.list()[0].loaded, false);
  assert.match(missing.list()[0].error, /ENOENT/);
});

test('Removing an unpacked add-on leaves its original source files intact', async t => {
  const { manager, directory } = await fixture(t), unpacked = path.join(directory, 'source');
  await fs.mkdir(unpacked); const manifest = { manifest_version: 3, name: 'Local', version: '1.0' };
  await fs.writeFile(path.join(unpacked, 'manifest.json'), JSON.stringify(manifest));
  await manager.loadUnpacked(unpacked); await manager.remove(id);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(unpacked, 'manifest.json'), 'utf8')), manifest);
});

test('Failed installation remains an inspectable error and can be retried', async t => {
  const { manager, runtime } = await fixture(t), install = runtime.installExtension;
  runtime.installExtension = async () => { throw new Error('Download was interrupted'); };
  await assert.rejects(manager.install(id), /interrupted/);
  assert.equal(manager.list()[0].loaded, false); assert.match(manager.list()[0].error, /interrupted/);
  runtime.installExtension = install; await manager.install(id);
  assert.equal(manager.list()[0].loaded, true); assert.equal(manager.list()[0].error, null);
});

test('Corrupt installation state is surfaced rather than overwritten', async t => {
  const { manager, options, directory } = await fixture(t); manager.dispose();
  const target = path.join(directory, 'addons/installed.json'); await fs.writeFile(target, '{broken');
  const broken = new BrowserAddons(options); t.after(() => broken.dispose());
  await assert.rejects(broken.init(), /could not be read/);
  assert.match(broken.error, /unavailable/); assert.equal(await fs.readFile(target, 'utf8'), '{broken');
});

test('An extension action uses the selected tab and converts only a supplied CSS anchor', async t => {
  const { manager, session, calls, options } = await fixture(t); await manager.install(id);
  options.getHostWindow().webContents.getZoomFactor = () => 1.25;
  const contents = Object.assign(new EventEmitter(), { id: 55, session, isDestroyed: () => false });
  const opened = await manager.openAction(id, contents, { x: 10, y: 20, width: 30, height: 40 });
  assert.equal(opened.opened, true); assert.equal(opened.popup, false);
  const action = calls.find(call => call[0] === 'action')[1];
  assert.equal(action.tabId, 55);
  assert.deepEqual(action.anchorRect, { x: 12.5, y: 25, width: 37.5, height: 50 });
  await manager.openAction(id, contents);
  assert.deepEqual(calls.filter(call => call[0] === 'action').at(-1)[1].anchorRect,
    { x: 952, y: 56, width: 32, height: 32 }, 'The native fallback is already in DIPs.');
  assert.throws(() => manager.registerTab({ ...contents, session: {} }), /another browsing profile/);
  await manager.setEnabled(id, false);
  await assert.rejects(manager.openAction(id, contents), /Enable this add-on/);
});

test('Unpacked folders need a valid extension manifest', async t => {
  const { manager, directory } = await fixture(t), unpacked = path.join(directory, 'invalid');
  await fs.mkdir(unpacked); await fs.writeFile(path.join(unpacked, 'manifest.json'), JSON.stringify({ name: 'Wrong' }));
  await assert.rejects(manager.loadUnpacked(unpacked), /valid manifest/);
  assert.deepEqual(manager.list(), []);
});

test('Disposing during runtime initialization prevents late listener and extension setup', async t => {
  const { manager, options, runtime, calls } = await fixture(t); manager.dispose();
  let release, entered;
  const gate = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  const late = new BrowserAddons({ ...options, runtime: async () => { entered(); await gate; return runtime; } });
  const count = calls.filter(call => call[0] === 'store-setup').length;
  const initializing = late.init(); await started; late.dispose(); release();
  await assert.rejects(initializing, /closed/);
  assert.equal(calls.filter(call => call[0] === 'store-setup').length, count);
});

test('Disposing while a download finishes unloads the late add-on and does not save it', async t => {
  const { manager, runtime, loaded, directory } = await fixture(t), install = runtime.installExtension;
  let release, entered;
  const gate = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  runtime.installExtension = async (...args) => { entered(); await gate; return install(...args); };
  const installing = manager.install(id); await started; manager.dispose(); release();
  await assert.rejects(installing, /closed while/);
  assert.equal(loaded.has(id), false);
  const saved = JSON.parse(await fs.readFile(path.join(directory, 'addons/installed.json'), 'utf8'));
  assert.deepEqual(saved.extensions, []);
});
