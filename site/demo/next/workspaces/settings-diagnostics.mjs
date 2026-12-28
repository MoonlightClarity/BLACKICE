const formatBytes = bytes => {
  if (!Number.isFinite(bytes) || bytes < 0) return 'unknown size';
  if (bytes < 1024) return bytes + ' bytes';
  const units = ['KiB', 'MiB', 'GiB'];
  let value = bytes, unit = -1;
  do { value /= 1024; unit++; } while (value >= 1024 && unit < units.length - 1);
  return value.toLocaleString(undefined, { maximumFractionDigits: 2 }) + ' ' + units[unit];
};

// Exports the support snapshot as a client-side JSON download. Nothing is
// rendered into the page and nothing is uploaded.
export function createDiagnosticsSettings({ mount, api, notify = () => {} }) {
  mount.innerHTML = [
    '<section class="next-card" id="next-diagnostics-card">',
    '<h2>Diagnostics export</h2>',
    '<p class="next-help">Download a support snapshot as JSON. It contains the app version, storage and connection health counts, and retained diagnostic events. Save it yourself before sharing; BLACKICE does not upload it.</p>',
    '<div class="next-row"><button type="button" class="next-primary" id="next-diagnostics-export">Export diagnostics</button></div>',
    '<p class="next-help" id="next-diagnostics-status" role="status" aria-live="polite"></p>',
    '</section>',
  ].join('');
  const exportButton = mount.querySelector('#next-diagnostics-export');
  const statusEl = mount.querySelector('#next-diagnostics-status');
  let active = false, destroyed = false, busy = false;
  const setStatus = (message, error = false) => {
    statusEl.textContent = message;
    statusEl.dataset.state = error ? 'error' : 'info';
  };

  async function exportDiagnostics() {
    if (busy || destroyed || !active) return;
    busy = true;
    exportButton.disabled = true;
    setStatus('Collecting diagnostics…');
    try {
      const payload = await api('/api/diagnostics/export', 'GET');
      if (destroyed) return;
      const serialized = JSON.stringify(payload, null, 2) + '\n';
      const blob = new Blob([serialized], { type: 'application/json' });
      const bytes = Number.isFinite(blob.size) ? blob.size : serialized.length;
      const urlApi = globalThis.URL;
      if (!urlApi || typeof urlApi.createObjectURL !== 'function') throw Error('This app session cannot create a download.');
      const url = urlApi.createObjectURL(blob);
      const link = mount.ownerDocument.createElement('a');
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      link.href = url;
      link.download = 'blackice-diagnostics-' + stamp + '.json';
      link.hidden = true;
      mount.ownerDocument.body.append(link);
      try { link.click(); }
      finally {
        link.remove();
        urlApi.revokeObjectURL?.(url);
      }
      if (destroyed) return;
      const message = 'Downloaded ' + formatBytes(bytes) + ' (' + bytes.toLocaleString() + ' bytes) as ' + link.download + '.';
      setStatus(message);
      notify('Diagnostics downloaded.');
    } catch (error) {
      if (!destroyed) {
        const message = error?.message || 'Diagnostics export failed.';
        setStatus(message, true);
        notify(message, true);
      }
    } finally {
      busy = false;
      if (!destroyed) exportButton.disabled = false;
    }
  }

  const onClick = () => void exportDiagnostics();
  exportButton.addEventListener('click', onClick);
  return {
    enter() { if (destroyed) return; active = true; },
    leave() { active = false; },
    updateStatus() {},
    destroy() {
      if (destroyed) return;
      active = false;
      destroyed = true;
      exportButton.removeEventListener('click', onClick);
      mount.replaceChildren();
    },
  };
}
