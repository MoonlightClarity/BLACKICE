import test from 'node:test';
import assert from 'node:assert/strict';
import { MCP_TOOL, validateMcpArguments } from '../lib/mcp-tools.mjs';
import { ANALYSIS_TOOL } from '../lib/analysis-tool.mjs';
import { createChatAnalysisWorkspace } from '../public/next/chat/chat-analysis.mjs';

test('relay_mcp tools action accepts boolean refresh and rejects non-boolean refresh', () => {
  assert.equal(MCP_TOOL.inputSchema.properties.refresh.type, 'boolean');
  const valid = validateMcpArguments({ action: 'tools', connectionId: 'flashbang', refresh: true });
  assert.equal(valid.refresh, true);
  assert.throws(
    () => validateMcpArguments({ action: 'tools', connectionId: 'flashbang', refresh: 'yes' }),
    /Tool refresh must be Boolean/
  );
  assert.throws(
    () => validateMcpArguments({ action: 'connections', refresh: true }),
    /Unsupported fields for connections/
  );
});

test('relay_analysis description states assessments persist on disk across chats', () => {
  assert.match(ANALYSIS_TOOL.description, /persist on disk across chats/i);
});

function makeMiniDom() {
  const makeNode = tag => {
    const attrs = new Map();
    const node = {
      tagName: String(tag).toUpperCase(),
      className: '',
      hidden: false,
      open: false,
      textContent: '',
      dataset: {},
      children: [],
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      append(...kids) { this.children.push(...kids); },
      replaceChildren(...kids) { this.children = [...kids]; },
      remove() {},
      querySelectorAll(sel) {
        const out = [];
        const walk = cur => {
          for (const child of cur.children || []) {
            if (sel === 'details[data-analysis-id]' && child.tagName === 'DETAILS' && child.dataset.analysisId) out.push(child);
            walk(child);
          }
        };
        walk(this);
        return out;
      },
    };
    return node;
  };
  const doc = { createElement: tag => makeNode(tag) };
  const mount = makeNode('div');
  mount.ownerDocument = doc;
  return { doc, mount };
}

test('createChatAnalysisWorkspace renders owned analyses collapsed by default and opens in Analysis tab', async () => {
  const { mount } = makeMiniDom();
  let openedId = null;
  const ws = createChatAnalysisWorkspace({
    mount,
    api: async () => ({
      workspaces: [
        { id: 'a1', title: 'Rome wedge diagnosis', owner: 'conv-1', revision: 4, items: 6, methods: 1, sources: 2, bluf: 'Fill geometry fault.' },
        { id: 'a2', title: 'Other chat analysis', owner: 'conv-2', revision: 2, items: 3, methods: 0, sources: 0 },
      ],
    }),
    getConversationId: () => 'conv-1',
    onOpenAnalysis: id => { openedId = id; },
  });

  await ws.refresh();
  const section = mount.children[0];
  assert.equal(section.hidden, false);
  assert.equal(section.children.length, 1);

  const card = section.children[0];
  const details = card.children[0];
  assert.equal(details.tagName, 'DETAILS');
  assert.equal(details.open, false, 'Analysis card in Chat must start collapsed');

  const summary = details.children[0];
  assert.match(summary.textContent, /Analysis · Rome wedge diagnosis · rev 4/);

  const body = details.children[1];
  const openBtn = body.children.find(el => el.tagName === 'BUTTON');
  assert.equal(openBtn.textContent, 'Open in Analysis');
  openBtn.onclick();
  assert.equal(openedId, 'a1');
});
