import { EventEmitter } from 'node:events';
import { browserOwnerKey } from '../lib/browser-tab-selection.mjs';
import { conversationBrowserNode } from '../lib/browser-conversations.mjs';

/** A shared Chromium tab owns one WebContents throughout its life. Conversation
 * tabs are created in a permanent owning browser window and never reparented
 * on tab switches. Legacy/personal views can still use their parking surface. */
export function createLiveBrowserWindow({ WebContentsView, BaseWindow, options, onShortcut, onContextMenu, homeHost = null }) {
  // Conversation-owned pages are born in their permanent native window. Only
  // personal/legacy pages use a private parking host. A tab switch must never
  // transplant a live Chromium WebContents between conversation windows.
  const parking = homeHost ? null : new BaseWindow({ width: options.width || 1280, height: options.height || 900,
    show: false, focusable: false, skipTaskbar: true, frame: false, backgroundColor: '#000000' });
  // Electron supplies the exact popup WebContents in createWindow's options.
  // Adopting it preserves the opener and satisfies Electron's guest identity.
  // Sandboxed Chromium keeps native window.close(). Electron's unsandboxed
  // renderer replaces page-world window.close() with BrowserWindow.close(),
  // which would close the containing shell window; desktop/browser-compatibility
  // bridges page-world window.close() to Chromium's isolated-world native close.
  let view;
  try {
    view = new WebContentsView({ ...(options.webContents ? { webContents: options.webContents } : {}),
      // Electron/Chromium sandboxed renderer launch fails on some Windows 11 hosts
      // (observed SBOX_ERROR_CANNOT_WRITE_VARIABLE_VALUE = 57). Isolate the page
      // through the dedicated browser partition, contextIsolation, disabled Node
      // integration and webSecurity while avoiding that Windows sandbox path.
      // The native view stays hidden and cannot activate the host desktop.
      webPreferences: { ...options.webPreferences, sandbox: false, offscreen: false } });
  } catch (error) {
    if (parking && !parking.isDestroyed()) parking.destroy();
    throw error;
  }
  const handle = new EventEmitter();
  let parent = homeHost || parking, destroyed = false, attached = false;
  let lastBounds = { x: 0, y: 0, width: options.width || 1280, height: options.height || 900 };
  // Electron 44 may report visible with backgroundThrottling:false in the
  // construction preferences yet never issue BeginFrames for a parked view.
  // Apply the supported runtime setting after attaching to its native parent.
  const keepRendering = () => { if (!view.webContents.isDestroyed()) view.webContents.setBackgroundThrottling(false); };
  // The renderer may be created/replaced after the native view was attached.
  // Reapply when the new document is ready; setting the flag only before load
  // leaves Chromium's first animation frame stalled on this Electron build.
  view.webContents.on('dom-ready', keepRendering);
  view.webContents.on('did-stop-loading', keepRendering);
  handle.webContents = view.webContents;
  handle.view = view;
  handle.liveSurface = true;
  handle.homeHost = homeHost;
  handle.removeMenu = () => {};
  handle.isDestroyed = () => destroyed || view.webContents.isDestroyed();
  handle.isVisible = () => attached && !parent.isDestroyed() && parent.isVisible();
  handle.isFocusable = () => attached;
  handle.getContentSize = () => { const bounds = view.getBounds(); return [bounds.width, bounds.height]; };
  // A task may have opened its page during genuine headless operation, before
  // any desktop window existed. Its original WebContents must survive the
  // first explicit human opening: adopt that parked view exactly once, then
  // keep it in the permanent host even on tab switches and pane hide.
  handle.adoptHomeHost = host => {
    if (handle.isDestroyed() || !host || host.isDestroyed()) throw Error('The browser page or its destination host closed.');
    if (homeHost) return homeHost === host;
    if (!parking || parking.isDestroyed() || parent !== parking || attached) return false;
    parking.contentView.removeChildView(view);
    try { host.contentView.addChildView(view); }
    catch (cause) { parking.contentView.addChildView(view); throw cause; }
    parent = homeHost = host; handle.homeHost = host;
    view.setBounds(lastBounds);
    view.setVisible(false);
    parking.destroy();
    keepRendering();
    return true;
  };
  handle.attach = (host, bounds) => {
    if (handle.isDestroyed() || host.isDestroyed()) throw Error('The browser page or its host closed.');
    if (homeHost && host !== homeHost) throw Object.assign(Error('This page belongs to its conversation browser window. Open that window instead.'), { code: 'BROWSER_HOME_MISMATCH', actionDispatched: false });
    if (parent !== host) { if (!parent.isDestroyed()) parent.contentView.removeChildView(view); host.contentView.addChildView(view); parent = host; }
    attached = true; lastBounds = { ...bounds }; view.setBounds(bounds); view.setVisible(true); keepRendering();
  };
  handle.position = bounds => { if (!handle.isDestroyed()) { lastBounds = { ...bounds }; view.setBounds(bounds); } };
  handle.focus = () => { if (attached && !handle.isDestroyed()) view.webContents.focus(); };
  handle.hide = () => {
    if (handle.isDestroyed()) return;
    if (homeHost) {
      attached = false;
      const fallback = lastBounds?.width > 0 && lastBounds?.height > 0 ? lastBounds : { x: 0, y: 0, width: 1280, height: 900 };
      view.setBounds(fallback);
      view.setVisible(false);
      keepRendering();
      return;
    }
    if (parking.isDestroyed()) return;
    if (parent !== parking) { if (!parent.isDestroyed()) parent.contentView.removeChildView(view); parking.contentView.addChildView(view); parent = parking; }
    attached = false; view.setBounds({ x: 0, y: 0, width: 1280, height: 900 }); view.setVisible(true); keepRendering();
  };
  handle.destroy = () => {
    if (destroyed) return;
    destroyed = true;
    if (!parent.isDestroyed()) parent.contentView.removeChildView(view);
    if (!view.webContents.isDestroyed()) view.webContents.close({ waitForBeforeUnload: false });
    if (parking && !parking.isDestroyed()) parking.destroy();
  };
  view.webContents.once('destroyed', () => {
    destroyed = true; attached = false;
    if (!parent.isDestroyed()) parent.contentView.removeChildView(view);
    if (parking && !parking.isDestroyed()) parking.destroy();
    handle.emit('closed');
  });
  view.webContents.on('before-input-event', (event, input) => {
    if (!attached || input.type !== 'keyDown') return;
    const modified = input.control || input.meta, key = String(input.key || '').toLowerCase();
    const action = input.alt && !modified && !input.shift ? { arrowleft: 'back', arrowright: 'forward', d: 'address' }[key]
      : key === 'f5' && !input.alt ? 'reload'
      : modified && !input.alt && !input.shift && /^[1-9]$/.test(key) ? `tab-${key}`
      : modified && !input.alt && key === 'tab' ? input.shift ? 'previous-tab' : 'next-tab'
      : modified && !input.alt && ['+', '='].includes(key) ? 'zoom-in'
      : modified && !input.alt && input.shift && key === 't' ? 'reopen-tab'
      : modified && !input.alt && !input.shift ? { l: 'address', t: 'new-tab', w: 'close-tab', r: 'reload', f: 'find', d: 'bookmark', j: 'downloads', '-': 'zoom-out', '0': 'zoom-reset' }[key] : null;
    if (action && onShortcut) { event.preventDefault(); onShortcut(action, parent); }
  });
  view.webContents.on('context-menu', (_event, params) => { if (attached) onContextMenu?.(view.webContents, params, parent); });
  try {
    parent.contentView.addChildView(view);
  } catch (error) {
    if (parking && !parking.isDestroyed()) parking.destroy();
    if (!view.webContents.isDestroyed()) view.webContents.close({ waitForBeforeUnload: false });
    throw error;
  }
  view.setBounds(lastBounds);
  if (homeHost) view.setVisible(false);
  keepRendering();
  return handle;
}

export function browserSurfaceBounds(value, host) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).some(key => !['x', 'y', 'width', 'height'].includes(key))
      || ![value.x, value.y, value.width, value.height].every(Number.isFinite)
      || value.width < 1 || value.height < 1 || value.width > 32768 || value.height > 32768)
    throw Error('Provide the visible browser page bounds.');
  const [width, height] = host.getContentSize();
  const x = Math.max(0, Math.min(width, Math.round(value.x))), y = Math.max(0, Math.min(height, Math.round(value.y)));
  const right = Math.max(x, Math.min(width, Math.round(value.x + value.width)));
  const bottom = Math.max(y, Math.min(height, Math.round(value.y + value.height)));
  if (right <= x || bottom <= y) throw Error('The browser page is outside the BLACKICE window.');
  return { x, y, width: right - x, height: bottom - y };
}

/** Native view mutations are generation-scoped: hide revokes an in-flight
 * activation immediately, so a late page load cannot cover another workspace. */
export class BrowserSurfaceHost {
  constructor(driver, { ownerTaskId = null } = {}) { this.driver = driver; this.ownerTaskId = ownerTaskId; this.generation = 0; this.current = null; this.pending = null; this.host = null; this.bounds = null; }
  status() { return { attached: Boolean(this.current?.window && !this.current.window.isDestroyed()), tabId: this.current?.id || null, bounds: this.bounds }; }
  hide() {
    this.generation++;
    const tab = this.current, pending = this.pending;
    this.current = null; this.host = null; this.bounds = null;
    this.pending = null;
    if (tab?.window && !tab.window.isDestroyed()) tab.window.hide();
    if (tab) { tab.humanSurface = false; void this.driver.setHumanSurface(tab, false).catch(() => {}); this.driver.emit('changed'); }
    if (pending && pending !== tab) { pending.humanSurface = false; void this.driver.setHumanSurface(pending, false).catch(() => {}); }
    return this.status();
  }
  async perform(host, request) {
    if (!request || typeof request !== 'object' || Array.isArray(request)) throw Error('Choose a browser surface action.');
    const fields = { attach: ['action', 'tabId', 'bounds'], bounds: ['action', 'bounds'], hide: ['action'], focus: ['action'], 'focus-chrome': ['action'], devtools: ['action'], status: ['action'],
      authenticate: ['action', 'tabId', 'challengeId', 'username', 'password'], 'cancel-auth': ['action', 'tabId', 'challengeId'] }[request.action];
    if (!fields || Object.keys(request).some(key => !fields.includes(key))) throw Error('Unsupported browser surface action.');
    if (request.action === 'hide') return this.hide();
    if (request.action === 'status') return this.status();
    if (!host || host.isDestroyed()) { this.hide(); throw Error('The BLACKICE browser host is unavailable.'); }
    if (['authenticate', 'cancel-auth'].includes(request.action)) return this.driver.resolveAuthentication(request);
    if (request.action === 'focus-chrome') { host.webContents?.focus(); return this.status(); }
    if (request.action === 'focus') { this.current?.window?.focus(); return this.status(); }
    if (request.action === 'devtools') {
      const wc = this.current?.window && !this.current.window.isDestroyed() ? this.current.window.webContents : null;
      if (!wc || wc.isDestroyed()) throw Error('Choose an active browser tab first.');
      if (wc.isDevToolsOpened?.()) wc.closeDevTools();
      else wc.openDevTools?.({ mode: 'detach' });
      return this.status();
    }
    const bounds = browserSurfaceBounds(request.bounds, host);
    if (request.action === 'bounds') {
      if (this.current && this.host === host) {
        if (this.current.window && !this.current.window.isDestroyed()) { this.current.window.position(bounds); this.bounds = bounds; }
        else this.hide();
      }
      return this.status();
    }
    if (typeof request.tabId !== 'string' || !request.tabId || request.tabId.length > 200) throw Error('Choose a current BLACKICE browser tab.');
    const tab = this.driver.tab(request.tabId);
    // Reject a foreign host *before* hiding the currently selected page.
    if (tab.window?.homeHost && tab.window.homeHost !== host)
      throw Object.assign(Error('This page is resident in its conversation browser window.'), { code:'BROWSER_HOME_MISMATCH', actionDispatched:false });
    // A conversation window must never attach a page owned by another conversation.
    // The trusted main process sets ownerTaskId; the renderer cannot supply it.
    if (this.ownerTaskId !== null && (tab.owner?.taskId !== this.ownerTaskId || tab.purpose === 'chat-mode'))
      throw Object.assign(new Error('This browser window belongs to another conversation.'), { code: 'BROWSER_WINDOW_OWNERSHIP', actionDispatched: false });
    this.hide(); const generation = this.generation;
    // Revoke only competing attachments for *this page*. Other conversations
    // retain their own visible page and their own pending native activation.
    this.driver.claimSurface?.(tab, this);
    this.pending = tab;
    // Script/file dialogs can be retired before native interaction takes over.
    // HTTP authentication remains pending while its live view is attached.
    try {
      if (tab.window && !tab.window.isDestroyed() && tab.pendingInteraction) await this.driver.setHumanSurface(tab, true);
      if (generation !== this.generation) return this.status();
      await this.driver.activate(tab, undefined, { forHumanSurface: true });
      if (generation !== this.generation) return this.status();
      if (host.isDestroyed()) return this.hide();
      if (!tab.window?.liveSurface) throw Error('This browser page does not have a live native view.');
      // An existing headless conversation page is adopted into BLACKICE's
      // one Browser host exactly once. Switching tabs never reparents it.
      if (tab.owner?.taskId && tab.window.homeHost !== host
          && tab.window.adoptHomeHost?.(host) !== true)
        throw Object.assign(Error('Could not display the original conversation page in Browser.'),
          {code:'BROWSER_HOME_MISMATCH',actionDispatched:false});
      await this.driver.setHumanSurface(tab, true);
      if (generation !== this.generation) return this.status();
      if (host.isDestroyed() || !tab.window || tab.window.isDestroyed()) return this.hide();
      tab.window.attach(host, bounds); tab.userPinned = true; this.pending = null;
      this.current = tab; this.host = host; this.bounds = bounds;
      if (this.ownerTaskId === null) this.driver.activeTab = tab.id;
      else if (tab.owner) {
        this.driver.ownerActiveTabs.set(browserOwnerKey(tab.owner), tab.id);
        this.driver.ownerActiveTabs.set(browserOwnerKey({ taskId: tab.owner.taskId, nodeId: conversationBrowserNode }), tab.id);
      }
      this.driver.persist(); this.driver.emit('changed');
      try { await this.driver.savedStatus(); }
      catch (saveError) { if (saveError?.code !== 'BROWSER_SAVE_FAILED') throw saveError; this.driver.emit('changed'); }
      if (generation !== this.generation) return this.status();
      if (host.isDestroyed() || !tab.window || tab.window.isDestroyed()) return this.hide();
      return this.status();
    } catch (error) {
      // Preserve the original failure for IPC diagnostics without disturbing
      // a newer selection or a deliberately hidden surface.
      if (generation === this.generation) this.hide();
      throw error;
    }
  }
}

export async function performBrowserSurface(router, host, request) {
  const driver = router?.drivers?.relay;
  if (!driver) throw Error('The native browser is unavailable.');
  const result = await driver.setHostSurface(host, request);
  if (request?.action === 'attach' && result.attached === true && result.tabId === request.tabId
      && driver.surface?.status().tabId === result.tabId) {
    router.activeTab = result.tabId;
    router.emit('changed');
  }
  return result;
}
