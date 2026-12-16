const formatTime = value => {
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : null;
};
const text = (value, fallback = '') => typeof value === 'string' && value.trim() ? value : fallback;

function explainReadiness(info) {
  const transport = info.transport && typeof info.transport === 'object' && !Array.isArray(info.transport) ? info.transport : {};
  const failure = info.error && typeof info.error === 'object' ? text(info.error.message) || text(info.error.code) : '';
  const url = text(info.url);
  if (failure) return { working: false, reason: failure };
  if (info.available !== true) return { working: false, reason: 'Remote access is unavailable in this runtime.' };
  if (info.enabled !== true) {
    return {
      working: false,
      reason: info.configuredEnabled === true
        ? 'Remote access is saved as on, but the endpoint is not running.'
        : 'Remote access is off. Enable it to reach BLACKICE from another device.',
    };
  }
  if (transport.available === false) return { working: false, reason: 'The tailnet route is unavailable on this computer.' };
  if (transport.online === false) return { working: false, reason: 'This computer is offline on the tailnet.' };
  if (!url) return { working: false, reason: 'No remote access URL is available yet.' };
  return { working: true, reason: '' };
}

// Remote access state, enable/disable, pairing and device revocation. The
// server keeps unauthorized devices out; this card only presents the real
// local routes and reports what the server returned.
export function createRemoteAccessSettings({ mount, api, notify = () => {} }) {
  mount.innerHTML = [
    '<section class="next-card" id="next-remote-access-card">',
    '<h2>Remote access</h2>',
    '<p class="next-help">Reach BLACKICE from another device through your Tailscale route. Management stays on this computer; local BLACKICE keeps working when remote access is off.</p>',
    '<p class="next-help"><strong>State:</strong> <span id="next-remote-access-state">Checking…</span></p>',
    '<p class="next-help"><strong>Status:</strong> <span class="next-status-pill" id="next-remote-access-readiness">Checking…</span> <span id="next-remote-access-readiness-reason" hidden></span></p>',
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
    '<h3>Pair a device</h3>',
    '<p class="next-help">Create a short-lived code here, then use it on the other device. The device is listed under Paired devices only after the server accepts the code.</p>',
    '<div class="next-row">',
    '<button type="button" class="next-primary" id="next-remote-access-pair-browser">Pair a browser</button>',
    '<button type="button" id="next-remote-access-pair-agent">Pair an agent</button>',
    '</div>',
    '<div class="next-stack" id="next-remote-access-pairing" hidden>',
    '<p class="next-help" id="next-remote-access-pairing-instructions"></p>',
    '<div id="next-remote-access-pairing-url-row">',
    '<label class="next-label" for="next-remote-access-pairing-url">Pairing link</label>',
    '<input class="next-field" id="next-remote-access-pairing-url" readonly aria-label="Pairing link">',
    '</div>',
    '<div id="next-remote-access-pairing-code-row">',
    '<label class="next-label" for="next-remote-access-pairing-code">Pairing code</label>',
    '<input class="next-field" id="next-remote-access-pairing-code" readonly aria-label="Pairing code">',
    '</div>',
    '<p class="next-help" id="next-remote-access-pairing-expiry"></p>',
    '<div class="next-row"><button type="button" id="next-remote-access-pairing-copy" disabled>Copy pairing details</button></div>',
    '</div>',
    '<h3>Paired devices</h3>',
    '<p class="next-help">Revoke a device to end its remote session immediately.</p>',
    '<div id="next-remote-access-devices"></div>',
    '<p class="next-help" id="next-remote-access-status" role="status" aria-live="polite"></p>',
    '</section>',
  ].join('');
  const doc = mount.ownerDocument;
  const $ = id => mount.querySelector('#' + id);
  const stateEl = $('next-remote-access-state'), enabledEl = $('next-remote-access-enabled');
  const readinessEl = $('next-remote-access-readiness'), reasonEl = $('next-remote-access-readiness-reason');
  const modeEl = $('next-remote-access-mode'), transportEl = $('next-remote-access-transport');
  const errorEl = $('next-remote-access-error'), urlInput = $('next-remote-access-url');
  const copyButton = $('next-remote-access-copy'), modeSelect = $('next-remote-access-mode-select');
  const enableButton = $('next-remote-access-enable'), disableButton = $('next-remote-access-disable');
  const refreshButton = $('next-remote-access-refresh'), publicConfirm = $('next-remote-access-public-confirm');
  const pairBrowserButton = $('next-remote-access-pair-browser'), pairAgentButton = $('next-remote-access-pair-agent');
  const pairingEl = $('next-remote-access-pairing'), pairInstructions = $('next-remote-access-pairing-instructions');
  const pairUrlRow = $('next-remote-access-pairing-url-row'), pairCodeRow = $('next-remote-access-pairing-code-row');
  const pairUrlInput = $('next-remote-access-pairing-url'), pairCodeInput = $('next-remote-access-pairing-code');
  const pairExpiry = $('next-remote-access-pairing-expiry'), pairCopyButton = $('next-remote-access-pairing-copy');
  const devicesEl = $('next-remote-access-devices'), statusEl = $('next-remote-access-status');
  let active = false, destroyed = false, busy = false, revision = 0, current = null, currentPairing = null;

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
    pairBrowserButton.disabled = busy;
    pairAgentButton.disabled = busy;
    pairCopyButton.disabled = busy || !currentPairing;
    copyButton.disabled = busy || !urlInput.value;
  };
  const renderReadiness = info => {
    const { working, reason } = explainReadiness(info);
    readinessEl.textContent = working ? 'Working' : 'Not working';
    readinessEl.dataset.state = working ? 'running' : 'failed';
    reasonEl.textContent = reason;
    reasonEl.hidden = !reason;
  };
  const clearPairing = () => {
    currentPairing = null;
    pairingEl.hidden = true;
    pairInstructions.textContent = '';
    pairExpiry.textContent = '';
    pairUrlInput.value = '';
    pairCodeInput.value = '';
    pairUrlRow.hidden = false;
    pairCodeRow.hidden = false;
  };

  function draw(info) {
    current = info && typeof info === 'object' && !Array.isArray(info) ? info : {};
    renderReadiness(current);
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

  function showPairing(kind, result, url, code) {
    currentPairing = { url, code };
    pairingEl.hidden = false;
    pairInstructions.textContent = kind === 'browser'
      ? (url
        ? 'On the other device, open this pairing link in a browser' + (code ? ', or enter the pairing code below on the remote access page.' : '.')
        : 'On the other device, open the remote access page and enter the pairing code below.')
      : (url
        ? 'On the agent device, open this redeem link and enter the pairing code below.'
        : 'On the agent device, enter the pairing code below.');
    pairUrlRow.hidden = !url;
    pairCodeRow.hidden = !code;
    pairUrlInput.value = url;
    pairCodeInput.value = code;
    const expires = formatTime(result?.expiresAt);
    pairExpiry.textContent = 'The code is single use and expires in about five minutes' + (expires ? ' (' + expires + ')' : '') + '.';
    updateControls();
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
        readinessEl.textContent = 'Not working';
        readinessEl.dataset.state = 'failed';
        reasonEl.textContent = error?.message || 'Remote access could not be checked.';
        reasonEl.hidden = false;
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

  async function pair(kind) {
    if (destroyed || !active || busy) return;
    busy = true;
    updateControls();
    const token = ++revision;
    clearPairing();
    setStatus(kind === 'browser' ? 'Creating browser pairing code' : 'Creating agent pairing code');
    try {
      const result = await api('/api/remote-access/pair', 'POST', { kind });
      if (destroyed || token !== revision) return;
      const url = text(result?.pairUrl) || text(result?.redeemUrl);
      const code = text(result?.code);
      if (!url && !code) {
        const message = 'The server did not return a pairing code or link.';
        setStatus(message, true);
        notify(message, true);
        return;
      }
      showPairing(kind, result, url, code);
      const info = await api('/api/remote-access', 'GET');
      if (destroyed || token !== revision) return;
      draw(info);
      const done = kind === 'browser'
        ? 'Browser pairing code created. Use it on the other device within about five minutes.'
        : 'Agent pairing code created. Use it on the other device within about five minutes.';
      setStatus(done);
      notify(done);
    } catch (error) {
      if (destroyed || token !== revision) return;
      const message = error?.message || 'Pairing failed.';
      setStatus(message, true);
      notify(message, true);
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
  async function copyPairing() {
    if (!currentPairing) { setStatus('No pairing details are available to copy.', true); return; }
    const value = [currentPairing.url, currentPairing.code ? 'Code: ' + currentPairing.code : ''].filter(Boolean).join('\n');
    try {
      const clipboard = globalThis.navigator?.clipboard;
      if (!clipboard || typeof clipboard.writeText !== 'function') throw Error('Clipboard unavailable');
      await clipboard.writeText(value);
      setStatus('Pairing details copied.');
    } catch {
      const field = currentPairing.url ? pairUrlInput : pairCodeInput;
      field.focus?.();
      field.select?.();
      setStatus('Copy is unavailable in this app session. Select the pairing field and copy it manually.', true);
    }
  }

  refreshButton.addEventListener('click', () => void refresh());
  enableButton.addEventListener('click', enable);
  disableButton.addEventListener('click', disable);
  copyButton.addEventListener('click', () => void copyUrl());
  pairBrowserButton.addEventListener('click', () => void pair('browser'));
  pairAgentButton.addEventListener('click', () => void pair('agent'));
  pairCopyButton.addEventListener('click', () => void copyPairing());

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
