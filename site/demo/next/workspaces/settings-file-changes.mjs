const DEFAULT_PAGE_SIZE = 25;
const PAGE_SIZES = [25, 50, 100, 200];
const SEARCH_DELAY_MS = 220;
const baseName = value => {
  const normalized = String(value || '').replace(/[\\/]+$/, '');
  const index = Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf('\\'));
  return index >= 0 ? normalized.slice(index + 1) : normalized;
};
const formatTime = value => {
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : null;
};
const statusLabel = { applied: 'Applied', prepared: 'Prepared', not_applied: 'Not applied', cancelled: 'Cancelled' };
const sourceLabel = { agent: 'by BLACKICE', user: 'by you' };
const shortId = value => typeof value === 'string' && value ? value.slice(0, 8) : '';
const describe = entry => {
  const action = entry.action === 'undo' ? 'Undo' : 'File patch';
  const source = sourceLabel[entry.source] || (typeof entry.source === 'string' && entry.source ? 'by ' + entry.source : '');
  const status = statusLabel[entry.status] || (typeof entry.status === 'string' && entry.status ? entry.status : 'Recorded');
  const undoOf = entry.action === 'undo' && shortId(entry.undoOf) ? ' of ' + shortId(entry.undoOf) : '';
  return [action + undoOf, source, status].filter(Boolean).join(' · ');
};
const filterLabel = { undoable: 'that can be undone now', patch: 'file patches', undo: 'undo records' };

// Every recorded file change, with search, filters and page navigation. The
// server reports which change can be undone right now, so the card never offers
// an undo that the file's newer content would refuse.
export function createFileChangesSettings({ mount, api, notify = () => {} }) {
  mount.innerHTML = [
    '<section class="next-card" id="next-file-changes-card">',
    '<h2>File changes</h2>',
    '<p class="next-help">Every file change BLACKICE recorded. Search by path, narrow the list, and undo the newest change to a file. Only changes from the past day can be undone, because undoing an older change can overwrite newer work. File contents are not shown here.</p>',
    '<div class="next-row next-file-changes-toolbar">',
    '<input type="search" id="next-file-changes-search" class="next-field" placeholder="Search by file path" aria-label="Search file changes by file path">',
    '<select id="next-file-changes-filter" class="next-field" aria-label="Filter file changes">',
    '<option value="">All changes</option>',
    '<option value="undoable">Can be undone now</option>',
    '<option value="patch">File patches</option>',
    '<option value="undo">Undo records</option>',
    '</select>',
    '<select id="next-file-changes-order" class="next-field" aria-label="Order file changes">',
    '<option value="desc">Newest first</option>',
    '<option value="asc">Oldest first</option>',
    '</select>',
    '<select id="next-file-changes-size" class="next-field" aria-label="Rows per page">',
    ...PAGE_SIZES.map(size => '<option value="' + size + '"' + (size === DEFAULT_PAGE_SIZE ? ' selected' : '') + '>' + size + ' per page</option>'),
    '</select>',
    '<button type="button" id="next-file-changes-refresh">Refresh</button>',
    '</div>',
    '<p class="next-help" id="next-file-changes-count"></p>',
    '<p class="next-help" id="next-file-changes-status" role="status" aria-live="polite"></p>',
    '<p class="next-help" id="next-file-changes-damaged" role="status" aria-live="polite" hidden></p>',
    '<div id="next-file-changes-list"></div>',
    '<div class="next-row next-file-changes-pager">',
    '<button type="button" id="next-file-changes-first">First page</button>',
    '<button type="button" id="next-file-changes-prev">Previous page</button>',
    '<span class="next-help" id="next-file-changes-page"></span>',
    '<button type="button" id="next-file-changes-next">Next page</button>',
    '<button type="button" id="next-file-changes-last">Last page</button>',
    '</div>',
    '</section>',
  ].join('');
  const doc = mount.ownerDocument;
  const listEl = mount.querySelector('#next-file-changes-list');
  const statusEl = mount.querySelector('#next-file-changes-status');
  const countEl = mount.querySelector('#next-file-changes-count');
  const pageEl = mount.querySelector('#next-file-changes-page');
  const damagedEl = mount.querySelector('#next-file-changes-damaged');
  const refreshButton = mount.querySelector('#next-file-changes-refresh');
  const searchInput = mount.querySelector('#next-file-changes-search');
  const filterSelect = mount.querySelector('#next-file-changes-filter');
  const orderSelect = mount.querySelector('#next-file-changes-order');
  const sizeSelect = mount.querySelector('#next-file-changes-size');
  const firstButton = mount.querySelector('#next-file-changes-first');
  const prevButton = mount.querySelector('#next-file-changes-prev');
  const nextButton = mount.querySelector('#next-file-changes-next');
  const lastButton = mount.querySelector('#next-file-changes-last');
  let active = false, destroyed = false, loading = false, busy = false, reloadQueued = false;
  let generation = 0, entries = [], total = 0, hasMore = false, damaged = 0;
  let query = '', filter = '', order = 'desc', pageSize = DEFAULT_PAGE_SIZE, offset = 0, searchTimer = null;

  const setStatus = (message, error = false) => {
    statusEl.textContent = message;
    statusEl.dataset.state = error ? 'error' : 'info';
  };
  const updateControls = () => {
    refreshButton.disabled = loading || busy;
    const first = loading || busy || offset <= 0;
    firstButton.disabled = first;
    prevButton.disabled = first;
    nextButton.disabled = loading || busy || !hasMore;
    lastButton.disabled = loading || busy || !hasMore;
  };

  function renderEntry(entry) {
    const row = doc.createElement('div');
    row.className = 'next-change-row';
    const copy = doc.createElement('div');
    copy.className = 'next-change-copy';
    const pathLine = doc.createElement('strong');
    pathLine.textContent = typeof entry.path === 'string' && entry.path ? entry.path : 'Unknown file';
    const summaryLine = doc.createElement('span');
    summaryLine.className = 'next-help';
    summaryLine.textContent = describe(entry);
    const timeLine = doc.createElement('span');
    timeLine.className = 'next-help';
    const when = formatTime(entry.at);
    timeLine.textContent = when ? 'When: ' + when : 'When: unknown';
    copy.append(pathLine, summaryLine, timeLine);
    const undoable = typeof entry.undoable === 'boolean'
      ? entry.undoable
      : entry.status === 'applied' || entry.status === 'prepared';
    const reason = typeof entry.undoBlockedReason === 'string' && entry.undoBlockedReason
      ? entry.undoBlockedReason
      : (undoable ? '' : 'Only an applied change can be undone.');
    if (!undoable && reason) {
      const reasonLine = doc.createElement('span');
      reasonLine.className = 'next-help next-change-reason';
      reasonLine.textContent = 'Undo unavailable: ' + reason;
      copy.append(reasonLine);
    }
    const actions = doc.createElement('div');
    actions.className = 'next-change-actions';
    const undoButton = doc.createElement('button');
    undoButton.type = 'button';
    undoButton.textContent = 'Undo';
    const name = baseName(entry.path) || 'file';
    undoButton.setAttribute('aria-label', 'Undo change to ' + name);
    if (!undoable) {
      undoButton.disabled = true;
      undoButton.title = reason;
    } else {
      undoButton.title = 'Restore ' + name + ' to its content before this change. Only changes from the past day can be undone.';
    }
    undoButton.addEventListener('click', () => void undo(entry, undoButton));
    const rowStatus = doc.createElement('span');
    rowStatus.className = 'next-help next-file-change-status';
    rowStatus.setAttribute('role', 'status');
    rowStatus.setAttribute('aria-live', 'polite');
    actions.append(undoButton, rowStatus);
    row.append(copy, actions);
    return row;
  }

  function countText() {
    const from = entries.length ? offset + 1 : 0;
    const to = offset + entries.length;
    const parts = [];
    if (total) parts.push('Showing ' + from + '–' + to + ' of ' + total + ' change' + (total === 1 ? '' : 's'));
    else parts.push('No changes to show');
    if (query) parts.push('matching "' + query + '"');
    if (filterLabel[filter]) parts.push(filterLabel[filter]);
    return parts.join(' · ');
  }

  function pageText() {
    const pages = Math.max(1, Math.ceil((total || 0) / pageSize));
    const page = Math.floor(offset / pageSize) + 1;
    return 'Page ' + Math.min(page, pages) + ' of ' + pages;
  }

  function render() {
    listEl.replaceChildren();
    if (!entries.length) {
      const empty = doc.createElement('p');
      empty.className = 'next-help';
      empty.textContent = query || filter
        ? 'No file changes match the current search and filters.'
        : 'No file changes have been recorded.';
      listEl.append(empty);
    } else {
      for (const entry of entries) {
        if (!entry || typeof entry !== 'object') continue;
        listEl.append(renderEntry(entry));
      }
    }
    countEl.textContent = countText();
    pageEl.textContent = pageText();
    damagedEl.hidden = !damaged;
    damagedEl.textContent = damaged ? damaged + ' patch receipt' + (damaged === 1 ? '' : 's') + ' could not be read.' : '';
    updateControls();
  }

  function requestUrl() {
    const params = new URLSearchParams({ offset: String(offset), limit: String(pageSize) });
    if (query) params.set('q', query);
    if (filter === 'undoable') params.set('undoable', 'true');
    else if (filter === 'patch' || filter === 'undo') params.set('action', filter);
    if (order) params.set('order', order);
    return '/api/file-patches?' + params.toString();
  }

  async function load({ quiet = false } = {}) {
    if (destroyed) return false;
    // A search or filter change while a page is still loading is applied after
    // that page settles, so the list never keeps showing an older query.
    if (loading) { reloadQueued = true; return false; }
    const token = ++generation;
    loading = true;
    updateControls();
    if (!quiet) setStatus('Loading file changes…');
    try {
      const result = await api(requestUrl(), 'GET');
      if (destroyed || token !== generation) return false;
      const patches = Array.isArray(result?.patches) ? result.patches : [];
      entries = patches;
      total = Number.isFinite(result?.total) && result.total >= 0 ? result.total : entries.length;
      hasMore = result?.hasMore === true;
      damaged = Number.isFinite(result?.damaged) && result.damaged >= 0 ? result.damaged : 0;
      render();
      if (!quiet) setStatus('');
      return true;
    } catch (error) {
      if (!destroyed && token === generation) {
        setStatus(error.message, true);
        notify(error.message, true);
      }
      return false;
    } finally {
      if (!destroyed && token === generation) {
        loading = false;
        updateControls();
        if (reloadQueued) { reloadQueued = false; void load({ quiet: true }); }
      }
    }
  }

  async function undo(entry, button) {
    if (destroyed || !active || busy) return;
    if (typeof entry?.id !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(entry.id)) {
      setStatus('This file change has no valid patch ID.', true);
      return;
    }
    busy = true;
    updateControls();
    button.disabled = true;
    const rowStatus = button.closest?.('.next-change-row')?.querySelector('.next-file-change-status');
    if (rowStatus) { rowStatus.dataset.state = 'info'; rowStatus.textContent = 'Undoing…'; }
    setStatus('Undoing change to ' + (baseName(entry.path) || 'file') + '…');
    try {
      await api('/api/file-patches/' + encodeURIComponent(entry.id) + '/undo', 'POST', {});
      if (destroyed) return;
      if (rowStatus) rowStatus.textContent = 'Undone.';
      busy = false;
      updateControls();
      const reloaded = await load({ quiet: true });
      if (reloaded && !destroyed && active) {
        setStatus('Undid change to ' + (baseName(entry.path) || 'file') + '.');
        notify('File change undone.');
      }
    } catch (error) {
      if (!destroyed) {
        if (rowStatus) { rowStatus.textContent = 'Undo failed: ' + error.message; rowStatus.dataset.state = 'error'; }
        setStatus('Undo failed: ' + error.message, true);
        notify(error.message, true);
      }
    } finally {
      busy = false;
      if (!destroyed) {
        if (button.isConnected !== false) button.disabled = false;
        updateControls();
      }
    }
  }

  async function applyQuery() {
    if (destroyed) return;
    query = String(searchInput.value || '').trim();
    offset = 0;
    await load({});
  }

  function cancelSearch() {
    if (!searchTimer) return;
    clearTimeout(searchTimer);
    searchTimer = null;
  }

  searchInput.addEventListener('input', () => {
    cancelSearch();
    searchTimer = setTimeout(() => { searchTimer = null; void applyQuery(); }, SEARCH_DELAY_MS);
  });
  searchInput.addEventListener('keydown', event => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    cancelSearch();
    void applyQuery();
  });
  filterSelect.addEventListener('change', () => {
    filter = String(filterSelect.value || '');
    offset = 0;
    void load({});
  });
  orderSelect.addEventListener('change', () => {
    order = String(orderSelect.value || 'desc');
    offset = 0;
    void load({});
  });
  sizeSelect.addEventListener('change', () => {
    const size = Number(sizeSelect.value);
    pageSize = PAGE_SIZES.includes(size) ? size : DEFAULT_PAGE_SIZE;
    offset = 0;
    void load({});
  });
  refreshButton.addEventListener('click', () => void load({}));
  firstButton.addEventListener('click', () => { offset = 0; void load({}); });
  prevButton.addEventListener('click', () => { offset = Math.max(0, offset - pageSize); void load({}); });
  nextButton.addEventListener('click', () => { offset = offset + pageSize; void load({}); });
  lastButton.addEventListener('click', () => { offset = Math.max(0, (Math.ceil((total || 0) / pageSize) - 1) * pageSize); void load({}); });

  return {
    enter() { if (destroyed) return; active = true; void load({}); },
    leave() {
      if (destroyed) return;
      active = false; generation++; loading = false; busy = false; reloadQueued = false; cancelSearch(); updateControls();
    },
    updateStatus() {},
    destroy() {
      if (destroyed) return;
      this.leave();
      destroyed = true;
      mount.replaceChildren();
    },
  };
}
