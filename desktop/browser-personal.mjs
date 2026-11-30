const fail = (message, code = 'BROWSER_PERSONAL_INVALID') => Object.assign(new Error(message), { code });
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const fields = {
  state: ['tabId'],
  'bookmark-add': ['tabId', 'url', 'title'],
  'bookmark-remove': ['id'],
  preferences: ['patch'],
  find: ['tabId', 'text', 'forward', 'findNext'],
  'stop-find': ['tabId'],
  zoom: ['tabId', 'delta', 'factor'],
  'download-open': ['id'], 'download-show': ['id'], 'download-cancel': ['id'],
  'extension-install': ['source'], 'extension-load-unpacked': [],
  'extension-enable': ['id', 'enabled'], 'extension-remove': ['id'],
  'extension-options': ['id'], 'extension-action': ['id', 'tabId', 'anchorRect'],
};
const identity = (value, label) => {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,200}$/.test(value)) throw fail('Choose a current ' + label + '.');
  return value;
};
function requestOf(value) {
  if (!plain(value) || typeof value.action !== 'string' || !Object.hasOwn(fields, value.action)
      || Object.keys(value).some(key => key !== 'action' && !fields[value.action].includes(key)))
    throw fail('Choose a supported browser tool action.');
  if (Object.hasOwn(value, 'tabId')) identity(value.tabId, 'browser tab');
  if (Object.hasOwn(value, 'id')) identity(value.id, 'saved item');
  if (value.action.startsWith('extension-') && Object.hasOwn(value, 'id') && !/^[a-p]{32}$/.test(value.id))
    throw fail('Choose an installed add-on.');
  if (Object.hasOwn(value, 'anchorRect')) {
    const rect = value.anchorRect;
    if (!plain(rect) || Object.keys(rect).length !== 4 || ['x', 'y', 'width', 'height'].some(key => !Number.isFinite(rect[key]) || rect[key] < 0 || rect[key] > 32768) || rect.width === 0 || rect.height === 0)
      throw fail('Use the visible add-on control position.');
  }
  return value;
}
function within(promise, milliseconds, message, code) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(fail(message, code)), milliseconds); })])
    .finally(() => clearTimeout(timer));
}

/** Trusted browser UI actions. Electron objects are injected so the exact
 * request/effect contract can be checked without starting the desktop app. */
export function createBrowserPersonalController({ driver, store, addons, shell, dialog, getHostWindow, addonsReady } = {}) {
  if (!driver || !store) throw fail('The browser and bookmark store are required.');
  let disposed = false, addonFailure = null;
  const searches = new Map(), searchTokens = new Map();
  const readiness = Promise.resolve(addonsReady).catch(cause => { addonFailure = cause; });
  const ensureOpen = () => { if (disposed) throw fail('Browser tools have closed.', 'BROWSER_PERSONAL_CLOSED'); };
  const selectedId = tabId => tabId || driver.surface?.current?.id || driver.activeTab || null;
  function currentTab(tabId, required = false) {
    const selected = selectedId(tabId);
    if (!selected) {
      if (required) throw fail('Select a browser tab first.', 'BROWSER_TAB_NOT_FOUND');
      return null;
    }
    if (required) return driver.tab(selected);
    return driver.tabs?.get(selected) || null;
  }
  function state(tabId) {
    ensureOpen();
    if (tabId !== undefined) identity(tabId, 'browser tab');
    const saved = store.state(), tab = currentTab(tabId), contents = tab?.window?.webContents;
    let extensions = [], extensionError = addonFailure?.message || addons?.error || (!addons ? 'Add-ons are unavailable.' : null);
    if (addons) try { extensions = addons.list(); }
    catch (cause) { extensionError = cause.message || String(cause); }
    return {
      bookmarks: saved.bookmarks, preferences: saved.preferences,
      extensions: structuredClone(extensions),
      downloads: structuredClone((driver.downloads || []).map(item => ({
        id: item.id, name: item.name, path: item.path, status: item.status,
        receivedBytes: item.receivedBytes, totalBytes: item.totalBytes,
      }))),
      current: tab ? { tabId: tab.id, url: driver.tabURL(tab), title: driver.tabTitle(tab),
        zoomFactor: contents && !contents.isDestroyed() ? contents.getZoomFactor() : 1 } : null,
      ...(extensionError ? { extensionError } : {}),
    };
  }
  async function liveContents(tab) {
    const window = tab.window;
    const attached = driver.surface?.current === tab && tab.humanSurface === true
      && !tab.pendingURL && !tab.surfaceNeedsSync && !tab.rendererFailure;
    // Attachment has already prepared the native input mode. Find and zoom on
    // that visible page must not wait for its outstanding network requests.
    if (attached) await Promise.resolve();
    else await driver.activate(tab, undefined, { forHumanSurface: true });
    ensureOpen();
    if (driver.closed || tab.closing || tab.suspending || driver.tabs.get(tab.id) !== tab
        || !tab.window || tab.window.isDestroyed() || tab.window.webContents.isDestroyed()
        || attached && tab.window !== window)
      throw fail('The browser tab closed before the action could run.', 'BROWSER_TAB_NOT_FOUND');
    return tab.window.webContents;
  }
  async function readyAddons() {
    await readiness; ensureOpen();
    if (addonFailure) throw addonFailure;
    if (!addons) throw fail('Add-ons are unavailable.', 'BROWSER_ADDON_ERROR');
    return addons;
  }
  const changed = () => driver.emit?.('changed');
  async function find(request) {
    if (typeof request.text !== 'string' || !request.text || request.text.length > 4096
        || request.forward !== undefined && typeof request.forward !== 'boolean'
        || request.findNext !== undefined && typeof request.findNext !== 'boolean')
      throw fail('Enter text to find on this page.');
    const tab = currentTab(request.tabId, true), token = Symbol('find');
    searchTokens.set(tab.id, token);
    searches.get(tab.id)?.cancel(fail('A newer page search replaced this one.', 'BROWSER_FIND_SUPERSEDED'));
    let contents;
    try { contents = await liveContents(tab); }
    catch (cause) { if (searchTokens.get(tab.id) === token) searchTokens.delete(tab.id); throw cause; }
    if (searchTokens.get(tab.id) !== token) throw fail('A newer page search replaced this one.', 'BROWSER_FIND_SUPERSEDED');
    return new Promise((resolve, reject) => {
      let requestId, settled = false, timer;
      const early = [];
      const finish = (cause, result) => {
        if (settled) return;
        settled = true; clearTimeout(timer);
        contents.removeListener('found-in-page', onFound); contents.removeListener('destroyed', onDestroyed);
        if (searches.get(tab.id)?.token === token) searches.delete(tab.id);
        if (searchTokens.get(tab.id) === token) searchTokens.delete(tab.id);
        if (cause) reject(cause); else resolve(result);
      };
      const onFound = (_event, result) => {
        if (requestId === undefined) { early.push(result); return; }
        if (result?.requestId !== requestId || result.finalUpdate !== true) return;
        finish(null, { requestId, matches: result.matches, activeMatchOrdinal: result.activeMatchOrdinal, finalUpdate: true });
      };
      const onDestroyed = () => finish(fail('The browser tab closed during the search.', 'BROWSER_TAB_NOT_FOUND'));
      searches.set(tab.id, { token, cancel: cause => finish(cause) });
      contents.on('found-in-page', onFound); contents.once('destroyed', onDestroyed);
      timer = setTimeout(() => finish(fail('The page search did not finish. Try searching this page again.', 'BROWSER_FIND_TIMEOUT')), 5000);
      try {
        // Electron's findNext flag starts a session; the UI flag advances a match.
        requestId = contents.findInPage(request.text, { forward: request.forward ?? true, findNext: request.findNext !== true });
        if (!Number.isSafeInteger(requestId) || requestId < 0) throw fail('The browser did not start the page search.', 'BROWSER_FIND_FAILED');
        for (const result of early) onFound(null, result);
      } catch (cause) { finish(cause); }
    });
  }
  function stopFind(tab) {
    searchTokens.delete(tab.id);
    searches.get(tab.id)?.cancel(fail('The page search was stopped.', 'BROWSER_FIND_CANCELLED'));
    const contents = tab.window?.webContents;
    if (contents && !contents.isDestroyed()) contents.stopFindInPage('clearSelection');
  }
  function download(id) {
    identity(id, 'download');
    const record = driver.downloads.find(item => item.id === id);
    if (!record) throw fail('Choose a download from this browser.', 'BROWSER_DOWNLOAD_NOT_FOUND');
    return record;
  }
  async function perform(input) {
    ensureOpen();
    const request = requestOf(input);
    if (request.action === 'state') { await Promise.resolve(); return state(request.tabId); }
    if (request.action === 'bookmark-add') {
      if (Object.hasOwn(request, 'url') && Object.hasOwn(request, 'tabId')) throw fail('Use a selected tab or a bookmark URL, not both.');
      const tab = Object.hasOwn(request, 'url') ? null : currentTab(request.tabId, true);
      await store.addBookmark({ url: tab ? driver.tabURL(tab) : request.url, title: request.title ?? (tab ? driver.tabTitle(tab) : undefined) });
    } else if (request.action === 'bookmark-remove') {
      identity(request.id, 'bookmark'); await store.removeBookmark(request.id);
    } else if (request.action === 'preferences') {
      await store.updatePreferences(request.patch);
    } else if (request.action === 'find') {
      return find(request);
    } else if (request.action === 'stop-find') {
      stopFind(currentTab(request.tabId, true));
    } else if (request.action === 'zoom') {
      const delta = request.delta;
      if (!((delta === -1 || delta === 1) && !Object.hasOwn(request, 'factor')) &&
          !(request.factor === 1 && !Object.hasOwn(request, 'delta')))
        throw fail('Choose zoom in, zoom out, or reset zoom.');
      const contents = await liveContents(currentTab(request.tabId, true));
      const factor = request.factor === 1 ? 1 : Math.max(0.25, Math.min(5, Number((contents.getZoomFactor() * (delta > 0 ? 1.2 : 1 / 1.2)).toFixed(3))));
      contents.setZoomFactor(factor);
    } else if (request.action === 'download-open' || request.action === 'download-show') {
      const record = download(request.id);
      if (record.status !== 'completed' || typeof record.path !== 'string' || !record.path) throw fail('Wait for this download to finish before opening it.', 'BROWSER_DOWNLOAD_INCOMPLETE');
      if (request.action === 'download-open') {
        if (typeof shell?.openPath !== 'function') throw fail('Opening downloaded files is unavailable.');
        const error = await shell.openPath(record.path); if (error) throw fail(error, 'BROWSER_DOWNLOAD_OPEN_FAILED');
      } else {
        if (typeof shell?.showItemInFolder !== 'function') throw fail('Showing downloaded files is unavailable.');
        await shell.showItemInFolder(record.path);
      }
    } else if (request.action === 'download-cancel') {
      const record = download(request.id), active = driver.activeDownloadItems.get(record.id);
      if (record.status === 'downloading') {
        if (!active?.item || !active.settled || typeof active.settled.then !== 'function') throw fail('The active download could not be observed.', 'BROWSER_DOWNLOAD_UNAVAILABLE');
        if (!active.requested) { active.requested = true; active.item.cancel(); }
        await within(active.settled, 5000, 'Download cancellation is still pending. Inspect its status before retrying.', 'BROWSER_DOWNLOAD_PENDING');
        if (record.status === 'downloading') throw fail('Download cancellation has no terminal status yet.', 'BROWSER_DOWNLOAD_PENDING');
      }
    } else {
      const manager = await readyAddons();
      if (request.action === 'extension-install') {
        if (typeof request.source !== 'string' || !request.source.trim() || request.source.length > 16384) throw fail('Enter a Chrome Web Store address or extension ID.');
        await manager.install(request.source);
      } else if (request.action === 'extension-load-unpacked') {
        if (typeof dialog?.showOpenDialog !== 'function') throw fail('Choosing an add-on folder is unavailable.');
        const options = { title: 'Load unpacked browser add-on', properties: ['openDirectory'] }, host = getHostWindow?.();
        const choice = host && !host.isDestroyed() ? await dialog.showOpenDialog(host, options) : await dialog.showOpenDialog(options);
        if (choice.canceled) return state(request.tabId);
        if (!Array.isArray(choice.filePaths) || choice.filePaths.length !== 1) throw fail('Choose one unpacked add-on folder.');
        await manager.loadUnpacked(choice.filePaths[0]);
      } else {
        if (!/^[a-p]{32}$/.test(request.id || '')) throw fail('Choose an installed add-on.');
        if (request.action === 'extension-enable') {
          if (typeof request.enabled !== 'boolean') throw fail('Choose whether the add-on is enabled.');
          await manager.setEnabled(request.id, request.enabled);
        } else if (request.action === 'extension-remove') await manager.remove(request.id);
        else if (request.action === 'extension-options') await manager.openOptions(request.id);
        else if (request.action === 'extension-action') await manager.openAction(request.id, await liveContents(currentTab(request.tabId, true)), request.anchorRect);
      }
    }
    changed(); return state(request.tabId);
  }
  function dispose() {
    if (disposed) return;
    disposed = true; searchTokens.clear();
    for (const search of [...searches.values()]) search.cancel(fail('Browser tools have closed.', 'BROWSER_PERSONAL_CLOSED'));
    searches.clear();
  }
  return { perform, state, dispose };
}
