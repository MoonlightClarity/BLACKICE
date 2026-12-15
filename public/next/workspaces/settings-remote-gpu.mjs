/** Rented-GPU models, beside the models that run on this computer. */
export const INCLUDED_UNITS_NOTE = 'A paid Google AI plan (the one behind higher Antigravity limits) includes Colab compute units: 200 a month on AI Pro.';
export const FREE_ACCOUNT_RISK = 'Without compute units this breaks Colab’s terms, which ban SSH on free runtimes. Free runtimes are also unstable: GPUs are not guaranteed and can disconnect at any time. Google may restrict your account.';

export function createRemoteGpuSettings({ mount, api, onChanged = () => {}, pollMs = 4000 } = {}) {
  const doc = mount.ownerDocument;
  const node = (tag, value = '', css = '', id = '') => {
    const el = doc.createElement(tag);
    if (css) el.className = css;
    if (id) el.id = id;
    el.textContent = value;
    return el;
  };
  const button = (name, id, css = '') => { const el = node('button', name, css, id); el.setAttribute('type', 'button'); return el; };
  const label = (name, control) => { const el = node('label', name, 'next-label'); el.append(control); return el; };
  const link = (name, href) => { const el = node('a', name); el.setAttribute('href', href); el.setAttribute('target', '_blank'); el.setAttribute('rel', 'noopener noreferrer'); return el; };
  // A checkbox sits beside its words.
  const toggle = (name, control) => { const el = node('label', '', 'next-row'); control.className = ''; el.append(control, node('span', name)); return el; };
  const field = (id, type = 'text') => { const el = node('input', '', 'next-field', id); el.setAttribute('type', type); el.spellcheck = false; return el; };

  const card = node('section', '', 'next-card next-stack', 'next-remote-gpu');
  card.setAttribute('aria-label', 'Remote GPU');
  card.append(node('h2', 'Remote GPU (Google Colab)'),
    node('p', 'Run a model on a Colab GPU and use it in Chat.', 'next-help'),
    node('p', INCLUDED_UNITS_NOTE, 'next-help', 'next-remote-gpu-included'));
  const warning = node('dialog', '', 'next-card next-stack', 'next-remote-gpu-warning');
  Object.assign(warning.style || {}, { position: 'fixed', inset: '0', margin: 'auto', height: 'fit-content', width: 'min(32rem, calc(100vw - 2rem))', boxSizing: 'border-box' });
  const warningStop =button('Stop', 'next-remote-gpu-warning-stop', 'next-primary');
  const warningDismiss = button('Dismiss', 'next-remote-gpu-warning-dismiss');
  const warningNever = button('Do not show this again', 'next-remote-gpu-warning-never');
  const choices = node('div', '', 'next-row'); choices.append(warningStop, warningDismiss, warningNever);
  warning.append(node('h3', 'No compute units'), node('p', FREE_ACCOUNT_RISK), choices);
  card.append(warning);
  // Escape closes the dialog without a choice, which leaves the GPU off.
  const askAboutTerms = () => new Promise(resolve => {
    let choice = 'stop';
    const pick = value => { choice = value; warning.close(); };
    warningStop.onclick = () => pick('stop'); warningDismiss.onclick = () => pick('dismiss'); warningNever.onclick = () => pick('never');
    warning.addEventListener('close', () => resolve(choice), { once: true });
    warning.showModal();
  });
  const terms = node('p', '', 'next-help', 'next-remote-gpu-terms');
  terms.append(link('Colab’s rules', 'https://research.google.com/colaboratory/faq.html'), node('span', ' · '), link('Terms of service', 'https://research.google.com/colaboratory/tos_v6.html'));
  card.append(terms);

  const guide = node('details', '', 'next-provider-advanced', 'next-remote-gpu-guide');
  const steps = node('ol');
  const step = (...parts) => { const item = node('li'); item.append(...parts.map(part => typeof part === 'string' ? node('span', part) : part)); steps.append(item); };
  step('Get compute units: a paid Google AI plan, or the ', link('Colab plans page', 'https://colab.research.google.com/signup'), '.');
  step('Install ', link('Python 3.10+', 'https://www.python.org/downloads/'), '.');
  step('Press Install Colab tool.');
  step('Press Sign in, tick every permission, and paste the code back here.');
  step('Choose a GPU and press Start. Getting ready usually takes 3 to 10 minutes.');
  step('In Chat, pick the Remote GPU model. Press Stop when done.');
  guide.append(node('summary', 'Setup guide'), steps);

  const status = node('p', 'Checking…', 'next-help', 'next-remote-gpu-status'); status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
  const install = button('Install Colab tool', 'next-remote-gpu-install', 'next-primary');
  const signIn = button('Sign in', 'next-remote-gpu-sign-in');
  const signInBox = node('div', '', 'next-stack', 'next-remote-gpu-sign-in-box'); signInBox.hidden = true;
  const signInLink = link('Open Google sign-in', ''); signInLink.id = 'next-remote-gpu-sign-in-link';
  const code = field('next-remote-gpu-code'); code.autocomplete = 'off';
  const finish = button('Finish sign-in', 'next-remote-gpu-finish', 'next-primary');
  signInBox.append(signInLink, label('Code from Google', code), finish);

  const gpu = node('select', '', 'next-field', 'next-remote-gpu-choice');
  const model = node('select', '', 'next-field', 'next-remote-gpu-model');
  const table = node('details', '', 'next-provider-advanced', 'next-remote-gpu-compatibility');
  const rows = node('ul');
  table.append(node('summary', 'GPU hours and tested models'), rows);
  const repo = field('next-remote-gpu-repo'), file = field('next-remote-gpu-file');
  const context = field('next-remote-gpu-context', 'number'), idle = field('next-remote-gpu-idle', 'number'), reserve = field('next-remote-gpu-reserve', 'number');
  const guard = field('next-remote-gpu-stop-before-free', 'checkbox'), onClose = field('next-remote-gpu-stop-on-close', 'checkbox');
  const stopAt = field('next-remote-gpu-stop-at', 'time');
  const more = node('details', '', 'next-provider-advanced', 'next-remote-gpu-options');
  const add = button('Add model', 'next-remote-gpu-add'), remove = button('Remove model', 'next-remote-gpu-remove'), refreshNow = button('Refresh', 'next-remote-gpu-refresh');
  const models = node('details', '', 'next-provider-advanced', 'next-remote-gpu-add-models');
  const addRow = node('div', '', 'next-row'); addRow.append(add, remove);
  models.append(node('summary', 'Add models'),
    label('Hugging Face repository', repo), label('GGUF file in that repository', file), label('Context length (tokens)', context), addRow);
  more.append(node('summary', 'Automatic stops'),
    label('Stop after this many idle minutes (0 = never)', idle), toggle('Stop when BLACKICE closes', onClose), toggle('Stop before units run out, so it never continues on the free tier', guard), label('Minutes of units to keep in reserve', reserve));
  const start = button('Start', 'next-remote-gpu-start', 'next-primary');
  const stop = button('Stop', 'next-remote-gpu-stop');
  const run = node('div', '', 'next-row'); run.append(label('GPU', gpu), label('Model', model), start, stop, label('Stop at (optional)', stopAt), refreshNow);
  const feedback = node('p', '', 'next-help', 'next-remote-gpu-feedback'); feedback.setAttribute('role', 'alert');
  const patience = node('p', 'Start usually takes 3 to 10 minutes before the model is ready. Keep BLACKICE open until it says Running.', 'next-help', 'next-remote-gpu-wait');
  card.append(guide, status, install, signIn, signInBox, run, patience, table, models, more, feedback);
  mount.append(card);

  const fields = { gpu, modelRepo: repo, modelFile: file, contextLength: context };
  const limits = { idleMinutes: idle, reserveMinutes: reserve };
  const numeric = new Set(['contextLength']);
  const edited = new Set();
  let active = false, destroyed = false, busy = false, timer = null, snapshot = null, lastState = null;
  for (const [key, control] of Object.entries(fields)) control.addEventListener('change', () => { edited.add(key); });
  // The automatic stops apply at once, including to a runtime that is already running.
  const automatic = () => ({ idleMinutes: Number(idle.value), reserveMinutes: Number(reserve.value), stopBeforeFree: guard.checked !== false, stopOnClose: onClose.checked === true });
  for (const control of [idle, reserve, guard, onClose]) control.addEventListener('change', () => {
    if (snapshot?.session) void act('settings', automatic()).then(() => { edited.clear(); return refresh(); });
    else edited.add('automatic');
  });
  stopAt.addEventListener('change', () => void act('stop-at', { time: stopAt.value }));

  function describe(value) {
    if (!value.installed) return 'The Colab tool is not installed yet.';
    const units = value.usage ? ` ${value.usage.balance.toFixed(2)} compute units left${value.usage.ratePerHour ? `, using ${value.usage.ratePerHour} an hour` : ''}.` : '';
    if (value.state === 'running') return `Running on ${value.gpu ? `${value.gpu.name} with ${(value.gpu.vramMiB / 1024).toFixed(0)} GB VRAM` : value.settings.gpu}: ${value.model}.${units}`;
    if (value.state !== 'stopped') return `${value.detail || 'Working'}…`;
    if (value.session) return `Not connected. Your GPU may still be running and using units.${units}`;
    if (!value.signedIn) return 'Sign in to see your compute units.';
    return `${value.detail || 'Stopped.'}${units}`;
  }

  // What the balance buys, or the rate while the balance is unknown.
  const hours = (choice, balance) => !choice.unitsPerHour ? ''
    : balance > 0 ? `, about ${Math.floor(balance / choice.unitsPerHour)} h` : `, ${choice.unitsPerHour} units/h`;
  const usable = (value, id) => (value.models || []).filter(item => item.minVramGB <= (value.gpus.find(choice => choice.id === id)?.vramGB || 0));
  const chosen = value => (value.models || []).find(item => item.modelRepo === repo.value && item.modelFile === file.value);
  function use(preset) {
    repo.value = preset.modelRepo; file.value = preset.modelFile; context.value = String(preset.contextLength);
    for (const key of ['modelRepo', 'modelFile', 'contextLength']) edited.add(key);
  }
  // Every compatible model is offered; one typed in by hand stays as "Your own model".
  let offered = '';
  function modelChoices(value) {
    const list = usable(value, gpu.value), current = chosen(value);
    const key = gpu.value + list.map(item => item.id).join() + (current ? '' : 'own');
    if (key !== offered) {
      offered = key; model.textContent = '';
      for (const item of list) {
        const speed = item.tested[gpu.value];
        const option = node('option', `${item.name} · ${item.own ? 'added by you' : speed || 'not tested on this GPU'}`); option.setAttribute('value', item.id); model.append(option);
      }
      if (!current) { const option = node('option', 'Your own model'); option.setAttribute('value', 'own'); model.append(option); }
    }
    model.value = current?.id || 'own';
  }
  function compatibility(value) {
    const balance = value.usage?.balance;
    rows.textContent = '';
    for (const choice of value.gpus) {
      const names = usable(value, choice.id).filter(item => item.tested[choice.id]).map(item => item.name);
      rows.append(node('li', `${choice.id}${hours(choice, balance)}: ${names.join('; ') || 'not tested'}`));
    }
  }
  gpu.addEventListener('change', () => {
    if (!snapshot) return;
    const list = usable(snapshot, gpu.value), preset = list.find(item => item.tested[gpu.value]) || list[0];
    if (preset) use(preset);
    modelChoices(snapshot);
  });
  model.addEventListener('change', () => {
    const preset = snapshot?.models?.find(item => item.id === model.value);
    if (preset) use(preset);
  });

  function draw(value) {
    snapshot = value;
    if (!gpu.children.length) for (const choice of value.gpus) {
      const option = node('option', `${choice.id} · ${choice.vramGB} GB`); option.setAttribute('value', choice.id); gpu.append(option);
    }
    for (const [key, control] of Object.entries(fields)) if (!edited.has(key)) control.value = String(value.settings[key]);
    if (!edited.has('automatic')) {
      for (const [key, control] of Object.entries(limits)) control.value = String(value.settings[key]);
      guard.checked = value.settings.stopBeforeFree !== false; onClose.checked = value.settings.stopOnClose === true;
    }
    const at = value.stopAt ? new Date(value.stopAt) : null;
    stopAt.value = at ? `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}` : '';
    const working = ['installing', 'starting', 'stopping'].includes(value.state), live = value.state === 'running';
    status.textContent = describe(value);
    modelChoices(value); compatibility(value);
    // A finished attempt's reason stays visible until the next action.
    feedback.textContent = value.error || '';
    install.hidden = value.installed; install.disabled = busy || working;
    signIn.hidden = !value.installed; signIn.disabled = busy || working || live;
    signIn.textContent = value.signedIn ? 'Sign in again' : 'Sign in';
    run.hidden = !value.installed; patience.hidden = !value.installed || live; more.hidden = !value.installed; models.hidden = !value.installed;
    // The list of models can be edited at any time; only the running choice is held.
    add.disabled = busy; remove.disabled = busy || !chosen(value)?.own; refreshNow.disabled = busy || working;
    model.disabled = working || live;
    start.disabled = busy || working || live || value.session === true || !value.signedIn;
    stop.disabled = busy || !(live || value.session === true || value.state === 'starting');
    gpu.disabled = working || live;
    for (const control of [repo, file, context]) control.disabled = false;
    if (value.signedIn) signInBox.hidden = true;
    if (!value.installed) guide.open = true;
    if (lastState && lastState !== value.state && (live || lastState === 'running')) onChanged();
    lastState = value.state;
  }

  function schedule() {
    clearTimeout(timer);
    if (!active || destroyed) return;
    timer = setTimeout(() => { void refresh(); }, ['installing', 'starting', 'stopping'].includes(snapshot?.state) ? pollMs : pollMs * 8);
  }
  async function refresh() {
    try { const value = await api('/api/remote-gpu'); if (active && !destroyed) draw(value); }
    catch (error) { if (active && !destroyed) status.textContent = error?.message || 'Could not read the remote GPU status.'; }
    schedule();
  }
  async function act(action, body = {}) {
    if (busy || destroyed) return null;
    busy = true; feedback.textContent = '';
    if (snapshot) draw(snapshot);
    let result = null, failure = '';
    try { result = await api(`/api/remote-gpu/${action}`, 'POST', body); }
    catch (error) { failure = error?.message || 'The remote GPU action failed.'; }
    busy = false;
    if (destroyed) return result;
    await refresh();
    if (failure) feedback.textContent = failure;
    return result;
  }

  install.addEventListener('click', () => void act('install'));
  signIn.addEventListener('click', async () => {
    const result = await act('sign-in');
    if (!result?.url || destroyed) return;
    signInLink.setAttribute('href', result.url); signInBox.hidden = false; code.value = '';
  });
  finish.addEventListener('click', async () => {
    const value = code.value.trim();
    if (!value) { feedback.textContent = 'Paste the code from Google first.'; return; }
    code.value = '';
    // Either way the code is spent, so a retry needs a new address.
    signInBox.hidden = true;
    await act('sign-in-code', { code: value });
  });
  start.addEventListener('click', async () => {
    const settings = Object.fromEntries(Object.entries(fields).map(([key, control]) => [key, numeric.has(key) ? Number(control.value) : control.value.trim()]));
    Object.assign(settings, automatic());
    if (!await act('settings', settings)) return;
    edited.clear();
    // A free account must choose this knowingly; an account with units is not asked.
    const free = !(snapshot?.usage?.balance > 0);
    if (!free || snapshot?.termsDismissed) { await act('start'); return; }
    const choice = await askAboutTerms();
    if (choice !== 'stop' && !destroyed) await act('start', { acceptTerms: true, rememberTerms: choice === 'never' });
  });
  stop.addEventListener('click', () => void act('stop'));
  refreshNow.addEventListener('click', () => void act('refresh'));
  const typed = () => ({ modelRepo: repo.value.trim(), modelFile: file.value.trim(), contextLength: Number(context.value) });
  add.addEventListener('click', async () => {
    // Selected as well, so Start runs what was just added. While a GPU is loading or running it is only listed.
    const held = snapshot && (snapshot.session === true || ['installing', 'starting', 'stopping', 'running'].includes(snapshot.state));
    if (!await act('add-model', typed())) return;
    if (held) { feedback.textContent = 'Added. It can be chosen once the GPU is stopped.'; return; }
    if (await act('settings', typed())) { edited.clear(); await refresh(); }
  });
  remove.addEventListener('click', async () => { if (await act('remove-model', typed())) { edited.clear(); await refresh(); } });

  return {
    enter() { if (destroyed || active) return; active = true; void refresh(); },
    leave() { active = false; clearTimeout(timer); },
    destroy() { this.leave(); destroyed = true; },
  };
}
