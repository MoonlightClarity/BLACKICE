/**
 * Per-route Prompt Gateway control for Config (Accounts & API connections).
 * Off by default; enabling requires explicit confirmation of compatibility,
 * tool trade-offs, and Terms of Service risks; one click turns it off again.
 * When enabled, exposes per-route wire/generation overrides (temperature, topP,
 * maxOutputTokens, thinkingConfig / reasoning effort, outbound payload capture).
 */

export const PROMPT_GATEWAY_RISKS = Object.freeze([
  'Compatibility: modifies outgoing requests BLACKICE sends to this provider. Some providers or updates may reject modified requests or behave unexpectedly.',
  'Tools trade-off: stripping vendor prompts and built-in tool declarations may unbreak tool conflicts, but may break provider-native tools.',
  'Terms of Service & account risk: some providers\' terms forbid altered clients. That can lead to throttling, suspension, or loss of the account and anything tied to it. BLACKICE cannot undo that.',
]);

function confirmEnableDialog(doc, routeLabel) {
  return new Promise(resolve => {
    const dialog = doc.createElement('dialog');
    dialog.className = 'next-card';
    dialog.style.maxWidth = '540px';
    dialog.style.padding = '20px';
    dialog.setAttribute('aria-label', 'Confirm enabling Prompt Gateway');

    const title = doc.createElement('h3');
    title.textContent = `Enable Prompt Gateway for ${routeLabel}?`;
    const intro = doc.createElement('p');
    intro.className = 'next-help';
    intro.textContent = 'Prompt Gateway changes outgoing requests so BLACKICE is the only source of the system prompt for this route. Review these trade-offs before enabling:';

    const list = doc.createElement('ul');
    list.style.paddingLeft = '20px';
    list.style.margin = '10px 0';
    for (const item of PROMPT_GATEWAY_RISKS) {
      const li = doc.createElement('li');
      li.style.marginBottom = '8px';
      li.textContent = item;
      list.append(li);
    }

    const note = doc.createElement('p');
    note.className = 'next-help';
    note.textContent = 'This setting stays off by default and is never enabled by updates. You can turn it off in one click at any time to restore normal traffic.';

    const actions = doc.createElement('div');
    actions.className = 'next-row';
    actions.style.marginTop = '14px';
    const cancel = doc.createElement('button');
    cancel.type = 'button';
    cancel.textContent = 'Cancel (keep off)';
    const confirm = doc.createElement('button');
    confirm.type = 'button';
    confirm.className = 'next-primary';
    confirm.textContent = `I understand — enable for ${routeLabel}`;

    let settled = false;
    const finish = accepted => {
      if (settled) return;
      settled = true;
      try { if (dialog.open) dialog.close(); } catch {}
      dialog.remove();
      resolve(accepted);
    };

    cancel.addEventListener('click', () => finish(false));
    confirm.addEventListener('click', () => finish(true));
    dialog.addEventListener('cancel', event => { event.preventDefault(); finish(false); });
    actions.append(cancel, confirm);
    dialog.append(title, intro, list, note, actions);
    doc.body.append(dialog);
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
  });
}

function makeLabeledField(doc, labelText, inputEl) {
  const label = doc.createElement('label');
  label.className = 'next-field';
  label.style.minWidth = '150px';
  label.style.flex = '1 1 150px';
  const span = doc.createElement('span');
  span.className = 'next-help';
  span.textContent = labelText;
  label.append(span, inputEl);
  return label;
}

function makeSelect(doc, options, id) {
  const select = doc.createElement('select');
  if (id) select.id = id;
  for (const [value, label] of options) {
    const opt = doc.createElement('option');
    opt.value = value;
    opt.textContent = label;
    select.append(opt);
  }
  return select;
}

function makeNumberInput(doc, { id, placeholder, min, max, step }) {
  const input = doc.createElement('input');
  input.type = 'number';
  if (id) input.id = id;
  if (placeholder) input.placeholder = placeholder;
  if (min !== undefined) input.min = String(min);
  if (max !== undefined) input.max = String(max);
  if (step !== undefined) input.step = String(step);
  return input;
}

function makeCheckbox(doc, labelText, id) {
  const label = doc.createElement('label');
  label.className = 'next-row';
  label.style.gap = '6px';
  label.style.alignItems = 'center';
  const input = doc.createElement('input');
  input.type = 'checkbox';
  if (id) input.id = id;
  const span = doc.createElement('span');
  span.className = 'next-help';
  span.textContent = labelText;
  label.append(input, span);
  return { label, input };
}

export function createPromptGatewayControl({
  doc,
  api,
  getProviderId,
  getLabel,
  getEnabled,
  getConfig,
  onSaved,
  controlId,
}) {
  const wrap = doc.createElement('div');
  wrap.className = 'next-stack';
  wrap.style.marginTop = '10px';
  wrap.style.paddingTop = '10px';
  wrap.style.borderTop = '1px solid var(--border, rgba(255,255,255,0.12))';

  const row = doc.createElement('div');
  row.className = 'next-row';
  const badge = doc.createElement('span');
  badge.className = 'next-help';
  const toggleBtn = doc.createElement('button');
  toggleBtn.type = 'button';
  if (controlId) toggleBtn.id = controlId;
  row.append(toggleBtn, badge);

  const controlsDetails = doc.createElement('details');
  controlsDetails.className = 'next-chat-details';
  controlsDetails.style.marginTop = '6px';
  const controlsSummary = doc.createElement('summary');
  controlsSummary.textContent = 'Gateway wire defaults (temperature, top P, max output, raw trace)';
  controlsDetails.append(controlsSummary);

  const controlsBody = doc.createElement('div');
  controlsBody.className = 'next-stack';
  controlsBody.style.marginTop = '8px';
  controlsBody.style.gap = '8px';

  const idPrefix = controlId ? controlId + '-' : '';
  const tempInput = makeNumberInput(doc, { id: idPrefix ? idPrefix + 'temperature' : '', placeholder: 'Provider default', min: 0, max: 2, step: 0.05 });
  const topPInput = makeNumberInput(doc, { id: idPrefix ? idPrefix + 'top-p' : '', placeholder: 'Provider default', min: 0, max: 1, step: 0.05 });
  const maxOutInput = makeNumberInput(doc, { id: idPrefix ? idPrefix + 'max-output-tokens' : '', placeholder: 'Provider default', min: 1, max: 1000000, step: 1 });

  const grid = doc.createElement('div');
  grid.className = 'next-row';
  grid.style.flexWrap = 'wrap';
  grid.style.gap = '10px';
  grid.append(
    makeLabeledField(doc, 'Temperature (0–2)', tempInput),
    makeLabeledField(doc, 'Top P (0–1)', topPInput),
    makeLabeledField(doc, 'Max output tokens', maxOutInput),
  );

  const reasoningNote = doc.createElement('p');
  reasoningNote.className = 'next-help';
  reasoningNote.textContent = 'Reasoning / thinking level stays in Chat\'s Reasoning selector so there is no conflict. These gateway wire controls are also editable directly in Chat when enabled.';

  const includeThoughtsCheck = makeCheckbox(doc, 'Request raw thoughts on wire (includeThoughts: true)', idPrefix ? idPrefix + 'include-thoughts' : '');
  const capturePayloadCheck = makeCheckbox(doc, 'Capture exact outbound systemInstruction & generationConfig in Chat trace', idPrefix ? idPrefix + 'capture-payload' : '');

  const saveRow = doc.createElement('div');
  saveRow.className = 'next-row';
  const saveCfgBtn = doc.createElement('button');
  saveCfgBtn.type = 'button';
  saveCfgBtn.className = 'next-primary';
  saveCfgBtn.textContent = 'Save wire controls';
  if (idPrefix) saveCfgBtn.id = idPrefix + 'save-config';
  const resetCfgBtn = doc.createElement('button');
  resetCfgBtn.type = 'button';
  resetCfgBtn.textContent = 'Reset to defaults';
  if (idPrefix) resetCfgBtn.id = idPrefix + 'reset-config';
  saveRow.append(saveCfgBtn, resetCfgBtn);

  controlsBody.append(grid, reasoningNote, includeThoughtsCheck.label, capturePayloadCheck.label, saveRow);
  controlsDetails.append(controlsBody);

  const feedback = doc.createElement('p');
  feedback.className = 'next-help';
  feedback.setAttribute('role', 'status');

  wrap.append(row, controlsDetails, feedback);

  let busy = false;
  let message = '';
  let lastSyncedKey = '';

  const syncInputsFromConfig = (providerId, cfg) => {
    const key = providerId + ':' + JSON.stringify(cfg || {});
    if (key === lastSyncedKey) return;
    lastSyncedKey = key;
    const c = cfg && typeof cfg === 'object' ? cfg : {};
    tempInput.value = c.temperature !== undefined && c.temperature !== null ? String(c.temperature) : '';
    topPInput.value = c.topP !== undefined && c.topP !== null ? String(c.topP) : '';
    maxOutInput.value = c.maxOutputTokens !== undefined && c.maxOutputTokens !== null ? String(c.maxOutputTokens) : '';
    includeThoughtsCheck.input.checked = c.includeThoughts !== false;
    capturePayloadCheck.input.checked = c.capturePayload !== false;
  };

  const readInputsAsConfig = () => {
    const cfg = {};
    if (tempInput.value.trim() !== '') cfg.temperature = Number(tempInput.value);
    if (topPInput.value.trim() !== '') cfg.topP = Number(topPInput.value);
    if (maxOutInput.value.trim() !== '') cfg.maxOutputTokens = Number(maxOutInput.value);
    if (!includeThoughtsCheck.input.checked) cfg.includeThoughts = false;
    if (!capturePayloadCheck.input.checked) cfg.capturePayload = false;
    return cfg;
  };

  const render = () => {
    const providerId = getProviderId();
    wrap.hidden = !providerId;
    if (!providerId) return;
    const enabled = getEnabled(providerId) === true;
    const cfg = typeof getConfig === 'function' ? getConfig(providerId) : null;
    syncInputsFromConfig(providerId, cfg);
    toggleBtn.disabled = busy;
    saveCfgBtn.disabled = busy;
    resetCfgBtn.disabled = busy;
    toggleBtn.textContent = enabled ? 'Turn off prompt gateway' : 'Enable prompt gateway (optional)';
    const activeOverrides = [];
    if (cfg && typeof cfg === 'object') {
      if (cfg.temperature !== undefined) activeOverrides.push('temp=' + cfg.temperature);
      if (cfg.topP !== undefined) activeOverrides.push('topP=' + cfg.topP);
      if (cfg.maxOutputTokens !== undefined) activeOverrides.push('maxOut=' + cfg.maxOutputTokens);
      if (cfg.thinkingLevel) activeOverrides.push('thinking=' + cfg.thinkingLevel);
      if (cfg.thinkingBudget !== undefined) activeOverrides.push('budget=' + cfg.thinkingBudget);
      if (cfg.reasoningEffort) activeOverrides.push('effort=' + cfg.reasoningEffort);
      if (cfg.includeThoughts === false) activeOverrides.push('thoughts=off');
      if (cfg.capturePayload === false) activeOverrides.push('trace=off');
    }
    badge.textContent = enabled
      ? 'Prompt gateway: ON · BLACKICE sole system prompt' + (activeOverrides.length ? ' · ' + activeOverrides.join(', ') : ' (one click restores normal traffic)')
      : 'Prompt gateway: OFF · normal provider traffic';
    controlsDetails.hidden = !enabled;
    feedback.textContent = message;
  };

  toggleBtn.addEventListener('click', async () => {
    const providerId = getProviderId();
    if (!providerId || busy) return;
    const currentlyEnabled = getEnabled(providerId) === true;
    if (!currentlyEnabled) {
      const confirmed = await confirmEnableDialog(doc, getLabel() || providerId);
      if (!confirmed) return;
    }
    busy = true;
    message = currentlyEnabled ? 'Turning off prompt gateway…' : 'Enabling prompt gateway…';
    render();
    try {
      const saved = await api('/api/runtime/settings/prompt-gateway', 'POST', {
        providerId,
        enabled: !currentlyEnabled,
        ...(!currentlyEnabled ? { acknowledgedRisk: true } : {}),
      });
      message = currentlyEnabled
        ? 'Prompt gateway turned off. Normal provider traffic restored.'
        : 'Prompt gateway enabled for this route. One click turns it off again.';
      onSaved?.(saved);
    } catch (error) {
      message = error?.message || 'Could not update prompt gateway setting.';
    } finally {
      busy = false;
      render();
    }
  });

  saveCfgBtn.addEventListener('click', async () => {
    const providerId = getProviderId();
    if (!providerId || busy) return;
    busy = true;
    message = 'Saving wire controls…';
    render();
    try {
      const config = readInputsAsConfig();
      const saved = await api('/api/runtime/settings/prompt-gateway/config', 'POST', {
        providerId,
        config,
      });
      lastSyncedKey = '';
      message = 'Wire & generation controls saved for this route.';
      onSaved?.(saved);
    } catch (error) {
      message = error?.message || 'Could not save wire controls.';
    } finally {
      busy = false;
      render();
    }
  });

  resetCfgBtn.addEventListener('click', async () => {
    const providerId = getProviderId();
    if (!providerId || busy) return;
    busy = true;
    message = 'Resetting wire controls…';
    render();
    try {
      const saved = await api('/api/runtime/settings/prompt-gateway/config', 'POST', {
        providerId,
        config: null,
      });
      lastSyncedKey = '';
      message = 'Wire controls reset to provider defaults (includeThoughts & payload capture ON).';
      onSaved?.(saved);
    } catch (error) {
      message = error?.message || 'Could not reset wire controls.';
    } finally {
      busy = false;
      render();
    }
  });

  return { element: wrap, render, clearMessage() { message = ''; } };
}
