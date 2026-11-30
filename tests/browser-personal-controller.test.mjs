import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PersonalBrowserStore } from '../lib/browser-personal-store.mjs';
import { createBrowserPersonalController } from '../desktop/browser-personal.mjs';

const extensionId = 'a'.repeat(32);
const invalid = error => error.code === 'BROWSER_PERSONAL_INVALID';
const microtasks = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
class Contents extends EventEmitter {
  destroyed = false; zoom = 1; requestId = 0; finds = []; stops = [];
  isDestroyed() { return this.destroyed; }
  getZoomFactor() { return this.zoom; }
  setZoomFactor(value) { this.zoom = value; }
  findInPage(text, options) {
    const requestId = ++this.requestId; this.finds.push({ requestId, text, options });
    this.onFind?.(requestId); return requestId;
  }
  stopFindInPage(action) { this.stops.push(action); }
  destroy() { this.destroyed = true; this.emit('destroyed'); }
}
async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'blackice-browser-controller-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const store = await new PersonalBrowserStore({ filePath: path.join(directory, 'bookmarks.json') }).init();
  const contents = new Contents(), tab = { id: 'tab-1', url: 'https://example.com/page', title: 'Example page',
    window: { webContents: contents, isDestroyed: () => contents.destroyed } };
  const driver = Object.assign(new EventEmitter(), {
    tabs: new Map([[tab.id, tab]]), activeTab: tab.id, surface: { current: tab }, downloads: [], activeDownloadItems: new Map(),
    tab(id) { const found = this.tabs.get(id); if (!found || found.window?.isDestroyed()) throw Object.assign(Error('Tab missing'), { code: 'BROWSER_TAB_NOT_FOUND' }); return found; },
    async activate() {}, tabURL(value) { return value.url; }, tabTitle(value) { return value.title; },
  });
  const calls = [], host = { isDestroyed: () => false };
  const addons = {
    rows: [{ id: extensionId, name: 'Test extension', enabled: true, loaded: true, hasAction: true, hasOptions: true }],
    list() { return this.rows; },
    async install(source) { calls.push(['install', source]); },
    async loadUnpacked(directory) { calls.push(['unpacked', directory]); },
    async setEnabled(id, enabled) { calls.push(['enable', id, enabled]); this.rows[0].enabled = enabled; },
    async remove(id) { calls.push(['remove', id]); this.rows = []; },
    async openOptions(id) { calls.push(['options', id]); },
    async openAction(id, wc, anchorRect) { calls.push(['action', id, wc, ...(anchorRect === undefined ? [] : [anchorRect])]); },
  };
  const shell = { async openPath(value) { calls.push(['open', value]); return ''; }, showItemInFolder(value) { calls.push(['show', value]); } };
  const dialog = { result: { canceled: true, filePaths: [] }, async showOpenDialog(...args) { calls.push(['chooser', ...args]); return this.result; } };
  const dependencies = { driver, store, addons, shell, dialog, getHostWindow: () => host };
  const controller = createBrowserPersonalController(dependencies);
  t.after(() => controller.dispose());
  return { ...dependencies, controller, contents, tab, calls, directory, host, dependencies };
}

test('state uses the selected native tab and returns detached bookmark and add-on data', async t => {
  const { controller, addons, contents } = await fixture(t);
  contents.zoom = 1.2;
  const state = await controller.perform({ action: 'state' });
  assert.deepEqual(state.current, { tabId: 'tab-1', url: 'https://example.com/page', title: 'Example page', zoomFactor: 1.2 });
  state.extensions[0].name = 'Changed outside';
  assert.equal(addons.rows[0].name, 'Test extension');
  assert.equal(state.extensionError, undefined);
});

test('bookmark commands save the current tab or explicit URL and preferences persist', async t => {
  const { controller, store } = await fixture(t);
  let state = await controller.perform({ action: 'bookmark-add' });
  assert.equal(state.bookmarks[0].title, 'Example page');
  await controller.perform({ action: 'bookmark-add', url: 'https://example.org/', title: 'Other' });
  state = await controller.perform({ action: 'preferences', patch: { searchEngine: 'bing' } });
  assert.equal(state.preferences.searchEngine, 'bing'); assert.equal(state.bookmarks.length, 2);
  state = await controller.perform({ action: 'bookmark-remove', id: state.bookmarks[0].id });
  assert.deepEqual(state.bookmarks.map(item => item.title), ['Other']);
  assert.deepEqual(store.state(), { bookmarks: state.bookmarks, preferences: state.preferences });
});

test('invalid request shapes and values cause no shell or add-on effects', async t => {
  const { controller, calls, store } = await fixture(t);
  for (const request of [
    null, [], { action: 'unknown' }, { action: 'download-open', id: 'download-1', path: 'C:/arbitrary' },
    { action: 'bookmark-add', tabId: 'tab-1', url: 'https://example.org/' },
    { action: 'bookmark-add', url: 'javascript:alert(1)' },
    { action: 'find', text: '', tabId: 'tab-1' },
    { action: 'zoom', factor: 5 }, { action: 'zoom', delta: 1, factor: 1 },
    { action: 'extension-load-unpacked', directory: 'C:/arbitrary' },
    { action: 'extension-enable', id: extensionId, enabled: 'yes' },
    { action: 'extension-remove', id: '../bad' }, { action: 'extension-install', source: null },
  ]) await assert.rejects(controller.perform(request), invalid);
  assert.deepEqual(calls, []); assert.deepEqual(store.state().bookmarks, []);
});

test('failed add-on initialization remains visible while bookmarks and browsing state work', async t => {
  const f = await fixture(t), cause = Error('Extension runtime unavailable');
  const controller = createBrowserPersonalController({ ...f.dependencies, addonsReady: Promise.reject(cause) });
  t.after(() => controller.dispose());
  const state = await controller.perform({ action: 'state' });
  assert.equal(state.extensionError, cause.message); assert.equal(state.extensions.length, 1);
  assert.equal((await controller.perform({ action: 'bookmark-add' })).bookmarks.length, 1);
  await assert.rejects(controller.perform({ action: 'extension-install', source: extensionId }), error => error === cause);
  assert.deepEqual(f.calls, []);
});

test('pending add-on initialization does not hold browser state or bookmarks', async t => {
  const f = await fixture(t);
  const controller = createBrowserPersonalController({ ...f.dependencies, addonsReady: new Promise(() => {}) });
  t.after(() => controller.dispose());
  assert.equal((await controller.perform({ action: 'state' })).current.tabId, 'tab-1');
  assert.equal((await controller.perform({ action: 'bookmark-add' })).bookmarks.length, 1);
});

test('find ignores other request IDs and partial events and returns matching final results', async t => {
  const { controller, contents } = await fixture(t);
  let settled = false;
  const search = controller.perform({ action: 'find', text: 'needle', forward: false, findNext: true }).then(result => { settled = true; return result; });
  await microtasks();
  assert.deepEqual(contents.finds[0], { requestId: 1, text: 'needle', options: { forward: false, findNext: false } });
  contents.emit('found-in-page', {}, { requestId: 99, matches: 100, activeMatchOrdinal: 1, finalUpdate: true });
  contents.emit('found-in-page', {}, { requestId: 1, matches: 2, activeMatchOrdinal: 1, finalUpdate: false });
  await microtasks(); assert.equal(settled, false);
  contents.emit('found-in-page', {}, { requestId: 1, matches: 3, activeMatchOrdinal: 2, finalUpdate: true });
  assert.deepEqual(await search, { requestId: 1, matches: 3, activeMatchOrdinal: 2, finalUpdate: true });
  assert.equal(contents.listenerCount('found-in-page'), 0); assert.equal(contents.listenerCount('destroyed'), 0);
});

test('find translates next-match requests into Electron native search sessions', async t => {
  const { controller, contents } = await fixture(t);
  let session = null;
  contents.onFind = requestId => {
    const { text, options } = contents.finds.at(-1);
    if (options.findNext) session = { text, matches: text === 'needle' ? 2 : 0, ordinal: text === 'needle' ? 1 : 0 };
    else {
      if (!session || session.text !== text) return;
      if (session.matches) session.ordinal = (session.ordinal - 1 + (options.forward ? 1 : -1) + session.matches) % session.matches + 1;
    }
    contents.emit('found-in-page', {}, { requestId, matches: session.matches, activeMatchOrdinal: session.ordinal, finalUpdate: true });
  };
  let initial;
  const first = controller.perform({ action: 'find', text: 'needle' });
  first.then(result => { initial = result; }, () => {});
  await microtasks();
  assert.equal(initial?.matches, 2, 'A first request must start a native search session.');
  assert.equal((await first).activeMatchOrdinal, 1);
  const next = await controller.perform({ action: 'find', text: 'needle', findNext: true });
  assert.equal(next.matches, 2); assert.equal(next.activeMatchOrdinal, 2);
  const previous = await controller.perform({ action: 'find', text: 'needle', findNext: true, forward: false });
  assert.equal(previous.activeMatchOrdinal, 1);
  const changedText = await controller.perform({ action: 'find', text: 'absent', findNext: false });
  assert.equal(changedText.matches, 0); assert.equal(changedText.activeMatchOrdinal, 0);
});

test('find captures a synchronous final event and stop-find clears the selection', async t => {
  const { controller, contents } = await fixture(t);
  contents.onFind = requestId => contents.emit('found-in-page', {}, { requestId, matches: 1, activeMatchOrdinal: 1, finalUpdate: true });
  const result = await controller.perform({ action: 'find', text: 'one' });
  assert.equal(result.matches, 1); assert.equal(contents.listenerCount('found-in-page'), 0);
  await controller.perform({ action: 'stop-find' }); assert.deepEqual(contents.stops, ['clearSelection']);
});

test('a newer search replaces the previous search without accepting its result', async t => {
  const { controller, contents } = await fixture(t);
  const first = controller.perform({ action: 'find', text: 'first' });
  const replaced = assert.rejects(first, { code: 'BROWSER_FIND_SUPERSEDED' });
  await microtasks();
  const second = controller.perform({ action: 'find', text: 'second' });
  await microtasks(); await replaced;
  contents.emit('found-in-page', {}, { requestId: 1, matches: 99, activeMatchOrdinal: 1, finalUpdate: true });
  contents.emit('found-in-page', {}, { requestId: 2, matches: 2, activeMatchOrdinal: 1, finalUpdate: true });
  assert.equal((await second).matches, 2); assert.equal(contents.listenerCount('found-in-page'), 0);
});

test('find timeout and destroyed-tab cancellation release their native event listeners', async t => {
  const { controller, contents } = await fixture(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const timed = controller.perform({ action: 'find', text: 'slow' });
  const timedCheck = assert.rejects(timed, { code: 'BROWSER_FIND_TIMEOUT' });
  await microtasks(); t.mock.timers.tick(5000); await timedCheck;
  assert.equal(contents.listenerCount('found-in-page'), 0);
  const closed = controller.perform({ action: 'find', text: 'close' });
  const closedCheck = assert.rejects(closed, { code: 'BROWSER_TAB_NOT_FOUND' });
  await microtasks(); contents.destroy(); await closedCheck;
  assert.equal(contents.listenerCount('found-in-page'), 0); assert.equal(contents.listenerCount('destroyed'), 0);
});

test('find and zoom run on the attached loading page without waiting for activation', async t => {
  const { controller, contents, driver, tab } = await fixture(t);
  tab.humanSurface = true; tab.preparingURL = tab.url; tab.loading = new Promise(() => {});
  contents.isLoading = () => true;
  let activations = 0;
  driver.activate = () => { activations++; return tab.loading; };
  contents.onFind = requestId => contents.emit('found-in-page', {}, { requestId, matches: 2, activeMatchOrdinal: 1, finalUpdate: true });
  const search = controller.perform({ action: 'find', text: 'needle' });
  const zoom = controller.perform({ action: 'zoom', delta: 1 });
  await microtasks();
  assert.equal(activations, 0); assert.equal(contents.finds.length, 1); assert.equal(contents.zoom, 1.2);
  assert.equal((await search).matches, 2); assert.equal((await zoom).current.zoomFactor, 1.2);
});

test('lazy and restored pages and pending native input mode still activate before controls', async t => {
  const { controller, contents, driver, tab } = await fixture(t), window = tab.window, activated = [];
  driver.activate = async (value, signal, options) => {
    assert.equal(value, tab); assert.equal(signal, undefined); assert.deepEqual(options, { forHumanSurface: true });
    activated.push({ pendingURL: value.pendingURL, surfaceNeedsSync: value.surfaceNeedsSync });
    value.window = window; value.pendingURL = null; value.surfaceNeedsSync = false;
  };
  tab.window = null; tab.pendingURL = tab.url; driver.surface.current = null;
  await controller.perform({ action: 'zoom', delta: 1 });
  assert.equal(activated.length, 1); assert.equal(contents.zoom, 1.2);
  driver.surface.current = tab; tab.humanSurface = true; tab.pendingURL = tab.url;
  await controller.perform({ action: 'zoom', factor: 1 });
  assert.equal(activated.length, 2); assert.equal(activated[1].pendingURL, tab.url);
  tab.surfaceNeedsSync = true;
  await controller.perform({ action: 'zoom', delta: 1 });
  assert.equal(activated.length, 3); assert.equal(activated[2].surfaceNeedsSync, true);
});

test('the attached-page path rechecks disposal and native tab identity before effects', async t => {
  for (const change of ['dispose', 'remove', 'replace-window']) {
    const { controller, contents, driver, tab } = await fixture(t);
    tab.humanSurface = true;
    const pending = controller.perform({ action: 'zoom', delta: 1 });
    if (change === 'dispose') controller.dispose();
    else if (change === 'remove') driver.tabs.delete(tab.id);
    else tab.window = { webContents: new Contents(), isDestroyed: () => false };
    await assert.rejects(pending, { code: change === 'dispose' ? 'BROWSER_PERSONAL_CLOSED' : 'BROWSER_TAB_NOT_FOUND' });
    assert.equal(contents.zoom, 1);
    if (change === 'replace-window') assert.equal(tab.window.webContents.zoom, 1);
  }
});

test('zoom changes the native page with fixed bounds and a reset', async t => {
  const { controller, contents } = await fixture(t);
  await controller.perform({ action: 'zoom', delta: 1 }); assert.equal(contents.zoom, 1.2);
  contents.zoom = 5; await controller.perform({ action: 'zoom', delta: 1 }); assert.equal(contents.zoom, 5);
  contents.zoom = 0.25; await controller.perform({ action: 'zoom', delta: -1 }); assert.equal(contents.zoom, 0.25);
  const state = await controller.perform({ action: 'zoom', factor: 1 });
  assert.equal(contents.zoom, 1); assert.equal(state.current.zoomFactor, 1);
});

test('downloads open and reveal only completed browser-owned paths and propagate OS errors', async t => {
  const { controller, driver, shell, calls } = await fixture(t);
  driver.downloads.push({ id: 'download-1', name: 'report.pdf', path: 'C:/Downloads/report.pdf', status: 'completed' },
    { id: 'download-2', name: 'loading.zip', path: 'C:/Downloads/loading.zip', status: 'downloading' });
  await controller.perform({ action: 'download-open', id: 'download-1' });
  await controller.perform({ action: 'download-show', id: 'download-1' });
  assert.deepEqual(calls, [['open', 'C:/Downloads/report.pdf'], ['show', 'C:/Downloads/report.pdf']]);
  await assert.rejects(controller.perform({ action: 'download-open', id: 'unknown' }), { code: 'BROWSER_DOWNLOAD_NOT_FOUND' });
  await assert.rejects(controller.perform({ action: 'download-open', id: 'download-2' }), { code: 'BROWSER_DOWNLOAD_INCOMPLETE' });
  shell.openPath = async () => 'The file was moved.';
  await assert.rejects(controller.perform({ action: 'download-open', id: 'download-1' }), error => error.code === 'BROWSER_DOWNLOAD_OPEN_FAILED' && error.message === 'The file was moved.');
});

test('download cancellation waits for terminal status and an uncertain cancel is not repeated', async t => {
  const { controller, driver } = await fixture(t);
  const record = { id: 'download-1', status: 'downloading', path: 'C:/Downloads/file.zip' };
  driver.downloads.push(record);
  let finish, cancelled = 0;
  const active = { requested: false, settled: new Promise(resolve => { finish = resolve; }), item: { cancel() { cancelled++; } } };
  driver.activeDownloadItems.set(record.id, active);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const first = controller.perform({ action: 'download-cancel', id: record.id });
  const timed = assert.rejects(first, { code: 'BROWSER_DOWNLOAD_PENDING' });
  await microtasks(); assert.equal(cancelled, 1); t.mock.timers.tick(5000); await timed;
  const retry = controller.perform({ action: 'download-cancel', id: record.id });
  await microtasks(); assert.equal(cancelled, 1);
  record.status = 'cancelled'; finish('cancelled');
  assert.equal((await retry).downloads[0].status, 'cancelled');
});

test('extension commands dispatch the verified manager interfaces and selected native contents', async t => {
  const { controller, calls, contents } = await fixture(t);
  await controller.perform({ action: 'extension-install', source: extensionId });
  await controller.perform({ action: 'extension-enable', id: extensionId, enabled: false });
  await controller.perform({ action: 'extension-options', id: extensionId });
  await controller.perform({ action: 'extension-action', id: extensionId, tabId: 'tab-1' });
  const state = await controller.perform({ action: 'extension-remove', id: extensionId });
  assert.deepEqual(calls, [['install', extensionId], ['enable', extensionId, false], ['options', extensionId], ['action', extensionId, contents], ['remove', extensionId]]);
  assert.deepEqual(state.extensions, []);
});

test('unpacked chooser cancellation preserves state and an accepted folder is passed once', async t => {
  const { controller, dialog, calls, host } = await fixture(t);
  const before = controller.state();
  assert.deepEqual(await controller.perform({ action: 'extension-load-unpacked' }), before);
  assert.equal(calls.length, 1); assert.equal(calls[0][0], 'chooser'); assert.equal(calls[0][1], host);
  dialog.result = { canceled: false, filePaths: ['C:/Extensions/example'] };
  await controller.perform({ action: 'extension-load-unpacked' });
  assert.deepEqual(calls.at(-1), ['unpacked', 'C:/Extensions/example']);
});

test('disposing the controller cancels a pending find and rejects subsequent actions', async t => {
  const { controller, contents } = await fixture(t);
  const pending = controller.perform({ action: 'find', text: 'pending' });
  const closed = assert.rejects(pending, { code: 'BROWSER_PERSONAL_CLOSED' });
  await microtasks(); controller.dispose(); await closed;
  assert.equal(contents.listenerCount('found-in-page'), 0);
  await assert.rejects(controller.perform({ action: 'state' }), { code: 'BROWSER_PERSONAL_CLOSED' });
});


test('add-on actions retain the invoking control anchor and reject malformed positions before opening', async t => {
 const {controller,calls,contents}=await fixture(t);
 const anchorRect={x:35.5,y:211,width:98,height:32};
 await controller.perform({action:'extension-action',id:extensionId,tabId:'tab-1',anchorRect});
 assert.deepEqual(calls,[['action',extensionId,contents,anchorRect]]);
 calls.length=0;
 for(const rect of [null,{}, {...anchorRect,x:-1}, {...anchorRect,width:0}, {...anchorRect,y:Infinity}, {...anchorRect,extra:1}])
   await assert.rejects(controller.perform({action:'extension-action',id:extensionId,tabId:'tab-1',anchorRect:rect}),invalid);
 assert.deepEqual(calls,[]);
});
