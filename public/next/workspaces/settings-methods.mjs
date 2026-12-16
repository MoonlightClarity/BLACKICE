const MAX_DETAIL = 1200;
const text = (value, fallback = '') => typeof value === 'string' && value.trim() ? value : fallback;
const clip = (value, limit = MAX_DETAIL) => {
  if (typeof value !== 'string') return '';
  return value.length > limit ? value.slice(0, limit) + '… (truncated in this preview)' : value;
};
const formatTime = value => {
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : null;
};
const countLabel = (count, one, many) => count + ' ' + (count === 1 ? one : many);

// Custom (non-builtin) methods and saved capabilities. Built-in methods are
// counted from GET /api/methods but never rendered into the page.
export function createCustomMethodsSettings({ mount, api, notify = () => {} }) {
  mount.innerHTML = [
    '<section class="next-card" id="next-custom-methods-card">',
    '<h2>Custom methods &amp; capabilities</h2>',
    '<p class="next-help" id="next-custom-methods-intro">BLACKICE saves custom methods and capabilities itself while it works in a project, so these lists fill up as BLACKICE works. There is no way to type, edit or delete one by hand here. Built-in methods remain available to tasks without being listed on this page.</p>',
    '<div class="next-row"><button type="button" id="next-custom-methods-refresh">Refresh</button>',
    '<span class="next-help" id="next-custom-methods-count" role="status" aria-live="polite"></span></div>',
    '<p class="next-help" id="next-custom-methods-status" role="status" aria-live="polite"></p>',
    '<h3>Custom methods</h3>',
    '<p class="next-help" id="next-custom-methods-unverified">An "unverified" label means BLACKICE has not re-verified that method in this session. A custom method starts as unverified when BLACKICE saves it.</p>',
    '<p class="next-help" id="next-custom-methods-empty" hidden>No custom methods are saved yet. BLACKICE adds a custom method here when it saves one while working in a project.</p>',
    '<div id="next-custom-methods-list"></div>',
    '<h3>Capabilities</h3>',
    '<p class="next-help" id="next-custom-capabilities-source">Capabilities are created by BLACKICE from a completed project, including that project\'s review evidence. A capability is labelled "agent-reviewed" because BLACKICE saved it after the project review; there is no manual create form here.</p>',
    '<p class="next-help" id="next-custom-capabilities-empty" hidden>No capabilities are saved yet. BLACKICE saves a capability from a completed project when it decides the project can be reused.</p>',
    '<div id="next-custom-capabilities-list"></div>',
    '</section>',
  ].join('');
  const doc = mount.ownerDocument;
  const countEl = mount.querySelector('#next-custom-methods-count');
  const statusEl = mount.querySelector('#next-custom-methods-status');
  const refreshButton = mount.querySelector('#next-custom-methods-refresh');
  const methodsList = mount.querySelector('#next-custom-methods-list');
  const methodsEmpty = mount.querySelector('#next-custom-methods-empty');
  const capabilitiesList = mount.querySelector('#next-custom-capabilities-list');
  const capabilitiesEmpty = mount.querySelector('#next-custom-capabilities-empty');
  let active = false, destroyed = false, loading = false, generation = 0;

  const setStatus = (message, error = false) => {
    statusEl.textContent = message;
    statusEl.dataset.state = error ? 'error' : 'info';
  };
  const updateControls = () => { refreshButton.disabled = loading; };

  function detailLine(parent, label, value) {
    if (value === null || value === undefined || value === '') return;
    const line = doc.createElement('div');
    line.textContent = label + ': ' + String(value);
    parent.append(line);
  }
  function detailHeading(parent, label) {
    const heading = doc.createElement('h4');
    heading.textContent = label;
    parent.append(heading);
  }
  function detailList(parent, label, items) {
    if (!Array.isArray(items) || !items.length) return;
    detailHeading(parent, label);
    const list = doc.createElement('ul');
    for (const item of items) {
      const entry = doc.createElement('li');
      entry.textContent = typeof item === 'string' ? item : text(item?.title) || text(item?.label) || text(item?.id) || 'Item';
      list.append(entry);
    }
    parent.append(list);
  }
  function makeEntry(summaryText) {
    const details = doc.createElement('details');
    details.className = 'next-method-entry';
    const summary = doc.createElement('summary');
    summary.textContent = summaryText;
    const body = doc.createElement('div');
    body.className = 'next-method-detail';
    details.append(summary, body);
    return { details, body };
  }

  function renderMethods(custom) {
    methodsList.replaceChildren();
    if (custom === null) {
      methodsEmpty.hidden = false;
      methodsEmpty.textContent = 'Custom methods are unavailable.';
      return;
    }
    methodsEmpty.hidden = custom.length > 0;
    methodsEmpty.textContent = 'No custom methods are saved yet. BLACKICE adds a custom method here when it saves one while working in a project.';
    for (const method of custom) {
      const label = text(method.name, 'Untitled method');
      const parts = [label];
      if (text(method.verification)) parts.push(method.verification);
      if (Number.isFinite(method.revision)) parts.push('revision ' + method.revision);
      const { details, body } = makeEntry(parts.join(' · '));
      if (text(method.description)) detailLine(body, 'Description', clip(method.description));
      detailLine(body, 'ID', method.id);
      detailLine(body, 'Task type', method.taskType);
      detailLine(body, 'Origin', method.origin);
      detailLine(body, 'Verification', method.verification);
      const updated = formatTime(method.updatedAt || method.createdAt);
      detailLine(body, 'Updated', updated || method.updatedAt || method.createdAt);
      if (Array.isArray(method.inputs) && method.inputs.length) {
        detailHeading(body, 'Inputs');
        const list = doc.createElement('ul');
        for (const input of method.inputs) {
          const entry = doc.createElement('li');
          entry.textContent = (text(input?.label, text(input?.id, 'Input'))) + (input?.required === true ? ' (required)' : '');
          list.append(entry);
        }
        body.append(list);
      }
      if (Array.isArray(method.steps) && method.steps.length) {
        detailHeading(body, 'Steps');
        for (const step of method.steps) {
          const block = doc.createElement('div');
          const title = doc.createElement('strong');
          title.textContent = text(step?.title, 'Step') + (text(step?.type) ? ' · ' + step.type : '');
          block.append(title);
          if (text(step?.instructions)) {
            const pre = doc.createElement('pre');
            pre.textContent = clip(step.instructions);
            block.append(pre);
          }
          body.append(block);
        }
      }
      methodsList.append(details);
    }
  }

  function renderCapabilities(capabilities) {
    capabilitiesList.replaceChildren();
    if (capabilities === null) {
      capabilitiesEmpty.hidden = false;
      capabilitiesEmpty.textContent = 'Capabilities are unavailable.';
      return;
    }
    capabilitiesEmpty.hidden = capabilities.length > 0;
    capabilitiesEmpty.textContent = 'No capabilities are saved yet. BLACKICE saves a capability from a completed project when it decides the project can be reused.';
    for (const item of capabilities) {
      const label = text(item.name, 'Untitled capability');
      const created = formatTime(item.createdAt);
      const { details, body } = makeEntry(label + (created ? ' · ' + created : ''));
      if (text(item.description)) detailLine(body, 'Description', clip(item.description));
      detailLine(body, 'ID', item.id);
      detailLine(body, 'Verification', item.verification);
      detailLine(body, 'Created', created || item.createdAt);
      detailLine(body, 'Source project', item.sourceProjectId);
      detailLine(body, 'Source revision', item.sourceRevision);
      const definition = item.definition && typeof item.definition === 'object' ? item.definition : {};
      if (text(definition.objective)) detailLine(body, 'Objective', clip(definition.objective));
      detailLine(body, 'Working folder', definition.cwd);
      detailList(body, 'Tasks', definition.tasks);
      const evidence = Array.isArray(item.evidence) ? item.evidence : [];
      if (evidence.length) {
        detailHeading(body, 'Review evidence');
        const list = doc.createElement('ul');
        for (const record of evidence) {
          const passed = record?.verdict?.passed === true;
          const line = doc.createElement('li');
          line.textContent = (text(record?.title) || text(record?.taskId) || 'Task') + ' · ' + (passed ? 'review passed' : 'review recorded');
          list.append(line);
        }
        body.append(list);
      }
      capabilitiesList.append(details);
    }
  }

  async function refresh() {
    if (destroyed || loading) return;
    const token = ++generation;
    loading = true;
    updateControls();
    setStatus('Loading custom methods and capabilities…');
    const failures = [];
    const summary = [];
    try {
      const [methodsResult, capabilitiesResult] = await Promise.allSettled([
        api('/api/methods?custom=true', 'GET'),
        api('/api/capabilities', 'GET'),
      ]);
      if (destroyed || token !== generation) return;
      if (methodsResult.status === 'fulfilled') {
        const data = methodsResult.value;
        const all = Array.isArray(data?.methods) ? data.methods : [];
        const custom = all.filter(item => item && typeof item === 'object' && item.origin !== 'builtin');
        const builtin = Number.isFinite(data?.status?.builtin) ? data.status.builtin : all.length - custom.length;
        renderMethods(custom);
        summary.push(countLabel(custom.length, 'custom method', 'custom methods'));
        summary.push(countLabel(builtin, 'built-in method', 'built-in methods'));
      } else {
        failures.push('Methods: ' + (methodsResult.reason?.message || 'unavailable'));
        renderMethods(null);
      }
      if (capabilitiesResult.status === 'fulfilled') {
        const data = capabilitiesResult.value;
        const capabilities = Array.isArray(data?.capabilities) ? data.capabilities.filter(item => item && typeof item === 'object') : [];
        renderCapabilities(capabilities);
        summary.push(countLabel(capabilities.length, 'capability', 'capabilities'));
      } else {
        failures.push('Capabilities: ' + (capabilitiesResult.reason?.message || 'unavailable'));
        renderCapabilities(null);
      }
      countEl.textContent = summary.join(' · ');
      if (failures.length) {
        const message = failures.join(' · ');
        setStatus(message, true);
        notify(message, true);
      } else {
        setStatus('');
      }
    } finally {
      if (!destroyed && token === generation) { loading = false; updateControls(); }
    }
  }

  refreshButton.addEventListener('click', () => void refresh());

  return {
    enter() { if (destroyed) return; active = true; void refresh(); },
    leave() {
      if (destroyed) return;
      active = false; generation++; loading = false; updateControls();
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
