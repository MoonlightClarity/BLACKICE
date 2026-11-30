import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PersonalBrowserStore } from '../lib/browser-personal-store.mjs';

async function fixture(t, options = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'blackice-browser-bookmarks-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, 'bookmarks.json');
  const store = await new PersonalBrowserStore({ filePath, ...options }).init();
  return { directory, filePath, store };
}
const invalid = error => error.code === 'BROWSER_PERSONAL_INVALID';
const storage = error => error.code === 'BROWSER_PERSONAL_STORAGE';

test('missing file starts empty and state snapshots cannot mutate saved data', async t => {
  const { store, filePath } = await fixture(t);
  assert.deepEqual(store.state(), { bookmarks: [], preferences: { searchEngine: 'google' } });
  await assert.rejects(fs.access(filePath), { code: 'ENOENT' });
  const copy = store.state(); copy.bookmarks.push({ url: 'https://example.com/' }); copy.preferences.searchEngine = 'bing';
  assert.equal(store.state().bookmarks.length, 0); assert.equal(store.state().preferences.searchEngine, 'google');
});

test('bookmarks upsert stable URL identity, remove, and survive a fresh store', async t => {
  const { store, filePath } = await fixture(t, { now: () => '2026-11-30T12:00:00.000Z' });
  const first = await store.addBookmark({ url: 'https://example.com', title: 'First' });
  const second = await store.addBookmark({ url: 'https://example.com/', title: 'Renamed' });
  assert.equal(second.id, first.id); assert.equal(second.createdAt, first.createdAt);
  assert.equal(store.state().bookmarks.length, 1); assert.equal(second.title, 'Renamed');
  const reopened = await new PersonalBrowserStore({ filePath }).init();
  assert.deepEqual(reopened.state().bookmarks, [second]);
  await reopened.removeBookmark(second.id);
  assert.equal((await new PersonalBrowserStore({ filePath }).init()).state().bookmarks.length, 0);
});

test('concurrent bookmark and preference writes preserve every change', async t => {
  const { store, filePath } = await fixture(t);
  await Promise.all([
    ...Array.from({ length: 16 }, (_, i) => store.addBookmark({ url: 'https://example.com/bookmark/' + i, title: 'Bookmark ' + i })),
    store.updatePreferences({ searchEngine: 'duckduckgo' }),
  ]);
  const reopened = await new PersonalBrowserStore({ filePath }).init();
  assert.equal(reopened.state().bookmarks.length, 16); assert.equal(reopened.state().preferences.searchEngine, 'duckduckgo');
  assert.deepEqual(reopened.state(), store.state());
  assert.deepEqual(Object.keys(JSON.parse(await fs.readFile(filePath, 'utf8'))).sort(), ['bookmarks', 'preferences', 'version']);
});

test('saved bookmark URLs strip embedded usernames and passwords', async t => {
  const { store, filePath } = await fixture(t);
  const bookmark = await store.addBookmark({ url: 'https://name:password@example.com/page' });
  assert.equal(bookmark.url, 'https://example.com/page');
  assert.equal(bookmark.title, bookmark.url);
  assert.ok(!(await fs.readFile(filePath, 'utf8')).includes('password'));
});

test('invalid inputs preserve saved bytes and do not poison later writes', async t => {
  const { store, filePath } = await fixture(t);
  await store.addBookmark({ url: 'https://example.com/', title: 'Keep' });
  const before = await fs.readFile(filePath, 'utf8'), state = store.state();
  for (const url of ['', 'about:blank', 'javascript:alert(1)', 'data:text/html,hi', 'file:///secret', 'not a URL'])
    await assert.rejects(store.addBookmark({ url }), invalid);
  await assert.rejects(store.addBookmark({ url: 'https://example.com/', title: {} }), invalid);
  await assert.rejects(store.removeBookmark('../bookmarks.json'), invalid);
  await assert.rejects(store.updatePreferences({ searchEngine: 'unknown' }), invalid);
  await assert.rejects(store.updatePreferences({ unsupported: true }), invalid);
  assert.equal(await fs.readFile(filePath, 'utf8'), before); assert.deepEqual(store.state(), state);
  await store.addBookmark({ url: 'https://example.org/' }); assert.equal(store.state().bookmarks.length, 2);
});

test('the selected search engine persists across restart without changing bookmarks', async t => {
  const { store, filePath } = await fixture(t);
  const bookmark = await store.addBookmark({ url: 'https://example.com/' });
  for (const searchEngine of ['bing', 'duckduckgo', 'google']) {
    await store.updatePreferences({ searchEngine });
    const reopened = await new PersonalBrowserStore({ filePath }).init();
    assert.deepEqual(reopened.state(), { bookmarks: [bookmark], preferences: { searchEngine } });
  }
});

test('malformed or unsupported saved data rejects loading without replacing the file', async t => {
  const { filePath } = await fixture(t);
  const malformed = [
    '{broken',
    JSON.stringify({ version: 2, bookmarks: [], preferences: { searchEngine: 'google' } }),
    JSON.stringify({ version: 1, bookmarks: [], preferences: { searchEngine: 'google', extensionActionsVisible: 'false' } }),
    JSON.stringify({ version: 1, bookmarks: [{ id: 'bad', url: 'javascript:alert(1)', title: 'Bad', createdAt: '2026-11-30T12:00:00.000Z' }],
      preferences: { searchEngine: 'google' } }),
  ];
  for (const original of malformed) {
    await fs.writeFile(filePath, original);
    const store = new PersonalBrowserStore({ filePath });
    await assert.rejects(store.init(), storage);
    assert.throws(() => store.state(), { code: 'BROWSER_PERSONAL_NOT_READY' });
    await assert.rejects(store.addBookmark({ url: 'https://example.com/' }), { code: 'BROWSER_PERSONAL_NOT_READY' });
    assert.equal(await fs.readFile(filePath, 'utf8'), original);
  }
});

test('failed atomic saves leave memory unchanged and later writes can recover', async t => {
  const { store, filePath, directory } = await fixture(t);
  await fs.mkdir(filePath);
  await assert.rejects(store.addBookmark({ url: 'https://example.com/' }), storage);
  assert.equal(store.state().bookmarks.length, 0);
  assert.equal((await fs.stat(filePath)).isDirectory(), true);
  assert.deepEqual((await fs.readdir(directory)).filter(name => name.endsWith('.tmp')), []);
  await fs.rmdir(filePath);
  const saved = await store.addBookmark({ url: 'https://example.com/' });
  assert.deepEqual((await new PersonalBrowserStore({ filePath }).init()).state().bookmarks, [saved]);
});

test('add-on action visibility is optional in legacy records and persists true and false across reopen', async t => {
  const { store, filePath } = await fixture(t);
  const bookmark = await store.addBookmark({ url: 'https://example.com/', title: 'Keep' });
  const legacy = await new PersonalBrowserStore({ filePath }).init();
  assert.equal(legacy.state().preferences.extensionActionsVisible === true, false);
  assert.deepEqual(legacy.state().bookmarks, [bookmark]);
  for (const extensionActionsVisible of [true, false]) {
    await store.updatePreferences({ extensionActionsVisible });
    await store.updatePreferences({ searchEngine: 'duckduckgo' });
    const reopened = await new PersonalBrowserStore({ filePath }).init();
    assert.deepEqual(reopened.state(), { bookmarks: [bookmark], preferences: { searchEngine: 'duckduckgo', extensionActionsVisible } });
    assert.equal(JSON.parse(await fs.readFile(filePath, 'utf8')).version, 1);
  }
});

test('invalid add-on visibility values preserve the saved choice and file', async t => {
  const { store, filePath } = await fixture(t);
  await store.updatePreferences({ extensionActionsVisible: true });
  const before = await fs.readFile(filePath, 'utf8'), state = store.state();
  for (const extensionActionsVisible of [undefined, null, 'true', 'false', 0, 1, {}, []])
    await assert.rejects(store.updatePreferences({ extensionActionsVisible }), invalid);
  assert.equal(await fs.readFile(filePath, 'utf8'), before);
  assert.deepEqual(store.state(), state);
  await store.updatePreferences({ extensionActionsVisible: false });
  assert.equal((await new PersonalBrowserStore({ filePath }).init()).state().preferences.extensionActionsVisible, false);
});
