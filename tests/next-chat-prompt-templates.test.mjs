import test from 'node:test';
import assert from 'node:assert/strict';
import { planningDOM } from './fixture-planning-dom.mjs';
import { createPromptTemplates, promptPreviewText } from '../public/next/chat/prompt-templates.mjs';
import { createChatWorkspace } from '../public/next/chat/chat.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));
const until = async read => { for (let i = 0; i < 120; i++) { if (read()) return; await tick(); } throw Error('Prompt picker did not settle.'); };
function chatDOM(t) {
  const dom = planningDOM(t);
  const prototype = Object.getPrototypeOf(dom.mount), append = prototype.append;
  const type = Object.getOwnPropertyDescriptor(prototype, 'type');
  Object.defineProperties(prototype, {
    childNodes: { get() { return this.children; } },
    lastChild: { get() { return this.children.at(-1) || null; } },
    type: { get: type.get, set(value) { this.setAttribute('type', value); } },
  });
  prototype.append = function (...items) { for (const item of items) append.call(this, ...(item.tagName === '#FRAGMENT' ? [...item.children] : [item])); };
  prototype.replaceChildren = function (...items) { for (const child of [...this.children]) child.remove(); this.rawText = ''; this.append(...items); };
  prototype.showModal = function () { this.open = true; };
  prototype.close = function () { this.open = false; };
  prototype.scrollIntoView = function () {};
  dom.document.createDocumentFragment = () => dom.element('#fragment');
  return dom;
}


const outline = {
  id: 'builtin_task', title: 'Clear task', description: 'A goal, useful context and a clear result.',
  builtin: true, revision: 1, deleted: false,
  fields: [{ key: 'task', label: 'Task', required: true }, { key: 'context', label: 'Context', required: false }],
  sections: [
    { id: 'goal', title: 'Goal', content: '{{task}}', level: 0 },
    { id: 'context', title: 'Context', content: '{{context}}', level: 0 },
  ],
};
const detail = { id: 'builtin_task', title: 'Clear task', description: 'A goal, useful context and a clear result.', builtin: true, revision: 1, deleted: false, sections: outline.sections };
const expectedText = '## Goal\n\n{{task}}\n\n## Context\n\n{{context}}';

test('promptPreviewText formats outline sections with the server heading levels and keeps placeholders', () => {
  assert.equal(promptPreviewText(detail), expectedText);
  assert.equal(promptPreviewText({ sections: [{ title: 'Top', content: 'Body', level: 0 }, { title: 'Child', content: '', level: 1 }] }), '## Top\n\nBody\n\n### Child');
  assert.equal(promptPreviewText(null), '');
});

test('composer prompt picker loads saved templates, shows preview text, and inserts without sending', async t => {
  const dom = planningDOM(t);
  const input = dom.element('textarea');
  const calls = [], insertions = [];
  const api = async (route, method = 'GET') => {
    calls.push({ route, method });
    if (route === '/api/prompts') return { templates: [outline], status: { healthy: true, count: 1 } };
    if (route === '/api/prompts/builtin_task') return { template: detail };
    throw Error('Unexpected fixture call ' + route);
  };
  const ui = createPromptTemplates({ mount: dom.mount, api, onInsert: text => { insertions.push(text); input.value = text; } });
  t.after(() => ui.destroy());
  ui.enter();
  await until(() => !dom.$('#next-chat-prompt-toggle').disabled);
  assert.equal(dom.$('#next-chat-prompt-toggle').textContent, 'Prompt templates (1)');
  await dom.click('#next-chat-prompt-toggle');
  assert.equal(dom.$('#next-chat-prompt-panel').hidden, false);
  assert.match(dom.$('.next-prompt-template').textContent, /Clear task · Built-in/);
  await dom.click('#next-chat-prompt-template-builtin_task');
  await until(() => dom.$('#next-chat-prompt-insert'));
  assert.equal(dom.$('#next-chat-prompt-text').textContent, expectedText);
  assert.match(dom.$('#next-chat-prompt-preview').textContent, /Fields: Task \(required\), Context/);
  assert.match(dom.$('#next-chat-prompt-preview').textContent, /nothing is sent until you press Send/i);
  assert.equal(insertions.length, 0, 'previewing never inserts or sends');
  await dom.click('#next-chat-prompt-insert');
  await until(() => insertions.length === 1);
  assert.equal(input.value, expectedText);
  assert.equal(dom.$('#next-chat-prompt-panel').hidden, true);
  assert.match(dom.$('#next-chat-prompt-status').textContent, /Template inserted into the message box/);
  assert.equal(calls.some(call => call.method !== 'GET'), false, 'inserting a template never sends a request');
  assert.deepEqual(calls.map(call => call.route), ['/api/prompts', '/api/prompts/builtin_task']);
});

test('composer prompt picker explains an empty library and recovers from a load failure', async t => {
  const dom = planningDOM(t);
  let fail = true, calls = 0;
  const api = async route => {
    assert.equal(route, '/api/prompts');
    calls++;
    if (fail) throw Error('Saved prompts could not be read.');
    return { templates: [] };
  };
  const ui = createPromptTemplates({ mount: dom.mount, api, onInsert: () => assert.fail('Nothing to insert') });
  t.after(() => ui.destroy());
  ui.enter();
  await until(() => /unavailable/i.test(dom.$('#next-chat-prompt-status').textContent));
  assert.match(dom.$('#next-chat-prompt-status').textContent, /Saved prompts could not be read/);
  assert.equal(dom.$('#next-chat-prompt-toggle').disabled, true);
  assert.equal(dom.$('#next-chat-prompt-panel').hidden, true);
  assert.equal(dom.$('#next-chat-prompt-retry').hidden, false);
  fail = false;
  await dom.click('#next-chat-prompt-retry');
  await until(() => /No saved prompt templates/i.test(dom.$('#next-chat-prompt-status').textContent));
  assert.equal(dom.$('#next-chat-prompt-toggle').disabled, true);
  assert.equal(dom.$('#next-chat-prompt-retry').hidden, true);
  assert.equal(dom.$('#next-chat-prompt-panel').hidden, true);
  assert.equal(calls, 2);
});

test('template detail failure appears in the preview and cannot insert stale text', async t => {
  const dom = planningDOM(t);
  const api = async route => {
    if (route === '/api/prompts') return { templates: [outline] };
    if (route === '/api/prompts/builtin_task') throw Error('Prompt not found.');
    throw Error('Unexpected fixture call ' + route);
  };
  const ui = createPromptTemplates({ mount: dom.mount, api, onInsert: () => assert.fail('Failed template must not insert') });
  t.after(() => ui.destroy());
  ui.enter();
  await until(() => !dom.$('#next-chat-prompt-toggle').disabled);
  await dom.click('#next-chat-prompt-toggle');
  await dom.click('#next-chat-prompt-template-builtin_task');
  await until(() => /could not be loaded/i.test(dom.$('#next-chat-prompt-preview').textContent));
  assert.match(dom.$('#next-chat-prompt-preview').textContent, /Prompt not found/);
  assert.equal(dom.$('#next-chat-prompt-insert'), null);
});

test('chat workspace composer inserts a chosen template into its textarea draft without sending', async t => {
  const dom = chatDOM(t);
  const oldStorage = globalThis.localStorage;
  const storage = new Map();
  globalThis.localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)), removeItem: key => storage.delete(key) };
  const calls = [];
  const status = { connected: true, authenticated: true, cwd: 'C:\\fixture', defaultModel: 'fixture', models: [{ id: 'fixture', model: 'fixture', available: true }] };
  const api = async (route, method = 'GET', body) => {
    calls.push({ route, method, body });
    if (route.startsWith('/api/conversations?')) return { conversations: [], folderOrganization: { healthy: true, revision: 1, autoEnabled: false, folders: [], assignments: [] } };
    if (route === '/api/attachments') return [];
    if (route === '/api/inbox') return { status: { count: 0, pending: 0, active: 0, completed: 0, failed: 0, paused: false, pauseReason: null }, settings: {}, items: [] };
    if (route === '/api/prompts') return { templates: [outline] };
    if (route === '/api/prompts/builtin_task') return { template: detail };
    throw Error('Unexpected fixture call ' + route);
  };
  const workspace = createChatWorkspace({ mount: dom.mount, api, events: { subscribe: () => () => {} }, getStatus: () => status });
  t.after(() => {
    workspace.destroy();
    if (oldStorage === undefined) delete globalThis.localStorage; else globalThis.localStorage = oldStorage;
  });
  workspace.enter();
  await until(() => !dom.$('#next-chat-prompt-toggle').disabled);
  await dom.click('#next-chat-prompt-toggle');
  await dom.click('#next-chat-prompt-template-builtin_task');
  await until(() => dom.$('#next-chat-prompt-insert'));
  await dom.click('#next-chat-prompt-insert');
  await until(() => dom.$('#next-chat-input').value === expectedText);
  assert.equal(dom.$('#next-chat-prompt-panel').hidden, true);
  assert.equal(calls.some(call => call.method === 'POST' || /\/api\/(runs|workflows)$/.test(call.route)), false, 'chat draft insertion never sends');
  assert.equal(workspace.getState().selected, 'new');
});
