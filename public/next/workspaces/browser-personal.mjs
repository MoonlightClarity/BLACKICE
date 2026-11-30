import { browserSearchEngines } from '../../browser-personal-address.mjs';

const sections = ['Bookmarks', 'Add-ons', 'Downloads'];
const labelKey = label => label.toLowerCase().replaceAll('-', '');
const emptyState = () => ({ bookmarks: [], extensions: [], downloads: [], preferences: { searchEngine: 'google' } });
const list = value => Array.isArray(value) ? value : [];
const messageOf = error => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
const bytesLabel = value => Number.isFinite(value) && value >= 0 ? value < 1024 ? value + ' B' : value < 1048576 ? (value / 1024).toFixed(0) + ' KB' : (value / 1048576).toFixed(1) + ' MB' : '';

/** Personal controls share the same native tabs and session as the browser. */
export function createBrowserPersonal({ mount, bridge, getTab, openUrl, refresh = async () => {}, notice = () => {}, onPanelChange = () => {}, onGeometry = () => {} }) {
  const enabled = typeof bridge?.browserPersonal === 'function';
  if (!enabled) return { enabled: false, enter() {}, leave() {}, destroy() {}, update() {}, refresh: async () => {}, shortcut: () => false, get searchEngine() { return 'google'; } };
  const doc = mount.ownerDocument, win = doc.defaultView || globalThis.window;
  const el = (tag, content = '', className = '') => { const node = doc.createElement(tag); if (content) node.textContent = content; if (className) node.className = className; return node; };
  const button = (label, action, id) => { const node = el('button', label); node.type = 'button'; if (id) node.id = id; node.addEventListener('click', action); return node; };
  const help = (parent, content) => { const p = el('p', content, 'next-help'); parent.append(p); return p; };
  const address = mount.querySelector('#next-browser-form'), tools = mount.querySelector('#next-browser-tools');
  const page = mount.querySelector('#next-browser-native-page'), content = page.parentElement;
  const star = button('☆', () => void bookmark(), 'next-browser-bookmark');
  star.className = 'next-browser-bookmark'; star.setAttribute('aria-label', 'Bookmark this page'); star.title = 'Bookmark this page (Ctrl+D)'; star.setAttribute('aria-pressed', 'false');
  address.insertBefore(star, mount.querySelector('#next-browser-tools-toggle'));
  const addonsToolbar = el('div', '', 'next-browser-addons-toolbar'); addonsToolbar.id = 'next-browser-addons-toolbar';
  const actionsToggle = button('Add-ons', () => void setActionsVisible(actions.hidden), 'next-browser-extension-actions-toggle');
  actionsToggle.setAttribute('aria-controls', 'next-browser-extension-actions'); actionsToggle.setAttribute('aria-expanded', 'false');
  const actions = el('div', '', 'next-browser-extension-actions'); actions.id = 'next-browser-extension-actions'; actions.setAttribute('role', 'group'); actions.setAttribute('aria-label', 'Add-on actions'); actions.hidden = true;
  addonsToolbar.append(actionsToggle, actions); address.insertBefore(addonsToolbar, star);
  addonsToolbar.addEventListener('keydown', event => { if (event.key === 'Escape' && !actions.hidden) { event.preventDefault(); event.stopPropagation(); void setActionsVisible(false, true); } });
  const menu = el('div', '', 'next-browser-personal-menu');
  for (const name of ['Bookmarks', 'Add-ons']) menu.append(button(name, event => void show(name, event.target), 'next-browser-' + labelKey(name)));
  menu.append(button('Find in page', () => showFind(), 'next-browser-find-toggle'));
  const zoomControls = el('div', '', 'next-browser-zoom-controls'); zoomControls.setAttribute('role', 'group'); zoomControls.setAttribute('aria-label', 'Page zoom');
  const zoomLabel = el('output', '100%'); zoomLabel.id = 'next-browser-zoom-level'; zoomLabel.setAttribute('aria-live', 'polite');
  const zoomOut = button('−', () => void pageAction('zoom', { delta: -1 }), 'next-browser-zoom-out');
  const zoomIn = button('+', () => void pageAction('zoom', { delta: 1 }), 'next-browser-zoom-in');
  zoomOut.setAttribute('aria-label', 'Zoom out'); zoomIn.setAttribute('aria-label', 'Zoom in');
  zoomControls.append(zoomOut, zoomLabel, zoomIn, button('Reset', () => void pageAction('zoom', { factor: 1 }), 'next-browser-zoom-reset'));
  menu.append(zoomControls);
  const searchLabel = el('label', 'Search'), searchSelect = el('select'); searchSelect.id = 'next-browser-search-engine'; searchSelect.setAttribute('aria-label', 'Search engine');
  for (const [id, engine] of Object.entries(browserSearchEngines)) { const option = el('option', engine.label); option.value = id; searchSelect.append(option); }
  searchLabel.append(searchSelect); menu.append(searchLabel); tools.append(menu);
  searchSelect.addEventListener('change', () => void mutate({ action: 'preferences', patch: { searchEngine: searchSelect.value } }, { success: 'Search engine saved.' }));
  const downloadsToggle = mount.querySelector('#next-browser-downloads-toggle');
  downloadsToggle?.addEventListener('click', event => void show('Downloads', event.target));

  const panel = el('section', '', 'next-browser-personal-panel'); panel.id = 'next-browser-personal-panel'; panel.hidden = true; panel.setAttribute('aria-labelledby', 'next-browser-personal-title');
  const heading = el('header', '', 'next-browser-personal-heading'), title = el('h2', 'Bookmarks'); title.id = 'next-browser-personal-title';
  const closeButton = button('Close', () => close(), 'next-browser-personal-close'); closeButton.setAttribute('aria-label', 'Close browser manager');
  heading.append(title, closeButton);
  const nav = el('nav', '', 'next-browser-personal-nav'); nav.setAttribute('aria-label', 'Browser manager');
  for (const name of sections) nav.append(button(name, () => void show(name), 'next-browser-manager-' + labelKey(name)));
  const status = el('p', '', 'next-browser-personal-status'); status.id = 'next-browser-personal-status'; status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
  const body = el('div', '', 'next-browser-personal-body'); body.id = 'next-browser-personal-body';
  panel.append(heading, nav, status, body); content.insertBefore(panel, page);

  const find = el('form', '', 'next-browser-find'); find.id = 'next-browser-find'; find.hidden = true; find.setAttribute('role', 'search'); find.setAttribute('aria-label', 'Find in page');
  const findInput = el('input'); findInput.id = 'next-browser-find-input'; findInput.className = 'next-field'; findInput.type = 'search'; findInput.placeholder = 'Find in page'; findInput.setAttribute('aria-label', 'Find in page');
  const findCount = el('output', ''); findCount.id = 'next-browser-find-count'; findCount.setAttribute('aria-live', 'polite');
  find.append(findInput, findCount, button('Previous', () => void searchPage(false, true)), button('Next', () => void searchPage(true, true)), button('Close', () => hideFind(), 'next-browser-find-close'));
  content.insertBefore(find, page);

  let active = false, destroyed = false, state = emptyState(), section = null, busy = false, trigger = null, readSequence = 0;
  let installDraft = '', query = '', currentTabId = null, findTabId = null, findSequence = 0, findTimer = null, actionKey = '', paintedKey = null;
  const availableTab = () => { const tab = getTab(); return tab?.tabId ? tab : null; };
  const setStatus = (value, error = false) => { status.textContent = String(value || ''); status.dataset.error = String(error); };
  function fail(error) { if (destroyed) return; const message = messageOf(error); if (section) setStatus(message, true); else notice(message, true); }
  function accept(result) {
    if (!result || typeof result !== 'object' || !Array.isArray(result.bookmarks) || !Array.isArray(result.extensions)) throw Error('The browser did not return its saved personal settings. Refresh and try again.');
    state = result; update(); if (section) paint();
  }
  async function load() {
    if (busy || destroyed || !active) return;
    const sequence = ++readSequence;
    try { const result = await bridge.browserPersonal({ action: 'state' }); if (!destroyed && active && sequence === readSequence) accept(result); }
    catch (error) { if (!destroyed && active && sequence === readSequence) fail(error); }
  }
  function setBusy(value) { if (busy !== value) paintedKey = null; busy = value; if (value) for (const node of body.querySelectorAll('button,input,select')) node.disabled = true; else if (section) paint(); update(); }
  async function mutate(request, { success = '', refreshTabs = false } = {}) {
    if (destroyed || busy) return false;
    readSequence++; setBusy(true); setStatus(request.action === 'extension-install' ? 'Installing add-on…' : request.action === 'extension-load-unpacked' ? 'Choose an add-on folder…' : '');
    try {
      const result = await bridge.browserPersonal(request);
      if (destroyed) return false;
      accept(result);
      if (refreshTabs) await refresh();
      if (success) { if (section) setStatus(success); else notice(success); }
      else if (section) setStatus('');
      return true;
    } catch (error) { fail(error); return false; }
    finally { if (!destroyed) setBusy(false); }
  }
  async function setActionsVisible(visible, restoreFocus = false) {
    const saved = await mutate({ action: 'preferences', patch: { extensionActionsVisible: visible } });
    if (saved && restoreFocus && !destroyed) actionsToggle.focus({ preventScroll: true });
  }
  async function pageAction(action, extra = {}) {
    const tab = availableTab(); if (!tab) return;
    await mutate({ action, tabId: tab.tabId, ...extra });
  }
  async function bookmark() {
    const tab = availableTab(); if (!tab || busy) return;
    const saved = list(state.bookmarks).find(item => item.url === tab.url);
    await mutate(saved ? { action: 'bookmark-remove', id: saved.id } : { action: 'bookmark-add', tabId: tab.tabId },
      { success: saved ? 'Bookmark removed.' : 'Bookmark saved.' });
  }
  function update() {
    if (destroyed) return;
    const tab = availableTab(), saved = tab && list(state.bookmarks).some(item => item.url === tab.url);
    star.disabled = busy || !tab || !tab.url || tab.url === 'about:blank'; star.textContent = saved ? '★' : '☆'; star.setAttribute('aria-pressed', String(Boolean(saved)));
    star.setAttribute('aria-label', saved ? 'Remove bookmark for this page' : 'Bookmark this page'); star.title = (saved ? 'Remove bookmark' : 'Bookmark this page') + ' (Ctrl+D)';
    for (const id of ['find-toggle', 'zoom-in', 'zoom-out', 'zoom-reset']) { const control = mount.querySelector('#next-browser-' + id); if (control) control.disabled = busy || !tab; }
    searchSelect.disabled = busy; searchSelect.value = state.preferences?.searchEngine || 'google';
    const factor = state.current?.tabId === tab?.tabId ? state.current?.zoomFactor : 1;
    zoomLabel.textContent = Math.round((Number.isFinite(factor) ? factor : 1) * 100) + '%';
    const extensions = list(state.extensions).filter(item => item.enabled && item.loaded && item.hasAction);
    const key = JSON.stringify(extensions.map(item => [item.id, item.name]));
    let actionsChanged = key !== actionKey;
    if (actionsChanged) {
      const focusedId = actions.contains(doc.activeElement) ? doc.activeElement.id : null;
      actionKey = key; actions.replaceChildren();
      for (const extension of extensions) {
        const control = button(extension.name || extension.id, event => void activateExtension(extension.id, event.currentTarget || event.target), 'next-browser-extension-action-' + extension.id); control.dataset.extensionAction = extension.id;
        control.title = 'Open ' + (extension.name || 'add-on'); actions.append(control);
      }
      actions.append(button('Manage', event => void show('Add-ons', event.currentTarget || event.target), 'next-browser-manage-addons'));
      if (focusedId) ([...actions.querySelectorAll('button')].find(control => control.id === focusedId) || actionsToggle).focus({ preventScroll: true });
    }
    // Keep action nodes and their geometry stable while a popup opens. Only an
    // explicit, successfully saved preference changes toolbar visibility.
    const hidden = state.preferences?.extensionActionsVisible !== true;
    if (actions.hidden !== hidden) { actions.hidden = hidden; actionsChanged = true; }
    actionsToggle.disabled = busy; actionsToggle.setAttribute('aria-expanded', String(!hidden));
    actionsToggle.title = hidden ? 'Show add-on actions' : 'Hide add-on actions';
    for (const control of actions.querySelectorAll('[data-extension-action]')) control.disabled = busy || !tab;
    actions.querySelector('#next-browser-manage-addons').disabled = busy;
    if (actionsChanged) onGeometry();
    if (tab?.tabId !== currentTabId) {
      currentTabId = tab?.tabId || null;
      if (!find.hidden) { findCount.textContent = ''; void searchPage(true, false); }
    }
  }
  async function activateExtension(id, source) {
    const tabId = availableTab()?.tabId; if (!tabId) return;
    const rect = source?.getBoundingClientRect?.();
    const anchorRect = rect && [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) && rect.x >= 0 && rect.y >= 0 && rect.width > 0 && rect.height > 0
      ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null;
    close(false); await mutate({ action: 'extension-action', id, tabId, ...(anchorRect ? { anchorRect } : {}) });
  }
  function row(parent, titleText, detail) {
    const node = el('article', '', 'next-browser-personal-row'), text = el('div', '', 'next-browser-personal-row-text');
    text.append(el('strong', titleText)); if (detail) text.append(el('span', detail)); node.append(text); parent.append(node); return node;
  }
  async function visit(url) { close(false); try { await openUrl(url); } catch (error) { fail(error); } }
  function filteredList(parent, items, draw, placeholder) {
    const input = el('input'); input.id = 'next-browser-bookmark-search'; input.type = 'search'; input.className = 'next-field'; input.placeholder = placeholder; input.setAttribute('aria-label', placeholder); input.value = query;
    const rows = el('div', '', 'next-browser-personal-list'); parent.append(input, rows);
    const paintRows = () => { rows.replaceChildren(); const term = query.trim().toLocaleLowerCase(); const visible = items.filter(item => !term || (String(item.title || '') + ' ' + item.url).toLocaleLowerCase().includes(term)); if (!visible.length) help(rows, items.length ? 'No matching pages.' : 'Save a page with the star in the address bar or Ctrl+D.'); for (const item of visible) draw(rows, item); };
    input.addEventListener('input', () => { query = input.value; paintRows(); }); paintRows();
  }
  function paintBookmarks() {
    filteredList(body, list(state.bookmarks), (parent, item) => {
      const r = row(parent, item.title || item.url, item.url);
      r.append(button('Open', () => void visit(item.url), 'next-browser-bookmark-' + item.id + '-open'), button('Remove', () => void mutate({ action: 'bookmark-remove', id: item.id }), 'next-browser-bookmark-' + item.id + '-remove'));
    }, 'Search bookmarks');
  }
  function paintExtensions() {
    help(body, 'Install an add-on using its Chrome Web Store link or ID. You can also load an unpacked add-on from a folder.');
    const form = el('form', '', 'next-browser-extension-install'); form.id = 'next-browser-extension-install';
    const label = el('label', 'Chrome Web Store link or extension ID'), input = el('input'); input.id = 'next-browser-extension-source'; input.className = 'next-field'; input.type = 'text'; input.placeholder = 'https://chromewebstore.google.com/detail/…'; input.value = installDraft; input.required = true; label.append(input);
    input.addEventListener('input', () => { installDraft = input.value; });
    const install = button('Install add-on', () => {}); install.type = 'submit'; install.id = 'next-browser-extension-install-submit';
    form.append(label, install);
    form.addEventListener('submit', async event => { event.preventDefault(); if (!input.value.trim()) return; installDraft = input.value; const installed = await mutate({ action: 'extension-install', source: installDraft.trim() }, { success: 'Add-on installed. Reload pages that were already open to apply it.' }); if (installed) { installDraft = ''; paint(true); } });
    body.append(form);
    const controls = el('div', '', 'next-browser-personal-controls');
    controls.append(button('Browse Chrome Web Store', () => void visit('https://chromewebstore.google.com/category/extensions'), 'next-browser-extension-store'),
      button('Load unpacked folder…', () => void mutate({ action: 'extension-load-unpacked' }, { success: 'Add-on loaded. Reload pages that were already open to apply it.' }), 'next-browser-extension-unpacked'));
    body.append(controls);
    if (state.extensionError) { const error = help(body, String(state.extensionError)); error.classList.add('next-browser-personal-error'); }
    if (!list(state.extensions).length) help(body, 'No add-ons installed.');
    for (const item of list(state.extensions)) {
      const r = row(body, item.name || item.id, [item.version, item.enabled ? item.loaded ? 'Enabled' : 'Not loaded' : 'Disabled'].filter(Boolean).join(' · '));
      if (item.error) { const error = el('p', String(item.error), 'next-browser-personal-error'); r.querySelector('.next-browser-personal-row-text').append(error); }
      const toggle = button(item.enabled ? 'Disable' : 'Enable', () => void mutate({ action: 'extension-enable', id: item.id, enabled: !item.enabled }), 'next-browser-extension-' + item.id + '-toggle'); toggle.dataset.extensionToggle = item.id; r.append(toggle);
      if (item.hasAction) { const action = button('Open', event => void activateExtension(item.id, event.currentTarget || event.target), 'next-browser-extension-' + item.id + '-open'); action.disabled = !item.enabled || !item.loaded || !availableTab(); r.append(action); }
      if (item.hasOptions) { const options = button('Options', async () => { close(false); await mutate({ action: 'extension-options', id: item.id }, { refreshTabs: true }); }, 'next-browser-extension-' + item.id + '-options'); options.disabled = !item.enabled || !item.loaded; r.append(options); }
      r.append(button('Remove', () => void mutate({ action: 'extension-remove', id: item.id }), 'next-browser-extension-' + item.id + '-remove'));
    }
  }
  function paintDownloads() {
    if (!list(state.downloads).length) help(body, 'Downloaded files appear here.');
    for (const item of list(state.downloads).slice().reverse()) {
      const details = [item.status || 'pending', bytesLabel(item.receivedBytes), item.totalBytes ? 'of ' + bytesLabel(item.totalBytes) : '', item.status === 'completed' ? item.path : '', item.error || ''].filter(Boolean).join(' · ');
      const r = row(body, item.name || item.filename || 'Download', details);
      if (item.status === 'completed') r.append(button('Open', () => void mutate({ action: 'download-open', id: item.id }), 'next-browser-download-' + item.id + '-open'), button('Show in folder', () => void mutate({ action: 'download-show', id: item.id }), 'next-browser-download-' + item.id + '-show'));
      else if (['downloading', 'progressing', 'paused'].includes(item.status)) r.append(button('Cancel', () => void mutate({ action: 'download-cancel', id: item.id }), 'next-browser-download-' + item.id + '-cancel'));
    }
  }
  function paint(force = false) {
    if (!section || destroyed) return;
    const key = JSON.stringify([section, busy, section === 'Bookmarks' ? state.bookmarks : section === 'Add-ons' ? [state.extensions, state.extensionError, Boolean(availableTab())] : state.downloads]);
    if (!force && key === paintedKey) return;
    paintedKey = key;
    const focused = doc.activeElement, focusedId = focused && body.contains(focused) ? focused.id : null, start = focused?.selectionStart, end = focused?.selectionEnd, scroll = panel.scrollTop;
    body.replaceChildren(); title.textContent = section;
    for (const control of nav.querySelectorAll('button')) control.setAttribute('aria-current', control.textContent === section ? 'page' : 'false');
    if (section === 'Bookmarks') paintBookmarks(); else if (section === 'Add-ons') paintExtensions(); else if (section === 'Downloads') paintDownloads();
    if (busy) for (const control of body.querySelectorAll('button,input,select')) control.disabled = true;
    if (focusedId) { const next = [...body.querySelectorAll('button,input,select')].find(control => control.id === focusedId); next?.focus({ preventScroll: true }); if (typeof start === 'number') next?.setSelectionRange?.(start, end); }
    panel.scrollTop = scroll;
  }
  async function show(name, source) {
    if (!active || destroyed) return;
    if (!sections.includes(name)) return;
    if (section !== name) query = '';
    section = name; if (source) trigger = source; panel.hidden = false; page.hidden = true; onPanelChange(true); setStatus(''); paint(); closeButton.focus({ preventScroll: true }); await load();
  }
  function close(restoreFocus = true) {
    if (!section) return;
    section = null; panel.hidden = true; page.hidden = false; onPanelChange(false);
    if (restoreFocus) trigger?.focus({ preventScroll: true });
  }
  function showFind() {
    if (!active || !availableTab()) return;
    close(false); find.hidden = false; onGeometry(); findInput.focus({ preventScroll: true }); findInput.select?.(); if (findInput.value) void searchPage(true, false);
  }
  function hideFind() {
    clearTimeout(findTimer); findTimer = null; findSequence++; find.hidden = true; findCount.textContent = ''; onGeometry();
    const tabId = findTabId; findTabId = null;
    if (tabId) void bridge.browserPersonal({ action: 'stop-find', tabId }).catch(fail);
  }
  async function searchPage(forward = true, findNext = false) {
    const tabId = availableTab()?.tabId, text = findInput.value; if (!active || find.hidden || !tabId) return;
    const sequence = ++findSequence; findTabId = tabId;
    try {
      const result = await bridge.browserPersonal(text ? { action: 'find', tabId, text, forward, findNext } : { action: 'stop-find', tabId });
      if (!active || sequence !== findSequence || find.hidden) return;
      const matches = result?.matches ?? result?.result?.matches;
      findCount.textContent = text && Number.isFinite(matches) ? matches === 0 ? 'No matches' : (result?.activeMatchOrdinal ? result.activeMatchOrdinal + ' / ' : '') + matches : '';
    } catch (error) { if (sequence === findSequence) { findCount.textContent = messageOf(error); notice(messageOf(error), true); } }
  }
  find.addEventListener('submit', event => { event.preventDefault(); clearTimeout(findTimer); void searchPage(!event.shiftKey, true); });
  findInput.addEventListener('input', () => { clearTimeout(findTimer); findTimer = setTimeout(() => void searchPage(true, false), 150); });
  find.addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); hideFind(); } });
  panel.addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); } });
  function shortcut(kind) {
    if (!active) return false;
    if (kind === 'find') showFind();
    else if (kind === 'bookmark') void bookmark();
    else if (kind === 'downloads') void show('Downloads');
    else if (kind === 'zoom-in') void pageAction('zoom', { delta: 1 });
    else if (kind === 'zoom-out') void pageAction('zoom', { delta: -1 });
    else if (kind === 'zoom-reset') void pageAction('zoom', { factor: 1 });
    else return false;
    return true;
  }
  return {
    enabled: true, enter() { if (!destroyed) { active = true; void load(); } },
    leave() { active = false; readSequence++; close(false); if (!find.hidden) hideFind(); },
    destroy() { this.leave(); destroyed = true; clearTimeout(findTimer); panel.remove(); find.remove(); menu.remove(); star.remove(); addonsToolbar.remove(); },
    update, refresh: load, shortcut, show, close,
    get searchEngine() { return state.preferences?.searchEngine || 'google'; },
  };
}
