/** Saved prompt templates in the composer. Loading reads GET /api/prompts;
 * detail reads GET /api/prompts/:id. Saving posts POST /api/prompts/save and
 * deleting posts POST /api/prompts/:id/delete. Inserting edits only the draft;
 * nothing sends. Browsing and creating are separate journeys: the picker
 * overlays the composer, and the creator has its own button and overlay.
 */

export function promptPreviewText(template) {
  const sections = Array.isArray(template?.sections) ? template.sections : [];
  return sections.map(section => {
    const level = Math.max(0, Math.min(4, Number(section?.level) || 0));
    const title = String(section?.title ?? '').trim();
    const content = String(section?.content ?? '').trim();
    const heading = title ? '#'.repeat(level + 2) + ' ' + title : '';
    return [heading, content].filter(Boolean).join('\n\n');
  }).filter(Boolean).join('\n\n');
}

// A saved template keeps the message text it was written from, so the picker
// can offer the user's own wording next to the built-in outlines.
const templateFromText = (title, text) => ({
  title: String(title || '').trim(),
  description: 'Saved from a chat message.',
  sections: [{ id: 'body', title: '', content: String(text || ''), level: 0 }],
});

const isBuiltin = template => template?.builtin === true || String(template?.id || '').startsWith('builtin_');

export function createPromptTemplates({ mount, api, onInsert = () => {}, notify = () => {} } = {}) {
  if (!mount || typeof mount.querySelector !== 'function') throw Error('Prompt templates need a composer mount.');
  const doc = mount.ownerDocument;
  const el = (tag, className, text) => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  const section = el('section', 'next-chat-prompt-templates');
  section.id = 'next-chat-prompt-templates';
  section.setAttribute('aria-label', 'Saved prompt templates');
  const row = el('div', 'next-row');
  const toggle = el('button', '', 'Prompt templates');
  toggle.type = 'button'; toggle.id = 'next-chat-prompt-toggle';
  toggle.setAttribute('aria-expanded', 'false');
  toggle.setAttribute('aria-controls', 'next-chat-prompt-panel');
  toggle.disabled = true;
  const createToggle = el('button', '', 'Save as template');
  createToggle.type = 'button'; createToggle.id = 'next-chat-prompt-create-toggle';
  createToggle.setAttribute('aria-expanded', 'false');
  createToggle.setAttribute('aria-controls', 'next-chat-prompt-creator');
  createToggle.disabled = true;
  const retry = el('button', '', 'Retry');
  retry.type = 'button'; retry.id = 'next-chat-prompt-retry';
  retry.hidden = true;
  const statusNode = el('span', 'next-help');
  statusNode.id = 'next-chat-prompt-status';
  statusNode.setAttribute('role', 'status');
  statusNode.setAttribute('aria-live', 'polite');
  row.append(toggle, createToggle, retry, statusNode);
  section.append(row);

  const panel = el('section', 'next-card next-stack next-chat-prompt-overlay');
  panel.id = 'next-chat-prompt-panel';
  panel.hidden = true;
  panel.setAttribute('aria-label', 'Prompt template picker');
  const panelHead = el('div', 'next-row next-chat-prompt-head');
  const closeButton = el('button', '', 'Close');
  closeButton.type = 'button'; closeButton.id = 'next-chat-prompt-close';
  panelHead.append(el('strong', '', 'Prompt templates'), el('span', 'next-chat-spacer'), closeButton);
  const panelBody = el('div', 'next-chat-prompt-body');
  const list = el('div', 'next-stack');
  list.id = 'next-chat-prompt-list';
  const preview = el('div', 'next-stack');
  preview.id = 'next-chat-prompt-preview';
  panelBody.append(list, preview);
  panel.append(panelHead, panelBody);

  const creator = el('section', 'next-card next-stack next-chat-prompt-overlay next-chat-prompt-creator');
  creator.id = 'next-chat-prompt-creator';
  creator.hidden = true;
  creator.setAttribute('aria-label', 'Save as template');
  creator.setAttribute('role', 'dialog');
  creator.setAttribute('aria-modal', 'false');
  const creatorHead = el('div', 'next-row next-chat-prompt-head');
  creatorHead.append(el('strong', '', 'Save as template'), el('span', 'next-chat-spacer'));
  const creatorHint = el('p', 'next-help', 'Saves the text currently in the message box as one of your templates.');
  creatorHint.id = 'next-chat-prompt-creator-hint';
  const titleLabel = el('label', 'next-label', 'Template name');
  titleLabel.setAttribute('for', 'next-chat-prompt-creator-title');
  const saveTitle = el('input', 'next-field');
  saveTitle.type = 'text'; saveTitle.id = 'next-chat-prompt-creator-title';
  saveTitle.placeholder = 'Template name'; saveTitle.maxLength = 120;
  saveTitle.setAttribute('autocomplete', 'off');
  const creatorStatus = el('p', 'next-help next-chat-error');
  creatorStatus.id = 'next-chat-prompt-creator-status';
  creatorStatus.setAttribute('role', 'status');
  creatorStatus.hidden = true;
  const creatorActions = el('div', 'next-row next-chat-prompt-actions');
  const saveConfirm = el('button', 'next-primary', 'Save template');
  saveConfirm.type = 'button'; saveConfirm.id = 'next-chat-prompt-creator-confirm';
  const saveCancel = el('button', '', 'Cancel');
  saveCancel.type = 'button'; saveCancel.id = 'next-chat-prompt-creator-cancel';
  creatorActions.append(saveConfirm, saveCancel);
  creator.append(creatorHead, creatorHint, titleLabel, saveTitle, creatorStatus, creatorActions);

  const options = mount.querySelector('.next-chat-options');
  if (options && options.parentElement === mount) mount.insertBefore(section, options);
  else mount.append(section);
  // Both overlays are siblings inside the composer box and out of the layout
  // flow, so they can never resize the message box; the box only stops
  // clipping while one of them is open.
  mount.append(panel, creator);

  let active = false, destroyed = false, loading = false, reloadQueued = false;
  let templates = null, loadError = '', open = false, notice = '';
  let selectedId = null, detail = null, detailLoading = false, detailError = '';
  let busy = false, savingRequest = false, creatorOpen = false, creatorError = '';
  let detailToken = 0;
  const details = new Map();

  const composerText = () => {
    const field = mount.querySelector('#next-chat-input') || mount.querySelector('textarea');
    return typeof field?.value === 'string' ? field.value : '';
  };

  function closePicker() {
    open = false; detailToken++;
    selectedId = null; detail = null; detailError = ''; detailLoading = false;
  }

  function closeCreator() {
    creatorOpen = false; creatorError = ''; saveTitle.value = '';
  }

  function openPicker() {
    if (destroyed || !active) return;
    closeCreator();
    detailToken++;
    selectedId = null; detail = null; detailError = ''; detailLoading = false;
    open = true; notice = '';
    paint();
  }

  function openCreator() {
    if (destroyed || !active) return;
    closePicker();
    creatorOpen = true; creatorError = ''; saveTitle.value = ''; notice = '';
    paint();
    if (!creator.hidden) saveTitle.focus();
  }

  function paint() {
    if (destroyed) return;
    const loaded = Array.isArray(templates) && !loadError;
    const hasTemplates = loaded && templates.length > 0;
    toggle.disabled = !active || loading || busy || savingRequest || Boolean(loadError);
    toggle.textContent = hasTemplates ? 'Prompt templates (' + templates.length + ')' : 'Prompt templates';
    createToggle.disabled = !active || busy || savingRequest;
    retry.hidden = !loadError;
    retry.disabled = loading;
    panel.hidden = !(open && loaded);
    creator.hidden = !creatorOpen;
    toggle.setAttribute('aria-expanded', String(!panel.hidden));
    createToggle.setAttribute('aria-expanded', String(!creator.hidden));
    mount.classList.toggle('next-chat-picker-open', !panel.hidden);
    mount.classList.toggle('next-chat-creator-open', !creator.hidden);

    if (loadError) statusNode.textContent = 'Saved prompt templates are unavailable: ' + loadError;
    else if (loading && templates === null) statusNode.textContent = 'Loading saved prompt templates…';
    else if (templates && !templates.length) statusNode.textContent = notice || 'No saved prompt templates yet.';
    else if (notice) statusNode.textContent = notice;
    else statusNode.textContent = '';

    saveConfirm.disabled = savingRequest || busy;
    saveConfirm.textContent = savingRequest ? 'Saving…' : 'Save template';
    saveCancel.disabled = savingRequest;
    creatorStatus.hidden = !creatorError;
    creatorStatus.textContent = creatorError;

    const focused = doc.activeElement;
    const preserveId = !panel.hidden && focused && typeof list.contains === 'function' && list.contains(focused) ? focused.id : '';
    list.replaceChildren();
    preview.replaceChildren();
    if (panel.hidden) return;

    if (!hasTemplates) {
      const empty = el('p', 'next-help', 'No saved prompt templates yet. Write a message and choose Save as template to create one.');
      empty.id = 'next-chat-prompt-empty';
      list.append(empty);
      preview.append(el('p', 'next-help', 'Choose a template to review its text before inserting.'));
      return;
    }

    for (const template of templates) {
      const button = el('button', 'next-prompt-template');
      button.type = 'button';
      button.id = 'next-chat-prompt-template-' + template.id;
      button.setAttribute('data-template-id', template.id);
      button.setAttribute('aria-pressed', String(selectedId === template.id));
      button.disabled = busy || savingRequest;
      button.append(el('strong', '', template.title + (isBuiltin(template) ? ' · Built-in' : ' · Yours')));
      if (template.description) button.append(el('span', 'next-help', template.description));
      button.addEventListener('click', () => void choose(template));
      button.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); void choose(template); }
      });
      list.append(button);
    }
    if (preserveId) {
      const next = Array.from(list.children).find(child => child.id === preserveId && !child.disabled);
      if (next) next.focus();
    }

    if (!selectedId) {
      preview.append(el('p', 'next-help', 'Choose a template to review its text before inserting.'));
      return;
    }
    if (detailLoading) {
      const loadingNode = el('p', 'next-help', 'Loading template…');
      loadingNode.setAttribute('role', 'status');
      preview.append(loadingNode);
      return;
    }
    if (detailError) {
      const errorNode = el('p', 'next-help next-chat-error', 'This template could not be loaded: ' + detailError);
      errorNode.setAttribute('role', 'status');
      preview.append(errorNode);
      return;
    }
    if (!detail) return;
    preview.append(el('h3', '', detail.title));
    if (detail.description) preview.append(el('p', 'next-help', detail.description));
    const summary = templates.find(item => item.id === detail.id) || null;
    const fields = Array.isArray(summary?.fields) ? summary.fields : [];
    if (fields.length) {
      preview.append(el('p', 'next-help', 'Fields: ' + fields.map(field => field.label + (field.required ? ' (required)' : '')).join(', ')));
    }
    preview.append(el('p', 'next-help', 'Inserting only fills the message box; nothing is sent until you press Send.'));
    const text = promptPreviewText(detail);
    const pre = el('pre', 'next-help', text);
    pre.id = 'next-chat-prompt-text';
    preview.append(pre);
    const actions = el('div', 'next-row next-chat-prompt-actions');
    const insert = el('button', 'next-primary', busy ? 'Inserting…' : 'Insert into message');
    insert.type = 'button'; insert.id = 'next-chat-prompt-insert';
    insert.disabled = busy || !text.trim();
    insert.addEventListener('click', () => void insertTemplate());
    actions.append(insert);
    // Built-in outlines are read-only; only the user's own template can be removed.
    if (summary && !isBuiltin(summary) && !isBuiltin(detail)) {
      const remove = el('button', '', 'Delete template');
      remove.type = 'button'; remove.id = 'next-chat-prompt-delete';
      remove.disabled = busy || savingRequest;
      remove.addEventListener('click', () => void deleteTemplate(summary));
      actions.append(remove);
    }
    preview.append(actions);
  }

  async function load() {
    if (destroyed) return;
    if (loading) { reloadQueued = true; return; }
    loading = true; loadError = ''; notice = ''; paint();
    try {
      const result = await api('/api/prompts');
      if (destroyed) return;
      if (!Array.isArray(result?.templates)) throw Error('Saved prompt templates could not be read.');
      templates = result.templates.filter(template => template && typeof template.id === 'string' && typeof template.title === 'string');
      details.clear();
      if (selectedId && !templates.some(template => template.id === selectedId)) {
        selectedId = null; detail = null; detailError = '';
      }
    } catch (error) {
      if (!destroyed) {
        templates = null; open = false; selectedId = null; detail = null; detailError = ''; detailLoading = false;
        loadError = String(error?.message || error || 'Saved prompt templates could not be loaded.');
      }
    } finally {
      if (!destroyed) {
        loading = false; paint();
        if (reloadQueued) { reloadQueued = false; void load(); }
      }
    }
  }

  async function choose(template) {
    if (destroyed || busy || savingRequest || !template?.id) return;
    if (selectedId === template.id && detailLoading) return;
    selectedId = template.id; notice = ''; detailError = '';
    const token = ++detailToken;
    const cached = details.get(template.id);
    if (cached) { detail = cached; paint(); return; }
    detail = null; detailLoading = true; paint();
    try {
      const result = await api('/api/prompts/' + encodeURIComponent(template.id));
      if (destroyed || token !== detailToken) return;
      const loaded = result?.template;
      if (!loaded || loaded.id !== template.id || !Array.isArray(loaded.sections))
        throw Error('The saved prompt template could not be read.');
      details.set(template.id, loaded);
      if (selectedId === template.id) detail = loaded;
    } catch (error) {
      if (!destroyed && token === detailToken && selectedId === template.id)
        detailError = String(error?.message || error || 'The template could not be loaded.');
    } finally {
      if (!destroyed && token === detailToken) { detailLoading = false; paint(); }
    }
  }

  async function insertTemplate() {
    if (destroyed || busy || !detail || detailError) return;
    const text = promptPreviewText(detail);
    if (!text.trim()) { detailError = 'This template has no text to insert.'; paint(); return; }
    busy = true; paint();
    try {
      await onInsert(text);
      if (destroyed) return;
      notice = 'Template inserted into the message box. Edit it before sending.';
      closePicker();
    } catch (error) {
      if (!destroyed) detailError = String(error?.message || error || 'The template could not be inserted.');
    } finally {
      if (!destroyed) { busy = false; paint(); }
    }
  }

  async function saveTemplate() {
    if (destroyed || savingRequest || busy || !creatorOpen) return;
    const text = composerText();
    const title = String(saveTitle.value || '').trim();
    if (!text.trim()) { creatorError = 'Type a message before saving it as a template.'; paint(); return; }
    if (!title) { creatorError = 'Give the template a name before saving it.'; paint(); saveTitle.focus(); return; }
    creatorError = '';
    savingRequest = true; notice = ''; paint();
    try {
      const result = await api('/api/prompts/save', 'POST', { template: templateFromText(title, text) });
      if (destroyed) return;
      const saved = result?.template;
      savingRequest = false;
      closeCreator();
      details.clear();
      await load();
      if (!destroyed) {
        notice = 'Saved "' + (saved?.title || title) + '" to your templates.';
        paint();
      }
    } catch (error) {
      if (!destroyed) {
        savingRequest = false;
        creatorError = 'The template could not be saved: ' + String(error?.message || error);
        paint();
      }
    }
  }

  async function deleteTemplate(summary) {
    if (destroyed || busy || savingRequest || !summary?.id || isBuiltin(summary)) return;
    busy = true; paint();
    try {
      const body = Number.isFinite(summary.revision) ? { expectedRevision: summary.revision } : {};
      await api('/api/prompts/' + encodeURIComponent(summary.id) + '/delete', 'POST', body);
      if (destroyed) return;
      closePicker();
      details.clear();
      const message = 'Template deleted. Restore it from the prompt history if you want it back.';
      await load();
      if (!destroyed) { notice = message; paint(); }
    } catch (error) {
      if (!destroyed) { notice = 'The template could not be deleted: ' + String(error?.message || error); paint(); }
    } finally {
      if (!destroyed) { busy = false; paint(); }
    }
  }

  toggle.addEventListener('click', () => {
    if (destroyed || toggle.disabled) return;
    if (open) { closePicker(); paint(); toggle.focus(); }
    else openPicker();
  });
  createToggle.addEventListener('click', () => {
    if (destroyed || createToggle.disabled) return;
    if (creatorOpen) { closeCreator(); paint(); createToggle.focus(); }
    else openCreator();
  });
  closeButton.addEventListener('click', () => {
    if (destroyed) return;
    closePicker(); paint();
    if (!toggle.disabled) toggle.focus();
  });
  panel.addEventListener('keydown', event => {
    if (destroyed || event.key !== 'Escape') return;
    event.preventDefault();
    closePicker(); paint();
    if (!toggle.disabled) toggle.focus();
  });
  toggle.addEventListener('keydown', event => {
    if (destroyed || event.key !== 'Escape' || !open) return;
    event.preventDefault();
    closePicker(); paint(); toggle.focus();
  });
  creator.addEventListener('keydown', event => {
    if (destroyed || event.key !== 'Escape') return;
    event.preventDefault();
    closeCreator(); paint();
    if (!createToggle.disabled) createToggle.focus();
  });
  createToggle.addEventListener('keydown', event => {
    if (destroyed || event.key !== 'Escape' || !creatorOpen) return;
    event.preventDefault();
    closeCreator(); paint(); createToggle.focus();
  });
  retry.addEventListener('click', () => void load());
  saveCancel.addEventListener('click', () => {
    if (destroyed || savingRequest) return;
    closeCreator(); paint();
    if (!createToggle.disabled) createToggle.focus();
  });
  saveConfirm.addEventListener('click', () => void saveTemplate());
  saveTitle.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); void saveTemplate(); }
  });
  saveTitle.addEventListener('input', () => {
    if (!creatorError || destroyed) return;
    creatorError = ''; paint();
  });

  return {
    enter() {
      if (active || destroyed) return;
      active = true;
      void load();
    },
    leave() {
      active = false; detailToken++;
      open = false; creatorOpen = false;
      selectedId = null; detail = null; detailError = ''; detailLoading = false;
      busy = false; loading = false; reloadQueued = false; notice = '';
      savingRequest = false; creatorError = ''; saveTitle.value = '';
      paint();
    },
    updateStatus() {},
    handleEvent(event) {
      if (!active || destroyed || !event) return;
      if (event.type === 'prompts.updated' || event.type === 'connection.reconnected') {
        details.clear();
        void load();
      }
    },
    destroy() {
      if (destroyed) return;
      this.leave();
      destroyed = true;
      section.remove(); panel.remove(); creator.remove();
      mount.classList.remove('next-chat-picker-open', 'next-chat-creator-open');
    },
  };
}
