import test from 'node:test';
import assert from 'node:assert/strict';
import {planningDOM} from './fixture-planning-dom.mjs';
import {createFileChangesSettings} from '../public/next/workspaces/settings-file-changes.mjs';

const settle = () => new Promise(resolve => setImmediate(resolve));
const flush = async (count = 5) => { for (let i = 0; i < count; i++) await settle(); };
const patch = (id, overrides = {}) => ({
  version: 1,
  id,
  path: 'C:/work/report.txt',
  cwd: 'C:/work',
  at: '2026-12-15T12:00:00.000Z',
  action: 'patch',
  source: 'agent',
  beforeHash: 'a'.repeat(64),
  afterHash: 'b'.repeat(64),
  status: 'applied',
  ...overrides,
});
const emptyPage = { patches: [], total: 0, hasMore: false, damaged: 0, contentIntegrity: 'not-checked', diagnostics: [] };

test('File changes lists recent patches, formats the record summary and undoes an entry', async t => {
  const dom = planningDOM(t);
  const calls = [];
  let page = { ...emptyPage, patches: [
    patch('patch-1'),
    patch('patch-2', { path: 'C:/work/notes.md', action: 'undo', source: 'user', undoOf: 'patch-00000001', status: 'applied' }),
    patch('patch-3', { path: 'C:/work/failed.txt', status: 'not_applied' }),
  ], total: 3 };
  const api = async (route, method = 'GET', body) => {
    calls.push({ route, method, body });
    if (route === '/api/file-patches?offset=0&limit=20' && method === 'GET') return page;
    if (route === '/api/file-patches/patch-1/undo' && method === 'POST') {
      page = { ...emptyPage, patches: [
        patch('undo-1', { path: 'C:/work/report.txt', action: 'undo', source: 'user', undoOf: 'patch-1' }),
        patch('patch-1'),
      ], total: 2 };
      return patch('undo-1', { path: 'C:/work/report.txt', action: 'undo', source: 'user', undoOf: 'patch-1' });
    }
    throw Error('Unexpected route ' + route + ' ' + method);
  };
  const panel = createFileChangesSettings({ mount: dom.mount, api });
  t.after(() => panel.destroy());
  panel.enter();
  await flush();
  const rows = dom.mount.querySelectorAll('.next-change-row');
  assert.equal(rows.length, 3);
  assert.match(rows[0].textContent, /C:\/work\/report\.txt/);
  assert.match(rows[0].textContent, /File patch · by BLACKICE · Applied/);
  assert.match(rows[0].textContent, /When: /);
  assert.match(rows[1].textContent, /Undo of patch-00/);
  assert.match(rows[1].textContent, /by you/);
  const undoButtons = dom.mount.querySelectorAll('.next-change-row button');
  assert.equal(undoButtons.length, 3);
  assert.equal(undoButtons[2].disabled, true, 'unapplied receipt is not offered for undo');
  assert.equal(dom.$('#next-file-changes-count').textContent, '3 of 3 recorded changes');
  assert.equal(dom.$('#next-file-changes-more').hidden, true);

  await dom.click(undoButtons[0]);
  await flush();
  const undoCall = calls.find(call => call.route === '/api/file-patches/patch-1/undo');
  assert.equal(undoCall.method, 'POST');
  assert.deepEqual(undoCall.body, {});
  assert.match(dom.$('#next-file-changes-status').textContent, /Undid change to report\.txt\./);
  assert.equal(dom.mount.querySelectorAll('.next-change-row').length, 2);
  assert.match(dom.mount.querySelectorAll('.next-change-row')[0].textContent, /Undo of patch-1/);
});

test('File changes surfaces an undo failure from the server and keeps the entry', async t => {
  const dom = planningDOM(t);
  const notified = [];
  const api = async (route, method = 'GET') => {
    if (route.startsWith('/api/file-patches?') && method === 'GET') return { ...emptyPage, patches: [patch('patch-1')], total: 1 };
    if (route === '/api/file-patches/patch-1/undo') throw Error('This file has newer changes. Undo the newer patch first, or edit the current file.');
    throw Error('Unexpected route ' + route);
  };
  const panel = createFileChangesSettings({ mount: dom.mount, api, notify: (message, error) => notified.push({ message, error }) });
  t.after(() => panel.destroy());
  panel.enter();
  await flush();
  const button = dom.mount.querySelector('.next-change-row button');
  await dom.click(button);
  await flush();
  const expected = 'This file has newer changes. Undo the newer patch first, or edit the current file.';
  assert.match(dom.$('#next-file-changes-status').textContent, /newer changes/);
  assert.equal(dom.$('#next-file-changes-status').dataset.state, 'error');
  const rowStatus = dom.mount.querySelector('.next-file-change-status');
  assert.ok(rowStatus.textContent.includes(expected));
  assert.equal(rowStatus.dataset.state, 'error');
  assert.equal(notified.at(-1).message, expected);
  assert.equal(notified.at(-1).error, true);
  assert.equal(dom.mount.querySelectorAll('.next-change-row').length, 1);
  assert.equal(button.disabled, false, 'failed undo can be retried after the file is inspected');
});

test('File changes reports list load failures and paginates with Load more', async t => {
  const dom = planningDOM(t);
  const calls = [];
  let fail = true;
  const api = async (route, method = 'GET') => {
    calls.push({ route, method });
    if (!route.startsWith('/api/file-patches?')) throw Error('Unexpected route ' + route);
    if (fail) throw Error('Patch history is unavailable.');
    if (route.includes('offset=0')) return { ...emptyPage, patches: [patch('patch-1'), patch('patch-2')], total: 4, hasMore: true };
    if (route.includes('offset=2')) return { ...emptyPage, patches: [patch('patch-3'), patch('patch-4')], total: 4, hasMore: false };
    throw Error('Unexpected page ' + route);
  };
  const panel = createFileChangesSettings({ mount: dom.mount, api });
  t.after(() => panel.destroy());
  panel.enter();
  await flush();
  assert.match(dom.$('#next-file-changes-status').textContent, /Patch history is unavailable/);
  assert.equal(dom.$('#next-file-changes-status').dataset.state, 'error');

  fail = false;
  await dom.click('#next-file-changes-refresh');
  await flush();
  assert.equal(dom.mount.querySelectorAll('.next-change-row').length, 2);
  assert.equal(dom.$('#next-file-changes-more').hidden, false);
  assert.equal(dom.$('#next-file-changes-status').textContent, '');

  await dom.click('#next-file-changes-more');
  await flush();
  assert.equal(dom.mount.querySelectorAll('.next-change-row').length, 4);
  assert.equal(dom.$('#next-file-changes-more').hidden, true);
  assert.equal(dom.$('#next-file-changes-count').textContent, '4 of 4 recorded changes');
  assert.ok(calls.every(call => call.method === 'GET'));
});

test('File changes disables undo for entries without a valid patch id', async t => {
  const dom = planningDOM(t);
  const api = async () => ({ ...emptyPage, patches: [patch('bad id!')], total: 1 });
  const panel = createFileChangesSettings({ mount: dom.mount, api });
  t.after(() => panel.destroy());
  panel.enter();
  await flush();
  await dom.click(dom.mount.querySelector('.next-change-row button'));
  await flush();
  assert.match(dom.$('#next-file-changes-status').textContent, /no valid patch ID/i);
});
