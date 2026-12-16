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
  assert.match(dom.$('#next-remote-access-devices').textContent, /Nothing is signed in/);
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

test('Remote access card reports a plain working status and explains why it is not working', async t => {
  const dom = planningDOM(t);
  let current = baseStatus();
  const api = async route => {
    if (route === '/api/remote-access') return current;
    throw Error('Unexpected route ' + route);
  };
  const panel = createRemoteAccessSettings({ mount: dom.mount, api });
  t.after(() => panel.destroy());
  panel.enter();
  await flush();
  assert.equal(dom.$('#next-remote-access-readiness').textContent, 'Working');
  assert.match(dom.$('#next-remote-access-summary').textContent, /Remote access is working/);
  assert.match(dom.$('#next-remote-access-summary').textContent, /https:\/\/host\.tailnet\.ts\.net\//);
  assert.equal(dom.$('#next-remote-access-details').open, false, 'the settings stay folded away while remote access works');

  current = { ...baseStatus(), enabled: false, configuredEnabled: false, state: 'disabled', url: null };
  await dom.click('#next-remote-access-refresh');
  await flush();
  assert.equal(dom.$('#next-remote-access-readiness').textContent, 'Not working');
  assert.equal(dom.$('#next-remote-access-readiness').dataset.state, 'failed');
  assert.match(dom.$('#next-remote-access-summary').textContent, /not working/i);
  assert.match(dom.$('#next-remote-access-summary').textContent, /off/i);
  assert.equal(dom.$('#next-remote-access-details').open, true, 'the settings are open when remote access is not working');

  current = { ...baseStatus(), transport: { ...baseStatus().transport, online: false } };
  await dom.click('#next-remote-access-refresh');
  await flush();
  assert.equal(dom.$('#next-remote-access-readiness').textContent, 'Not working');
  assert.match(dom.$('#next-remote-access-summary').textContent, /offline on the tailnet/i);

  current = { ...baseStatus(), error: { code: 'REMOTE_ROUTE_FAILED', message: 'The tailnet route could not be started.' } };
  await dom.click('#next-remote-access-refresh');
  await flush();
  assert.equal(dom.$('#next-remote-access-readiness').textContent, 'Not working');
  assert.match(dom.$('#next-remote-access-summary').textContent, /The tailnet route could not be started\./);
});

test('Remote access card pairs a browser and shows the returned code and link', async t => {
  const dom = planningDOM(t);
  const calls = [];
  const status = baseStatus();
  const api = async (route, method = 'GET', body) => {
    calls.push({ route, method, body });
    if (route === '/api/remote-access' && method === 'GET') return status;
    if (route === '/api/remote-access/create-code' && method === 'POST') {
      return {
        code: 'AAAA-BBBB-CCCC-DDDD',
        kind: 'browser',
        scopes: ['read', 'write'],
        expiresAt: '2026-12-16T05:00:00.000Z',
        sessionExpiresAt: '2027-01-15T05:00:00.000Z',
        pairUrl: 'https://host.tailnet.ts.net/#code=AAAA-BBBB-CCCC-DDDD',
        status,
      };
    }
    throw Error('Unexpected route ' + route + ' ' + method);
  };
  const panel = createRemoteAccessSettings({ mount: dom.mount, api });
  t.after(() => panel.destroy());
  panel.enter();
  await flush();
  assert.equal(dom.$('#next-remote-access-pairing').hidden, true);
  const getsBefore = calls.filter(call => call.route === '/api/remote-access' && call.method === 'GET').length;

  dom.$('#next-remote-access-code-recipient').value = 'Sam'; dom.$('#next-remote-access-code-note').value = 'Laptop';
  await dom.click('#next-remote-access-pair-browser');
  await flush();
  const browserPair = calls.find(call => call.route === '/api/remote-access/create-code');
  assert.equal(browserPair.method, 'POST');
  assert.equal(dom.$('#next-remote-access-pairing').hidden, false);
  assert.match(dom.$('#next-remote-access-pairing-instructions').textContent, /other device/i);
  assert.match(dom.$('#next-remote-access-pairing-instructions').textContent, /sign-in link/i);
  assert.equal(dom.$('#next-remote-access-pairing-url').value, 'https://host.tailnet.ts.net/#code=AAAA-BBBB-CCCC-DDDD');
  assert.equal(dom.$('#next-remote-access-pairing-code').value, 'AAAA-BBBB-CCCC-DDDD');
  assert.match(dom.$('#next-remote-access-pairing-expiry').textContent, /until you revoke it/i);
  assert.match(dom.$('#next-remote-access-pairing-expiry').textContent, /not shown again/i);
  assert.equal(dom.$('#next-remote-access-pairing-copy').disabled, false);
  assert.match(dom.$('#next-remote-access-status').textContent, /Access code created/);
  assert.doesNotMatch(dom.$('#next-remote-access-status').textContent, /paired/i);
  assert.equal(calls.filter(call => call.route === '/api/remote-access' && call.method === 'GET').length, getsBefore + 1);

  // An agent creates its own pairing code while it connects, so the card only
  // offers the browser code that no other flow can create.
  assert.equal(dom.$('#next-remote-access-pair-agent'), null);
  const pairCalls = calls.filter(call => call.route === '/api/remote-access/create-code');
  assert.deepEqual(pairCalls.map(call => call.body), [{ recipient: 'Sam', note: 'Laptop' }]);
  assert.ok(pairCalls.every(call => call.method === 'POST'));
  assert.match(dom.$('#next-remote-access-pairing-instructions').textContent, /other device/i);
});

test('Remote access card reports a pairing failure with the server message and clears a stale code', async t => {
  const dom = planningDOM(t);
  const notified = [];
  let fail = false;
  const api = async (route, method = 'GET', body) => {
    if (route === '/api/remote-access' && method === 'GET') return baseStatus();
    if (route === '/api/remote-access/create-code' && method === 'POST') {
      if (fail) throw Error('Enable remote access before pairing a browser or creating an agent credential.');
      return {
        code: 'AAAA-BBBB-CCCC-DDDD',
        kind: body.kind,
        pairUrl: 'https://host.tailnet.ts.net/#code=AAAA-BBBB-CCCC-DDDD',
        expiresAt: '2026-12-16T05:00:00.000Z',
        sessionExpiresAt: '2027-01-15T05:00:00.000Z',
        status: baseStatus(),
      };
    }
    throw Error('Unexpected route ' + route + ' ' + method);
  };
  const panel = createRemoteAccessSettings({ mount: dom.mount, api, notify: (message, error) => notified.push({ message, error }) });
  t.after(() => panel.destroy());
  panel.enter();
  await flush();
  dom.$('#next-remote-access-code-recipient').value = 'Sam'; dom.$('#next-remote-access-code-note').value = 'Laptop';
  await dom.click('#next-remote-access-pair-browser');
  await flush();
  assert.equal(dom.$('#next-remote-access-pairing').hidden, false);

  fail = true;
  dom.$('#next-remote-access-code-recipient').value = 'Sam'; dom.$('#next-remote-access-code-note').value = 'Laptop';
  await dom.click('#next-remote-access-pair-browser');
  await flush();
  assert.equal(dom.$('#next-remote-access-pairing').hidden, true);
  assert.equal(dom.$('#next-remote-access-pairing-url').value, '');
  assert.equal(dom.$('#next-remote-access-pairing-code').value, '');
  assert.equal(dom.$('#next-remote-access-status').dataset.state, 'error');
  assert.match(dom.$('#next-remote-access-status').textContent, /Enable remote access before pairing/);
  assert.equal(notified.at(-1).error, true);
  assert.match(notified.at(-1).message, /Enable remote access before pairing/);
  assert.doesNotMatch(dom.$('#next-remote-access-devices').textContent, /AAAA-BBBB-CCCC-DDDD/);
});

test('an unused pairing code can be cancelled without revoking paired devices', async t => {
  const dom = planningDOM(t);
  const calls = [];
  let active = true;
  const status = () => ({ ...baseStatus(), pairing: { active } });
  const api = async (route, method = 'GET', body) => {
    calls.push({ route, method, body });
    if (route === '/api/remote-access/cancel-code') active = false;
    return status();
  };
  const panel = createRemoteAccessSettings({ mount: dom.mount, api });
  t.after(() => panel.destroy());
  panel.enter();
  await flush();
  assert.equal(dom.$('#next-remote-access-cancel-code').hidden, false);
  await dom.click('#next-remote-access-cancel-code');
  await flush();
  assert.deepEqual(calls.filter(call => call.method === 'POST'), [{ route: '/api/remote-access/cancel-code', method: 'POST', body: {} }]);
  assert.equal(dom.$('#next-remote-access-cancel-code').hidden, true);
  assert.match(dom.$('#next-remote-access-devices').textContent, /Work laptop/);
});

test('each access code is listed with its note and can be revoked on its own', async t => {
  const dom = planningDOM(t);
  const calls = [];
  let codes = [{ id: 'code-1', note: 'Sam', createdAt: '2026-12-16T10:00:00.000Z', lastUsedAt: null, deviceIds: ['device-1'] },
    { id: 'code-2', note: 'Phone', createdAt: '2026-12-16T11:00:00.000Z', lastUsedAt: null, deviceIds: [] }];
  const api = async (route, method = 'GET', body) => {
    calls.push({ route, method, body });
    if (route === '/api/remote-access/revoke-code') codes = codes.filter(code => code.id !== body.id);
    return { ...baseStatus(), codes };
  };
  const panel = createRemoteAccessSettings({ mount: dom.mount, api });
  t.after(() => panel.destroy());
  panel.enter();
  await flush();
  assert.match(dom.$('#next-remote-access-codes').textContent, /Sam.*1 browser signed in.*Phone.*0 browsers signed in/s);
  assert.match(dom.$('#next-remote-access-devices').textContent, /code: Sam/);
  await dom.click(dom.$('#next-remote-access-codes button'));
  await flush();
  assert.deepEqual(calls.filter(call => call.method === 'POST'), [{ route: '/api/remote-access/revoke-code', method: 'POST', body: { id: 'code-1' } }]);
  assert.doesNotMatch(dom.$('#next-remote-access-codes').textContent, /Sam/);
  assert.match(dom.$('#next-remote-access-codes').textContent, /Phone/);
});
