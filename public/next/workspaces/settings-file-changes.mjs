const PAGE_SIZE = 20;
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

// Recent file patches from GET /api/file-patches with per-entry undo.
export function createFileChangesSettings({ mount, api, notify = () => {} }) {
  mount.innerHTML = [
    '<section class="next-card" id="next-file-changes-card">',
    '<h2>File changes</h2>',
    '<p class="next-help">Recent file patches BLACKICE made in your files. Each entry lists the patch record (action, source and status) and when it happened; file contents are not loaded here.</p>',
    '<div class="next-row"><button type="button" id="next-file-changes-refresh">Refresh</button>',
    '<span class="next-help" id="next-file-changes-count"></span></div>',
    '<p class="next-help" id="next-file-changes-status" role="status" aria-live="polite"></p>',
    '<p class="next-help" id="next-file-changes-damaged" role="status" aria-live="polite" hidden></p>',
    '<div id="next-file-changes-list"></div>',
    '<button type="button" id="next-file-changes-more" hidden>Load more</button>',
    '</section>',
  ].join('');
  const doc = mount.ownerDocument;
  const listEl = mount.querySelector('#next-file-changes-list');
  const statusEl = mount.querySelector('#next-file-changes-status');
  const countEl = mount.querySelector('#next-file-changes-count');
  const damagedEl = mount.querySelector('#next-file-changes-damaged');
  const refreshButton = mount.querySelector('#next-file-changes-refresh');
  const moreButton = mount.querySelector('#next-file-changes-more');
  let active = false, destroyed = false, loading = false, busy = false;
  let generation = 0, entries = [], total = 0, hasMore = false, damaged = 0;

  const setStatus = (message, error = false) => {
    statusEl.textContent = message;
    statusEl.dataset.state = error ? 'error' : 'info';
  };
  const updateControls = () => {
    refreshButton.disabled = loading || busy;
    moreButton.hidden = !hasMore;
    moreButton.disabled = loading || busy;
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
    const actions = doc.createElement('div');
    actions.className = 'next-change-actions';
    const undoButton = doc.createElement('button');
    undoButton.type = 'button';
    undoButton.textContent = 'Undo';
    const name = baseName(entry.path) || 'file';
    undoButton.setAttribute('aria-label', 'Undo change to ' + name);
    const undoable = entry.status === 'applied' || entry.status === 'prepared';
    if (!undoable) {
      undoButton.disabled = true;
      undoButton.title = 'Only an applied change can be undone.';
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

  function render() {
    listEl.replaceChildren();
    if (!entries.length) {
      const empty = doc.createElement('p');
      empty.className = 'next-help';
      empty.textContent = 'No file changes have been recorded.';
      listEl.append(empty);
    } else {
      for (const entry of entries) {
        if (!entry || typeof entry !== 'object') continue;
        listEl.append(renderEntry(entry));
      }
    }
    countEl.textContent = total ? entries.length + ' of ' + total + ' recorded change' + (total === 1 ? '' : 's') : '';
    damagedEl.hidden = !damaged;
    damagedEl.textContent = damaged ? damaged + ' patch receipt' + (damaged === 1 ? '' : 's') + ' could not be read.' : '';
    updateControls();
  }

  async function load({ append = false, quiet = false } = {}) {
    if (destroyed || loading) return false;
    const token = ++generation;
    loading = true;
    updateControls();
    if (!quiet) setStatus(append ? 'Loading more file changes…' : 'Loading recent file changes…');
    try {
      const offset = append ? entries.length : 0;
      const result = await api('/api/file-patches?offset=' + offset + '&limit=' + PAGE_SIZE, 'GET');
      if (destroyed || token !== generation) return false;
      const patches = Array.isArray(result?.patches) ? result.patches : [];
      entries = append ? [...entries, ...patches] : patches;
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
      if (!destroyed && token === generation) { loading = false; updateControls(); }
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
      const reloaded = await load({ append: false, quiet: true });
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

  refreshButton.addEventListener('click', () => void load({ append: false }));
  moreButton.addEventListener('click', () => void load({ append: true }));

  return {
    enter() { if (destroyed) return; active = true; void load({ append: false }); },
    leave() {
      if (destroyed) return;
      active = false; generation++; loading = false; busy = false; updateControls();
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
