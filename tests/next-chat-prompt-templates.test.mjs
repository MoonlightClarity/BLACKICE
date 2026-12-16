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

// The picker opens above the composer, outside the message box form controls, so
// the tests look it up from the document rather than from the composer mount.
const find = (dom, selector) => dom.document.querySelector(selector);
const click = async (dom, selector) => {
  const target = find(dom, selector);
  if (!target) throw new Error('Missing test control: ' + selector);
  return target.dispatch('click', {}, true);
};
const press = async (dom, selector, key) => {
  const target = typeof selector === 'string' ? find(dom, selector) : selector;
  if (!target) throw new Error('Missing test control: ' + selector);
  return target.dispatch('keydown', { key }, true);
};
const setValue = async (dom, selector, value) => {
  const target = find(dom, selector);
  if (!target) throw new Error('Missing test control: ' + selector);
  target.value = value;
  await target.dispatch('input', {}, true);
  return target;
};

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
const mine = { id: 'mine-1', title: 'Shopping', description: 'Saved from a chat message.', builtin: false, revision: 3, sections: [{ id: 'body', title: '', content: 'Remember the milk', level: 0 }] };

test('promptPreviewText formats outline sections with the server heading levels and keeps placeholders', () => {
  assert.equal(promptPreviewText(detail), expectedText);
  assert.equal(promptPreviewText({ sections: [{ title: 'Top', content: 'Body', level: 0 }, { title: 'Child', content: '', level: 1 }] }), '## Top\n\nBody\n\n### Child');
  assert.equal(promptPreviewText(null), '');
});

test('composer prompt picker loads saved templates, shows preview text, and inserts without sending', async t => {
  const dom = planningDOM(t);
  const input = dom.element('textarea');
  dom.mount.append(input);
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
  await until(() => !find(dom, '#next-chat-prompt-toggle').disabled);
  assert.equal(find(dom, '#next-chat-prompt-toggle').textContent, 'Prompt templates (1)');
  await click(dom, '#next-chat-prompt-toggle');
  assert.equal(find(dom, '#next-chat-prompt-panel').hidden, false);
  assert.equal(dom.mount.classList.contains('next-chat-picker-open'), true);
  assert.match(find(dom, '.next-prompt-template').textContent, /Clear task · Built-in/);
  assert.equal(find(dom, '#next-chat-prompt-template-builtin_task').getAttribute('aria-pressed'), 'false');
  await click(dom, '#next-chat-prompt-template-builtin_task');
  await until(() => find(dom, '#next-chat-prompt-insert'));
  assert.equal(find(dom, '#next-chat-prompt-template-builtin_task').getAttribute('aria-pressed'), 'true');
  assert.equal(find(dom, '#next-chat-prompt-text').textContent, expectedText);
  assert.match(find(dom, '#next-chat-prompt-preview').textContent, /Fields: Task \(required\), Context/);
  assert.match(find(dom, '#next-chat-prompt-preview').textContent, /Inserting only fills the message box; nothing is sent until you press Send\./);
  assert.equal(insertions.length, 0, 'previewing never inserts or sends');
  await click(dom, '#next-chat-prompt-insert');
  await until(() => insertions.length === 1);
  assert.equal(input.value, expectedText);
  assert.equal(find(dom, '#next-chat-prompt-panel').hidden, true);
  assert.equal(dom.mount.classList.contains('next-chat-picker-open'), false);
  assert.match(find(dom, '#next-chat-prompt-status').textContent, /Template inserted into the message box/);
  assert.equal(calls.some(call => call.method !== 'GET'), false, 'inserting a template never sends a request');
  assert.deepEqual(calls.map(call => call.route), ['/api/prompts', '/api/prompts/builtin_task']);
});

test('prompt picker supports keyboard selection, Escape and the Close button', async t => {
  const dom = planningDOM(t);
  const api = async (route, method = 'GET') => {
    if (route === '/api/prompts') return { templates: [outline, mine] };
    if (route === '/api/prompts/builtin_task') return { template: detail };
    if (route === '/api/prompts/mine-1') return { template: mine };
    throw Error('Unexpected fixture call ' + route);
  };
  const ui = createPromptTemplates({ mount: dom.mount, api, onInsert: () => {} });
  t.after(() => ui.destroy());
  ui.enter();
  await until(() => !find(dom, '#next-chat-prompt-toggle').disabled);
  await click(dom, '#next-chat-prompt-toggle');
  await press(dom, '#next-chat-prompt-template-builtin_task', 'Enter');
  await until(() => find(dom, '#next-chat-prompt-insert'));
  assert.equal(find(dom, '#next-chat-prompt-template-builtin_task').getAttribute('aria-pressed'), 'true');
  assert.equal(find(dom, '#next-chat-prompt-text').textContent, expectedText);
  await press(dom, '#next-chat-prompt-template-mine-1', ' ');
  await until(() => find(dom, '#next-chat-prompt-text')?.textContent === 'Remember the milk');
  assert.match(find(dom, '#next-chat-prompt-template-mine-1').textContent, /Shopping · Yours/);
  assert.equal(find(dom, '#next-chat-prompt-template-mine-1').getAttribute('aria-pressed'), 'true');
  await press(dom, '#next-chat-prompt-template-mine-1', 'Escape');
  assert.equal(find(dom, '#next-chat-prompt-panel').hidden, true);
  assert.equal(dom.document.activeElement, find(dom, '#next-chat-prompt-toggle'));
  await click(dom, '#next-chat-prompt-toggle');
  assert.equal(find(dom, '#next-chat-prompt-panel').hidden, false);
  await click(dom, '#next-chat-prompt-close');
  assert.equal(find(dom, '#next-chat-prompt-panel').hidden, true);
  assert.equal(dom.document.activeElement, find(dom, '#next-chat-prompt-toggle'));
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
  await until(() => /unavailable/i.test(find(dom, '#next-chat-prompt-status').textContent));
  assert.match(find(dom, '#next-chat-prompt-status').textContent, /Saved prompts could not be read/);
  assert.equal(find(dom, '#next-chat-prompt-toggle').disabled, true);
  assert.equal(find(dom, '#next-chat-prompt-panel').hidden, true);
  assert.equal(find(dom, '#next-chat-prompt-retry').hidden, false);
  fail = false;
  await click(dom, '#next-chat-prompt-retry');
  await until(() => /No saved prompt templates/i.test(find(dom, '#next-chat-prompt-status').textContent));
  assert.equal(find(dom, '#next-chat-prompt-toggle').disabled, false);
  assert.equal(find(dom, '#next-chat-prompt-retry').hidden, true);
  assert.equal(find(dom, '#next-chat-prompt-panel').hidden, true);
  await click(dom, '#next-chat-prompt-toggle');
  assert.equal(find(dom, '#next-chat-prompt-panel').hidden, false);
  assert.match(find(dom, '#next-chat-prompt-list').textContent, /No saved prompt templates yet/);
  assert.equal(find(dom, '#next-chat-prompt-insert'), null);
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
  await until(() => !find(dom, '#next-chat-prompt-toggle').disabled);
  await click(dom, '#next-chat-prompt-toggle');
  await click(dom, '#next-chat-prompt-template-builtin_task');
  await until(() => /could not be loaded/i.test(find(dom, '#next-chat-prompt-preview').textContent));
  assert.match(find(dom, '#next-chat-prompt-preview').textContent, /Prompt not found/);
  assert.equal(find(dom, '#next-chat-prompt-insert'), null);
});

test('the creator opens its own form without the picker and saves the message box text', async t => {
  const dom = planningDOM(t);
  const input = dom.element('textarea');
  dom.mount.append(input);
  input.value = 'Remember the milk';
  const calls = [];
  const api = async (route, method = 'GET', body) => {
    calls.push({ route, method, body });
    if (route === '/api/prompts') return { templates: [outline] };
    if (route === '/api/prompts/save' && method === 'POST') return { template: { id: 'mine-1', title: body.template.title, revision: 1 } };
    throw Error('Unexpected fixture call ' + route);
  };
  const ui = createPromptTemplates({ mount: dom.mount, api, onInsert: () => {} });
  t.after(() => ui.destroy());
  ui.enter();
  await until(() => !find(dom, '#next-chat-prompt-toggle').disabled);
  assert.equal(find(dom, '#next-chat-prompt-panel').hidden, true);
  await click(dom, '#next-chat-prompt-create-toggle');
  const creator = find(dom, '#next-chat-prompt-creator');
  assert.equal(creator.hidden, false);
  assert.equal(find(dom, '#next-chat-prompt-panel').hidden, true);
  assert.equal(find(dom, '#next-chat-prompt-panel').contains(creator), false);
  assert.equal(creator.contains(find(dom, '#next-chat-prompt-panel')), false);
  assert.equal(find(dom, '#next-chat-prompt-toggle').getAttribute('aria-expanded'), 'false');
  assert.equal(find(dom, '#next-chat-prompt-create-toggle').getAttribute('aria-expanded'), 'true');
  assert.equal(dom.mount.classList.contains('next-chat-creator-open'), true);
  assert.equal(dom.mount.classList.contains('next-chat-picker-open'), false);
  await click(dom, '#next-chat-prompt-creator-confirm');
  assert.equal(find(dom, '#next-chat-prompt-creator').hidden, false);
  assert.match(find(dom, '#next-chat-prompt-creator-status').textContent, /Give the template a name/);
  assert.equal(calls.some(call => call.route === '/api/prompts/save'), false);
  await setValue(dom, '#next-chat-prompt-creator-title', 'Shopping');
  await click(dom, '#next-chat-prompt-creator-confirm');
  await until(() => calls.some(call => call.route === '/api/prompts/save'));
  const save = calls.find(call => call.route === '/api/prompts/save');
  assert.equal(save.method, 'POST');
  assert.deepEqual(save.body, {
    template: {
      title: 'Shopping',
      description: 'Saved from a chat message.',
      sections: [{ id: 'body', title: '', content: 'Remember the milk', level: 0 }],
    },
  });
  await until(() => /Saved "Shopping"/.test(find(dom, '#next-chat-prompt-status').textContent));
  assert.equal(find(dom, '#next-chat-prompt-creator').hidden, true);
  assert.equal(find(dom, '#next-chat-prompt-create-toggle').getAttribute('aria-expanded'), 'false');
  assert.equal(dom.mount.classList.contains('next-chat-creator-open'), false);
  assert.equal(calls.some(call => call.method === 'POST' && call.route !== '/api/prompts/save'), false);
});

test('the picker and the creator never open at the same time', async t => {
  const dom = planningDOM(t);
  const api = async route => {
    if (route === '/api/prompts') return { templates: [outline] };
    throw Error('Unexpected fixture call ' + route);
  };
  const ui = createPromptTemplates({ mount: dom.mount, api, onInsert: () => {} });
  t.after(() => ui.destroy());
  ui.enter();
  await until(() => !find(dom, '#next-chat-prompt-toggle').disabled);
  await click(dom, '#next-chat-prompt-toggle');
  assert.equal(find(dom, '#next-chat-prompt-panel').hidden, false);
  assert.equal(find(dom, '#next-chat-prompt-creator').hidden, true);
  await click(dom, '#next-chat-prompt-create-toggle');
  assert.equal(find(dom, '#next-chat-prompt-panel').hidden, true);
  assert.equal(find(dom, '#next-chat-prompt-creator').hidden, false);
  assert.equal(find(dom, '#next-chat-prompt-toggle').getAttribute('aria-expanded'), 'false');
  assert.equal(find(dom, '#next-chat-prompt-create-toggle').getAttribute('aria-expanded'), 'true');
  await click(dom, '#next-chat-prompt-toggle');
  assert.equal(find(dom, '#next-chat-prompt-panel').hidden, false);
  assert.equal(find(dom, '#next-chat-prompt-creator').hidden, true);
  assert.equal(find(dom, '#next-chat-prompt-toggle').getAttribute('aria-expanded'), 'true');
  assert.equal(find(dom, '#next-chat-prompt-create-toggle').getAttribute('aria-expanded'), 'false');
  await click(dom, '#next-chat-prompt-create-toggle');
  assert.equal(find(dom, '#next-chat-prompt-creator').hidden, false);
  await press(dom, '#next-chat-prompt-creator-title', 'Escape');
  assert.equal(find(dom, '#next-chat-prompt-creator').hidden, true);
  assert.equal(dom.document.activeElement, find(dom, '#next-chat-prompt-create-toggle'));
});

test('a template of the user\'s own can be deleted, and built-in outlines cannot', async t => {
  const dom = planningDOM(t);
  const calls = [];
  const api = async (route, method = 'GET', body) => {
    calls.push({ route, method, body });
    if (route === '/api/prompts') return { templates: [outline, mine] };
    if (route === '/api/prompts/mine-1') return { template: mine };
    if (route === '/api/prompts/builtin_task') return { template: detail };
    if (route === '/api/prompts/mine-1/delete' && method === 'POST') return { ok: true };
    throw Error('Unexpected fixture call ' + route);
  };
  const ui = createPromptTemplates({ mount: dom.mount, api, onInsert: () => {} });
  t.after(() => ui.destroy());
  ui.enter();
  await until(() => !find(dom, '#next-chat-prompt-toggle').disabled);
  await click(dom, '#next-chat-prompt-toggle');
  assert.match(find(dom, '#next-chat-prompt-template-mine-1').textContent, /Shopping · Yours/);
  await click(dom, '#next-chat-prompt-template-builtin_task');
  await until(() => find(dom, '#next-chat-prompt-insert'));
  assert.equal(find(dom, '#next-chat-prompt-delete'), null, 'a built-in outline cannot be deleted');

  await click(dom, '#next-chat-prompt-template-mine-1');
  await until(() => find(dom, '#next-chat-prompt-delete'));
  await click(dom, '#next-chat-prompt-delete');
  await until(() => calls.some(call => call.route === '/api/prompts/mine-1/delete'));
  const remove = calls.find(call => call.route === '/api/prompts/mine-1/delete');
  assert.equal(remove.method, 'POST');
  assert.deepEqual(remove.body, { expectedRevision: 3 });
  await until(() => /Template deleted/.test(find(dom, '#next-chat-prompt-status').textContent));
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
  await until(() => !find(dom, '#next-chat-prompt-toggle').disabled);
  await click(dom, '#next-chat-prompt-toggle');
  await click(dom, '#next-chat-prompt-template-builtin_task');
  await until(() => find(dom, '#next-chat-prompt-insert'));
  await click(dom, '#next-chat-prompt-insert');
  await until(() => find(dom, '#next-chat-input').value === expectedText);
  assert.equal(find(dom, '#next-chat-prompt-panel').hidden, true);
  assert.equal(calls.some(call => call.method === 'POST' || /\/api\/(runs|workflows)$/.test(call.route)), false, 'chat draft insertion never sends');
  assert.equal(workspace.getState().selected, 'new');
});
