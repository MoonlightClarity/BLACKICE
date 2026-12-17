// The Draw tab: saved SVG drawings, their revisions, and a box that asks the
// model for a new one or for changes to the one on screen.
import { safeSvgPreview } from '../../svg-preview.mjs';
import { createGroupedModelPicker } from '../core/model-picker.mjs';
import { chatOptionChoices } from '../chat/options-model.mjs';
import { submitChat } from '../chat/send.mjs';
import { promptTemplateFields, renderPromptTemplate } from '../../prompt-template-model.mjs';
import { createConversationModelSelection, concreteChatModel } from '../chat/model.mjs';

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(child => child !== null && child !== undefined && child !== false));
  return node;
};
const stored = key => { try { return localStorage.getItem(key) || ''; } catch { return ''; } };
const store = (key, value) => { try { localStorage.setItem(key, value); } catch {} };
const settledRun = run => ['completed', 'failed', 'cancelled', 'interrupted'].includes(run?.status);

export function createDrawWorkspace({ mount, api, events, notify = () => {}, onNavigate = () => {}, getStatus = () => null }) {
  let drawings = [], current = null, record = null, zoom = 'fit', active = false, unsubscribe = null, timer = 0, loads = 0, status = null, model = stored('blackice.next.draw.model') || 'default';
  // A drawing is revised by the model its conversation already uses, so no other model
  // has to take in that context unless one is picked here.
  let own = null, pick = null;
  const shownModel = () => record ? pick || own?.model || 'default' : model;
  // The request in progress: which run is drawing, and for which drawing (none yet for a new one).
  let work = null;

  const button = (text, props = {}) => el('button', { type: 'button', className: 'button', textContent: text, ...props });
  const list = el('div', { className: 'next-draw-list' });
  const newButton = button('New drawing', { onclick: () => { current = null; record = null; own = pick = null; state.textContent = ''; models(); render(); input.focus(); } });
  const title = el('h2', { className: 'next-draw-title' });
  const older = button('‹', { title: 'Previous revision', onclick: () => open(current, record.revision - 1) });
  const newer = button('›', { title: 'Next revision', onclick: () => open(current, record.revision + 1) });
  const revisionText = el('span', { className: 'next-draw-revision' });
  const zoomButton = button('Actual size', { onclick: () => { zoom = zoom === 'fit' ? 'actual' : 'fit'; render(); } });
  const sourceButton = button('Source', { onclick: () => { source.hidden = !source.hidden; render(); } });
  const save = el('a', { className: 'button next-draw-save', textContent: 'Save SVG' });
  const chatButton = button('Open chat', { onclick: () => onNavigate('chat', { conversationId: record.conversationId }) });
  const tools = el('div', { className: 'next-draw-tools' }, older, revisionText, newer, zoomButton, sourceButton, save, chatButton);
  const picture = el('img', { className: 'next-draw-picture', alt: '' });
  const empty = el('p', { className: 'next-draw-empty' });
  const source = el('textarea', { className: 'next-draw-source', hidden: true, spellcheck: false, ariaLabel: 'SVG source' });
  const saveSource = button('Save source as a new revision', { onclick: () => void commitSource() });
  const canvas = el('div', { className: 'next-draw-canvas' }, picture, empty);
  const input = el('textarea', { className: 'next-field next-draw-input', rows: 3, ariaLabel: 'What to draw or change' });
  const select = el('select', { id: 'next-draw-model' });
  const send = button('Draw', { className: 'button primary', onclick: () => void ask() });
  const stop = button('Stop', { onclick: () => void cancel() });
  const state = el('span', { className: 'next-draw-state', role: 'status' });
  // Templates supply the vocabulary: pick plain choices, read the wording they become.
  let template = null; const answers = new Map();
  const templateSelect = el('select', { className: 'next-field', ariaLabel: 'Prompt template' }, el('option', { value: '', textContent: 'No template' }));
  const guide = el('div', { className: 'next-draw-guide' });
  const preview = el('pre'), previewBox = el('details', { className: 'next-draw-preview' }, el('summary', { textContent: 'What will be sent' }), preview);
  const templates = el('div', { className: 'next-draw-templates' }, templateSelect, guide, previewBox);
  templateSelect.addEventListener('change', () => void chooseTemplate(templateSelect.value));
  input.addEventListener('input', () => compose());
  const composer = el('div', { className: 'next-draw-composer' }, templates, input, el('div', { className: 'next-draw-actions' }, el('div', {}, select), state, stop, send));
  input.addEventListener('keydown', event => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void ask(); } });
  mount.replaceChildren(el('div', { className: 'next-draw' },
    el('aside', { className: 'next-draw-rail' }, newButton, list),
    el('section', { className: 'next-draw-main' }, el('header', { className: 'next-draw-head' }, title, tools), canvas, source, saveSource, composer)));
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
    const mine = (result.templates || []).filter(item => item.title.startsWith('Draw:'));
    templateSelect.replaceChildren(el('option', { value: '', textContent: 'No template' }), ...mine.map(item => el('option', { value: item.id, textContent: item.title.slice(5).trim() })));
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
    preview.textContent = text || 'Type the subject to see the message.';
    return text;
  }

  function render() {
    list.replaceChildren(...drawings.map(item => {
      const row = button('', { className: 'next-draw-entry', ariaCurrent: String(item.id === current), onclick: () => void open(item.id) });
      row.append(el('strong', { textContent: item.title }), el('small', { textContent: `${item.revision} revision${item.revision === 1 ? '' : 's'} · ${new Date(item.updatedAt).toLocaleString()}` }));
      return row;
    }));
    const url = record ? safeSvgPreview(record.svg) : null;
    title.textContent = record ? record.document.title : 'New drawing';
    tools.hidden = !record;
    picture.hidden = !url;
    if (url) { if (picture.getAttribute('src') !== url) picture.src = url; picture.alt = record.document.summary || record.document.title; }
    picture.classList.toggle('actual', zoom === 'actual');
    empty.hidden = Boolean(url);
    empty.textContent = record ? 'This drawing cannot be shown. Its source is still available.' : work ? 'The drawing appears here as soon as the model saves it.' : 'Describe a picture below. The model draws it as SVG, looks at it, and keeps revising.';
    if (record) {
      revisionText.textContent = `${record.revision} / ${record.currentRevision}`;
      older.disabled = record.revision <= 1; newer.disabled = record.revision >= record.currentRevision;
      zoomButton.textContent = zoom === 'fit' ? 'Actual size' : 'Fit';
      save.href = url || ''; save.download = (record.document.title.replace(/[^\p{L}\p{N} _-]+/gu, '').trim() || 'drawing') + '.svg';
      if (source.dataset.of !== record.id + ':' + record.revision) { source.value = record.svg; source.dataset.of = record.id + ':' + record.revision; }
    } else source.hidden = true;
    sourceButton.textContent = source.hidden ? 'Source' : 'Hide source';
    saveSource.hidden = source.hidden || record?.document.kind !== 'svg';
    source.readOnly = record?.document.kind !== 'svg';
    canvas.hidden = !source.hidden;
    input.placeholder = record ? 'What should change?' : 'What should it draw?';
    send.textContent = record ? 'Revise' : 'Draw';
    templates.hidden = Boolean(record);
    previewBox.hidden = guide.hidden = !template;
    if (template && !record) input.placeholder = 'Subject: what should it draw?';
    send.disabled = Boolean(work);
    stop.hidden = !work?.runId;
  }

  async function refresh() {
    const result = await api('/api/visuals');
    drawings = result.drawings || [];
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
      record = loaded; models(); render();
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
    if (!typed || work) return;
    let wish = typed;
    try { if (!record) wish = compose(); } catch (error) { state.textContent = error.message; return; }
    work = { conversationId: record?.conversationId || null, artifactId: record?.id || null, runId: null, wish: typed };
    state.textContent = 'Starting…'; render();
    try {
      const runs = record ? (await api('/api/conversations/' + encodeURIComponent(record.conversationId))).runs : [];
      const task = record
        ? `Revise the saved drawing "${record.document.title}" (relay_visual artifact ${record.id}): read it, edit it, preview it, and keep revising until it looks right. Change requested: ${wish}`
        : `Draw this as a saved SVG drawing with relay_visual (document kind "svg"). Call describe first for the drawing method, then build, preview and keep revising until it looks right.\n\n${wish}`;
      const result = await submitChat({ api, runs, task, model: record ? pick || (own?.explicit ? own.model : undefined) : model,
        cwd: stored('blackice.next.cwd') || status?.cwd || '' });
      work.runId = result.run?.id || result.runId;
      work.conversationId ||= result.run?.taskId || result.run?.id;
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
    leave() { active = false; unsubscribe?.(); unsubscribe = null; clearTimeout(timer); picker.close?.({ restoreFocus: false }); },
    updateStatus(value) { if (value) { status = value; models(); } },
    destroy() { this.leave(); picker.destroy?.(); }
  };
}
