// The Analysis tab: the user and the agent edit the same outline, methods and
// sources. Saved changes from either side appear here as they happen.
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(child => child !== null && child !== undefined));
  return node;
};
const parentOf = address => { const parts = address.slice(2).split('.'); parts.pop(); return parts.length ? 'O ' + parts.join('.') : undefined; };
const lastOf = address => Number(address.split('.').pop().replace('O ', ''));

export function createAnalysisWorkspace({ mount, api, events, notify = () => {}, onNavigate = () => {} }) {
  let view = null, list = [], selected = null, side = 'methods', stale = false, focusAfter = null, sourcePage = null, showing = false, latest = 0;

  const picker = el('select', { className: 'next-field', title: 'Workspace', id: 'next-analysis-picker' });
  const titleInput = el('input', { className: 'next-field next-analysis-title', id: 'next-analysis-title', ariaLabel: 'Workspace title', maxLength: 200 });
  const newButton = el('button', { type: 'button', id: 'next-analysis-new', textContent: 'New' });
  const askButton = el('button', { type: 'button', className: 'next-primary', id: 'next-analysis-ask', textContent: 'Ask in chat' });
  const pictureButton = el('button', { type: 'button', id: 'next-analysis-picture', textContent: 'Picture' });
  const sees = el('input', { type: 'checkbox', id: 'next-analysis-sees' });
  const outline = el('div', { className: 'next-analysis-outline' });
  const addTop = el('button', { type: 'button', id: 'next-analysis-add', textContent: 'Add item' });
  const picture = el('div', { className: 'next-analysis-picture', hidden: true });
  const sideBody = el('div', { className: 'next-analysis-side-body' });
  const sideTab = (name, label) => el('button', { type: 'button', textContent: label, onclick: () => { side = name; drawSide(); } });
  const methodsTab = sideTab('methods', 'Methods'), sourcesTab = sideTab('sources', 'Sources');
  const empty = el('p', { className: 'next-help', textContent: 'Start a workspace to lay out what you know and analyze it. A chat that mentions the Analysis workspace can work in it too.' });
  const columns = el('div', { className: 'next-analysis-columns' },
    el('section', { className: 'next-card next-analysis-main' }, el('h2', { textContent: 'Outline' }), outline, picture, addTop),
    el('section', { className: 'next-card next-analysis-side' }, el('div', { className: 'next-row' }, methodsTab, sourcesTab), sideBody));
  mount.replaceChildren(el('div', { className: 'next-analysis' },
    el('div', { className: 'next-analysis-bar' }, picker, titleInput, newButton, pictureButton,
      el('label', { className: 'next-analysis-sees' }, sees, ' Model can see the picture'), askButton),
    empty, columns));

  const fail = error => notify(error.message || String(error), true);
  const op = async value => {
    try { const result = await api('/api/analysis/' + view.id + '/ops', 'POST', value); await load(view.id); return result; }
    catch (error) { fail(error); await load(view.id, true); return null; }
  };

  async function load(id, force = false) {
    const turn = ++latest;
    try {
      list = (await api('/api/analysis')).workspaces;
      const wanted = list.find(item => item.id === id)?.id || list[0]?.id;
      const next = wanted ? await api('/api/analysis/' + wanted) : null;
      if (turn !== latest) return;
      // The saved-change event and this reply often carry the same revision; drawing twice would drop focus.
      if (!force && next && next.id === view?.id && next.revision === view.revision) return;
      if (next?.id !== view?.id) { selected = null; sourcePage = null; }
      view = next; draw();
    } catch (error) { fail(error); }
  }

  async function addItem(under, position) {
    // Claim the focus target before any redraw: an added item takes the next free position.
    const siblings = view.outline.filter(item => parentOf(item.address) === under).length;
    focusAfter = (under ? under + '.' : 'O ') + Math.min(position ?? siblings + 1, siblings + 1);
    if (!await op({ op: 'add', title: 'New item', under, position })) focusAfter = null;
  }

  function row(item) {
    const index = lastOf(item.address), parent = parentOf(item.address);
    const move = (under, position) => op({ op: 'move', address: item.address, under, position });
    const indent = () => index > 1 && move(item.address.replace(/\d+$/, String(index - 1)), undefined);
    const outdent = () => parent && move(parentOf(parent), lastOf(parent) + 1);
    const title = el('input', { className: 'next-analysis-item-title', value: item.title, maxLength: 500, ariaLabel: item.address + ' title' });
    title.onchange = () => title.value.trim() && op({ op: 'edit', address: item.address, title: title.value });
    title.onfocus = () => { selected = item.address; };
    title.onkeydown = event => {
      if (event.key === 'Enter') { event.preventDefault(); addItem(parent, index + 1); }
      else if (event.key === 'Tab' && !event.shiftKey && index > 1) { event.preventDefault(); indent(); }
      else if (event.key === 'Tab' && event.shiftKey && parent) { event.preventDefault(); outdent(); }
    };
    const note = el('textarea', { className: 'next-analysis-note', value: item.note, rows: Math.min(6, Math.max(1, Math.ceil(item.note.length / 80))), placeholder: 'Note', ariaLabel: item.address + ' note' });
    note.onchange = () => op({ op: 'edit', address: item.address, note: note.value });
    note.onfocus = () => { selected = item.address; };
    const button = (label, help, action, disabled = false) => el('button', { type: 'button', textContent: label, title: help, ariaLabel: help + ' ' + item.address, onclick: action, disabled });
    const node = el('div', { className: 'next-analysis-item' },
      el('span', { className: 'next-analysis-address', textContent: item.address.slice(2) }),
      el('div', { className: 'next-analysis-text' }, title, note),
      el('div', { className: 'next-analysis-actions' },
        button('+', 'Add child to', () => addItem(item.address)),
        button('↑', 'Move up', () => move(parent, index - 1), index === 1),
        button('↓', 'Move down', () => move(parent, index + 1)),
        button('←', 'Outdent', outdent, !parent),
        button('→', 'Indent', indent, index === 1),
        button('×', 'Remove', () => (item.children ? confirm(`Remove ${item.address} and the items under it?`) : true) && op({ op: 'remove', address: item.address }))));
    node.style.marginLeft = item.depth * 22 + 'px';
    if (focusAfter === item.address) queueMicrotask(() => { title.focus(); title.select(); focusAfter = null; });
    return node;
  }

  function drawOutline() {
    outline.replaceChildren(...view.outline.map(row));
    if (!view.outline.length) outline.append(el('p', { className: 'next-help', textContent: 'Nothing here yet. Add what you observe; Enter adds another item and Tab nests it.' }));
  }

  function drawMethods() {
    const search = el('input', { className: 'next-field', type: 'search', placeholder: 'Search the method catalog', id: 'next-analysis-method-search' });
    const results = el('div', { className: 'next-analysis-results' });
    let turn = 0;
    search.oninput = async () => {
      const mine = ++turn;
      if (!search.value.trim()) { results.replaceChildren(); return; }
      try {
        const found = await api('/api/analysis/' + view.id + '/methods?q=' + encodeURIComponent(search.value));
        if (mine !== turn) return;
        results.replaceChildren(...found.methods.slice(0, 12).map(method => el('button', { type: 'button', className: 'next-analysis-result', title: method.description,
          textContent: method.name, onclick: () => op({ op: 'method_add', methodId: method.id, under: view.outline.some(item => item.address === selected) ? selected : undefined }) })));
      } catch (error) { fail(error); }
    };
    const runs = view.methods.map(run => el('article', { className: 'next-analysis-run' },
      el('div', { className: 'next-row' }, el('strong', { textContent: `${run.method} ${run.name}` }), run.about ? el('span', { className: 'next-help', textContent: 'about ' + run.about }) : null,
        el('button', { type: 'button', textContent: '×', title: 'Remove method', onclick: () => confirm(`Remove ${run.name} and its answers?`) && op({ op: 'method_remove', method: run.method }) })),
      ...run.steps.map(step => {
        const answer = el('textarea', { className: 'next-field', rows: step.response ? 4 : 2, value: step.response, ariaLabel: `${run.method} step ${step.step}` });
        answer.onchange = () => op({ op: 'method_respond', method: run.method, step: step.step, note: answer.value });
        return el('div', {}, el('div', { className: 'next-analysis-step', textContent: `${step.step}. ${step.title}` }),
          step.instructions ? el('div', { className: 'next-help', textContent: step.instructions }) : null, answer);
      })));
    sideBody.replaceChildren(search, results, ...runs, ...(runs.length ? [] : [el('p', { className: 'next-help', textContent: 'Methods ask what the outline means. Search 581 of them.' })]));
  }

  function drawSources() {
    const file = el('input', { type: 'file', accept: '.pdf,.txt,.md,application/pdf,text/plain', id: 'next-analysis-file' });
    const paste = el('textarea', { className: 'next-field', rows: 4, placeholder: 'Or paste source text here', id: 'next-analysis-paste' });
    const add = async payload => {
      try { await api('/api/analysis/' + view.id + '/sources', 'POST', payload, { deadlineMs: 300000 }); await load(view.id); }
      catch (error) { fail(error); }
    };
    file.onchange = async () => {
      const chosen = file.files[0];
      if (!chosen) return;
      if (!/\.pdf$/i.test(chosen.name)) return add({ name: chosen.name, text: await chosen.text() });
      const reader = new FileReader();
      reader.onload = () => add({ name: chosen.name, pdfBase64: String(reader.result).split(',')[1] });
      reader.readAsDataURL(chosen);
    };
    const addText = el('button', { type: 'button', textContent: 'Add text', id: 'next-analysis-add-text', onclick: () => paste.value.trim() && add({ name: paste.value.trim().split('\n')[0].slice(0, 80), text: paste.value }) });
    const page = el('pre', { className: 'next-analysis-page' });
    const open = async (source, number) => {
      try {
        const read = await api(`/api/analysis/${view.id}/sources/${source.slice(2)}/${number}`);
        sourcePage = { source, number };
        const step = (label, to) => el('button', { type: 'button', textContent: label, disabled: to < 1 || to > read.pages, onclick: () => open(source, to) });
        page.replaceChildren(el('div', { className: 'next-row' }, step('‹', number - 1), el('span', { textContent: `${source} P ${number} of ${read.pages}` }), step('›', number + 1)), el('div', { textContent: read.text }));
      } catch (error) { fail(error); }
    };
    sideBody.replaceChildren(file, paste, addText, ...view.sources.map(source => el('div', { className: 'next-row' },
      el('button', { type: 'button', className: 'next-analysis-result', textContent: `${source.source} ${source.name} (${source.pages} p.)`, onclick: () => open(source.source, 1) }),
      el('button', { type: 'button', textContent: '×', title: 'Remove source', onclick: () => confirm(`Remove ${source.name}?`) && op({ op: 'source_remove', source: source.source }) }))), page);
    if (sourcePage && view.sources.some(source => source.source === sourcePage.source)) open(sourcePage.source, sourcePage.number);
  }

  function drawSide() {
    methodsTab.setAttribute('aria-pressed', String(side === 'methods'));
    sourcesTab.setAttribute('aria-pressed', String(side === 'sources'));
    if (view) side === 'methods' ? drawMethods() : drawSources();
  }

  async function drawPicture() {
    picture.hidden = !showing; outline.hidden = showing; addTop.hidden = showing;
    pictureButton.textContent = showing ? 'Edit outline' : 'Picture';
    if (!showing || !view) return;
    try {
      const drawn = await api('/api/analysis/' + view.id + '/picture');
      picture.replaceChildren(el('img', { alt: 'Picture of the outline and methods', src: 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(drawn.svg) }));
    } catch (error) { fail(error); }
  }

  function draw() {
    stale = false;
    empty.hidden = Boolean(view); columns.hidden = !view;
    for (const control of [titleInput, pictureButton, askButton, sees]) control.disabled = !view;
    picker.replaceChildren(...list.map(item => el('option', { value: item.id, textContent: item.title, selected: item.id === view?.id })));
    picker.hidden = list.length < 2;
    titleInput.value = view?.title || '';
    sees.checked = view?.picture === true;
    if (!view) return;
    drawOutline(); drawSide(); drawPicture();
  }

  picker.onchange = () => load(picker.value);
  titleInput.onchange = () => titleInput.value.trim() && op({ op: 'rename', title: titleInput.value });
  sees.onchange = () => op({ op: 'settings', picture: sees.checked });
  newButton.onclick = async () => { try { const made = await api('/api/analysis', 'POST', { title: 'Untitled analysis' }); await load(made.id); titleInput.focus(); titleInput.select(); } catch (error) { fail(error); } };
  addTop.onclick = () => addItem(undefined);
  pictureButton.onclick = () => { showing = !showing; drawPicture(); };
  askButton.onclick = () => onNavigate('chat', { draftText: `In the Analysis workspace "${view.title}": ` });
  // Redrawing under the cursor would discard what is being typed, so wait for focus to leave.
  const typing = () => mount.contains(document.activeElement) && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName) && !['file', 'checkbox'].includes(document.activeElement.type);
  mount.addEventListener('focusout', () => setTimeout(() => { if (stale && !typing()) load(view?.id); }, 0));
  events.subscribe(receipt => {
    if (receipt.type !== 'analysis.updated' && receipt.type !== 'connection.reconnected') return;
    const change = receipt.data || receipt;
    if (change.id === view?.id && change.revision === view?.revision && !change.removed) return;
    // Another workspace changing must not pull the view away from the one being opened or edited.
    if (view && change.id && change.id !== view.id) return;
    if (typing()) stale = true; else if (!mount.hidden) load(view?.id); else stale = true;
  });

  return { enter: () => load(view?.id), leave: () => {} };
}
