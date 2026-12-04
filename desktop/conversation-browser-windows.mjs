import { browserURL } from '../lib/browser.mjs';
import { conversationBrowserNode } from '../lib/browser-conversations.mjs';
import { browserOwnerKey } from '../lib/browser-tab-selection.mjs';
import { requestBrowserHandoff } from './browser-handoff.mjs';

const invalid = (message, code = 'BROWSER_WINDOW_INVALID') =>
  Object.assign(new Error(message), { code, actionDispatched: false });
const validId = value => typeof value === 'string' && value.length > 0 && value.length <= 200
  && !/[\u0000-\u001f\u007f]/.test(value);
const fields = Object.freeze({
  status: ['action'],
  select: ['action', 'tabId'],
  'new-tab': ['action', 'url'],
  navigate: ['action', 'tabId', 'url'],
  back: ['action', 'tabId'],
  forward: ['action', 'tabId'],
  reload: ['action', 'tabId'],
  close: ['action', 'tabId'],
  surface: ['action', 'operation', 'tabId', 'bounds'],
});
function validate(request) {
  if (!request || typeof request !== 'object' || Array.isArray(request)
    || !fields[request.action] || Object.keys(request).some(key => !fields[request.action].includes(key)))
    throw invalid('Choose a supported conversation browser action.');
  if (request.tabId !== undefined && !validId(request.tabId))
    throw invalid('Choose an observed browser tab.');
  if (request.url !== undefined && (typeof request.url !== 'string' || request.url.length > 20000))
    throw invalid('Enter a valid browser address.');
  if (request.action === 'surface' && !['attach', 'bounds', 'hide', 'focus', 'focus-chrome'].includes(request.operation))
    throw invalid('Choose a browser display operation.');
  return request;
}
function targetURL(value) {
  const url = browserURL(value);
  if (!/^https?:\/\//i.test(url) && url !== 'about:blank')
    throw invalid('This browser window opens HTTP and HTTPS pages only.');
  return url;
}
function publicTab(tab) {
  return {
    tabId: tab.tabId, title: tab.title, url: tab.url, parentTabId: tab.parentTabId,
    suspended: tab.suspended, loading: tab.loading, documentId: tab.documentId,
    canGoBack: tab.canGoBack, canGoForward: tab.canGoForward,
    interactionSettling: tab.interactionSettling,
  };
}

/** Each conversation owns a native window, selection, and surface. The driver
 * continues to own the actual tabs and the single authenticated session.
 * Nothing about a background agent action creates or foregrounds a window. */
export class ConversationBrowserWindows {
  constructor({ driver, BrowserWindow, origin, preload, icon, onError = (_cause) => {} }) {
    this.driver = driver; this.BrowserWindow = BrowserWindow; this.origin = origin;
    this.preload = preload; this.icon = icon; this.onError = onError;
    this.byTask = new Map(); this.byContents = new Map(); this.closed = false;
    this.changed = () => {
      for (const record of this.byTask.values()) {
        const wc = record.window.webContents;
        if (wc && !wc.isDestroyed() && wc.getURL().startsWith(this.origin + '/conversation-browser.html'))
          wc.send('relay:conversation-browser-updated');
      }
    };
    driver.on('changed', this.changed);
  }
  hasHost(host) { return [...this.byTask.values()].some(record => record.window === host && !host.isDestroyed()); }
  recordForPage(tabId) {
    if (!validId(tabId)) throw invalid('Choose a current browser page.');
    const tab = this.driver.tabs.get(tabId);
    if (!tab || !tab.owner?.taskId || tab.purpose === 'chat-mode')
      throw invalid('Choose a conversation-owned browser page.', 'BROWSER_WINDOW_OWNERSHIP');
    return tab;
  }
  create(taskId, preferredTab) {
    if (this.closed) throw invalid('The conversation browser has closed.', 'BROWSER_CLOSED');
    if (!validId(taskId)) throw invalid('Invalid conversation.');
    const existing = this.byTask.get(taskId);
    if (existing) return existing;
    const folder = [...this.driver.folders.values()].find(f => f.kind === 'task' && f.taskId === taskId);
    const title = String(folder?.name || 'Conversation').slice(0, 160);
    const window = new this.BrowserWindow({
      width: 1170, height: 800, minWidth: 680, minHeight: 440,
      show: false, title: 'BLACKICE Browser — ' + title, backgroundColor: '#0a0e15',
      autoHideMenuBar: true, ...(this.icon ? { icon: this.icon } : {}),
      webPreferences: {
        preload: this.preload, contextIsolation: true, sandbox: true,
        nodeIntegration: false, webSecurity: true, webviewTag: false,
        spellcheck: false,
      },
    });
    window.removeMenu();
    const surface = this.driver.createConversationSurface(taskId);
    const record = { taskId, title, window, surface, selected: preferredTab || null, ready: null };
    const contentsId = window.webContents.id;
    this.byTask.set(taskId, record); this.byContents.set(contentsId, record);
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (event, url) => {
      if (url !== this.origin + '/conversation-browser.html') event.preventDefault();
    });
    window.on('close', () => surface.hide());
    window.on('closed', () => {
      // Electron destroys BrowserWindow.webContents before it fires 'closed'.
      // Retire both lookups first: surface.hide() may emit a driver change
      // synchronously, and must never observe or notify a destroyed window.
      this.byContents.delete(contentsId);
      if (this.byTask.get(taskId) === record) this.byTask.delete(taskId);
      surface.hide(); this.driver.releaseConversationSurface(surface);
    });
    // A failed chrome load remains a visible failure, not a background success.
    record.ready = window.loadURL(this.origin + '/conversation-browser.html').catch(cause => {
      this.onError(cause); throw cause;
    });
    return record;
  }
  async showForTab(tabId) {
    const tab = this.recordForPage(tabId), record = this.create(tab.owner.taskId, tab.id);
    record.selected = tab.id;
    await record.ready;
    if (this.closed || record.window.isDestroyed()) throw invalid('The conversation window closed.', 'BROWSER_WINDOW_CLOSED');
    record.window.show(); record.window.focus();
    record.window.webContents.send('relay:conversation-browser-updated');
    return { opened: true, conversationId: record.taskId, tabId, windowCount: this.byTask.size };
  }
  /** A deliberate click in Chat opens that conversation's existing pages, or
   * creates its first address-ready page. Background work never invokes this
   * method and never foregrounds a native window. */
  async showForConversation(owner) {
    if (!owner || !validId(owner.taskId) || owner.conversationId !== owner.taskId)
      throw invalid('Choose a saved conversation.', 'BROWSER_WINDOW_OWNERSHIP');
    const tabs = this.driver.status().tabs.filter(tab => tab.owner?.taskId === owner.taskId && tab.purpose !== 'chat-mode');
    const key = browserOwnerKey({ taskId: owner.taskId, nodeId: conversationBrowserNode });
    const preferred = tabs.find(tab => tab.tabId === this.driver.ownerActiveTabs.get(key)) || tabs.at(-1);
    const tabId = preferred?.tabId || this.driver.newTab('about:blank', { owner, humanCreated: true }).id;
    const result = await this.showForTab(tabId);
    const record = this.byTask.get(owner.taskId);
    if (record) {
      record.title = String(owner.label || record.title).slice(0, 160);
      record.window.setTitle?.('BLACKICE Browser — ' + record.title);
      record.window.webContents.send('relay:conversation-browser-updated');
    }
    return result;
  }
  /** @param {any} tab @param {any} args @param {{signal?: AbortSignal}} [options] */
  async handoff(tab, args, { signal } = {}) {
    const record = this.create(tab.owner.taskId, tab.id);
    record.selected = tab.id;
    await record.ready;
    if (record.window.isDestroyed()) throw invalid('Conversation browser closed before handoff.', 'BROWSER_WINDOW_CLOSED');
    // An agent-to-human handoff may show the task browser, but it must not
    // steal keyboard focus from another conversation's active work.
    record.window.showInactive();
    return requestBrowserHandoff({
      driver: this.driver, host: record.window, surface: record.surface, tab, args, signal,
      sendToRenderer: () => record.window.webContents.send('relay:conversation-browser-updated'),
    });
  }
  recordForSender(sender) {
    const record = this.byContents.get(sender?.id);
    if (!record || record.window.webContents !== sender || sender.isDestroyed?.()
      || sender.getURL() !== this.origin + '/conversation-browser.html')
      throw invalid('The browser window caller is not trusted.', 'BROWSER_WINDOW_NOT_TRUSTED');
    return record;
  }
  ownedTabs(record) {
    return this.driver.status().tabs.filter(tab => tab.owner?.taskId === record.taskId && tab.purpose !== 'chat-mode');
  }
  status(record) {
    const tabs = this.ownedTabs(record);
    const ownerKey = browserOwnerKey({ taskId: record.taskId, nodeId: conversationBrowserNode });
    const preferred = [record.selected, this.driver.ownerActiveTabs.get(ownerKey), tabs[0]?.tabId]
      .find(id => tabs.some(tab => tab.tabId === id)) || null;
    record.selected = preferred;
    return { conversationId: record.taskId, title: record.title, activeTab: preferred,
      tabs: tabs.map(publicTab), surface: record.surface.status() };
  }
  async perform(sender, input) {
    const record = this.recordForSender(sender), request = validate(input);
    if (request.action === 'status') return this.status(record);
    if (request.action === 'surface') {
      const { operation, tabId, bounds } = request;
      if (operation === 'attach') {
        if (!tabId || this.recordForPage(tabId).owner.taskId !== record.taskId)
          throw invalid('This page belongs to another conversation.', 'BROWSER_WINDOW_OWNERSHIP');
        if (this.status(record).activeTab !== tabId)
          throw invalid('The selected browser tab changed.', 'BROWSER_WINDOW_SELECTION_CHANGED');
      }
      const response = await record.surface.perform(record.window, { action: operation,
        ...(tabId !== undefined ? { tabId } : {}), ...(bounds !== undefined ? { bounds } : {}) });
      return response;
    }
    if (request.action === 'select') {
      if (!request.tabId || this.recordForPage(request.tabId).owner.taskId !== record.taskId)
        throw invalid('This page belongs to another conversation.', 'BROWSER_WINDOW_OWNERSHIP');
      record.selected = request.tabId;
      return this.status(record);
    }
    if (request.action === 'new-tab') {
      const previous = this.status(record).activeTab;
      const owner = previous ? this.recordForPage(previous).owner
        : { taskId: record.taskId, runId: 'user', nodeId: conversationBrowserNode, conversationId: record.taskId };
      const tab = this.driver.newTab(targetURL(request.url || 'about:blank'), { owner, humanCreated: true });
      record.selected = tab.id;
      return this.status(record);
    }
    const target = this.recordForPage(request.tabId);
    if (target.owner.taskId !== record.taskId) throw invalid('This page belongs to another conversation.', 'BROWSER_WINDOW_OWNERSHIP');
    if (request.action === 'close') {
      await this.driver.perform({ action: 'close', tabId: target.id }, { source: 'user', owner: target.owner });
      return this.status(record);
    }
    await this.driver.perform({ action: request.action, tabId: target.id,
      ...(request.action === 'navigate' ? { url: targetURL(request.url) } : {}) },
    { source: 'user', owner: target.owner });
    record.selected = target.id;
    return this.status(record);
  }
  closeAll() {
    if (this.closed) return;
    this.closed = true;
    this.driver.off('changed', this.changed);
    for (const record of [...this.byTask.values()]) {
      record.surface.hide();
      this.driver.releaseConversationSurface(record.surface);
      if (!record.window.isDestroyed()) record.window.destroy();
    }
    this.byTask.clear(); this.byContents.clear();
  }
}
