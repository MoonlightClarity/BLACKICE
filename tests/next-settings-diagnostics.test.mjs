import test from 'node:test';
import assert from 'node:assert/strict';
import {planningDOM} from './fixture-planning-dom.mjs';
import {createDiagnosticsSettings} from '../public/next/workspaces/settings-diagnostics.mjs';

const settle = () => new Promise(resolve => setImmediate(resolve));
const flush = async (count = 5) => { for (let i = 0; i < count; i++) await settle(); };
const snapshot = {
  format: 'relay-support',
  schemaVersion: 1,
  capturedAt: '2026-12-15T12:00:00.000Z',
  application: { name: 'Relay', version: '1.2.3', platform: 'win32', arch: 'x64' },
  diagnostics: { healthy: true },
  counts: { savedRuns: 2 },
  health: { storageHealthy: true },
  events: [{ at: '2026-12-15T11:59:00.000Z', component: 'server', event: 'ready' }],
};

function stubDownload(t, dom) {
  const created = [], revoked = [], clicks = [];
  const originalCreate = URL.createObjectURL, originalRevoke = URL.revokeObjectURL;
  URL.createObjectURL = blob => { created.push(blob); return 'blob:diagnostics-test'; };
  URL.revokeObjectURL = url => { revoked.push(url); };
  t.after(() => { URL.createObjectURL = originalCreate; URL.revokeObjectURL = originalRevoke; });
  const originalElement = dom.document.createElement;
  dom.document.createElement = tag => {
    const element = originalElement(tag);
    if (String(tag).toLowerCase() === 'a') element.click = () => clicks.push(element);
    return element;
  };
  t.after(() => { dom.document.createElement = originalElement; });
  return { created, revoked, clicks };
}

test('Diagnostics export downloads the snapshot JSON and reports byte size', async t => {
  const dom = planningDOM(t);
  const calls = [], notified = [];
  const download = stubDownload(t, dom);
  const api = async (route, method = 'GET') => {
    calls.push({ route, method });
    if (route === '/api/diagnostics/export') return snapshot;
    throw Error('Unexpected route ' + route);
  };
  const panel = createDiagnosticsSettings({ mount: dom.mount, api, notify: (message, error) => notified.push({ message, error }) });
  t.after(() => panel.destroy());
  panel.enter();
  assert.equal(calls.length, 0, 'opening the card does not export');
  await dom.click('#next-diagnostics-export');
  await flush();
  assert.deepEqual(calls, [{ route: '/api/diagnostics/export', method: 'GET' }]);
  assert.equal(download.created.length, 1);
  assert.equal(download.revoked.length, 1);
  assert.equal(download.revoked[0], 'blob:diagnostics-test');
  assert.equal(download.clicks.length, 1);
  assert.equal(download.clicks[0].href, 'blob:diagnostics-test');
  assert.match(download.clicks[0].download, /^blackice-diagnostics-.+\.json$/);
  assert.equal(download.clicks[0].parentElement, null, 'temporary anchor is removed');
  const text = await download.created[0].text();
  assert.deepEqual(JSON.parse(text), snapshot);
  const bytes = download.created[0].size;
  assert.match(dom.$('#next-diagnostics-status').textContent, /^Downloaded /);
  assert.ok(dom.$('#next-diagnostics-status').textContent.includes(bytes.toLocaleString() + ' bytes'));
  assert.ok(dom.$('#next-diagnostics-status').textContent.includes('blackice-diagnostics-'));
  assert.equal(notified.at(-1).message, 'Diagnostics downloaded.');
  assert.equal(dom.$('#next-diagnostics-export').disabled, false);
});

test('Diagnostics export surfaces the server error and does not start a download', async t => {
  const dom = planningDOM(t);
  const download = stubDownload(t, dom);
  const notified = [];
  const api = async () => { throw Error('Diagnostics are unavailable.'); };
  const panel = createDiagnosticsSettings({ mount: dom.mount, api, notify: (message, error) => notified.push({ message, error }) });
  t.after(() => panel.destroy());
  panel.enter();
  await dom.click('#next-diagnostics-export');
  await flush();
  assert.equal(download.created.length, 0);
  assert.equal(download.clicks.length, 0);
  assert.equal(dom.$('#next-diagnostics-status').textContent, 'Diagnostics are unavailable.');
  assert.equal(dom.$('#next-diagnostics-status').dataset.state, 'error');
  assert.equal(notified.at(-1).message, 'Diagnostics are unavailable.');
  assert.equal(notified.at(-1).error, true);
  assert.equal(dom.$('#next-diagnostics-export').disabled, false);
});

test('Diagnostics export refuses a session without object URL support', async t => {
  const dom = planningDOM(t);
  const notified = [];
  const originalCreate = URL.createObjectURL;
  URL.createObjectURL = undefined;
  t.after(() => { URL.createObjectURL = originalCreate; });
  const panel = createDiagnosticsSettings({ mount: dom.mount, api: async () => snapshot, notify: (message, error) => notified.push({ message, error }) });
  t.after(() => panel.destroy());
  panel.enter();
  await dom.click('#next-diagnostics-export');
  await flush();
  assert.match(dom.$('#next-diagnostics-status').textContent, /cannot create a download/);
  assert.equal(notified.at(-1).error, true);
  assert.equal(dom.$('#next-diagnostics-export').disabled, false);
});

test('Diagnostics export ignores a result after destroy', async t => {
  const dom = planningDOM(t);
  const download = stubDownload(t, dom);
  let resolveExport;
  const api = () => new Promise(resolve => { resolveExport = resolve; });
  const panel = createDiagnosticsSettings({ mount: dom.mount, api });
  panel.enter();
  await dom.click('#next-diagnostics-export');
  panel.destroy();
  resolveExport(snapshot);
  await flush();
  assert.equal(download.created.length, 0);
  assert.equal(download.clicks.length, 0);
});
