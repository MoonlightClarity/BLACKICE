import test from 'node:test';
import assert from 'node:assert/strict';
import {planningDOM} from './fixture-planning-dom.mjs';
import {createRemoteAccessSettings} from '../public/next/workspaces/settings-remote-access.mjs';

const settle = () => new Promise(resolve => setImmediate(resolve));
const flush = async (count = 4) => { for (let i = 0; i < count; i++) await settle(); };
const baseStatus = () => ({
  available: true,
  configuredEnabled: true,
  enabled: true,
  state: 'ready',
  mode: 'private',
  url: 'https://host.tailnet.ts.net/',
  transport: { kind: 'tailscale', available: true, online: true, dnsName: 'host.tailnet.ts.net', httpsPort: 443, private: true },
  gateway: { listening: true, accepting: true, port: 443, loopback: true },
  recovery: { pending: false, backoffStep: 0, retryScheduled: false },
  devices: [{ id: 'device-1', kind: 'chatgpt', label: 'Work laptop', scopes: ['read', 'write'], createdAt: '2026-12-15T10:00:00.000Z', lastSeenAt: '2026-12-15T11:00:00.000Z', expiresAt: '2026-12-22T11:00:00.000Z' }],
  pairing: { active: false },
  error: null,
  client: 'local',
  localManagement: true,
});

test('Remote access card shows state and drives enable, disable and revoke', async t => {
  const dom = planningDOM(t);
  const calls = [];
  let current = baseStatus();
  const api = async (route, method = 'GET', body) => {
    calls.push({ route, method, body });
    if (route === '/api/remote-access' && method === 'GET') return current;
    if (route === '/api/remote-access/enable') { current = { ...baseStatus(), mode: 'public', state: 'ready', url: 'https://host.tailnet.ts.net:8443/' }; return current; }
    if (route === '/api/remote-access/disable') { current = { ...baseStatus(), enabled: false, configuredEnabled: false, state: 'disabled', url: null }; return current; }
    if (route === '/api/remote-access/revoke') { current = { ...baseStatus(), devices: [] }; return current; }
    throw Error('Unexpected route ' + route);
  };
  const panel = createRemoteAccessSettings({ mount: dom.mount, api });
  t.after(() => panel.destroy());
  panel.enter();
  await flush();
  assert.equal(dom.$('#next-remote-access-state').textContent, 'ready');
  assert.equal(dom.$('#next-remote-access-enabled').textContent, 'On');
  assert.equal(dom.$('#next-remote-access-mode').textContent, 'private');
  assert.match(dom.$('#next-remote-access-transport').textContent, /tailscale/);
  assert.match(dom.$('#next-remote-access-transport').textContent, /online/);
  assert.equal(dom.$('#next-remote-access-url').value, 'https://host.tailnet.ts.net/');
  assert.equal(dom.$('#next-remote-access-url').hasAttribute('readonly'), true);
  assert.equal(dom.$('#next-remote-access-copy').disabled, false);
  assert.match(dom.$('#next-remote-access-devices').textContent, /Work laptop/);
  assert.match(dom.$('#next-remote-access-devices').textContent, /read, write/);

  dom.$('#next-remote-access-mode-select').value = 'public';
  dom.$('#next-remote-access-public-confirm').checked = true;
  await dom.click('#next-remote-access-enable');
  await flush();
  const enable = calls.find(call => call.route === '/api/remote-access/enable');
  assert.equal(enable.method, 'POST');
  assert.deepEqual(enable.body, { mode: 'public', confirmPublic: true });
  assert.equal(dom.$('#next-remote-access-mode').textContent, 'public');
  assert.match(dom.$('#next-remote-access-status').textContent, /enabled/);

  await dom.click('#next-remote-access-disable');
  await flush();
  const disable = calls.find(call => call.route === '/api/remote-access/disable');
  assert.equal(disable.method, 'POST');
  assert.deepEqual(disable.body, {});
  assert.equal(dom.$('#next-remote-access-enabled').textContent, 'Off');
  assert.match(dom.$('#next-remote-access-status').textContent, /disabled/);

  // Restore a device so the revoke control can be exercised.
  current = baseStatus();
  panel.leave(); panel.enter(); await flush();
  const deviceButton = dom.$('#next-remote-access-devices button');
  assert.ok(deviceButton);
  await dom.click(deviceButton);
  await flush();
  const revoke = calls.find(call => call.route === '/api/remote-access/revoke');
  assert.equal(revoke.method, 'POST');
  assert.deepEqual(revoke.body, { id: 'device-1' });
  assert.match(dom.$('#next-remote-access-devices').textContent, /No paired devices/);
  assert.ok(calls.filter(call => call.method !== 'GET').every(call => call.method === 'POST'));
});

test('Remote access card surfaces server errors and failed loads without faking success', async t => {
  const dom = planningDOM(t);
  const notified = [];
  let mode = 'load';
  const api = async (route, method = 'GET') => {
    if (route === '/api/remote-access' && method === 'GET') {
      if (mode === 'load') throw Error('Remote access is unavailable in this runtime.');
      return baseStatus();
    }
    if (route === '/api/remote-access/enable') throw Error('Choose Enable public access on this computer to publish the authenticated endpoint.');
    throw Error('Unexpected route ' + route);
  };
  const panel = createRemoteAccessSettings({ mount: dom.mount, api, notify: (message, error) => notified.push({ message, error }) });
  t.after(() => panel.destroy());
  panel.enter();
  await flush();
  assert.equal(dom.$('#next-remote-access-state').textContent, 'Unavailable');
  assert.match(dom.$('#next-remote-access-status').textContent, /unavailable in this runtime/);

  mode = 'ok';
  await dom.click('#next-remote-access-refresh');
  await flush();
  assert.equal(dom.$('#next-remote-access-state').textContent, 'ready');

  dom.$('#next-remote-access-mode-select').value = 'public';
  await dom.click('#next-remote-access-enable');
  await flush();
  assert.match(dom.$('#next-remote-access-status').textContent, /Choose Enable public access/);
  assert.equal(dom.$('#next-remote-access-status').dataset.state, 'error');
  assert.equal(notified.at(-1).error, true);
  assert.equal(dom.$('#next-remote-access-mode').textContent, 'private');
});

test('Remote access URL copy uses the clipboard and reports when unavailable', async t => {
  const dom = planningDOM(t);
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  let copied = null;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async value => { copied = value; } } } });
  t.after(() => { if (previous) Object.defineProperty(globalThis, 'navigator', previous); else delete globalThis.navigator; });
  const panel = createRemoteAccessSettings({ mount: dom.mount, api: async () => baseStatus() });
  t.after(() => panel.destroy());
  panel.enter();
  await flush();
  await dom.click('#next-remote-access-copy');
  await flush();
  assert.equal(copied, 'https://host.tailnet.ts.net/');
  assert.match(dom.$('#next-remote-access-status').textContent, /copied/);

  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });
  await dom.click('#next-remote-access-copy');
  await flush();
  assert.match(dom.$('#next-remote-access-status').textContent, /copy it manually/i);
});

test('Remote access ignores a stale load after leaving', async t => {
  const dom = planningDOM(t);
  let resolveFirst;
  let count = 0;
  const api = () => ++count === 1 ? new Promise(resolve => { resolveFirst = resolve; }) : Promise.resolve({ ...baseStatus(), state: 'ready', url: 'https://fresh.example/' });
  const panel = createRemoteAccessSettings({ mount: dom.mount, api });
  t.after(() => panel.destroy());
  panel.enter();
  panel.leave(); panel.enter();
  await flush();
  assert.equal(dom.$('#next-remote-access-url').value, 'https://fresh.example/');
  resolveFirst({ ...baseStatus(), state: 'error', url: 'https://stale.example/' });
  await flush();
  assert.equal(dom.$('#next-remote-access-url').value, 'https://fresh.example/');
  assert.equal(dom.$('#next-remote-access-state').textContent, 'ready');
});
