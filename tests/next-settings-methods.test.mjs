import test from 'node:test';
import assert from 'node:assert/strict';
import {planningDOM} from './fixture-planning-dom.mjs';
import {createCustomMethodsSettings} from '../public/next/workspaces/settings-methods.mjs';

const settle = () => new Promise(resolve => setImmediate(resolve));
const flush = async (count = 5) => { for (let i = 0; i < count; i++) await settle(); };
const builtin = (id, name) => ({ id, name, description: 'Built-in ' + name, origin: 'builtin', revision: 1, taskType: 'general', inputs: [], steps: [{ id: 's1', title: 'Built-in step', type: 'action' }] });
const customMethod = {
  id: 'method-1',
  name: 'Release checklist',
  description: 'Checks the release before tagging.',
  origin: 'custom',
  verification: 'unverified',
  revision: 2,
  taskType: 'general',
  inputs: [{ id: 'version', label: 'Version', required: true }],
  steps: [{ id: 'step-1', title: 'Verify build', type: 'action', instructions: 'Run the test suite before tagging.' }],
  createdAt: '2026-12-14T09:00:00.000Z',
  updatedAt: '2026-12-15T09:00:00.000Z',
};
const capability = {
  id: 'capability-1',
  name: 'Audit routine',
  description: 'Repeatable review of a repository.',
  createdAt: '2026-12-13T08:00:00.000Z',
  sourceProjectId: 'project-9',
  sourceRevision: 3,
  verification: 'agent-reviewed',
  definition: {
    name: 'Audit routine',
    objective: 'Review each module and record findings.',
    cwd: 'C:/work/repo',
    tasks: [{ id: 'task-1', title: 'Review storage module', instructions: 'Read the module.' }],
  },
  evidence: [{ taskId: 'task-1', title: 'Review storage module', implementationRunId: 'run-1', verificationRunId: 'run-2', verdict: { passed: true } }],
};

test('Custom methods card lists only custom methods and capabilities with expandable detail', async t => {
  const dom = planningDOM(t);
  const calls = [];
  const api = async (route, method = 'GET') => {
    calls.push({ route, method });
    if (route.startsWith('/api/methods')) return {
      status: { count: 590, builtin: 589, custom: 1, customTypes: 0, healthy: true, error: null, recovered: false },
      ontology: {},
      methods: [builtin('builtin-1', 'Builtin alpha'), builtin('builtin-2', 'Builtin beta'), customMethod],
    };
    if (route === '/api/capabilities') return { status: { count: 1, healthy: true, error: null }, capabilities: [capability] };
    throw Error('Unexpected route ' + route);
  };
  const panel = createCustomMethodsSettings({ mount: dom.mount, api });
  t.after(() => panel.destroy());
  panel.enter();
  await flush();
  assert.deepEqual(calls.map(call => call.route).sort(), ['/api/capabilities', '/api/methods?custom=true']);
  assert.ok(calls.every(call => call.method === 'GET'));
  assert.match(dom.$('#next-custom-methods-count').textContent, /1 custom method/);
  assert.match(dom.$('#next-custom-methods-count').textContent, /589 built-in methods/);
  assert.match(dom.$('#next-custom-methods-count').textContent, /1 capability/);
  assert.doesNotMatch(dom.mount.textContent, /Builtin alpha|Builtin beta/);
  assert.doesNotMatch(dom.mount.textContent, /Built-in step/);
  const methodEntries = dom.$('#next-custom-methods-list').querySelectorAll('details');
  assert.equal(methodEntries.length, 1);
  assert.equal(methodEntries[0].tagName, 'DETAILS');
  assert.match(methodEntries[0].querySelector('summary').textContent, /Release checklist/);
  const methodDetail = methodEntries[0].querySelector('.next-method-detail').textContent;
  assert.match(methodDetail, /Checks the release before tagging/);
  assert.match(methodDetail, /Task type: general/);
  assert.match(methodDetail, /Version \(required\)/);
  assert.match(methodDetail, /Verify build/);
  assert.match(methodDetail, /Run the test suite before tagging/);
  assert.equal(dom.$('#next-custom-methods-empty').hidden, true);

  const capabilityEntries = dom.$('#next-custom-capabilities-list').querySelectorAll('details');
  assert.equal(capabilityEntries.length, 1);
  assert.match(capabilityEntries[0].querySelector('summary').textContent, /Audit routine/);
  const capabilityDetail = capabilityEntries[0].querySelector('.next-method-detail').textContent;
  assert.match(capabilityDetail, /Repeatable review of a repository/);
  assert.match(capabilityDetail, /Source project: project-9/);
  assert.match(capabilityDetail, /Review each module and record findings/);
  assert.match(capabilityDetail, /Review storage module/);
  assert.match(capabilityDetail, /review passed/);
  assert.equal(dom.$('#next-custom-capabilities-empty').hidden, true);
});

test('Custom methods card shows empty state with a large builtin count and no builtin DOM', async t => {
  const dom = planningDOM(t);
  const api = async route => {
    if (route.startsWith('/api/methods')) return { status: { count: 589, builtin: 589, custom: 0 }, ontology: {}, methods: [] };
    if (route === '/api/capabilities') return { status: { count: 0, healthy: true, error: null }, capabilities: [] };
    throw Error('Unexpected route ' + route);
  };
  const panel = createCustomMethodsSettings({ mount: dom.mount, api });
  t.after(() => panel.destroy());
  panel.enter();
  await flush();
  assert.match(dom.$('#next-custom-methods-count').textContent, /0 custom methods/);
  assert.match(dom.$('#next-custom-methods-count').textContent, /589 built-in methods/);
  assert.equal(dom.$('#next-custom-methods-list').querySelectorAll('details').length, 0);
  assert.equal(dom.$('#next-custom-methods-empty').hidden, false);
  assert.equal(dom.$('#next-custom-capabilities-empty').hidden, false);
});

test('Custom methods card keeps the available half when one endpoint fails', async t => {
  const dom = planningDOM(t);
  const notified = [];
  const api = async route => {
    if (route.startsWith('/api/methods')) throw Error('Method library is unavailable.');
    if (route === '/api/capabilities') return { status: { count: 1, healthy: true, error: null }, capabilities: [capability] };
    throw Error('Unexpected route ' + route);
  };
  const panel = createCustomMethodsSettings({ mount: dom.mount, api, notify: (message, error) => notified.push({ message, error }) });
  t.after(() => panel.destroy());
  panel.enter();
  await flush();
  assert.match(dom.$('#next-custom-methods-status').textContent, /Method library is unavailable\./);
  assert.equal(dom.$('#next-custom-methods-status').dataset.state, 'error');
  assert.match(dom.$('#next-custom-methods-empty').textContent, /unavailable/i);
  assert.equal(dom.$('#next-custom-capabilities-list').querySelectorAll('details').length, 1);
  assert.equal(notified.at(-1).error, true);
  assert.match(notified.at(-1).message, /Methods: Method library is unavailable/);
});

test('Custom methods card reports both endpoint failures and recovers on refresh', async t => {
  const dom = planningDOM(t);
  let fail = true;
  const api = async route => {
    if (fail) throw Error('Library offline.');
    if (route.startsWith('/api/methods')) return { status: { count: 1, builtin: 1, custom: 0 }, ontology: {}, methods: [] };
    if (route === '/api/capabilities') return { status: { count: 0, healthy: true, error: null }, capabilities: [] };
    throw Error('Unexpected route ' + route);
  };
  const panel = createCustomMethodsSettings({ mount: dom.mount, api });
  t.after(() => panel.destroy());
  panel.enter();
  await flush();
  assert.match(dom.$('#next-custom-methods-status').textContent, /^Methods: Library offline\. · Capabilities: Library offline\.$/);
  assert.equal(dom.$('#next-custom-methods-status').dataset.state, 'error');
  fail = false;
  await dom.click('#next-custom-methods-refresh');
  await flush();
  assert.equal(dom.$('#next-custom-methods-status').textContent, '');
  assert.match(dom.$('#next-custom-methods-count').textContent, /1 built-in method/);
});

test('Custom methods card explains that entries come from BLACKICE and what verification labels mean', async t => {
  const dom = planningDOM(t);
  const calls = [];
  const api = async (route, method = 'GET') => {
    calls.push({ route, method });
    if (route.startsWith('/api/methods')) return { status: { count: 1, builtin: 1, custom: 0 }, ontology: {}, methods: [] };
    if (route === '/api/capabilities') return { status: { count: 0, healthy: true, error: null }, capabilities: [] };
    throw Error('Unexpected route ' + route);
  };
  const panel = createCustomMethodsSettings({ mount: dom.mount, api });
  t.after(() => panel.destroy());
  panel.enter();
  await flush();
  const intro = dom.$('#next-custom-methods-intro').textContent;
  assert.match(intro, /BLACKICE saves custom methods and capabilities/i);
  assert.match(intro, /no way to type, edit or delete/i);
  const unverified = dom.$('#next-custom-methods-unverified').textContent;
  assert.match(unverified, /unverified/i);
  assert.match(unverified, /not re-verified that method in this session/i);
  assert.match(dom.$('#next-custom-methods-empty').textContent, /BLACKICE adds a custom method here/i);
  const capabilities = dom.$('#next-custom-capabilities-source').textContent;
  assert.match(capabilities, /created by BLACKICE from a completed project/i);
  assert.match(capabilities, /agent-reviewed/i);
  assert.match(dom.$('#next-custom-capabilities-empty').textContent, /BLACKICE saves a capability from a completed project/i);
  assert.equal(dom.mount.querySelectorAll('input, textarea').length, 0);
  assert.equal(dom.mount.querySelectorAll('button').length, 1);
  assert.ok(calls.every(call => call.method === 'GET'));
});
