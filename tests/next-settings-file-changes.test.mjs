import test from 'node:test';
import assert from 'node:assert/strict';
import { planningDOM } from './fixture-planning-dom.mjs';
import { createFileChangesSettings } from '../public/next/workspaces/settings-file-changes.mjs';

const settle = () => new Promise(resolve => setImmediate(resolve));
const flush = async (count = 5) => { for (let i = 0; i < count; i++) await settle(); };
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const paramsOf = route => new URLSearchParams(String(route).split('?')[1] || '');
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
  undoable: true,
  undoBlockedReason: '',
  ...overrides,
});
const emptyPage = { patches: [], total: 0, hasMore: false, damaged: 0, contentIntegrity: 'not-checked', diagnostics: [] };
const change = async (dom, selector, value) => {
  const target = dom.$(selector);
  target.value = value;
  await target.dispatch('change', {}, true);
};

test('File changes lists recorded patches, says which changes can be undone, and undoes one', async t => {
  const dom = planningDOM(t);
  const calls = [];
  let page = { ...emptyPage, patches: [
    patch('patch-1'),
    patch('patch-2', { path: 'C:/work/notes.md', action: 'undo', source: 'user', undoOf: 'patch-00000001', status: 'applied', undoable: false, undoBlockedReason: 'This record is an undo of an earlier change.' }),
    patch('patch-3', { path: 'C:/work/failed.txt', status: 'not_applied', undoable: false, undoBlockedReason: 'This change was not applied to the file.' }),
  ], total: 3 };
  const api = async (route, method = 'GET', body) => {
    calls.push({ route, method, body });
    if (route.startsWith('/api/file-patches?')) return page;
    if (route === '/api/file-patches/patch-1/undo' && method === 'POST') {
      page = { ...emptyPage, patches: [
        patch('undo-1', { path: 'C:/work/report.txt', action: 'undo', source: 'user', undoOf: 'patch-1', undoable: false, undoBlockedReason: 'This record is an undo of an earlier change.' }),
        patch('patch-1', { undoable: false, undoBlockedReason: 'This change was already undone.' }),
      ], total: 2 };
      return patch('undo-1');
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
  assert.equal(undoButtons[0].disabled, false, 'the newest change to a file can be undone');
  assert.equal(undoButtons[1].disabled, true);
  assert.equal(undoButtons[2].disabled, true, 'unapplied receipt is not offered for undo');
  assert.match(rows[2].textContent, /Undo unavailable: This change was not applied to the file\./);
  assert.equal(dom.$('#next-file-changes-count').textContent, 'Showing 1–3 of 3 changes');
  assert.equal(dom.$('#next-file-changes-page').textContent, 'Page 1 of 1');
  assert.equal(dom.$('#next-file-changes-first').disabled, true);
  assert.equal(dom.$('#next-file-changes-next').disabled, true);

  await dom.click(undoButtons[0]);
  await flush();
  const undoCall = calls.find(call => call.route === '/api/file-patches/patch-1/undo');
  assert.equal(undoCall.method, 'POST');
  assert.deepEqual(undoCall.body, {});
  assert.match(dom.$('#next-file-changes-status').textContent, /Undid change to report\.txt\./);
  assert.equal(dom.mount.querySelectorAll('.next-change-row').length, 2);
  assert.match(dom.mount.querySelectorAll('.next-change-row')[0].textContent, /Undo of patch-1/);
});

test('File changes searches the recorded history by path', async t => {
  const dom = planningDOM(t);
  const calls = [];
  const api = async (route, method = 'GET') => {
    calls.push({ route, method });
    if (!route.startsWith('/api/file-patches?')) throw Error('Unexpected route ' + route);
    const params = paramsOf(route);
    if (params.get('q') === 'notes') {
      return { ...emptyPage, patches: [patch('patch-2', { path: 'C:/work/notes.md' })], total: 1 };
    }
    return { ...emptyPage, patches: [patch('patch-1'), patch('patch-2', { path: 'C:/work/notes.md' })], total: 2 };
  };
  const panel = createFileChangesSettings({ mount: dom.mount, api });
  t.after(() => panel.destroy());
  panel.enter();
  await flush();
  assert.equal(dom.mount.querySelectorAll('.next-change-row').length, 2);

  await dom.input('#next-file-changes-search', 'notes');
  await delay(320);
  await flush();
  const search = calls.find(call => paramsOf(call.route).get('q') === 'notes');
  assert.ok(search, 'the search asks the server for matching paths');
  assert.equal(paramsOf(search.route).get('offset'), '0');
  assert.equal(dom.mount.querySelectorAll('.next-change-row').length, 1);
  assert.match(dom.mount.querySelector('.next-change-row').textContent, /notes\.md/);
  assert.equal(dom.$('#next-file-changes-count').textContent, 'Showing 1–1 of 1 change · matching "notes"');
});

test('File changes moves between pages of recorded changes', async t => {
  const dom = planningDOM(t);
  const offsets = [];
  const api = async (route, method = 'GET') => {
    if (!route.startsWith('/api/file-patches?')) throw Error('Unexpected route ' + route);
    const params = paramsOf(route);
    const offset = Number(params.get('offset'));
    offsets.push(offset);
    const size = Number(params.get('limit'));
    const total = 60;
    const patches = Array.from({ length: Math.max(0, Math.min(size, total - offset)) }, (_, index) => patch('patch-' + (offset + index)));
    return { ...emptyPage, patches, total, hasMore: offset + size < total };
  };
  const panel = createFileChangesSettings({ mount: dom.mount, api });
  t.after(() => panel.destroy());
  panel.enter();
  await flush();
  assert.equal(dom.mount.querySelectorAll('.next-change-row').length, 25);
  assert.equal(dom.$('#next-file-changes-count').textContent, 'Showing 1–25 of 60 changes');
  assert.equal(dom.$('#next-file-changes-page').textContent, 'Page 1 of 3');
  assert.equal(dom.$('#next-file-changes-next').disabled, false);

  await dom.click('#next-file-changes-next');
  await flush();
  assert.equal(offsets.at(-1), 25);
  assert.equal(dom.$('#next-file-changes-page').textContent, 'Page 2 of 3');
  assert.equal(dom.$('#next-file-changes-count').textContent, 'Showing 26–50 of 60 changes');

  await dom.click('#next-file-changes-last');
  await flush();
  assert.equal(offsets.at(-1), 50);
  assert.equal(dom.$('#next-file-changes-page').textContent, 'Page 3 of 3');
  assert.equal(dom.$('#next-file-changes-next').disabled, true);

  await dom.click('#next-file-changes-prev');
  await flush();
  assert.equal(offsets.at(-1), 25);
  await dom.click('#next-file-changes-first');
  await flush();
  assert.equal(offsets.at(-1), 0);
  assert.equal(dom.$('#next-file-changes-first').disabled, true);
});

test('File changes filters to the changes that can be undone and can change the order', async t => {
  const dom = planningDOM(t);
  const calls = [];
  const api = async (route, method = 'GET') => {
    calls.push({ route, method });
    if (!route.startsWith('/api/file-patches?')) throw Error('Unexpected route ' + route);
    return { ...emptyPage, patches: [patch('patch-1')], total: 1 };
  };
  const panel = createFileChangesSettings({ mount: dom.mount, api });
  t.after(() => panel.destroy());
  panel.enter();
  await flush();

  await change(dom, '#next-file-changes-filter', 'undoable');
  await flush();
  const filtered = calls.find(call => paramsOf(call.route).get('undoable') === 'true');
  assert.ok(filtered, 'the card asks only for changes that can be undone');
  assert.equal(dom.$('#next-file-changes-count').textContent, 'Showing 1–1 of 1 change · that can be undone now');

  await change(dom, '#next-file-changes-filter', 'undo');
  await flush();
  const undoRecords = calls.find(call => paramsOf(call.route).get('action') === 'undo');
  assert.ok(undoRecords, 'the card asks only for undo records');

  await change(dom, '#next-file-changes-order', 'asc');
  await flush();
  assert.ok(calls.some(call => paramsOf(call.route).get('order') === 'asc'));
});

test('File changes says why a change can no longer be undone', async t => {
  const dom = planningDOM(t);
  const api = async () => ({
    ...emptyPage,
    patches: [patch('patch-old', { undoable: false, undoBlockedReason: 'Only changes from the past day can be undone.' })],
    total: 1,
  });
  const panel = createFileChangesSettings({ mount: dom.mount, api });
  t.after(() => panel.destroy());
  panel.enter();
  await flush();
  const row = dom.mount.querySelector('.next-change-row');
  assert.match(row.textContent, /Undo unavailable: Only changes from the past day can be undone\./);
  assert.equal(row.querySelector('button').disabled, true);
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

test('File changes reports list load failures and can be retried', async t => {
  const dom = planningDOM(t);
  const calls = [];
  let fail = true;
  const api = async (route, method = 'GET') => {
    calls.push({ route, method });
    if (!route.startsWith('/api/file-patches?')) throw Error('Unexpected route ' + route);
    if (fail) throw Error('Patch history is unavailable.');
    return { ...emptyPage, patches: [patch('patch-1'), patch('patch-2')], total: 4, hasMore: true };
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
  assert.equal(dom.$('#next-file-changes-next').disabled, false);
  assert.equal(dom.$('#next-file-changes-status').textContent, '');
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
test('File changes applies a filter change that lands while a page is still loading', async t => {
  const dom = planningDOM(t);
  const calls = [];
  let releasePage = null;
  const gate = new Promise(resolve => { releasePage = resolve; });
  let first = true;
  const api = async (route, method = 'GET') => {
    calls.push({ route, method });
    if (!route.startsWith('/api/file-patches?')) throw Error('Unexpected route ' + route);
    if (first) { first = false; await gate; }
    return { ...emptyPage, patches: [patch('patch-1')], total: 1 };
  };
  const panel = createFileChangesSettings({ mount: dom.mount, api });
  t.after(() => panel.destroy());
  panel.enter();
  await flush();
  await change(dom, '#next-file-changes-filter', 'undoable');
  await flush();
  assert.equal(calls.filter(call => paramsOf(call.route).get('undoable') === 'true').length, 0, 'the change waits for the page in flight');
  releasePage();
  await flush(12);
  assert.ok(calls.some(call => paramsOf(call.route).get('undoable') === 'true'), 'the queued filter change is applied after the page settles');
});
