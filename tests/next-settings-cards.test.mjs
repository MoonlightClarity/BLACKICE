import test from 'node:test';
import assert from 'node:assert/strict';
import {planningDOM} from './fixture-planning-dom.mjs';
import {createSettingsWorkspace} from '../public/next/workspaces/settings.mjs';

const settle = () => new Promise(resolve => setImmediate(resolve));
const flush = async (count = 6) => { for (let i = 0; i < count; i++) await settle(); };
const until = async (predicate, attempts = 80) => {
  for (let index = 0; index < attempts; index++) { if (predicate()) return; await settle(); }
  throw Error('Timed out waiting for the Config card.');
};

test('Config registers remote access, file changes, custom methods and troubleshooting diagnostics', async t => {
  const dom = planningDOM(t);
  const calls = [];
  const status = { connected: true, authenticated: true, models: [], execution: { activeCount: 0 }, version: 'test' };
  const remote = { available: true, configuredEnabled: false, enabled: false, state: 'disabled', mode: 'private', url: null, transport: { kind: 'tailscale', available: true, online: true, dnsName: null, httpsPort: 443, private: true }, devices: [], error: null };
  const api = async (route, method = 'GET', body) => {
    calls.push({ route, method, body });
    if (route === '/api/status') return status;
    if (route === '/api/runtime/settings') return { providerIdleTimeoutMs: 300000 };
    if (route === '/api/owner-recovery') return { localManagement: true, requests: [] };
    if (route === '/api/remote-access') return remote;
    if (route.startsWith('/api/file-patches?')) return { patches: [], total: 0, hasMore: false, damaged: 0, contentIntegrity: 'not-checked', diagnostics: [] };
    if (route.startsWith('/api/methods')) return { status: { count: 2, builtin: 2, custom: 0 }, ontology: {}, methods: [] };
    if (route === '/api/capabilities') return { status: { count: 0, healthy: true, error: null }, capabilities: [] };
    if (route === '/api/diagnostics/export') return { format: 'relay-support', schemaVersion: 1 };
    throw Error('Unexpected route ' + route + ' ' + method);
  };
  const workspace = createSettingsWorkspace({ mount: dom.mount, api, getStatus: () => status, events: { subscribe: () => () => {} } });
  t.after(() => workspace.destroy());
  workspace.enter();
  await flush();

  for (const [id, card] of [['remoteaccess', '#next-remote-access-card'], ['filechanges', '#next-file-changes-card'], ['methods', '#next-custom-methods-card']]) {
    assert.ok(dom.$('#next-settings-section-' + id), 'section tab for ' + id);
    assert.equal(dom.$('#next-settings-' + id).getAttribute('aria-labelledby'), 'next-settings-section-' + id);
    await dom.click('#next-settings-section-' + id);
    await flush();
    await until(() => Boolean(dom.$(card)));
    assert.equal(dom.$('#next-settings-section-' + id).getAttribute('aria-selected'), 'true');
    assert.equal(dom.$('#next-settings-' + id).hidden, false);
    assert.equal(dom.$('#next-settings-general').hidden, true);
    assert.equal(dom.$('#next-settings-troubleshooting').hidden, true);
  }
  assert.ok(calls.some(call => call.route === '/api/remote-access'));
  assert.ok(calls.some(call => call.route.startsWith('/api/file-patches?')));
  assert.ok(calls.some(call => call.route.startsWith('/api/methods')));
  assert.ok(calls.some(call => call.route === '/api/capabilities'));
  assert.ok(calls.every(call => call.method === 'GET'));

  // Diagnostics lives inside Troubleshooting and loads lazily when it opens.
  assert.equal(dom.$('#next-settings-diagnostics').closest('#next-settings-troubleshooting')?.id, 'next-settings-troubleshooting');
  assert.equal(dom.$('#next-diagnostics-export'), null);
  await dom.click('#next-settings-section-troubleshooting');
  await flush();
  await until(() => Boolean(dom.$('#next-diagnostics-export')));
  assert.equal(dom.$('#next-settings-troubleshooting').hidden, false);
  assert.equal(dom.$('#next-settings-general').hidden, true);
  assert.ok(calls.every(call => call.method === 'GET'));
});
