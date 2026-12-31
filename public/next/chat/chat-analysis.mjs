export function createChatAnalysisWorkspace({ mount, api, getConversationId, onOpenAnalysis = () => {}, notify = () => {} }) {
  const doc = mount.ownerDocument;
  const section = doc.createElement('section');
  section.className = 'next-visuals next-visuals-inline next-chat-analysis-inline';
  section.hidden = true;
  section.setAttribute('aria-label', 'Conversation analyses');
  mount.append(section);

  let owner = null;
  let generation = 0;
  let disposed = false;

  const el = (tag, text, parent = section) => {
    const node = doc.createElement(tag);
    if (text !== undefined) node.textContent = text;
    parent.append(node);
    return node;
  };

  function render(items) {
    const expanded = new Set(
      [...section.querySelectorAll('details[data-analysis-id]')]
        .filter(node => node.open)
        .map(node => node.dataset.analysisId)
    );
    section.replaceChildren();
    if (!items.length) {
      section.hidden = true;
      return;
    }
    for (const item of items) {
      const card = el('article', undefined, section);
      card.className = 'visual-artifact-card next-chat-analysis-card';
      card.setAttribute('aria-label', item.title || 'Analysis');

      const disclosure = el('details', undefined, card);
      disclosure.className = 'visual-artifact-disclosure next-chat-analysis-disclosure';
      disclosure.dataset.analysisId = item.id;
      if (expanded.has(item.id)) disclosure.open = true;

      const metaBits = [
        item.revision != null ? `rev ${item.revision}` : '',
        item.items ? `${item.items} ${item.items === 1 ? 'item' : 'items'}` : '',
        item.methods ? `${item.methods} ${item.methods === 1 ? 'method' : 'methods'}` : '',
        item.sources ? `${item.sources} ${item.sources === 1 ? 'source' : 'sources'}` : '',
      ].filter(Boolean);
      const summary = el(
        'summary',
        `Analysis · ${item.title || 'Untitled analysis'}${metaBits.length ? ' · ' + metaBits.join(' · ') : ''}`,
        disclosure
      );
      summary.className = 'visual-artifact-summary';

      const body = el('div', undefined, disclosure);
      body.className = 'visual-artifact-body';
      if (item.bluf) el('p', item.bluf, body).className = 'next-help';
      else el('p', 'Saved in the Analysis tab and persists across chats.', body).className = 'next-help';
      const openBtn = el('button', 'Open in Analysis', body);
      openBtn.type = 'button';
      openBtn.onclick = () => onOpenAnalysis(item.id);
    }
    section.hidden = false;
  }

  async function refresh() {
    if (disposed) return;
    const selected = getConversationId();
    if (selected !== owner) {
      owner = selected;
      generation++;
      section.replaceChildren();
      section.hidden = true;
    }
    if (!owner || owner === 'new') {
      section.replaceChildren();
      section.hidden = true;
      return;
    }
    const token = ++generation;
    const selectedOwner = owner;
    try {
      const listed = await api('/api/analysis');
      if (disposed || token !== generation || selectedOwner !== owner) return;
      const workspaces = Array.isArray(listed?.workspaces) ? listed.workspaces : [];
      const mine = workspaces.filter(item => item && item.owner === selectedOwner);
      render(mine);
    } catch (error) {
      if (token === generation) notify(error.message);
    }
  }

  return {
    refresh,
    onEvent(event) {
      if (event?.type === 'analysis.updated' && owner && owner !== 'new') void refresh();
    },
    cancel() {
      generation++;
      owner = null;
      section.replaceChildren();
      section.hidden = true;
    },
    destroy() {
      disposed = true;
      generation++;
      section.remove();
    },
  };
}
