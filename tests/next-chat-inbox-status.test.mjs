import test from 'node:test';
import assert from 'node:assert/strict';
import { planningDOM } from './fixture-planning-dom.mjs';
import { createInboxStatus, normalizeInboxStatus, inboxCountsText, inboxIsVisible } from '../public/next/chat/inbox-status.mjs';
import { createChatWorkspace } from '../public/next/chat/chat.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));
const until = async read => { for (let i = 0; i < 120; i++) { if (read()) return; await tick(); } throw Error('Inbox status UI did not settle.'); };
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


const pausedStatus = {
  count: 142, pending: 2, scheduled: 1, ready: 1, active: 0, completed: 90, failed: 47, deleted: 3, retryHeld: 0,
  autoRun: true, paused: true, pausedReason: null,
  pauseReason: 'Relay restarted after a forced restart. Review saved tasks, then resume.',
  healthy: true, error: null,
};
const cleanStatus = {
  count: 0, pending: 0, scheduled: 0, ready: 0, active: 0, completed: 0, failed: 0, deleted: 0, retryHeld: 0,
  autoRun: false, paused: false, pauseReason: null, healthy: true, error: null,
};

test('normalizeInboxStatus accepts the GET /api/inbox snapshot and the top-level status shape', () => {
  const fromSnapshot = normalizeInboxStatus({ status: pausedStatus, settings: { paused: true }, items: [] });
  assert.equal(fromSnapshot.paused, true);
  assert.equal(fromSnapshot.count, 142);
  assert.equal(fromSnapshot.failed, 47);
  assert.equal(fromSnapshot.pauseReason, pausedStatus.pauseReason);
  const fromStatus = normalizeInboxStatus(pausedStatus);
  assert.deepEqual(fromStatus, fromSnapshot);
  assert.equal(normalizeInboxStatus(null), null);
  assert.equal(normalizeInboxStatus({ unrelated: true }), null);
  assert.match(inboxCountsText(fromSnapshot), /Count: 142 · Queued: 2 · Active: 0 · Completed: 90 · Failed: 47/);
  assert.equal(inboxIsVisible(fromSnapshot), true);
  assert.equal(inboxIsVisible(normalizeInboxStatus(cleanStatus)), false);
});

test('paused inbox shows counts and pause reason, then resumes through POST /api/inbox/resume', async t => {
  const dom = planningDOM(t);
  let current = pausedStatus;
  const calls = [], notices = [];
  const api = async (route, method = 'GET', body) => {
    calls.push({ route, method, body });
    if (route.startsWith('/api/inbox') && method === 'GET') return { status: current, settings: { paused: current.paused }, items: [] };
    if (route === '/api/inbox/resume' && method === 'POST') { current = { ...current, paused: false, pauseReason: null }; return current; }
    throw Error('Unexpected fixture call ' + route + ' ' + method);
  };
  const ui = createInboxStatus({ mount: dom.mount, api, events: { subscribe: () => () => {} }, notify: message => notices.push(message) });
  t.after(() => ui.destroy());
  ui.enter();
  await until(() => !dom.$('#next-chat-inbox-status').hidden && /Relay restarted/.test(dom.$('#next-chat-inbox-reason').textContent));
  assert.equal(dom.$('#next-chat-inbox-state').textContent, 'Inbox paused — queued work will not start until you resume.');
  assert.match(dom.$('#next-chat-inbox-counts').textContent, /Count: 142/);
  assert.match(dom.$('#next-chat-inbox-counts').textContent, /Queued: 2/);
  assert.match(dom.$('#next-chat-inbox-counts').textContent, /Completed: 90/);
  assert.match(dom.$('#next-chat-inbox-counts').textContent, /Failed: 47/);
  assert.equal(dom.$('#next-chat-inbox-reason').textContent, 'Pause reason: ' + pausedStatus.pauseReason);
  const resumeButton = dom.$('#next-chat-inbox-resume');
  assert.equal(resumeButton.hidden, false);
  assert.equal(dom.$('#next-chat-inbox-retry').hidden, true);
  await dom.click(resumeButton);
  await until(() => calls.some(call => call.route === '/api/inbox/resume' && call.method === 'POST'));
  await until(() => /Inbox not paused/.test(dom.$('#next-chat-inbox-state').textContent));
  const resumeCall = calls.find(call => call.route === '/api/inbox/resume');
  assert.equal(resumeCall.method, 'POST');
  assert.deepEqual(resumeCall.body, {});
  assert.equal(dom.$('#next-chat-inbox-reason').hidden, true);
  assert.equal(dom.$('#next-chat-inbox-resume').hidden, true);
  assert.match(dom.$('#next-chat-inbox-note').textContent, /Resume requested/);
  assert.match(dom.$('#next-chat-inbox-counts').textContent, /Failed: 47/, 'failed count stays visible after resume');
  assert.deepEqual(notices, ['Task inbox resumed.']);
});

test('inbox load failure is visible with retry, and a failed resume never claims work resumed', async t => {
  const dom = planningDOM(t);
  let failLoad = true, failResume = true;
  const api = async (route, method = 'GET') => {
    if (route.startsWith('/api/inbox') && method === 'GET') {
      if (failLoad) throw Error('Inbox storage is unavailable.');
      return { status: pausedStatus, settings: { paused: true }, items: [] };
    }
    if (route === '/api/inbox/resume' && method === 'POST') {
      if (failResume) throw Error('Inbox could not be saved.');
      return { ...pausedStatus, paused: false, pauseReason: null };
    }
    throw Error('Unexpected fixture call ' + route);
  };
  const ui = createInboxStatus({ mount: dom.mount, api, events: { subscribe: () => () => {} }, notify: () => {} });
  t.after(() => ui.destroy());
  ui.enter();
  await until(() => /unavailable/i.test(dom.$('#next-chat-inbox-state').textContent));
  assert.equal(dom.$('#next-chat-inbox-status').hidden, false);
  assert.match(dom.$('#next-chat-inbox-state').textContent, /Inbox storage is unavailable/);
  assert.equal(dom.$('#next-chat-inbox-retry').hidden, false);
  assert.equal(dom.$('#next-chat-inbox-resume').hidden, true);
  failLoad = false;
  await dom.click('#next-chat-inbox-retry');
  await until(() => /Relay restarted/.test(dom.$('#next-chat-inbox-reason').textContent));
  await dom.click('#next-chat-inbox-resume');
  await until(() => /Resume failed/.test(dom.$('#next-chat-inbox-note').textContent));
  assert.match(dom.$('#next-chat-inbox-note').textContent, /Inbox could not be saved/);
  assert.match(dom.$('#next-chat-inbox-state').textContent, /Inbox paused/);
  assert.equal(dom.$('#next-chat-inbox-reason').hidden, false);
  assert.equal(dom.$('#next-chat-inbox-resume').hidden, false);
  assert.equal(dom.$('#next-chat-inbox-resume').disabled, false);
  assert.doesNotMatch(dom.$('#next-chat-inbox-note').textContent, /Resume requested/);
});

test('inbox status uses the existing event stream instead of polling', async t => {
  const dom = planningDOM(t);
  const listeners = new Set();
  const calls = [];
  const api = async (route, method = 'GET') => {
    calls.push({ route, method });
    if (route.startsWith('/api/inbox')) return { status: pausedStatus, settings: {}, items: [] };
    throw Error('Unexpected fixture call ' + route);
  };
  const events = { subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); } };
  const ui = createInboxStatus({ mount: dom.mount, api, events });
  t.after(() => ui.destroy());
  ui.enter();
  await until(() => dom.$('#next-chat-inbox-status').hidden === false);
  assert.equal(calls.length, 1);
  for (const listener of listeners) listener({ type: 'inbox.updated', data: { ...cleanStatus } });
  await until(() => dom.$('#next-chat-inbox-status').hidden === true);
  assert.equal(calls.length, 1, 'inbox.updated applied the pushed status without another GET');
  for (const listener of listeners) listener({ type: 'inbox.updated', data: { ...pausedStatus, failed: 5, count: 20 } });
  await until(() => /Count: 20/.test(dom.$('#next-chat-inbox-counts').textContent));
  assert.match(dom.$('#next-chat-inbox-counts').textContent, /Failed: 5/);
  assert.equal(calls.length, 1);
  ui.leave();
  assert.equal(listeners.size, 0);
});

test('chat workspace displays a paused inbox and resumes it through the real route', async t => {
  const dom = chatDOM(t);
  const oldStorage = globalThis.localStorage;
  const storage = new Map();
  globalThis.localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)), removeItem: key => storage.delete(key) };
  const calls = [];
  let current = pausedStatus;
  const status = { connected: true, authenticated: true, cwd: 'C:\\fixture', defaultModel: 'fixture', models: [{ id: 'fixture', model: 'fixture', available: true }], inbox: pausedStatus };
  const api = async (route, method = 'GET', body) => {
    calls.push({ route, method, body });
    if (route.startsWith('/api/conversations?')) return { conversations: [], folderOrganization: { healthy: true, revision: 1, autoEnabled: false, folders: [], assignments: [] } };
    if (route === '/api/attachments') return [];
    if (route === '/api/prompts') return { templates: [] };
    if (route.startsWith('/api/inbox') && method === 'GET') return { status: current, settings: { paused: current.paused }, items: [] };
    if (route === '/api/inbox/resume' && method === 'POST') { current = { ...current, paused: false, pauseReason: null }; return current; }
    throw Error('Unexpected fixture call ' + route + ' ' + method);
  };
  const workspace = createChatWorkspace({ mount: dom.mount, api, events: { subscribe: () => () => {} }, getStatus: () => status });
  t.after(() => {
    workspace.destroy();
    if (oldStorage === undefined) delete globalThis.localStorage; else globalThis.localStorage = oldStorage;
  });
  workspace.enter();
  await until(() => !dom.$('#next-chat-inbox-status').hidden && /Relay restarted/.test(dom.$('#next-chat-inbox-reason').textContent));
  assert.match(dom.$('#next-chat-inbox-counts').textContent, /Failed: 47/);
  assert.equal(dom.$('#next-chat-inbox-resume').hidden, false);
  await dom.click('#next-chat-inbox-resume');
  await until(() => calls.some(call => call.route === '/api/inbox/resume' && call.method === 'POST'));
  await until(() => /Inbox not paused/.test(dom.$('#next-chat-inbox-state').textContent));
  assert.deepEqual(calls.find(call => call.route === '/api/inbox/resume').body, {});
  assert.match(dom.$('#next-chat-inbox-note').textContent, /Resume requested/);
});
