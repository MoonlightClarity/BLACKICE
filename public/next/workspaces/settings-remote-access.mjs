const formatTime = value => {
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : null;
};
const text = (value, fallback = '') => typeof value === 'string' && value.trim() ? value : fallback;

// Remote access state, enable/disable and device revocation. The server keeps
// unauthorized devices out; this card only presents the real local routes.
export function createRemoteAccessSettings({ mount, api, notify = () => {} }) {
  mount.innerHTML = [
    '<section class="next-card" id="next-remote-access-card">',
    '<h2>Remote access</h2>',
    '<p class="next-help">Reach BLACKICE from another device through your Tailscale route. Management stays on this computer; local BLACKICE keeps working when remote access is off.</p>',
    '<p class="next-help"><strong>State:</strong> <span id="next-remote-access-state">Checking…</span></p>',
    '<p class="next-help"><strong>Enabled:</strong> <span id="next-remote-access-enabled">—</span></p>',
    '<p class="next-help"><strong>Mode:</strong> <span id="next-remote-access-mode">—</span></p>',
    '<p class="next-help"><strong>Transport:</strong> <span id="next-remote-access-transport">—</span></p>',
    '<p class="next-help" id="next-remote-access-error" role="status" hidden></p>',
    '<label class="next-label" for="next-remote-access-url">Public URL</label>',
    '<div class="next-row"><input class="next-field" id="next-remote-access-url" readonly aria-label="Remote access URL" placeholder="Not available">',
    '<button type="button" id="next-remote-access-copy" disabled>Copy</button></div>',
    '<div class="next-row"><label class="next-label" for="next-remote-access-mode-select">Mode',
    '<select class="next-field" id="next-remote-access-mode-select"><option value="private">Private (tailnet only)</option><option value="public">Public (internet)</option></select></label>',
    '<button type="button" class="next-primary" id="next-remote-access-enable">Enable</button>',
    '<button type="button" id="next-remote-access-disable">Disable</button>',
    '<button type="button" id="next-remote-access-refresh">Refresh</button></div>',
    '<label class="next-checkbox-row"><input type="checkbox" id="next-remote-access-public-confirm">',
    '<span>Enable public access on this computer. Public mode publishes the authenticated endpoint beyond your tailnet.</span></label>',
    '<h3>Paired devices</h3>',
    '<p class="next-help">Revoke a device to end its remote session immediately.</p>',
    '<div id="next-remote-access-devices"></div>',
    '<p class="next-help" id="next-remote-access-status" role="status" aria-live="polite"></p>',
    '</section>',
  ].join('');
  const doc = mount.ownerDocument;
  const $ = id => mount.querySelector('#' + id);
  const stateEl = $('next-remote-access-state'), enabledEl = $('next-remote-access-enabled');
  const modeEl = $('next-remote-access-mode'), transportEl = $('next-remote-access-transport');
  const errorEl = $('next-remote-access-error'), urlInput = $('next-remote-access-url');
  const copyButton = $('next-remote-access-copy'), modeSelect = $('next-remote-access-mode-select');
  const enableButton = $('next-remote-access-enable'), disableButton = $('next-remote-access-disable');
  const refreshButton = $('next-remote-access-refresh'), publicConfirm = $('next-remote-access-public-confirm');
  const devicesEl = $('next-remote-access-devices'), statusEl = $('next-remote-access-status');
  let active = false, destroyed = false, busy = false, revision = 0, current = null;

  const setStatus = (message, error = false) => {
    statusEl.textContent = message;
    statusEl.dataset.state = error ? 'error' : 'info';
  };
  const updateControls = () => {
    enableButton.disabled = busy;
    disableButton.disabled = busy;
    refreshButton.disabled = busy;
    modeSelect.disabled = busy;
    publicConfirm.disabled = busy;
    copyButton.disabled = busy || !urlInput.value;
  };

  function draw(info) {
    current = info && typeof info === 'object' && !Array.isArray(info) ? info : {};
    stateEl.textContent = text(current.state, 'unknown');
    enabledEl.textContent = current.enabled === true
      ? 'On'
      : current.configuredEnabled === true ? 'Saved on, not ready' : 'Off';
    modeEl.textContent = text(current.mode, 'unknown');
    const transport = current.transport && typeof current.transport === 'object' && !Array.isArray(current.transport) ? current.transport : {};
    transportEl.textContent = [
      text(transport.kind, 'unknown'),
      transport.available === true ? 'available' : 'unavailable',
      transport.online === true ? 'online' : 'offline',
      text(transport.dnsName) || null,
      Number.isFinite(transport.httpsPort) ? 'port ' + transport.httpsPort : null,
    ].filter(Boolean).join(' · ');
    const url = text(current.url);
    urlInput.value = url;
    modeSelect.value = current.mode === 'public' ? 'public' : 'private';
    const failure = current.error && typeof current.error === 'object' ? text(current.error.message) || text(current.error.code) : '';
    errorEl.hidden = !failure;
    errorEl.textContent = failure;
    renderDevices(current.devices);
    updateControls();
  }

  function renderDevices(devices) {
    devicesEl.replaceChildren();
    const list = Array.isArray(devices) ? devices.filter(item => item && typeof item === 'object' && typeof item.id === 'string') : [];
    if (!list.length) {
      const empty = doc.createElement('p');
      empty.className = 'next-help';
      empty.textContent = 'No paired devices.';
      devicesEl.append(empty);
      return;
    }
    for (const device of list) {
      const row = doc.createElement('div');
      row.className = 'next-row';
      const label = doc.createElement('span');
      label.className = 'next-help';
      const seen = formatTime(device.lastSeenAt), expires = formatTime(device.expiresAt);
      label.textContent = [
        text(device.label, 'Device'),
        text(device.kind) || null,
        Array.isArray(device.scopes) && device.scopes.length ? device.scopes.join(', ') : null,
        seen ? 'last seen ' + seen : null,
        expires ? 'expires ' + expires : null,
      ].filter(Boolean).join(' · ');
      const button = doc.createElement('button');
      button.type = 'button';
      button.textContent = 'Revoke';
      button.setAttribute('aria-label', 'Revoke ' + text(device.label, device.id));
      button.addEventListener('click', () => void revoke(device.id));
      row.append(label, button);
      devicesEl.append(row);
    }
  }

  async function refresh() {
    if (destroyed || !active || busy) return;
    const token = ++revision;
    setStatus('Checking remote access…');
    try {
      const info = await api('/api/remote-access', 'GET');
      if (destroyed || !active || token !== revision) return;
      draw(info);
      setStatus('');
    } catch (error) {
      if (!destroyed && active && token === revision) {
        stateEl.textContent = 'Unavailable';
        setStatus(error.message, true);
      }
    } finally {
      if (!destroyed && token === revision) updateControls();
    }
  }

  async function perform(path, payload, pendingMessage, doneMessage) {
    if (destroyed || !active || busy) return;
    busy = true;
    updateControls();
    const token = ++revision;
    setStatus(pendingMessage + '…');
    try {
      const result = await api(path, 'POST', payload);
      if (destroyed || token !== revision) return;
      if (result && typeof result === 'object' && !Array.isArray(result)) draw(result);
      else {
        const info = await api('/api/remote-access', 'GET');
        if (!destroyed && token === revision) draw(info);
      }
      if (!destroyed && token === revision) setStatus(doneMessage);
      notify(doneMessage);
    } catch (error) {
      if (!destroyed && token === revision) {
        setStatus(error.message, true);
        notify(error.message, true);
      }
    } finally {
      if (!destroyed && token === revision) { busy = false; updateControls(); }
    }
  }

  function enable() {
    if (busy || destroyed || !active) return;
    const mode = modeSelect.value === 'public' ? 'public' : 'private';
    const confirmPublic = mode === 'public' && publicConfirm.checked === true;
    void perform('/api/remote-access/enable', { mode, confirmPublic },
      mode === 'public' ? 'Enabling public remote access' : 'Enabling private remote access',
      mode === 'public' ? 'Public remote access enabled.' : 'Private remote access enabled.');
  }
  function disable() {
    void perform('/api/remote-access/disable', {}, 'Disabling remote access', 'Remote access disabled.');
  }
  function revoke(id) {
    if (busy || destroyed || !active || typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(id)) return;
    void perform('/api/remote-access/revoke', { id }, 'Revoking paired device', 'Paired device revoked.');
  }
  async function copyUrl() {
    const url = urlInput.value;
    if (!url) { setStatus('No remote access URL is available to copy.', true); return; }
    try {
      const clipboard = globalThis.navigator?.clipboard;
      if (!clipboard || typeof clipboard.writeText !== 'function') throw Error('Clipboard unavailable');
      await clipboard.writeText(url);
      setStatus('Remote access URL copied.');
    } catch {
      urlInput.focus?.();
      urlInput.select?.();
      setStatus('Copy is unavailable in this app session. Select the URL field and copy it manually.', true);
    }
  }

  refreshButton.addEventListener('click', () => void refresh());
  enableButton.addEventListener('click', enable);
  disableButton.addEventListener('click', disable);
  copyButton.addEventListener('click', () => void copyUrl());

  return {
    enter() { if (destroyed) return; active = true; void refresh(); },
    leave() { active = false; revision++; },
    updateStatus() {},
    destroy() {
      if (destroyed) return;
      this.leave();
      destroyed = true;
      mount.replaceChildren();
    },
  };
}
