// The Draw tab: saved SVG drawings, their revisions, and a box that asks the
// model for a new one or for changes to the one on screen.
import { safeSvgPreview } from '../../svg-preview.mjs';
import { createGroupedModelPicker } from '../core/model-picker.mjs';
import { chatOptionChoices } from '../chat/options-model.mjs';
import { submitChat } from '../chat/send.mjs';
import { promptTemplateFields, renderPromptTemplate } from '../../prompt-template-model.mjs';
import { createConversationModelSelection, concreteChatModel } from '../chat/model.mjs';
import { initAttachmentsUI } from '../../attachments-ui.mjs';
import { escapeHTML } from '../core/dom.mjs';

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(child => child !== null && child !== undefined && child !== false));
  return node;
};
const stored = key => { try { return localStorage.getItem(key) || ''; } catch { return ''; } };
const store = (key, value) => { try { localStorage.setItem(key, value); } catch {} };
const settledRun = run => ['completed', 'failed', 'cancelled', 'interrupted'].includes(run?.status);

export function createDrawWorkspace({ mount, api, events, notify = () => {}, onNavigate = () => {}, getStatus = () => null }) {
  let drawings = [], current = null, record = null, zoom = 'fit', active = false, unsubscribe = null, timer = 0, sourceTimer = 0, loads = 0, status = null, model = stored('blackice.next.draw.model') || 'default';
  let sourceOpen = false, lastValidPreviewUrl = null;
  // A drawing is revised by the model its conversation already uses, so no other model
  // has to take in that context unless one is picked here.
  let own = null, pick = null;
  const shownModel = () => record ? pick || own?.model || 'default' : model;
  // The request in progress: which run is drawing, and for which drawing (none yet for a new one).
  let work = null;
  const attachmentIds = new Map();
  let attachmentsPending = false, attachmentsUI = null;
  const draftKey = () => record?.id || 'new';
  try {
    const saved = JSON.parse(stored('blackice.next.draw.attachments') || '{}');
    for (const [key, value] of Object.entries(saved)) {
      if (Array.isArray(value) && value.length <= 10 && value.every(id => typeof id === 'string' && /^file_[A-Za-z0-9_-]+$/.test(id))) attachmentIds.set(key, value);
    }
  } catch {}
  const persistAttachments = () => store('blackice.next.draw.attachments', JSON.stringify(Object.fromEntries([...attachmentIds].slice(-50))));

  const button = (text, props = {}) => el('button', { type: 'button', className: 'button', textContent: text, ...props });
  const list = el('div', { className: 'next-draw-list' });
  let multiSelect = false, lastSelectedId = null, pendingConfirm = null, deleting = false;
  let folderOrg = { revision: 0, folders: [] }, namingFolder = null;
  const closedFolders = new Set();
  const selectedIds = new Set();
  const newButton = button('New drawing', { onclick: () => { current = null; record = null; own = pick = null; state.textContent = ''; models(); attachmentsUI?.reset({ cancelPending: false }); render(); input.focus(); } });
  const newFolderButton = button('+ Folder', { id: 'next-draw-new-folder', title: 'New folder', onclick: () => { namingFolder = { parent: null }; render(); } });
  const selectToggle = button('Multi-select', { id: 'next-draw-select', ariaExpanded: 'false', onclick: () => { multiSelect = !multiSelect; if (!multiSelect) { selectedIds.clear(); lastSelectedId = null; } pendingConfirm = null; render(); } });
  const deleteAllButton = button('Delete all', { id: 'next-draw-delete-all', className: 'button next-draw-danger', onclick: () => { if (!drawings.length || deleting) return; pendingConfirm = { all: true, message: `Permanently delete all ${drawings.length} ${drawings.length === 1 ? 'drawing' : 'drawings'}? This cannot be undone.` }; render(); } });
  const bulkCount = el('span', { className: 'next-draw-bulk-count' });
  const selectAllButton = button('Select all', { id: 'next-draw-select-all', onclick: () => { for (const item of drawings) selectedIds.add(item.id); render(); } });
  const selectExceptButton = button('Select all except current', { id: 'next-draw-select-except-current', onclick: () => { selectedIds.clear(); for (const item of drawings) if (item.id !== current) selectedIds.add(item.id); render(); } });
  const clearSelectButton = button('Clear', { id: 'next-draw-select-clear', onclick: () => { selectedIds.clear(); lastSelectedId = null; render(); } });
  const bulkFolderSelect = el('select', { id: 'next-draw-bulk-folder', className: 'next-field', ariaLabel: 'Move selected drawings to folder' });
  const bulkMoveButton = button('Move', { id: 'next-draw-bulk-move', onclick: () => void runBulkMove() });
  const bulkMoveRow = el('div', { className: 'next-draw-bulk-row', hidden: true }, bulkFolderSelect, bulkMoveButton);
  const bulkDeleteButton = button('Delete selected', { id: 'next-draw-bulk-delete', className: 'button next-draw-danger', onclick: () => {
    const targets = drawings.filter(item => selectedIds.has(item.id));
    if (!targets.length || deleting) return;
    pendingConfirm = { items: targets.map(item => ({ conversationId: item.conversationId, artifactId: item.id })), message: `Permanently delete ${targets.length} selected ${targets.length === 1 ? 'drawing' : 'drawings'}? This cannot be undone.` };
    render();
  } });
  const bulkBar = el('div', { id: 'next-draw-bulk', className: 'next-draw-bulk', hidden: true },
    el('div', { className: 'next-draw-bulk-row' }, bulkCount, clearSelectButton),
    el('div', { className: 'next-draw-bulk-row' }, selectAllButton, selectExceptButton),
    bulkMoveRow,
    el('div', { className: 'next-draw-bulk-row' }, bulkDeleteButton));
  const folderPath = folder => {
    const parent = folderOrg.folders.find(item => item.id === folder.parentId);
    return parent ? folderPath(parent) + ' / ' + folder.name : folder.name;
  };
  async function organizeFolders(operations) {
    namingFolder = null;
    try {
      const res = await api('/api/visuals/folders', 'POST', { expectedRevision: folderOrg.revision, operations });
      if (res?.folderOrganization) folderOrg = res.folderOrganization;
      await refresh();
    } catch (error) {
      notify(error.message || String(error), true);
      await refresh();
    }
  }
  async function runBulkMove() {
    if (deleting) return;
    const ids = drawings.filter(item => selectedIds.has(item.id)).map(item => item.id);
    if (!ids.length) return;
    const folderId = bulkFolderSelect.value || null;
    await organizeFolders(ids.map(rootId => ({ type: 'assign', rootId, folderId })));
    notify(`Moved ${ids.length} ${ids.length === 1 ? 'drawing' : 'drawings'}.`);
  }
  const confirmText = el('div', { className: 'next-draw-confirm-text' });
  const confirmProceed = button('Delete', { id: 'next-draw-confirm-yes', className: 'button next-draw-danger', onclick: () => void runDelete() });
  const confirmCancel = button('Cancel', { id: 'next-draw-confirm-no', onclick: () => { pendingConfirm = null; render(); } });
  const confirmBar = el('div', { id: 'next-draw-confirm', className: 'next-draw-confirm', hidden: true },
    confirmText,
    el('div', { className: 'next-draw-confirm-actions' }, confirmCancel, confirmProceed));
  async function runDelete() {
    if (!pendingConfirm || deleting) return;
    const job = pendingConfirm;
    deleting = true; pendingConfirm = null; render();
    try {
      const payload = job.all ? { all: true } : { items: job.items };
      const res = await api('/api/visuals/delete', 'POST', payload);
      const removedSet = new Set((res?.deleted || []).map(entry => entry.artifactId));
      for (const id of removedSet) selectedIds.delete(id);
      if (job.all || (current && removedSet.has(current))) {
        current = null; record = null; sourceOpen = false;
      }
      if (!selectedIds.size && job.all) multiSelect = false;
      notify(`Deleted ${res?.deletedCount ?? 0} ${(res?.deletedCount ?? 0) === 1 ? 'drawing' : 'drawings'}.`);
      await refresh();
    } catch (error) {
      notify(error.message || String(error), true);
    } finally {
      deleting = false; render();
    }
  }
  function toggleSelection(id, shiftKey) {
    if (shiftKey && lastSelectedId) {
      const ids = drawings.map(item => item.id);
      const a = ids.indexOf(lastSelectedId), b = ids.indexOf(id);
      if (a !== -1 && b !== -1) {
        const [start, end] = a < b ? [a, b] : [b, a];
        for (let i = start; i <= end; i++) selectedIds.add(ids[i]);
        lastSelectedId = id;
        render();
        return;
      }
    }
    if (selectedIds.has(id)) selectedIds.delete(id); else selectedIds.add(id);
    lastSelectedId = id;
    render();
  }
  const title = el('h2', { className: 'next-draw-title' });
  const older = button('‹', { title: 'Previous revision', onclick: () => open(current, record.revision - 1) });
  const newer = button('›', { title: 'Next revision', onclick: () => open(current, record.revision + 1) });
  const revisionText = el('span', { className: 'next-draw-revision' });
  const zoomButton = button('Actual size', { onclick: () => { zoom = zoom === 'fit' ? 'actual' : 'fit'; render(); } });
  const sourceButton = button('Source', { onclick: () => { sourceOpen = !sourceOpen; render(); } });
  const save = el('a', { className: 'button next-draw-save', textContent: 'Save SVG' });
  const chatButton = button('Open chat', { onclick: () => onNavigate('chat', { conversationId: record.conversationId }) });
  const tools = el('div', { className: 'next-draw-tools' }, older, revisionText, newer, zoomButton, sourceButton, save, chatButton);
  const picture = el('img', { className: 'next-draw-picture', alt: '' });
  const empty = el('p', { className: 'next-draw-empty' });
  const source = el('textarea', { className: 'next-draw-source', spellcheck: false, ariaLabel: 'SVG source' });
  const sourceStatus = el('span', { className: 'next-draw-source-status', role: 'status' });
  const resetSource = button('Reset', { onclick: () => { if (!record) return; clearTimeout(sourceTimer); source.value = record.svg; updateLivePreview(); } });
  const saveSource = button('Save source as a new revision', { onclick: () => void commitSource() });
  const sourcePane = el('div', { className: 'next-draw-source-pane', hidden: true },
    source,
    el('div', { className: 'next-draw-source-bar' }, sourceStatus, el('div', { className: 'next-draw-source-actions' }, resetSource, saveSource)));
  const canvas = el('div', { className: 'next-draw-canvas' }, picture, empty);
  const stage = el('div', { className: 'next-draw-stage' }, canvas, sourcePane);
  source.addEventListener('input', () => {
    clearTimeout(sourceTimer);
    sourceTimer = setTimeout(() => updateLivePreview(), 120);
  });
  const input = el('textarea', { className: 'next-field next-draw-input', rows: 3, ariaLabel: 'What to draw or change' });
  const select = el('select', { id: 'next-draw-model' });
  const send = button('Draw', { className: 'button primary', onclick: () => void ask() });
  const stop = button('Stop', { onclick: () => void cancel() });
  const state = el('span', { className: 'next-draw-state', role: 'status' });
  // Templates supply the vocabulary: pick plain choices, read the wording they become.
  // A new drawing offers the "Draw:" templates; an open drawing offers the "Revise:" ones.
  let template = null, catalog = [], shownPrefix = null; const answers = new Map();
  const templateSelect = el('select', { className: 'next-field', ariaLabel: 'Prompt template' }, el('option', { value: '', textContent: 'No template' }));
  const guide = el('div', { className: 'next-draw-guide' });
  const preview = el('pre'), previewBox = el('details', { className: 'next-draw-preview' }, el('summary', { textContent: 'What will be sent' }), preview);
  const templates = el('div', { className: 'next-draw-templates' }, templateSelect, guide, previewBox);
  templateSelect.addEventListener('change', () => void chooseTemplate(templateSelect.value));
  input.addEventListener('input', () => compose());
  const attachmentsMount = el('div', { id: 'next-draw-attachments', className: 'next-draw-attachments' });
  const composer = el('form', { className: 'next-draw-composer', onsubmit: event => { event.preventDefault(); void ask(); } }, input, attachmentsMount, templates, el('div', { className: 'next-draw-actions' }, el('div', {}, select), state, stop, send));
  input.addEventListener('keydown', event => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void ask(); } });
  mount.replaceChildren(el('div', { className: 'next-draw' },
    el('aside', { className: 'next-draw-rail' },
      el('div', { className: 'next-draw-rail-head' },
        el('div', { className: 'next-draw-rail-top' }, newButton, newFolderButton),
        el('div', { className: 'next-draw-rail-actions' }, selectToggle, deleteAllButton)),
      bulkBar,
      confirmBar,
      list),
    el('section', { className: 'next-draw-main' }, el('header', { className: 'next-draw-head' }, title, tools), stage, composer)));
  attachmentsUI = initAttachmentsUI({
    mount: attachmentsMount, api, getDraftKey: draftKey,
    getIds: key => attachmentIds.get(key) || [],
    setIds: async (ids, key) => {
      if (ids.length) attachmentIds.set(key, ids); else attachmentIds.delete(key);
      persistAttachments(); attachmentsUI?.refreshEditability(); render();
    },
    onPendingChange: pending => {
      attachmentsPending = pending;
      if (pending && !work) state.textContent = 'Uploading reference images…';
      else if (!pending && !work && state.textContent === 'Uploading reference images…') state.textContent = '';
      render();
    },
    canEdit: () => !work,
    pickFiles: globalThis.window?.relayDesktop?.pickFiles ? () => window.relayDesktop.pickFiles() : undefined,
    escape: escapeHTML, icon: () => '', toast: notify,
    accept: 'image/*',
    labels: {
      button: 'Attach reference images',
      buttonTitle: 'Attach reference images',
      formatNote: 'Drop or paste reference images',
      inputLabel: 'Choose reference images',
      listLabel: 'Reference images attached to this drawing',
      dropTitle: 'Drop reference images here',
      dropNote: 'PNG, JPG, WebP, SVG · 10 MiB per file',
    },
  });
  const picker = createGroupedModelPicker({ select, label: 'Model', api, notify,
    onSetupProvider: id => onNavigate('settings', { modelProviderId: id }) });
  select.addEventListener('change', () => {
    if (record) pick = select.value === own?.model ? null : select.value;
    else { model = select.value; store('blackice.next.draw.model', model); }
    if (!work) state.textContent = record && pick && own?.model ? 'Changing model: the new one has to read this drawing’s conversation again.' : '';
    models();
  });

  function models() {
    if (!status) return;
    const choices = chatOptionChoices(status, { model: shownModel() });
    if (!select.options.length || select.options.length !== choices.models.length) select.replaceChildren(...choices.models.map(item => el('option', { value: item.id, textContent: item.label })));
    select.value = choices.selected.model;
    picker.update({ models: choices.models, status, selected: choices.selected.model });
  }

  async function loadTemplates() {
    const result = await api('/api/prompts');
    catalog = (result.templates || []).filter(item => /^(Draw|Revise):/.test(item.title));
    shownPrefix = null; fillTemplates();
  }

  function fillTemplates() {
    const prefix = record ? 'Revise:' : 'Draw:';
    if (prefix === shownPrefix) return;
    shownPrefix = prefix;
    if (template && !template.title.startsWith(prefix)) { template = null; answers.clear(); guide.replaceChildren(); compose(); }
    templateSelect.replaceChildren(el('option', { value: '', textContent: 'No template' }), ...catalog.filter(item => item.title.startsWith(prefix)).map(item => el('option', { value: item.id, textContent: item.title.slice(prefix.length).trim() })));
    templateSelect.value = template?.id || '';
  }

  async function chooseTemplate(id) {
    try { template = id ? (await api('/api/prompts/' + encodeURIComponent(id))).template : null; }
    catch (error) { template = null; notify(error.message, true); }
    answers.clear();
    const fields = template ? promptTemplateFields(template).filter(field => field.key !== 'task') : [];
    guide.replaceChildren(...fields.map(field => {
      const other = el('input', { className: 'next-field', placeholder: field.hint || field.label, hidden: Boolean(field.options), ariaLabel: field.label });
      other.addEventListener('input', () => { answers.set(field.key, other.value); compose(); });
      if (!field.options) return el('label', {}, el('span', { textContent: field.label }), other);
      const pick = el('select', { className: 'next-field', ariaLabel: field.label }, el('option', { value: '', textContent: 'Any' }),
        ...field.options.map(option => el('option', { value: option.text, textContent: option.label })), el('option', { value: 'other', textContent: 'My own words…' }));
      pick.addEventListener('change', () => { other.hidden = pick.value !== 'other'; answers.set(field.key, pick.value === 'other' ? other.value : pick.value); compose(); });
      return el('label', {}, el('span', { textContent: field.label }), pick, other);
    }));
    compose(); render();
  }

  // The message for a new drawing: the typed subject, inside the chosen template.
  function compose() {
    const subject = input.value.trim();
    let text = subject;
    if (template && subject) {
      const keys = new Set(promptTemplateFields(template).map(field => field.key));
      const values = Object.fromEntries([...answers].filter(([key]) => keys.has(key)));
      text = renderPromptTemplate(template, { ...values, task: subject }).text;
    }
    preview.textContent = text || (record ? 'Type the change to see the message.' : 'Type the subject to see the message.');
    return text;
  }

  function updateLivePreview() {
    if (!record) return;
    const isEditable = record.document.kind === 'svg';
    const text = sourceOpen && isEditable ? source.value : record.svg;
    const dirty = isEditable && source.value !== record.svg;
    const liveUrl = safeSvgPreview(text);
    const displayUrl = liveUrl || (sourceOpen ? lastValidPreviewUrl : null);
    if (liveUrl) lastValidPreviewUrl = liveUrl;
    picture.hidden = !displayUrl;
    if (displayUrl) {
      if (picture.getAttribute('src') !== displayUrl) picture.src = displayUrl;
      picture.alt = record.document.summary || record.document.title;
    }
    picture.classList.toggle('stale', Boolean(sourceOpen && !liveUrl && displayUrl));
    empty.hidden = Boolean(displayUrl);
    if (!displayUrl) empty.textContent = 'This drawing cannot be shown. Its source is still available.';
    if (liveUrl) save.href = liveUrl;
    sourceStatus.classList.toggle('invalid', Boolean(sourceOpen && isEditable && !liveUrl));
    if (!isEditable) sourceStatus.textContent = 'Read-only source';
    else if (!liveUrl) sourceStatus.textContent = displayUrl ? 'Invalid or incomplete SVG — showing last valid preview' : 'Invalid or incomplete SVG';
    else sourceStatus.textContent = dirty ? 'Unsaved edits · Live preview' : 'Saved revision · Live preview';
    saveSource.disabled = !isEditable || !liveUrl;
    resetSource.disabled = !isEditable || !dirty;
  }

  function render() {
    fillTemplates();
    const validIds = new Set(drawings.map(item => item.id));
    for (const id of [...selectedIds]) if (!validIds.has(id)) selectedIds.delete(id);
    if (!drawings.length && multiSelect) multiSelect = false;
    selectToggle.setAttribute('aria-expanded', String(multiSelect));
    selectToggle.textContent = multiSelect ? 'Done' : 'Multi-select';
    selectToggle.disabled = deleting || !drawings.length;
    deleteAllButton.disabled = deleting || !drawings.length;
    bulkBar.hidden = !multiSelect;
    bulkCount.textContent = `${selectedIds.size} selected`;
    selectAllButton.disabled = deleting || !drawings.length;
    selectExceptButton.disabled = deleting || !drawings.length || (drawings.length === 1 && drawings[0].id === current);
    clearSelectButton.disabled = deleting || !selectedIds.size;
    bulkDeleteButton.disabled = deleting || !selectedIds.size;
    bulkDeleteButton.textContent = selectedIds.size ? `Delete selected (${selectedIds.size})` : 'Delete selected';
    bulkMoveRow.hidden = !folderOrg.folders.length;
    if (folderOrg.folders.length) {
      const prev = bulkFolderSelect.value;
      bulkFolderSelect.replaceChildren(
        el('option', { value: '', textContent: 'No folder' }),
        ...folderOrg.folders.map(folder => el('option', { value: folder.id, textContent: folderPath(folder) }))
      );
      if (prev && folderOrg.folders.some(folder => folder.id === prev)) bulkFolderSelect.value = prev;
      bulkMoveButton.disabled = deleting || !selectedIds.size;
    }
    confirmBar.hidden = !pendingConfirm;
    if (pendingConfirm) {
      confirmText.textContent = pendingConfirm.message;
      confirmProceed.disabled = deleting;
      confirmCancel.disabled = deleting;
    }
    const renderDrawingRow = item => {
      const isSelected = selectedIds.has(item.id);
      const entryButton = button('', {
        className: 'next-draw-entry',
        ariaCurrent: String(item.id === current),
        onclick: event => {
          if (multiSelect) { toggleSelection(item.id, event.shiftKey); return; }
          void open(item.id);
        }
      });
      entryButton.append(el('strong', { textContent: item.title }), el('small', { textContent: `${item.revision} revision${item.revision === 1 ? '' : 's'} · ${new Date(item.updatedAt).toLocaleString()}` }));
      const row = el('div', { className: 'next-draw-row' + (multiSelect && isSelected ? ' is-selected' : '') });
      row.dataset.drawingId = item.id;
      if (multiSelect) {
        const check = el('input', {
          type: 'checkbox',
          className: 'next-draw-check',
          checked: isSelected,
          ariaLabel: 'Select ' + item.title,
          onclick: event => { event.stopPropagation(); toggleSelection(item.id, event.shiftKey); }
        });
        row.append(check, entryButton);
      } else {
        const removeButton = button('×', {
          className: 'button next-draw-row-delete next-draw-danger',
          title: 'Delete ' + item.title,
          ariaLabel: 'Delete ' + item.title,
          disabled: deleting,
          onclick: event => {
            event.stopPropagation();
            if (deleting) return;
            pendingConfirm = {
              items: [{ conversationId: item.conversationId, artifactId: item.id }],
              message: `Permanently delete "${item.title}"? This cannot be undone.`
            };
            render();
          }
        });
        row.append(entryButton, removeButton);
      }
      return row;
    };
    const folderInput = (initial, onSave) => {
      const field = el('input', { className: 'next-field next-draw-folder-input', value: initial, maxLength: 80, placeholder: 'Folder name', ariaLabel: 'Folder name' });
      const commit = () => { const v = field.value.trim(); if (v) void onSave(v); else { namingFolder = null; render(); } };
      field.onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); commit(); } if (event.key === 'Escape') { namingFolder = null; render(); } };
      field.onblur = () => { if (namingFolder) commit(); };
      queueMicrotask(() => { field.focus(); field.select(); });
      return field;
    };
    const renderFolderTree = parentId => {
      const nodes = folderOrg.folders
        .filter(folder => (folder.parentId ?? null) === parentId)
        .sort((a, b) => a.name.localeCompare(b.name))
        .map(folder => {
          const shut = closedFolders.has(folder.id);
          const head = el('div', { className: 'next-draw-folder' },
            namingFolder?.rename === folder.id
              ? folderInput(folder.name, name => organizeFolders([{ type: 'rename_folder', folderId: folder.id, name }]))
              : button((shut ? '▸ ' : '▾ ') + folder.name, {
                  className: 'button next-draw-folder-toggle',
                  title: folderPath(folder),
                  onclick: () => { shut ? closedFolders.delete(folder.id) : closedFolders.add(folder.id); render(); }
                }),
            button('Rename', { className: 'button next-draw-folder-act', title: 'Rename ' + folder.name, onclick: () => { namingFolder = { rename: folder.id }; render(); } }),
            button('×', { className: 'button next-draw-folder-act next-draw-danger', title: 'Delete folder ' + folder.name, onclick: () => void organizeFolders([{ type: 'delete_folder', folderId: folder.id }]) })
          );
          return el('div', {}, head, shut ? null : el('div', { className: 'next-draw-folder-body' }, ...renderFolderTree(folder.id)));
        });
      if (namingFolder && namingFolder.parent === parentId) {
        nodes.push(el('div', { className: 'next-draw-folder' }, folderInput('', name => organizeFolders([{ type: 'create_folder', name, parentId }]))));
      }
      return [...nodes, ...drawings.filter(item => (item.folderId ?? null) === parentId).map(renderDrawingRow)];
    };
    list.replaceChildren(...renderFolderTree(null));
    title.textContent = record ? record.document.title : 'New drawing';
    tools.hidden = !record;
    picture.classList.toggle('actual', zoom === 'actual');
    if (record) {
      revisionText.textContent = `${record.revision} / ${record.currentRevision}`;
      older.disabled = record.revision <= 1; newer.disabled = record.revision >= record.currentRevision;
      zoomButton.textContent = zoom === 'fit' ? 'Actual size' : 'Fit';
      save.download = (record.document.title.replace(/[^\p{L}\p{N} _-]+/gu, '').trim() || 'drawing') + '.svg';
      if (source.dataset.of !== record.id + ':' + record.revision) {
        clearTimeout(sourceTimer);
        source.value = record.svg;
        source.dataset.of = record.id + ':' + record.revision;
        lastValidPreviewUrl = safeSvgPreview(record.svg);
      }
      updateLivePreview();
    } else {
      clearTimeout(sourceTimer);
      sourceOpen = false;
      lastValidPreviewUrl = null;
      picture.hidden = true;
      picture.classList.remove('stale');
      empty.hidden = false;
      empty.textContent = work ? 'The drawing appears here as soon as the model saves it.' : 'Describe a picture below. The model draws it as SVG, looks at it, and keeps revising.';
    }
    const showSource = Boolean(record && sourceOpen);
    sourcePane.hidden = !showSource;
    stage.classList.toggle('split', showSource);
    sourceButton.textContent = showSource ? 'Hide source' : 'Source';
    saveSource.hidden = !showSource || record?.document.kind !== 'svg';
    resetSource.hidden = !showSource || record?.document.kind !== 'svg';
    source.readOnly = record?.document.kind !== 'svg';
    canvas.hidden = false;
    input.placeholder = record ? 'What should change?' : 'What should it draw?';
    send.textContent = record ? 'Revise' : 'Draw';
    previewBox.hidden = guide.hidden = !template;
    if (template) input.placeholder = record ? 'Change: what should be different?' : 'Subject: what should it draw?';
    send.disabled = Boolean(work) || attachmentsPending;
    stop.hidden = !work?.runId;
    attachmentsUI?.refreshEditability();
  }

  async function refresh() {
    const result = await api('/api/visuals');
    drawings = result.drawings || [];
    if (result.folderOrganization) folderOrg = result.folderOrganization;
    // A new drawing is selected the moment its conversation saves it.
    const made = work?.conversationId && !work.artifactId && drawings.find(item => item.conversationId === work.conversationId);
    if (made) work.artifactId = made.id;
    const followed = work?.artifactId && drawings.find(item => item.id === work.artifactId);
    if (followed && (!record || record.id === followed.id)) await open(followed.id);
    else if (!current && !work && !record && drawings.length && !input.value) await open(drawings[0].id);
    else render();
  }

  async function open(id, revision) {
    const item = drawings.find(entry => entry.id === id);
    if (!item) return;
    current = id;
    const request = ++loads;
    try {
      const loaded = await api(`/api/conversations/${encodeURIComponent(item.conversationId)}/visuals?artifactId=${encodeURIComponent(id)}${revision ? '&revision=' + revision : ''}`);
      if (request !== loads) return;
      if (own?.conversationId !== item.conversationId) {
        const { runs } = await api('/api/conversations/' + encodeURIComponent(item.conversationId));
        if (request !== loads) return;
        // The same answer Chat gives for this conversation, including a choice made there.
        const saved = createConversationModelSelection({ storage: (() => { try { return localStorage; } catch { return null; } })() }).read(item.conversationId, runs);
        own = { conversationId: item.conversationId, model: concreteChatModel(saved.model) || null, explicit: saved.explicit };
        pick = null; if (!work) state.textContent = '';
      }
      record = loaded; models(); attachmentsUI?.reset({ cancelPending: false }); render();
    } catch (error) { notify(error.message, true); }
  }

  async function commitSource() {
    try {
      await api(`/api/conversations/${encodeURIComponent(record.conversationId)}/visuals`, 'POST', { action: 'revise', artifactId: record.id, expectedRevision: record.currentRevision,
        requestId: 'draw-' + crypto.randomUUID(), document: { ...record.document, version: 2, svg: source.value } });
      await refresh(); await open(current);
    } catch (error) { notify(error.message, true); }
  }

  async function ask() {
    const typed = input.value.trim();
    if (!typed || work || attachmentsPending) return;
    let wish = typed;
    try { wish = compose(); } catch (error) { state.textContent = error.message; return; }
    const currentDraft = draftKey(), attached = [...(attachmentIds.get(currentDraft) || [])];
    work = { conversationId: record?.conversationId || null, artifactId: record?.id || null, runId: null, wish: typed };
    state.textContent = 'Starting…'; render();
    try {
      const runs = record ? (await api('/api/conversations/' + encodeURIComponent(record.conversationId))).runs : [];
      const task = record
        ? (attached.length
          ? `Revise the saved drawing "${record.document.title}" (relay_visual artifact ${record.id}): inspect the attached reference image(s) first and use them as visual reference, then read the drawing, edit it, preview it, and keep revising until it looks right. Change requested: ${wish}`
          : `Revise the saved drawing "${record.document.title}" (relay_visual artifact ${record.id}): read it, edit it, preview it, and keep revising until it looks right. Change requested: ${wish}`)
        : (attached.length
          ? `Draw this as a saved SVG drawing with relay_visual (document kind "svg"). Inspect the attached reference image(s) first and use them as visual reference. Call describe first for the drawing method, then build, preview and keep revising until it looks right.\n\n${wish}`
          : `Draw this as a saved SVG drawing with relay_visual (document kind "svg"). Call describe first for the drawing method, then build, preview and keep revising until it looks right.\n\n${wish}`);
      const result = await submitChat({ api, runs, task, model: record ? pick || (own?.explicit ? own.model : undefined) : model,
        cwd: stored('blackice.next.cwd') || status?.cwd || '', attachmentIds: attached });
      work.runId = result.run?.id || result.runId;
      work.conversationId ||= result.run?.taskId || result.run?.id;
      if (attached.length) { attachmentIds.delete(currentDraft); persistAttachments(); attachmentsUI?.reset({ cancelPending: false }); }
      input.value = ''; state.textContent = 'Drawing…'; render(); watch();
    } catch (error) { work = null; state.textContent = error.message; render(); }
  }

  async function watch() {
    clearTimeout(timer);
    if (!work?.runId || !active) return;
    try {
      const run = await api('/api/runs/' + encodeURIComponent(work.runId));
      const value = run.run || run;
      if (settledRun(value)) {
        await refresh();
        state.textContent = value.status === 'completed' ? (work.artifactId ? '' : 'The model finished without saving a drawing. Open the chat to see what it said.') : String(value.error || 'The request ' + value.status + '.');
        if (value.status !== 'completed' && !input.value) input.value = work.wish;
        if (!work.artifactId) state.append(' ', button('Open chat', { onclick: (id => () => onNavigate('chat', { conversationId: id }))(work.conversationId) }));
        work = null; render(); return;
      }
    } catch (error) { state.textContent = error.message; }
    timer = setTimeout(() => void watch(), 2500);
  }

  async function cancel() {
    if (!work?.runId) return;
    try { await api('/api/runs/' + encodeURIComponent(work.runId) + '/cancel', 'POST', {}); } catch (error) { notify(error.message, true); }
    void watch();
  }

  render();
  return {
    async enter() {
      if (active) return;
      active = true;
      unsubscribe = events.subscribe(receipt => { if (receipt.type === 'visual.updated') void refresh().catch(error => notify(error.message, true)); });
      try { status = getStatus() || await api('/api/status'); models(); await loadTemplates(); await refresh(); void watch(); }
      catch (error) { notify(error.message, true); }
    },
    leave() { active = false; unsubscribe?.(); unsubscribe = null; clearTimeout(timer); clearTimeout(sourceTimer); picker.close?.({ restoreFocus: false }); },
    updateStatus(value) { if (value) { status = value; models(); } },
    destroy() { this.leave(); attachmentsUI?.destroy?.(); picker.destroy?.(); }
  };
}
