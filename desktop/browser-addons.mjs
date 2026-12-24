import { EventEmitter } from 'node:events';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { addonAnchorToDip, bindAddonPopupGeometry } from './browser-addon-popup.mjs';
import { installAddonArchiveGuard } from './browser-addon-archive-guard.mjs';

const validId = value => typeof value === 'string' && /^[a-p]{32}$/.test(value);
const failure = message => Object.assign(new Error(message), { code: 'BROWSER_ADDON_ERROR' });

export function extensionIdFromSource(source) {
  if (typeof source !== 'string') throw failure('Enter a Chrome Web Store address or extension ID.');
  const value = source.trim();
  if (validId(value)) return value;
  let url;
  try { url = new URL(value); } catch { throw failure('Enter a Chrome Web Store address or extension ID.'); }
  if (url.protocol !== 'https:' || url.username || url.password)
    throw failure('Use an HTTPS Chrome Web Store address.');
  const prefix = url.hostname === 'chromewebstore.google.com' ? '/detail/'
    : url.hostname === 'chrome.google.com' ? '/webstore/detail/' : null;
  if (!prefix || !url.pathname.startsWith(prefix)) throw failure('This address is not a Chrome Web Store extension.');
  const parts = url.pathname.slice(prefix.length).split('/').filter(Boolean);
  const id = parts.at(-1);
  if (parts.length > 2 || !validId(id)) throw failure('The Chrome Web Store address does not contain a valid extension ID.');
  return id;
}

async function defaultRuntime() {
  installAddonArchiveGuard();
  const [shim, store, electron] = await Promise.all([
    import('electron-chrome-extensions'), import('electron-chrome-web-store'), import('electron'),
  ]);
  return { ...shim, ...store, screen: electron.screen,
    namespacePreloadPath: fileURLToPath(new URL('./browser-addon-namespace.cjs', import.meta.url)) };
}
function contained(root, target) {
  const relative = path.relative(root, target);
  return relative !== '' && !relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative);
}
function extensionPage(id, page) {
  const url = new URL(page, 'chrome-extension://' + id + '/');
  if (url.protocol !== 'chrome-extension:' || url.hostname !== id) throw failure('The add-on page must belong to the installed extension.');
  return url.href;
}
async function readManifest(directory) {
  const manifest = JSON.parse(await fs.readFile(path.join(directory, 'manifest.json'), 'utf8'));
  if (![2, 3].includes(manifest.manifest_version) || typeof manifest.name !== 'string' || !manifest.name.trim()
      || typeof manifest.version !== 'string' || !manifest.version.trim()) throw failure('Choose an extension folder containing a valid manifest.json.');
  return manifest;
}

/** Owns installation state; the browser driver owns tabs and the persistent Session.
 * The runtime dependency is injectable so persistence/error contracts can be tested in Node. */
export class BrowserAddons extends EventEmitter {
  constructor({ session, extensionsPath, getHostWindow, createTab, selectTab, removeTab, runtime = defaultRuntime } = {}) {
    super();
    if (!session?.extensions || !path.isAbsolute(extensionsPath || '')) throw failure('A persistent browser session and absolute add-ons directory are required.');
    this.session = session; this.extensionsPath = extensionsPath; this.storePath = path.join(extensionsPath, 'store');
    this.registryPath = path.join(extensionsPath, 'installed.json');
    this.getHostWindow = getHostWindow; this.createBrowserTab = createTab;
    this.selectBrowserTab = selectTab; this.removeBrowserTab = removeTab; this.runtimeFactory = runtime;
    this.records = new Map(); this.queue = Promise.resolve(); this.popups = new Set();
    this.registeredTabs = new Map(); this.error = null; this.disposed = false; this.internalMutation = 0;
    this.internalUnloads = new Set(); this.unregisteringTabs = new Set(); this.namespacePreloadIds = [];
  }
  init() {
    if (!this.initializing) this.initializing = this.initialize().catch(cause => {
      if (!this.disposed) { this.error = 'Add-ons are unavailable: ' + cause.message; this.emit('changed'); }
      throw cause;
    });
    return this.initializing;
  }
  assertOpen() { if (this.disposed) throw failure('The add-ons manager has closed.'); }
  acceptLoaded(extension) {
    if (this.disposed) {
      this.session.extensions.removeExtension(extension.id);
      throw failure('The add-ons manager closed while the extension was loading.');
    }
    return extension;
  }
  async initialize() {
    this.assertOpen();
    await fs.mkdir(this.storePath, { recursive: true });
    let saved;
    try { saved = JSON.parse(await fs.readFile(this.registryPath, 'utf8')); }
    catch (cause) { if (cause.code !== 'ENOENT') throw failure('The saved add-ons list could not be read: ' + cause.message); }
    if (saved) {
      if (saved.version !== 1 || !Array.isArray(saved.extensions)) throw failure('The saved add-ons list has an unsupported format.');
      for (const record of saved.extensions) {
        if (!record || !validId(record.id) || !['store', 'unpacked'].includes(record.source)
            || typeof record.enabled !== 'boolean' || record.path !== null && !path.isAbsolute(record.path || '')
            || this.records.has(record.id)) throw failure('The saved add-ons list contains an invalid entry.');
        this.records.set(record.id, { ...record });
      }
    }
    this.assertOpen();
    this.runtime = await this.runtimeFactory();
    this.assertOpen();
    this.shim = this.runtime.ElectronChromeExtensions.fromSession?.(this.session) || new this.runtime.ElectronChromeExtensions({
      session: this.session,
      createTab: details => this.createBrowserTab(details),
      selectTab: (contents, host) => {
        if (this.syncingTab !== contents) this.selectBrowserTab?.(contents, host);
      },
      removeTab: (contents, host) => {
        // Removing shim registration must not close a browser-owned page.
        if (this.disposed || this.unregisteringTabs.has(contents)) return;
        this.removeBrowserTab?.(contents, host);
      },
      requestPermissions: async () => true,
    });
    // The shim installs chrome APIs first. New Chromium versions also expose a
    // distinct browser namespace, so align it before extension code starts.
    if (this.runtime.namespacePreloadPath) {
      try {
        for (const type of ['frame', 'service-worker']) this.namespacePreloadIds.push(
          this.session.registerPreloadScript({ type, filePath: this.runtime.namespacePreloadPath }));
      } catch (cause) {
        try { this.releaseNamespacePreloads(); }
        catch (cleanup) { throw new AggregateError([cause, cleanup], 'Add-on namespace setup and cleanup failed.'); }
        throw cause;
      }
    }
    this.popupListener = popup => this.observePopup(popup);
    this.shim.on('browser-action-popup-created', this.popupListener);
    this.loadedListener = (_event, extension) => {
      if (this.disposed || this.internalMutation || !this.records.has(extension.id) && !contained(this.storePath, extension.path)) return;
      void this.serial(async () => {
        this.remember(extension, this.records.get(extension.id)?.source || 'store');
        await this.persist();
      }).catch(cause => { this.error = 'The add-on change could not be saved: ' + cause.message; this.emit('changed'); });
    };
    this.session.extensions.on('extension-loaded', this.loadedListener);
    this.unloadedListener = (_event, extension) => {
      this.emit('changed');
      const id = extension?.id, record = this.records.get(id);
      if (this.disposed || !record || record.source !== 'store' || !record.enabled || this.internalUnloads.has(id)) return;
      // The Store unloads before asynchronously deleting its package. Reconcile
      // the native removal without racing that filesystem cleanup.
      void this.serial(async () => {
        if (this.records.get(id) !== record || !record.enabled || this.session.extensions.getExtension(id)) return;
        this.closePopups(id); this.records.delete(id);
        await this.persist(); this.emit('changed');
      }).catch(cause => {
        if (!this.disposed) { this.error = 'The add-on removal could not be saved: ' + cause.message; this.emit('changed'); }
      });
    };
    this.session.extensions.on('extension-unloaded', this.unloadedListener);
    // BLACKICE owns enabled state; the Store must not reload disabled extensions.
    await this.runtime.installChromeWebStore({ session: this.session, extensionsPath: this.storePath,
      loadExtensions: false, autoUpdate: false });
    this.assertOpen();
    for (const record of this.records.values()) if (record.enabled) {
      this.assertOpen();
      try { await this.loadRecord(record); }
      catch (cause) { record.error = cause.message; }
    }
    await this.persist();
    this.emit('changed');
    return this;
  }
  serial(operation) {
    const result = this.queue.then(async () => {
      if (this.disposed) throw failure('The add-ons manager has closed.');
      await this.init();
      this.assertOpen();
      return operation();
    });
    // Recover the queue only, never turn the returned failed operation into success.
    this.queue = result.catch(() => {});
    return result;
  }
  async persist() {
    this.assertOpen();
    const temporary = this.registryPath + '.' + randomUUID() + '.tmp';
    try {
      await fs.writeFile(temporary, JSON.stringify({ version: 1, extensions: [...this.records.values()] }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
      this.assertOpen();
      await fs.rename(temporary, this.registryPath);
      this.error = null;
    } catch (cause) {
      this.error = 'Add-on settings could not be saved: ' + cause.message;
      try { await fs.unlink(temporary); } catch (cleanup) { if (cleanup.code !== 'ENOENT') this.error += '; temporary-file cleanup failed: ' + cleanup.message; }
      this.emit('changed'); throw failure(this.error);
    }
  }
  remember(extension, source, enabled = true) {
    const manifest = extension.manifest || {}, prior = this.records.get(extension.id);
    const record = { id: extension.id, name: extension.name || manifest.name || prior?.name || extension.id,
      version: extension.version || manifest.version || prior?.version || '', enabled, path: extension.path,
      source, description: manifest.description || '', hasAction: Boolean(manifest.action || manifest.browser_action),
      optionsPage: manifest.options_ui?.page || manifest.options_page || null, error: null };
    if (!validId(record.id) || !path.isAbsolute(record.path || '')) throw failure('The loaded add-on did not provide a valid identity and location.');
    this.records.set(record.id, record); return record;
  }
  list() {
    return [...this.records.values()].map(record => ({ id: record.id, name: record.name, version: record.version,
      enabled: record.enabled, loaded: Boolean(this.session.extensions.getExtension(record.id)), error: record.error || null,
      hasAction: record.hasAction === true, hasOptions: Boolean(record.optionsPage), source: record.source,
      description: record.description || '' })).sort((a, b) => a.name.localeCompare(b.name));
  }
  getRecord(id, { loaded = false } = {}) {
    if (!validId(id) || !this.records.has(id)) throw failure('Choose an installed add-on.');
    const record = this.records.get(id);
    if (loaded && (!record.enabled || !this.session.extensions.getExtension(id))) throw failure('Enable this add-on before opening it.');
    return record;
  }
  async loadRecord(record) {
    this.internalMutation++; this.internalUnloads.add(record.id);
    try {
      const extension = record.path ? await this.session.extensions.loadExtension(record.path)
        : await this.runtime.installExtension(record.id, { session: this.session, extensionsPath: this.storePath });
      this.acceptLoaded(extension);
      if (extension.id !== record.id) {
        this.session.extensions.removeExtension(extension.id);
        throw failure('The extension identity changed. Remove this entry and load the extension again.');
      }
      return this.remember(extension, record.source);
    } catch (cause) { record.error = cause.message; throw cause; }
    finally { this.internalMutation--; this.internalUnloads.delete(record.id); }
  }
  install(source) {
    const id = extensionIdFromSource(source);
    return this.serial(async () => {
      const prior = this.records.get(id);
      const record = prior || { id, name: id, version: '', enabled: true, path: null, source: 'store',
        hasAction: false, optionsPage: null, error: null };
      this.records.set(id, record);
      this.internalMutation++; this.internalUnloads.add(id);
      try {
        const extension = await this.runtime.installExtension(id, { session: this.session, extensionsPath: this.storePath });
        this.acceptLoaded(extension);
        if (extension.id !== id) throw failure('The downloaded extension did not match the requested ID.');
        this.remember(extension, 'store');
        await this.persist(); this.emit('changed'); return this.list().find(item => item.id === id);
      } catch (cause) {
        if (this.disposed) throw cause;
        record.error = cause.message; this.records.set(id, record);
        await this.persist(); this.emit('changed'); throw cause;
      } finally { this.internalMutation--; this.internalUnloads.delete(id); }
    });
  }
  loadUnpacked(directory) {
    return this.serial(async () => {
      if (typeof directory !== 'string' || !path.isAbsolute(directory)) throw failure('Choose an unpacked extension folder.');
      const actual = await fs.realpath(directory);
      await readManifest(actual);
      this.assertOpen();
      this.internalMutation++;
      try {
        const extension = this.acceptLoaded(await this.session.extensions.loadExtension(actual));
        this.remember(extension, 'unpacked');
        await this.persist(); this.emit('changed'); return this.list().find(item => item.id === extension.id);
      } finally { this.internalMutation--; }
    });
  }
  setEnabled(id, enabled) {
    if (typeof enabled !== 'boolean') throw failure('Choose whether the add-on is enabled.');
    return this.serial(async () => {
      const record = this.getRecord(id); record.enabled = enabled;
      try {
        if (enabled) await this.loadRecord(record);
        else {
          this.closePopups(id); this.session.extensions.removeExtension(id); record.error = null;
        }
        await this.persist(); this.emit('changed'); return this.list().find(item => item.id === id);
      } catch (cause) { if (this.disposed) throw cause; record.error = cause.message; await this.persist(); this.emit('changed'); throw cause; }
    });
  }
  remove(id) {
    return this.serial(async () => {
      const record = this.getRecord(id); this.closePopups(id); this.internalMutation++; this.internalUnloads.add(id);
      try {
        if (record.source === 'store') await this.runtime.uninstallExtension(id, { session: this.session, extensionsPath: this.storePath });
        else this.session.extensions.removeExtension(id);
        this.records.delete(id); await this.persist(); this.emit('changed'); return { id, removed: true };
      } finally { this.internalMutation--; this.internalUnloads.delete(id); }
    });
  }
  openOptions(id) {
    return this.serial(async () => {
      const record = this.getRecord(id, { loaded: true });
      if (!record.optionsPage) throw failure('This add-on does not provide an options page.');
      const url = extensionPage(id, record.optionsPage);
      const [contents] = await this.createBrowserTab({ url, active: true });
      return { id, url, tabId: contents.id };
    });
  }
  // The shim synchronously calls selectTab both when the host registers a tab
  // and when it mirrors native selection. Only a request from the extension
  // should select a tab in BLACKICE and attach it to the person's workspace.
  syncTab(contents, update) {
    const previous = this.syncingTab;
    this.syncingTab = contents;
    try { update(); } finally { this.syncingTab = previous; }
  }
  registerTab(contents, host = this.getHostWindow?.()) {
    if (this.disposed || !this.shim || !contents || contents.isDestroyed() || !host || host.isDestroyed()) return false;
    if (contents.session !== this.session) throw failure('The add-on tab belongs to another browsing profile.');
    if (this.registeredTabs.get(contents.id)?.host === host) return true;
    if (this.registeredTabs.has(contents.id)) {
      this.unregisteringTabs.add(contents);
      try { this.shim.removeTab(contents); }
      finally { this.unregisteringTabs.delete(contents); }
    }
    this.syncTab(contents, () => this.shim.addTab(contents, host));
    this.registeredTabs.set(contents.id, { contents, host });
    contents.once('destroyed', () => this.registeredTabs.delete(contents.id));
    return true;
  }
  selectTab(contents, host = this.getHostWindow?.()) {
    if (this.registerTab(contents, host)) this.syncTab(contents, () => this.shim.selectTab(contents));
  }
  async openAction(id, contents, anchorRect) {
    await this.init(); this.assertOpen(); const record = this.getRecord(id, { loaded: true });
    if (!record.hasAction) throw failure('This add-on does not provide a toolbar action.');
    const host = this.getHostWindow?.();
    if (!contents || contents.isDestroyed() || !host || host.isDestroyed()) throw failure('Select a browser tab before opening the add-on.');
    this.selectTab(contents, host);
    // 4.10.0 exposes toolbar activation only through its renderer IPC. Keep the
    // pinned adapter here rather than leaking its internal API throughout BLACKICE.
    const action = this.shim.api?.browserAction;
    if (typeof action?.activate !== 'function') throw failure('This extension runtime cannot open toolbar actions.');
    const [width] = host.getContentSize();
    const anchor = anchorRect ? addonAnchorToDip(anchorRect, host.webContents.getZoomFactor?.() ?? 1)
      : { x: Math.max(0, width - 48), y: 56, width: 32, height: 32 };
    action.activate({ type: 'frame', sender: host.webContents }, { eventType: 'click', extensionId: id,
      tabId: contents.id, anchorRect: anchor });
    const popup = action.popup;
    if (popup && !popup.isDestroyed()) {
      await popup.whenReady();
      if (popup.blackiceLoadError) throw failure(popup.blackiceLoadError);
      if (popup.isDestroyed() || popup.browserWindow?.webContents.isDestroyed()) throw failure('The add-on popup closed before it finished opening.');
    }
    return { id, opened: true, popup: Boolean(popup && !popup.isDestroyed()) };
  }
  observePopup(popup) {
    if (this.disposed) { popup.destroy(); return; }
    this.popups.add(popup);
    bindAddonPopupGeometry(popup, { screen: this.runtime.screen });
    const contents = popup.browserWindow?.webContents;
    const report = message => {
      popup.blackiceLoadError = message;
      const record = this.records.get(popup.extensionId);
      if (record) record.error = message;
      this.emit('changed');
    };
    contents?.on('did-fail-load', (_event, code, description, _url, isMainFrame) => {
      if (isMainFrame !== false && code !== -3) report('The add-on popup failed to load: ' + description);
    });
    contents?.on('render-process-gone', (_event, details) => report('The add-on popup stopped: ' + details.reason));
    contents?.once('destroyed', () => this.popups.delete(popup));
    contents?.setWindowOpenHandler(({ url }) => {
      void Promise.resolve().then(() => this.createBrowserTab({ url, active: true })).catch(cause => report('The add-on could not open its page: ' + cause.message));
      return { action: 'deny' };
    });
    this.emit('popup', popup);
  }
  closePopups(id) {
    for (const popup of this.popups) if (!id || popup.extensionId === id) { popup.destroy(); this.popups.delete(popup); }
  }
  releaseNamespacePreloads() {
    const errors = [];
    for (const id of this.namespacePreloadIds.splice(0)) {
      try { this.session.unregisterPreloadScript(id); } catch (cause) { errors.push(cause); }
    }
    if (errors.length) throw new AggregateError(errors, 'Add-on namespace preload cleanup failed.');
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    const errors = [];
    try {
      this.closePopups();
      if (this.loadedListener) this.session.extensions.off('extension-loaded', this.loadedListener);
      if (this.unloadedListener) this.session.extensions.off('extension-unloaded', this.unloadedListener);
      if (this.popupListener) this.shim.off('browser-action-popup-created', this.popupListener);
      for (const { contents } of this.registeredTabs.values()) if (!contents.isDestroyed()) this.shim.removeTab(contents);
      this.registeredTabs.clear();
    } catch (cause) { errors.push(cause); }
    try { this.releaseNamespacePreloads(); } catch (cause) { errors.push(cause); }
    if (errors.length === 1) throw errors[0];
    if (errors.length) throw new AggregateError(errors, 'Add-ons cleanup failed.');
  }
}
