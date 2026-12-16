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
        : 'Remote access is off. Turn it on to reach BLACKICE from another device.',
    };
  }
  if (transport.available === false) return { working: false, reason: 'The tailnet route is unavailable on this computer.' };
  if (transport.online === false) return { working: false, reason: 'This computer is offline on the tailnet.' };
  if (!url) return { working: false, reason: 'No remote access URL is available yet.' };
  return { working: true, reason: '' };
}

// Remote access state, pairing, device revocation and the settings behind them.
// The card leads with one plain sentence that says whether remote access works
// and how to reach it, then the steps for pairing another device.
export function createRemoteAccessSettings({ mount, api, notify = () => {} }) {
  mount.innerHTML = [
    '<section class="next-card" id="next-remote-access-card">',
    '<h2>Remote access</h2>',
    '<p class="next-help"><span class="next-status-pill" id="next-remote-access-readiness">Checking…</span> <span id="next-remote-access-summary">Checking remote access…</span></p>',
    '<h3>Access codes</h3>',
    '<p class="next-help">Anyone with an access code and your link can sign in from a browser. A code keeps working, on any number of browsers, until you revoke it or it expires. Give each person their own code so you can revoke one without affecting the others.</p>',
    '<div class="next-row">',
    '<label class="next-label" for="next-remote-access-code-recipient">Recipient<input class="next-field" id="next-remote-access-code-recipient" maxlength="80" placeholder="Who gets it" required></label>',
    '<label class="next-label" for="next-remote-access-code-note">Description<input class="next-field" id="next-remote-access-code-note" maxlength="80" placeholder="What it is for" required></label>',
    '<label class="next-label" for="next-remote-access-code-expiry">Expires<select class="next-field" id="next-remote-access-code-expiry"><option value="">Never</option><option value="1">In 1 hour</option><option value="24">In 1 day</option><option value="168">In 7 days</option><option value="720">In 30 days</option></select></label>',
    '<button type="button" class="next-primary" id="next-remote-access-pair-browser">Create access code</button>',
    '<button type="button" id="next-remote-access-cancel-code" hidden>Cancel unused code</button>',
    '</div>',
    '<div class="next-stack" id="next-remote-access-pairing" hidden>',
    '<p class="next-help" id="next-remote-access-pairing-instructions"></p>',
    '<label class="next-label" for="next-remote-access-pairing-code">Access code</label>',
    '<input class="next-field" id="next-remote-access-pairing-code" readonly aria-label="Access code">',
    '<label class="next-label" for="next-remote-access-pairing-url">Sign-in link</label>',
    '<input class="next-field" id="next-remote-access-pairing-url" readonly aria-label="Sign-in link">',
    '<p class="next-help" id="next-remote-access-pairing-expiry"></p>',
    '<div class="next-row"><button type="button" id="next-remote-access-pairing-copy" disabled>Copy the code and link</button></div>',
    '</div>',
    '<div id="next-remote-access-codes"></div>',
    '<h3>Signed-in browsers and agents</h3>',
    '<p class="next-help">Revoke one to end its session immediately. A one-time code stops mattering once it is used, so a device it signed in stays until you revoke it here; revoking a listed code above ends every session that code opened. A browser can sign in again with a code that is still listed above. Apps connected through their own sign-in, such as Gemini or ChatGPT, are not on this list: revoking a code does not disconnect them. Disconnect each in its connector section.</p>',
    '<div id="next-remote-access-devices"></div>',
    '<details id="next-remote-access-details">',
    '<summary>Connection details and settings</summary>',
    '<p class="next-help"><strong>State:</strong> <span id="next-remote-access-state">Checking…</span></p>',
    '<p class="next-help"><strong>Enabled:</strong> <span id="next-remote-access-enabled">—</span></p>',
    '<p class="next-help"><strong>Mode:</strong> <span id="next-remote-access-mode">—</span></p>',
    '<p class="next-help"><strong>Transport:</strong> <span id="next-remote-access-transport">—</span></p>',
    '<p class="next-help" id="next-remote-access-error" role="status" hidden></p>',
    '<label class="next-label" for="next-remote-access-url">Remote access URL</label>',
    '<div class="next-row"><input class="next-field" id="next-remote-access-url" readonly aria-label="Remote access URL" placeholder="Not available">',
    '<button type="button" id="next-remote-access-copy" disabled>Copy</button></div>',
    '<div class="next-row"><label class="next-label" for="next-remote-access-mode-select">Mode',
    '<select class="next-field" id="next-remote-access-mode-select"><option value="private">Private (tailnet only)</option><option value="public">Public (internet)</option></select></label>',
    '<button type="button" class="next-primary" id="next-remote-access-enable">Enable</button>',
    '<button type="button" id="next-remote-access-disable">Disable</button>',
    '<button type="button" id="next-remote-access-refresh">Refresh</button></div>',
    '<label class="next-checkbox-row"><input type="checkbox" id="next-remote-access-public-confirm">',
    '<span>Enable public access on this computer. Public mode publishes the authenticated endpoint beyond your tailnet.</span></label>',
    '</details>',
    '<p class="next-help" id="next-remote-access-status" role="status" aria-live="polite"></p>',
    '</section>',
  ].join('');
  const doc = mount.ownerDocument;
  const $ = id => mount.querySelector('#' + id);
  const readinessEl = $('next-remote-access-readiness'), summaryEl = $('next-remote-access-summary');
  const stateEl = $('next-remote-access-state'), enabledEl = $('next-remote-access-enabled');
  const modeEl = $('next-remote-access-mode'), transportEl = $('next-remote-access-transport');
  const errorEl = $('next-remote-access-error'), urlInput = $('next-remote-access-url');
  const copyButton = $('next-remote-access-copy'), modeSelect = $('next-remote-access-mode-select');
  const enableButton = $('next-remote-access-enable'), disableButton = $('next-remote-access-disable');
  const refreshButton = $('next-remote-access-refresh'), publicConfirm = $('next-remote-access-public-confirm');
  const detailsEl = $('next-remote-access-details');
  const pairBrowserButton = $('next-remote-access-pair-browser');
  const recipientInput = $('next-remote-access-code-recipient'), noteInput = $('next-remote-access-code-note'), expirySelect = $('next-remote-access-code-expiry'), codesEl = $('next-remote-access-codes');
  const cancelCodeButton = $('next-remote-access-cancel-code');
  const pairingEl = $('next-remote-access-pairing'), pairInstructions = $('next-remote-access-pairing-instructions');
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
    cancelCodeButton.disabled = busy;
    pairCopyButton.disabled = busy || !currentPairing;
    copyButton.disabled = busy || !urlInput.value;
  };
  const renderReadiness = info => {
    const { working, reason } = explainReadiness(info);
    const url = text(info.url);
    readinessEl.textContent = working ? 'Working' : 'Not working';
    readinessEl.dataset.state = working ? 'running' : 'failed';
    summaryEl.textContent = working
      ? 'Remote access is working. Another device on your ' + (info.mode === 'public' ? 'network' : 'tailnet') + ' can reach BLACKICE at ' + url + '.'
      : 'Remote access is not working: ' + reason;
    // The settings that turn it on are only folded away when nothing is wrong.
    detailsEl.open = !working;
  };
  const clearPairing = () => {
    currentPairing = null;
    pairingEl.hidden = true;
    pairInstructions.textContent = '';
    pairExpiry.textContent = '';
    pairUrlInput.value = '';
    pairCodeInput.value = '';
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
    // Any unused code, including one made from the command line.
    cancelCodeButton.hidden = current.pairing?.active !== true;
    renderCodes(current.codes);
    renderDevices(current.devices, current.codes);
    updateControls();
  }

  function renderCodes(codes) {
    codesEl.replaceChildren();
    for (const code of Array.isArray(codes) ? codes.filter(item => item && typeof item.id === 'string') : []) {
      const row = doc.createElement('div');
      row.className = 'next-row';
      const label = doc.createElement('span');
      label.className = 'next-help';
      const created = formatTime(code.createdAt), used = formatTime(code.lastUsedAt), count = code.deviceIds?.length || 0;
      label.textContent = [text(code.recipient) || null, text(code.note, 'Access code'), created ? 'created ' + created : null,
        used ? 'last used ' + used : 'never used', code.expiresAt ? 'expires ' + formatTime(code.expiresAt) : 'does not expire', count + (count === 1 ? ' browser signed in' : ' browsers signed in')].filter(Boolean).join(' · ');
      const button = doc.createElement('button');
      button.type = 'button';
      button.textContent = 'Revoke code';
      button.setAttribute('aria-label', 'Revoke code ' + text(code.note, code.id));
      button.addEventListener('click', () => void revokeCode(code.id));
      row.append(label, button);
      codesEl.append(row);
    }
  }

  function renderDevices(devices, codes) {
    devicesEl.replaceChildren();
    const list = Array.isArray(devices) ? devices.filter(item => item && typeof item === 'object' && typeof item.id === 'string') : [];
    if (!list.length) {
      const empty = doc.createElement('p');
      empty.className = 'next-help';
      empty.textContent = 'Nothing is signed in.';
      devicesEl.append(empty);
      return;
    }
    for (const device of list) {
      const row = doc.createElement('div');
      row.className = 'next-row';
      const label = doc.createElement('span');
      label.className = 'next-help';
      const seen = formatTime(device.lastSeenAt), expires = formatTime(device.expiresAt);
      const source = (Array.isArray(codes) ? codes : []).find(code => code?.deviceIds?.includes(device.id)), signedIn = formatTime(device.createdAt);
      label.textContent = [
        text(source?.recipient) || null,
        source ? 'code: ' + text(source.note) : null,
        signedIn ? 'signed in ' + signedIn : null,
        text(device.label, 'Device'),
        !source && device.kind === 'browser' ? 'one-time code (revoke it here)' : null,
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

  function showPairing(result, url, code) {
    currentPairing = { url, code };
    pairingEl.hidden = false;
    pairInstructions.textContent = url
      ? 'On the other device, open this sign-in link in a browser' + (code ? ', or enter the access code on the sign-in page.' : '.')
      : 'On the other device, open the sign-in page and enter the access code.';
    pairUrlInput.value = url;
    pairCodeInput.value = code;
    pairExpiry.textContent = 'Copy this now: it is not shown again. It works until you revoke it' + (result?.expiresAt ? ' or until ' + formatTime(result.expiresAt) + '.' : '.');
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
        summaryEl.textContent = 'Remote access could not be checked: ' + (error?.message || 'unknown reason');
        detailsEl.open = true;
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

  async function pair() {
    if (destroyed || !active || busy) return;
    const note = String(noteInput.value || '').trim();
    const recipient = String(recipientInput.value || '').trim();
    if (!recipient || !note) { setStatus('Add a recipient and a description, so you can tell this code apart later.', true); (recipient ? noteInput : recipientInput).focus?.(); return; }
    busy = true;
    updateControls();
    const token = ++revision;
    clearPairing();
    setStatus('Creating an access code…');
    try {
      const result = await api('/api/remote-access/create-code', 'POST', { recipient, note, ...(expirySelect.value ? { expiresInHours: Number(expirySelect.value) } : {}) });
      if (destroyed || token !== revision) return;
      const url = text(result?.pairUrl);
      const code = text(result?.code);
      if (!url && !code) {
        const message = 'The server did not return an access code or link.';
        setStatus(message, true);
        notify(message, true);
        return;
      }
      showPairing(result, url, code);
      recipientInput.value = ''; noteInput.value = '';
      const info = await api('/api/remote-access', 'GET');
      if (destroyed || token !== revision) return;
      draw(info);
      const done = 'Access code created.';
      setStatus(done);
      notify(done);
    } catch (error) {
      if (!destroyed && token !== revision) return;
      const message = error?.message || 'The code was not created.';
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
  async function revokeCode(id) {
    if (busy || destroyed || !active || typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(id)) return;
    clearPairing();
    await perform('/api/remote-access/revoke-code', { id }, 'Revoking access code', 'Access code revoked and its browsers signed out.');
  }
  function revoke(id) {
    if (busy || destroyed || !active || typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(id)) return;
    void perform('/api/remote-access/revoke', { id }, 'Signing it out', 'Signed out.');
  }
  async function cancelCode() {
    await perform('/api/remote-access/cancel-code', {}, 'Cancelling the pairing code', 'Pairing code cancelled.');
    // Only a confirmed cancel removes the shown code; a failed one is still live.
    if (!destroyed && current?.pairing?.active === false) clearPairing();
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
    const value = [currentPairing.code ? 'Code: ' + currentPairing.code : '', currentPairing.url].filter(Boolean).join('\n');
    try {
      const clipboard = globalThis.navigator?.clipboard;
      if (!clipboard || typeof clipboard.writeText !== 'function') throw Error('Clipboard unavailable');
      await clipboard.writeText(value);
      setStatus('Pairing details copied.');
    } catch {
      const field = currentPairing.code ? pairCodeInput : pairUrlInput;
      field.focus?.();
      field.select?.();
      setStatus('Copy is unavailable in this app session. Select the pairing field and copy it manually.', true);
    }
  }

  refreshButton.addEventListener('click', () => void refresh());
  enableButton.addEventListener('click', enable);
  disableButton.addEventListener('click', disable);
  copyButton.addEventListener('click', () => void copyUrl());
  pairBrowserButton.addEventListener('click', () => void pair());
  cancelCodeButton.addEventListener('click', () => void cancelCode());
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
