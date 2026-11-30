import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { createBrowserPersonal } from '../public/next/workspaces/browser-personal.mjs';
import { createNativeBrowserWorkspace } from '../public/next/workspaces/browser-native.mjs';
import { planningDOM } from './fixture-planning-dom.mjs';

async function until(read) {
  for (let attempt = 0; attempt < 150; attempt++) { if (read()) return; await sleep(5); }
  throw Error('Personal browser controls did not settle.');
}
const sampleState = () => ({ bookmarks: [], extensions: [], downloads: [], preferences: { searchEngine: 'google' }, current: { tabId: 'first', url: 'https://example.test/', title: 'Example', zoomFactor: 1 } });
function control(parent, label) { const result = parent.querySelectorAll('button').find ? parent.querySelectorAll('button').find(node => node.textContent === label) : [...parent.querySelectorAll('button')].find(node => node.textContent === label); assert.ok(result, 'Missing button: ' + label); return result; }
async function fixture(t) {
  const dom = planningDOM(t); dom.document.defaultView = globalThis.window;
  dom.mount.innerHTML = '<div class="next-native-browser"><div class="next-browser-navigation"><form id="next-browser-form"><input id="next-browser-url"><button id="next-browser-tools-toggle">Tools</button></form><div id="next-browser-tools"><button id="next-browser-downloads-toggle">Downloads</button></div></div><div class="next-native-browser-content"><div id="next-browser-native-page"></div></div></div>';
  const calls = [], changes = [], visits = [], notices = [], state = sampleState(); let installError = '', preferencesError = '', actionHold = null, refreshes = 0;
  let tab = { tabId: 'first', url: 'https://example.test/', title: 'Example' };
  const bridge = { async browserPersonal(request) {
    calls.push(structuredClone(request));
    if (request.action === 'extension-install') { if (installError) throw Error(installError); state.extensions.push({ id: 'addon', name: 'Test add-on', version: '1.0', enabled: true, loaded: true, hasAction: true, hasOptions: true }); }
    else if (request.action === 'extension-enable') { const item = state.extensions.find(item => item.id === request.id); item.enabled = request.enabled; item.loaded = request.enabled; }
    else if (request.action === 'extension-remove') state.extensions = state.extensions.filter(item => item.id !== request.id);
    else if (request.action === 'extension-action' && actionHold) await actionHold;
    else if (request.action === 'bookmark-add') { assert.equal(request.tabId, tab.tabId); assert.equal(request.url, undefined); state.bookmarks.push({ id: 'bookmark', url: tab.url, title: tab.title }); }
    else if (request.action === 'bookmark-remove') state.bookmarks = state.bookmarks.filter(item => item.id !== request.id);
    else if (request.action === 'preferences') { if (preferencesError) throw Error(preferencesError); Object.assign(state.preferences, request.patch); }
    else if (request.action === 'find') return { matches: 3, activeMatchOrdinal: 1 };
    else if (request.action === 'zoom') state.current = { ...state.current, tabId: request.tabId, zoomFactor: request.factor ?? state.current.zoomFactor + request.delta * .1 };
    return structuredClone(state);
  } };
  const options = { mount: dom.mount, bridge, getTab: () => tab, openUrl: async url => visits.push(url), refresh: async () => { refreshes++; }, notice: (...args) => notices.push(args), onPanelChange: value => changes.push(value) };
  let personal = createBrowserPersonal(options);
  t.after(() => personal.destroy()); personal.enter(); await sleep(0);
  return { ...dom, state, calls, changes, visits, notices, get personal() { return personal; },
    setTab(value) { tab = value; personal.update(); }, setInstallError(value) { installError = value; },
    setPreferencesError(value) { preferencesError = value; }, holdAction(value) { actionHold = value; }, get refreshes() { return refreshes; },
    async recreate() { personal.destroy(); personal = createBrowserPersonal(options); personal.enter(); await sleep(0); },
  };
}

test('personal manager has bounded entry points and hides the native page until closed', async t => {
  const f = await fixture(t);
  assert.equal(f.$('#next-browser-history'), null);
  assert.equal(f.$('#next-browser-reopen'), null);
  assert.equal(f.$('#next-browser-print'), null);
  await f.click('#next-browser-addons'); await until(() => f.$('#next-browser-extension-source'));
  assert.equal(f.$('#next-browser-personal-panel').hidden, false);
  assert.equal(f.$('#next-browser-native-page').hidden, true);
  assert.equal(f.changes.at(-1), true);
  await f.$('#next-browser-personal-panel').dispatch('keydown', { key: 'Escape' });
  assert.equal(f.$('#next-browser-personal-panel').hidden, true);
  assert.equal(f.$('#next-browser-native-page').hidden, false);
  assert.equal(f.changes.at(-1), false);
});

test('failed add-on install preserves the entered source, shows the error, and permits a deliberate retry', async t => {
  const f = await fixture(t); f.setInstallError("Error invoking remote method 'relay:browser-personal': Error: The extension download was interrupted.");
  await f.personal.show('Add-ons'); await f.input('#next-browser-extension-source', 'https://chromewebstore.google.com/detail/test/abcdefghijklmnopabcdefghijklmnop');
  await f.$('#next-browser-extension-install').dispatch('submit');
  await until(() => f.$('#next-browser-personal-status').dataset.error === 'true');
  assert.equal(f.$('#next-browser-personal-status').textContent, 'The extension download was interrupted.');
  assert.match(f.$('#next-browser-extension-source').value, /abcdefghijklmnop/);
  assert.equal(f.calls.filter(call => call.action === 'extension-install').length, 1);
  assert.equal(f.$('#next-browser-extension-install-submit').disabled, false);
  f.setInstallError(''); await f.$('#next-browser-extension-install').dispatch('submit');
  await until(() => f.$('#next-browser-personal-body').textContent.includes('Test add-on') && f.$('#next-browser-extension-source').value === '');
  assert.equal(f.calls.filter(call => call.action === 'extension-install').length, 2);
  assert.match(f.$('#next-browser-personal-status').textContent, /Reload pages that were already open/);
  assert.equal(f.$('#next-browser-extension-actions').hidden, true, 'Installation must not force an add-on toolbar open.');
});

test('add-on enable, action, options and removal controls retain extension identity and current tab', async t => {
  const f = await fixture(t);
  f.state.extensions.push({ id: 'addon', name: 'Reader', version: '1', enabled: false, loaded: false, hasAction: true, hasOptions: true });
  await f.personal.show('Add-ons');
  let row = f.$('.next-browser-personal-row');
  assert.equal(control(row, 'Open').disabled, true); assert.equal(control(row, 'Options').disabled, true);
  await f.click(control(row, 'Enable')); await until(() => f.$('.next-browser-personal-row').textContent.includes('Disable'));
  f.setTab({ tabId: 'second', url: 'https://two.test/', title: 'Second' });
  await f.click('#next-browser-personal-close');
  await f.click('#next-browser-extension-actions-toggle'); await until(() => !f.$('#next-browser-extension-actions').hidden);
  await f.click(f.$('[data-extension-action="addon"]'));
  await until(() => f.calls.some(call => call.action === 'extension-action'));
  assert.deepEqual(f.calls.find(call => call.action === 'extension-action'), { action: 'extension-action', id: 'addon', tabId: 'second' });
  assert.equal(f.$('#next-browser-personal-panel').hidden, true);
  await f.personal.show('Add-ons'); await f.click(control(f.$('.next-browser-personal-row'), 'Options'));
  await until(() => f.refreshes === 1);
  assert.ok(f.calls.some(call => call.action === 'extension-options' && call.id === 'addon'));
  await f.personal.show('Add-ons'); await f.click(control(f.$('.next-browser-personal-row'), 'Remove'));
  await until(() => f.state.extensions.length === 0);
  assert.equal(f.$('[data-extension-action="addon"]'), null, 'A removed add-on no longer has an action.');
});

test('bookmark star saves the displayed page and a bookmark opens without leaving the manager over the page', async t => {
  const f = await fixture(t);
  f.setTab({ tabId: 'second', url: 'https://two.test/a', title: '<Page title>' });
  await f.click('#next-browser-bookmark'); await until(() => f.state.bookmarks.length === 1);
  assert.deepEqual(f.calls.find(call => call.action === 'bookmark-add'), { action: 'bookmark-add', tabId: 'second' });
  assert.equal(f.$('#next-browser-bookmark').getAttribute('aria-pressed'), 'true');
  await f.personal.show('Bookmarks');
  assert.equal(f.$('.next-browser-personal-row strong').textContent, '<Page title>');
  await f.click(control(f.$('.next-browser-personal-row'), 'Open'));
  assert.deepEqual(f.visits, ['https://two.test/a']); assert.equal(f.$('#next-browser-personal-panel').hidden, true);
  await f.click('#next-browser-bookmark'); await until(() => f.state.bookmarks.length === 0);
  assert.equal(f.$('#next-browser-bookmark').getAttribute('aria-pressed'), 'false');
});

test('download controls address only the selected saved download', async t => {
  const f = await fixture(t);
  f.state.downloads = [{ id: 'done', name: 'report.pdf', status: 'completed', path: 'C:\\Downloads\\report.pdf' }, { id: 'running', name: 'archive.zip', status: 'downloading', receivedBytes: 2048, totalBytes: 4096 }];
  await f.click('#next-browser-downloads-toggle'); await until(() => f.$('#next-browser-personal-body').textContent.includes('report.pdf'));
  const rows = [...f.$('#next-browser-personal-body').querySelectorAll('.next-browser-personal-row')];
  const done = rows.find(row => row.textContent.includes('report.pdf')), running = rows.find(row => row.textContent.includes('archive.zip'));
  await f.click(control(done, 'Show in folder')); await until(() => f.calls.some(call => call.action === 'download-show'));
  assert.deepEqual(f.calls.find(call => call.action === 'download-show'), { action: 'download-show', id: 'done' });
  const current = [...f.$('#next-browser-personal-body').querySelectorAll('.next-browser-personal-row')].find(row => row.textContent.includes('archive.zip'));
  await f.click(control(current, 'Cancel')); await until(() => f.calls.some(call => call.action === 'download-cancel'));
  assert.deepEqual(f.calls.find(call => call.action === 'download-cancel'), { action: 'download-cancel', id: 'running' });
  assert.match(running.textContent, /2 KB.*4 KB/);
});

test('find and zoom use the current tab while search preference changes stay local to browser settings', async t => {
  const f = await fixture(t); f.setTab({ tabId: 'second', url: 'https://two.test/', title: 'Second' });
  f.personal.shortcut('find'); await f.input('#next-browser-find-input', 'needle'); await f.$('#next-browser-find').dispatch('submit');
  await until(() => f.calls.some(call => call.action === 'find'));
  assert.deepEqual(f.calls.find(call => call.action === 'find'), { action: 'find', tabId: 'second', text: 'needle', forward: true, findNext: true });
  assert.equal(f.$('#next-browser-find-count').textContent, '1 / 3');
  await f.click('#next-browser-find-close'); await until(() => f.calls.some(call => call.action === 'stop-find'));
  assert.equal(f.calls.find(call => call.action === 'stop-find').tabId, 'second');
  f.personal.shortcut('zoom-in'); await until(() => f.calls.some(call => call.action === 'zoom'));
  assert.deepEqual(f.calls.find(call => call.action === 'zoom'), { action: 'zoom', tabId: 'second', delta: 1 });
  const select = f.$('#next-browser-search-engine'); select.value = 'duckduckgo'; await select.dispatch('change');
  await until(() => f.personal.searchEngine === 'duckduckgo');
  assert.deepEqual(f.calls.find(call => call.action === 'preferences'), { action: 'preferences', patch: { searchEngine: 'duckduckgo' } });
});

async function nativeFixture(t) {
  const dom = planningDOM(t), win = globalThis.window, state = sampleState(), surfaceCalls = [], browserCalls = [];
  dom.document.defaultView = win; let rejectSurface = true, selectedByAddon = null;
  Object.assign(win, { innerWidth: 1000, innerHeight: 800, setTimeout, clearTimeout, requestAnimationFrame: callback => setTimeout(callback, 0), cancelAnimationFrame: clearTimeout,
    relayDesktop: {
      browserPersonal: async () => structuredClone(state),
      onBrowserTabSelected(handler) { selectedByAddon = handler; return () => { selectedByAddon = null; }; },
      async browserSurface(request) { surfaceCalls.push(request); if (request.action === 'attach' && rejectSurface) throw Error('Surface temporarily unavailable.'); return { attached: ['attach', 'bounds'].includes(request.action), tabId: request.tabId || 'first' }; },
    } });
  const tabs = [{ tabId: 'first', browser: 'relay', contained: true, url: 'https://example.test/', title: 'Example' }];
  const workspace = createNativeBrowserWorkspace({ mount: dom.mount, events: { subscribe: () => () => {} }, api: async (route, method, payload) => {
    if (route.startsWith('/api/browser/status')) return { tabs: structuredClone(tabs), activeTab: 'first' };
    assert.equal(route, '/api/browser/action'); browserCalls.push(payload); if (payload.action === 'navigate') tabs[0].url = payload.url;
    return { tabId: 'first', url: tabs[0].url };
  } });
  t.after(() => workspace.destroy()); workspace.enter();
  await until(() => dom.$('#next-browser-retry'));
  return { ...dom, workspace, surfaceCalls, browserCalls, recover() { rejectSurface = false; }, chooseAddonTab() { tabs.push({ tabId: 'addon-options', browser: 'relay', contained: true, url: 'chrome-extension://addon/options.html', title: 'Add-on options' }); selectedByAddon('addon-options'); } };
}

test('failed native attachment offers Retry and a recovered attachment clears its own old error', async t => {
  const f = await nativeFixture(t);
  assert.match(f.$('#next-browser-native-page').textContent, /could not be displayed/);
  assert.equal(f.$('#next-browser-status').textContent, 'Surface temporarily unavailable.');
  f.recover(); await f.click('#next-browser-retry');
  await until(() => f.$('#next-browser-native-page').dataset.attached === 'true');
  assert.equal(f.$('#next-browser-retry'), null); assert.equal(f.$('#next-browser-status').dataset.error, 'false');
  assert.equal(f.surfaceCalls.filter(call => call.action === 'attach').length, 2);
  await f.input('#next-browser-url', 'search from browser');
  await f.$('#next-browser-form').dispatch('submit');
  await until(() => f.browserCalls.some(call => call.action === 'navigate'));
  assert.equal(f.browserCalls.find(call => call.action === 'navigate').url, 'https://www.google.com/search?q=search%20from%20browser');
});

test('successful native attachment does not clear a different operation error', async t => {
  const f = await nativeFixture(t); f.workspace.leave();
  f.$('#next-browser-status').textContent = 'A separate operation failed.'; f.$('#next-browser-status').dataset.error = 'true';
  f.recover(); f.workspace.enter();
  await until(() => f.$('#next-browser-native-page').dataset.attached === 'true');
  assert.equal(f.$('#next-browser-status').textContent, 'A separate operation failed.');
  assert.equal(f.$('#next-browser-status').dataset.error, 'true');
});

test('explicit add-on tab selection closes its manager and selects a newly created tab', async t => {
  const f = await nativeFixture(t); f.recover(); await f.click('#next-browser-retry');
  await until(() => f.$('#next-browser-native-page').dataset.attached === 'true');
  await f.click('#next-browser-addons'); await until(() => !f.$('#next-browser-personal-panel').hidden);
  f.chooseAddonTab();
  await until(() => f.$('#next-browser-url').value === 'chrome-extension://addon/options.html');
  assert.equal(f.$('#next-browser-personal-panel').hidden, true);
  await until(() => f.surfaceCalls.some(call => call.action === 'attach' && call.tabId === 'addon-options'));
  assert.equal(f.$('[data-tab-id="addon-options"]').getAttribute('aria-selected'), 'true');
});


test('background state reads preserve manager controls and changed rows restore keyboard focus', async t => {
  const f = await fixture(t);
  f.state.extensions.push({ id: 'addon', name: 'Reader', version: '1', enabled: true, loaded: true, hasAction: true });
  await f.personal.show('Add-ons');
  const input = f.$('#next-browser-extension-source'), toggle = f.$('#next-browser-extension-addon-toggle');
  toggle.focus();
  await f.personal.refresh();
  assert.equal(f.$('#next-browser-extension-source'), input, 'An unchanged background read must retain the input node.');
  assert.equal(f.$('#next-browser-extension-addon-toggle'), toggle, 'An unchanged background read must retain the focused action.');
  assert.equal(f.document.activeElement, toggle);
  f.state.extensions[0].version = '2';
  await f.personal.refresh();
  assert.notEqual(f.$('#next-browser-extension-addon-toggle'), toggle, 'Changed extension details should be rendered.');
  assert.equal(f.document.activeElement, f.$('#next-browser-extension-addon-toggle'), 'A changed row must restore the same focused action.');
});


test('add-on popups receive their actual toolbar or manager button bounds before the panel closes', async t => {
  const f = await fixture(t);
  f.state.extensions.push({ id: 'addon', name: 'Reader', version: '1', enabled: true, loaded: true, hasAction: true });
  await f.personal.refresh();
  await f.click('#next-browser-extension-actions-toggle'); await until(() => !f.$('#next-browser-extension-actions').hidden);
  const toolbar = f.$('[data-extension-action="addon"]'), toolbarRect = { x: 820, y: 170, width: 84, height: 32 };
  toolbar.getBoundingClientRect = () => ({ ...toolbarRect, top: 170, left: 820 });
  await f.click(toolbar); await until(() => f.calls.some(call => call.action === 'extension-action'));
  assert.deepEqual(f.calls.find(call => call.action === 'extension-action').anchorRect, toolbarRect);
  await f.personal.show('Add-ons');
  const manager = f.$('#next-browser-extension-addon-open'), managerRect = { x: 720, y: 430, width: 60, height: 36 };
  manager.getBoundingClientRect = () => f.$('#next-browser-personal-panel').hidden ? { x: 0, y: 0, width: 0, height: 0 } : managerRect;
  await f.click(manager); await until(() => f.calls.filter(call => call.action === 'extension-action').length === 2);
  assert.deepEqual(f.calls.filter(call => call.action === 'extension-action').at(-1).anchorRect, managerRect);
  assert.equal(f.$('#next-browser-personal-panel').hidden, true);
});

test('main-toolbar add-on disclosure stays on demand and restores its saved choice after refresh', async t => {
  const f = await fixture(t);
  f.state.extensions.push({ id: 'addon', name: 'Reader', version: '1', enabled: true, loaded: true, hasAction: true });
  await f.personal.refresh();
  let toggle = f.$('#next-browser-extension-actions-toggle'), actions = f.$('#next-browser-extension-actions');
  assert.ok(toggle, 'Installed actions must have a visible disclosure in the main toolbar.');
  assert.equal(toggle.closest('#next-browser-form'), f.$('#next-browser-form'));
  for (let node = toggle; node; node = node.parentElement) assert.equal(node.hidden, false);
  assert.equal(actions.hidden, true);
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(toggle.getAttribute('aria-controls'), actions.id);
  await f.click(toggle); await until(() => !actions.hidden);
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  assert.equal(actions.closest('#next-browser-form'), f.$('#next-browser-form'), 'Actions belong to the existing address row.');
  assert.equal(f.state.preferences.extensionActionsVisible, true);
  assert.equal(f.$('#next-browser-native-page').hidden, false, 'Disclosure does not replace the displayed page with the manager.');
  await f.personal.refresh(); assert.equal(actions.hidden, false);
  await f.recreate();
  toggle = f.$('#next-browser-extension-actions-toggle'); actions = f.$('#next-browser-extension-actions');
  assert.equal(f.mount.querySelectorAll('#next-browser-extension-actions-toggle').length, 1);
  assert.equal(actions.hidden, false); assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  await f.click(toggle); await until(() => actions.hidden);
  assert.equal(f.state.preferences.extensionActionsVisible, false);
  f.state.extensions[0].version = '2'; await f.personal.refresh(); assert.equal(actions.hidden, true);
  await f.recreate();
  assert.equal(f.$('#next-browser-extension-actions').hidden, true);
  assert.equal(f.$('#next-browser-extension-actions-toggle').getAttribute('aria-expanded'), 'false');
  assert.deepEqual(f.calls.filter(call => call.action === 'preferences').map(call => call.patch), [
    { extensionActionsVisible: true }, { extensionActionsVisible: false },
  ]);
});

test('failed add-on visibility saves keep the previous saved choice and report the error', async t => {
  const f = await fixture(t);
  f.state.extensions.push({ id: 'addon', name: 'Reader', enabled: true, loaded: true, hasAction: true });
  await f.personal.refresh();
  const failure = 'The browser settings could not be saved.';
  f.setPreferencesError(failure);
  await f.click('#next-browser-extension-actions-toggle');
  await until(() => f.notices.some(([message, error]) => message === failure && error));
  assert.equal(f.$('#next-browser-extension-actions').hidden, true);
  assert.equal(f.$('#next-browser-extension-actions-toggle').getAttribute('aria-expanded'), 'false');
  assert.equal(f.calls.filter(call => call.action === 'preferences').length, 1);
  f.setPreferencesError(''); await f.click('#next-browser-extension-actions-toggle');
  await until(() => !f.$('#next-browser-extension-actions').hidden);
  f.setPreferencesError(failure); await f.click('#next-browser-extension-actions-toggle');
  await until(() => f.notices.filter(([message, error]) => message === failure && error).length === 2);
  assert.equal(f.$('#next-browser-extension-actions').hidden, false);
  assert.equal(f.$('#next-browser-extension-actions-toggle').getAttribute('aria-expanded'), 'true');
  assert.equal(f.state.preferences.extensionActionsVisible, true);
  assert.equal(f.calls.filter(call => call.action === 'preferences').length, 3, 'Each deliberate toggle makes one save attempt.');
});

test('an opening add-on action retains its visible anchor and dispatches only once while busy', async t => {
  const f = await fixture(t);
  f.state.extensions.push({ id: 'addon', name: 'Reader', enabled: true, loaded: true, hasAction: true });
  await f.personal.refresh(); await f.click('#next-browser-extension-actions-toggle');
  await until(() => !f.$('#next-browser-extension-actions').hidden);
  const action = f.$('[data-extension-action="addon"]'), anchorRect = { x: 780, y: 90, width: 90, height: 30 };
  action.getBoundingClientRect = () => anchorRect;
  let release; f.holdAction(new Promise(resolve => { release = resolve; }));
  await f.click(action); await until(() => f.calls.some(call => call.action === 'extension-action'));
  const retainedWhilePending = f.$('[data-extension-action="addon"]') === action;
  const disabledWhilePending = action.disabled;
  await f.click(action);
  const pendingRequests = f.calls.filter(call => call.action === 'extension-action');
  release(); await until(() => !f.$('[data-extension-action="addon"]').disabled);
  assert.equal(retainedWhilePending, true, 'Opening a popup cannot replace its invoking control.');
  assert.equal(disabledWhilePending, true);
  assert.equal(f.$('[data-extension-action="addon"]'), action, 'Settling the popup request keeps the same anchor node.');
  assert.deepEqual(pendingRequests, [{ action: 'extension-action', id: 'addon', tabId: 'first', anchorRect }]);
});
