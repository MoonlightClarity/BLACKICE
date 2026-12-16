/** Saved prompt templates in the composer. Loading reads GET /api/prompts;
 * detail reads GET /api/prompts/:id. Saving posts POST /api/prompts/save and
 * deleting posts POST /api/prompts/:id/delete. Inserting edits only the draft;
 * nothing sends.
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

export function createPromptTemplates({ mount, api, onInsert = () => {}, notify = () => {} } = {}) {
  if (!mount || typeof mount.querySelector !== 'function') throw Error('Prompt templates need a composer mount.');
  const doc = mount.ownerDocument;
  const section = doc.createElement('section');
  section.id = 'next-chat-prompt-templates';
  section.className = 'next-chat-prompt-templates';
  section.setAttribute('aria-label', 'Saved prompt templates');
  const row = doc.createElement('div'); row.className = 'next-row';
  const toggle = doc.createElement('button');
  toggle.type = 'button'; toggle.id = 'next-chat-prompt-toggle';
  toggle.setAttribute('aria-expanded', 'false');
  toggle.setAttribute('aria-controls', 'next-chat-prompt-panel');
  toggle.textContent = 'Prompt templates'; toggle.disabled = true;
  const retry = doc.createElement('button');
  retry.type = 'button'; retry.id = 'next-chat-prompt-retry';
  retry.textContent = 'Retry'; retry.hidden = true;
  const statusNode = doc.createElement('span');
  statusNode.id = 'next-chat-prompt-status'; statusNode.className = 'next-help';
  statusNode.setAttribute('role', 'status'); statusNode.setAttribute('aria-live', 'polite');
  row.append(toggle, retry, statusNode);
  const panel = doc.createElement('section');
  panel.id = 'next-chat-prompt-panel'; panel.className = 'next-card next-stack'; panel.hidden = true;
  panel.setAttribute('aria-label', 'Prompt template picker');
  const list = doc.createElement('div'); list.id = 'next-chat-prompt-list'; list.className = 'next-stack';
  const preview = doc.createElement('div'); preview.id = 'next-chat-prompt-preview'; preview.className = 'next-stack';
  const saveRow = doc.createElement('div'); saveRow.id = 'next-chat-prompt-save-row'; saveRow.className = 'next-row';
  const saveButton = doc.createElement('button');
  saveButton.type = 'button'; saveButton.id = 'next-chat-prompt-save'; saveButton.textContent = 'Save this message as a template';
  saveButton.disabled = true;
  const saveForm = doc.createElement('div'); saveForm.id = 'next-chat-prompt-save-form'; saveForm.className = 'next-row'; saveForm.hidden = true;
  const saveTitle = doc.createElement('input');
  saveTitle.type = 'text'; saveTitle.id = 'next-chat-prompt-save-title'; saveTitle.className = 'next-field';
  saveTitle.placeholder = 'Template name'; saveTitle.maxLength = 120;
  const saveConfirm = doc.createElement('button');
  saveConfirm.type = 'button'; saveConfirm.id = 'next-chat-prompt-save-confirm'; saveConfirm.className = 'next-primary';
  saveConfirm.textContent = 'Save template';
  const saveCancel = doc.createElement('button');
  saveCancel.type = 'button'; saveCancel.id = 'next-chat-prompt-save-cancel'; saveCancel.textContent = 'Cancel';
  saveForm.append(saveTitle, saveConfirm, saveCancel);
  panel.append(list, preview, saveRow, saveForm);
  saveRow.append(saveButton);
  section.append(row);
  // The picker opens above the message box. It stays inside the composer box
  // and out of the layout flow, so it can never resize the message box or push
  // it out of the viewport; the box only stops clipping while it is open.
  const options = mount.querySelector('.next-chat-options');
  if (options && options.parentElement === mount) mount.insertBefore(section, options);
  else mount.append(section);
  mount.append(panel);

  let active = false, destroyed = false, loading = false, reloadQueued = false;
  let templates = null, loadError = '', open = false, notice = '';
  let selectedId = null, detail = null, detailLoading = false, detailError = '', busy = false;
  let detailToken = 0, saving = false, savingRequest = false;
  const details = new Map();

  const composerText = () => {
    const field = mount.querySelector('#next-chat-input') || mount.querySelector('textarea');
    return typeof field?.value === 'string' ? field.value : '';
  };

  function paint() {
    if (destroyed) return;
    const hasTemplates = Array.isArray(templates) && templates.length > 0;
    toggle.disabled = loading || busy || savingRequest || Boolean(loadError) || !hasTemplates;
    toggle.setAttribute('aria-expanded', String(open && hasTemplates));
    toggle.textContent = hasTemplates ? 'Prompt templates (' + templates.length + ')' : 'Prompt templates';
    retry.hidden = !loadError;
    retry.disabled = loading;
    if (loadError) statusNode.textContent = 'Saved prompt templates are unavailable: ' + loadError;
    else if (loading && templates === null) statusNode.textContent = 'Loading saved prompt templates…';
    else if (templates && !templates.length) statusNode.textContent = 'No saved prompt templates are available.';
    else if (notice) statusNode.textContent = notice;
    else if (hasTemplates) statusNode.textContent = 'Choose a template to review its text before inserting.';
    else statusNode.textContent = '';

    panel.hidden = !(open && hasTemplates && !loadError);
    mount.classList.toggle('next-chat-picker-open', !panel.hidden);
    list.replaceChildren();
    preview.replaceChildren();
    const draft = composerText();
    saveButton.disabled = busy || savingRequest || !draft.trim();
    saveButton.title = draft.trim() ? 'Save the message box text as your own template.' : 'Type a message first, then save it as a template.';
    saveForm.hidden = !saving;
    saveButton.hidden = saving;
    if (!panel.hidden && saving) saveTitle.focus();
    if (panel.hidden) return;

    for (const template of templates) {
      const button = doc.createElement('button');
      button.type = 'button'; button.className = 'next-prompt-template';
      button.id = 'next-chat-prompt-template-' + template.id;
      button.setAttribute('data-template-id', template.id);
      button.setAttribute('aria-pressed', String(selectedId === template.id));
      button.disabled = busy || detailLoading || saving || savingRequest;
      const title = doc.createElement('strong');
      title.textContent = template.title + (template.builtin ? ' · Built-in' : ' · Yours');
      button.append(title);
      if (template.description) {
        const description = doc.createElement('span');
        description.className = 'next-help';
        description.textContent = ' ' + template.description;
        button.append(description);
      }
      button.addEventListener('click', () => void choose(template));
      list.append(button);
    }

    if (!selectedId) {
      const hint = doc.createElement('p');
      hint.className = 'next-help';
      hint.textContent = 'Choose a template to review its text before inserting.';
      preview.append(hint);
      return;
    }
    if (detailLoading) {
      const loadingNode = doc.createElement('p');
      loadingNode.className = 'next-help'; loadingNode.setAttribute('role', 'status');
      loadingNode.textContent = 'Loading template…';
      preview.append(loadingNode);
      return;
    }
    if (detailError) {
      const errorNode = doc.createElement('p');
      errorNode.className = 'next-help next-chat-error'; errorNode.setAttribute('role', 'status');
      errorNode.textContent = 'This template could not be loaded: ' + detailError;
      preview.append(errorNode);
      return;
    }
    if (!detail) return;
    const heading = doc.createElement('h3');
    heading.textContent = detail.title;
    preview.append(heading);
    if (detail.description) {
      const description = doc.createElement('p');
      description.className = 'next-help'; description.textContent = detail.description;
      preview.append(description);
    }
    const summary = Array.isArray(templates) ? templates.find(item => item.id === detail.id) : null;
    const fields = Array.isArray(summary?.fields) ? summary.fields : [];
    if (fields.length) {
      const fieldList = doc.createElement('p');
      fieldList.className = 'next-help';
      fieldList.textContent = 'Fields: ' + fields.map(field => field.label + (field.required ? ' (required)' : '')).join(', ');
      preview.append(fieldList);
    }
    const note = doc.createElement('p');
    note.className = 'next-help';
    note.textContent = 'Review the prompt text below. Inserting replaces the message box text; nothing is sent until you press Send. Keep {{placeholder}} fields and edit them before sending.';
    preview.append(note);
    const text = promptPreviewText(detail);
    const pre = doc.createElement('pre');
    pre.id = 'next-chat-prompt-text'; pre.className = 'next-help';
    pre.textContent = text;
    preview.append(pre);
    const actions = doc.createElement('div'); actions.className = 'next-row';
    const insert = doc.createElement('button');
    insert.type = 'button'; insert.id = 'next-chat-prompt-insert'; insert.className = 'next-primary';
    insert.textContent = busy ? 'Inserting…' : 'Insert into message';
    insert.disabled = busy || !text.trim();
    insert.addEventListener('click', () => void insertTemplate());
    actions.append(insert);
    // Built-in outlines are read-only; only the user's own template can be removed.
    if (summary && summary.builtin !== true) {
      const remove = doc.createElement('button');
      remove.type = 'button'; remove.id = 'next-chat-prompt-delete';
      remove.textContent = 'Delete this template';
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
      if (!templates.length) open = false;
    } catch (error) {
      if (!destroyed) {
        templates = null; open = false; selectedId = null; detail = null; detailError = '';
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
    if (destroyed || busy || detailLoading || saving || !template?.id) return;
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
    if (destroyed || busy || !detail) return;
    const text = promptPreviewText(detail);
    if (!text.trim()) { detailError = 'This template has no text to insert.'; paint(); return; }
    busy = true; paint();
    try {
      await onInsert(text);
      if (destroyed) return;
      notice = 'Template inserted into the message box. Edit it before sending.';
      open = false; selectedId = null; detail = null; detailError = '';
    } catch (error) {
      if (!destroyed) detailError = String(error?.message || error || 'The template could not be inserted.');
    } finally {
      if (!destroyed) { busy = false; paint(); }
    }
  }

  async function saveTemplate() {
    if (destroyed || savingRequest || busy) return;
    const text = composerText();
    const title = String(saveTitle.value || '').trim();
    if (!text.trim()) { notice = 'Type a message before saving it as a template.'; paint(); return; }
    if (!title) { notice = 'Give the template a name before saving it.'; paint(); saveTitle.focus(); return; }
    savingRequest = true; notice = ''; paint();
    try {
      const result = await api('/api/prompts/save', 'POST', { template: templateFromText(title, text) });
      if (destroyed) return;
      const saved = result?.template;
      notice = saved?.title ? 'Saved "' + saved.title + '" to your templates.' : 'Template saved.';
      savingRequest = false; saving = false; saveTitle.value = '';
      details.clear();
      await load();
      if (!destroyed) { notice = 'Saved "' + (saved?.title || title) + '" to your templates.'; paint(); }
    } catch (error) {
      if (!destroyed) { savingRequest = false; saving = false; notice = 'The template could not be saved: ' + String(error?.message || error); paint(); }
    }
  }

  async function deleteTemplate(summary) {
    if (destroyed || busy || savingRequest || !summary?.id || summary.builtin === true) return;
    busy = true; paint();
    try {
      const body = Number.isFinite(summary.revision) ? { expectedRevision: summary.revision } : {};
      await api('/api/prompts/' + encodeURIComponent(summary.id) + '/delete', 'POST', body);
      if (destroyed) return;
      selectedId = null; detail = null; detailError = '';
      details.clear();
      notice = 'Template deleted. Restore it from the prompt history if you want it back.';
      await load();
      if (!destroyed) { notice = 'Template deleted. Restore it from the prompt history if you want it back.'; paint(); }
    } catch (error) {
      if (!destroyed) { notice = 'The template could not be deleted: ' + String(error?.message || error); paint(); }
    } finally {
      if (!destroyed) { busy = false; paint(); }
    }
  }

  toggle.addEventListener('click', () => {
    if (destroyed || toggle.disabled) return;
    open = !open; notice = '';
    if (!open) {
      detailToken++;
      selectedId = null; detail = null; detailError = ''; detailLoading = false;
    }
    paint();
  });
  retry.addEventListener('click', () => void load());
  saveButton.addEventListener('click', () => { if (destroyed || saving) return; saving = true; notice = ''; paint(); });
  saveCancel.addEventListener('click', () => { if (destroyed) return; saving = false; saveTitle.value = ''; paint(); });
  saveConfirm.addEventListener('click', () => void saveTemplate());
  saveTitle.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); void saveTemplate(); } });

  return {
    enter() {
      if (active || destroyed) return;
      active = true;
      void load();
    },
    leave() {
      active = false; detailToken++;
      open = false; selectedId = null; detail = null; detailError = ''; detailLoading = false;
      busy = false; loading = false; reloadQueued = false; notice = ''; saving = false; savingRequest = false;
      saveTitle.value = '';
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
      this.leave(); destroyed = true;
      section.remove();
      panel.remove();
    },
  };
}
