import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { captureTabNavigation, primeTabNavigation, resumeTabNavigation, tabNavigationCheckpoint } from '../desktop/browser-suspended-navigation.mjs';

const urls = ['/a', '/b', '/c'].map(path => 'https://fixture.test' + path);
const nativeEntries = urls.map(url => ({url, title:url.slice(-1), pageState:'opaque form data'}));
const makeCheckpoint = () => captureTabNavigation({
  navigationHistory:{getAllEntries:() => nativeEntries, getActiveIndex:() => 1},
}, urls[1], {url:urls[1],x:0,y:900});

test('suspension stores URL-only navigation entries, the selected index, and scroll for the same document', () => {
  const saved = makeCheckpoint();
  assert.deepEqual(saved.entries, [{url:urls[0],title:'a'}, {current:true}, {url:urls[2],title:'c'}]);
  assert.equal(saved.index, 1);
  assert.deepEqual(saved.position, {x:0,y:900});
  assert.deepEqual(tabNavigationCheckpoint(JSON.parse(JSON.stringify(saved)), urls[1]), saved);
  assert.equal(tabNavigationCheckpoint(saved, urls[2]), null);
  const mismatched = tabNavigationCheckpoint({...saved, position:{url:urls[2], x:0, y:700}, index:0}, urls[1]);
  assert.deepEqual(mismatched, {urlKey:saved.urlKey});
});

test('restoring a tab loads only its inert bootstrap before containment and only its active URL afterwards', async () => {
  const wc = new EventEmitter(), saved = makeCheckpoint();
  const visits = [];
  let entries, index;
  wc.navigationHistory = {
    async restore(options) { entries = [...options.entries]; index = options.index; visits.push(entries[index].url); },
    getActiveIndex:() => index,
    goToIndex(next) { index = next; visits.push(entries[index].url); queueMicrotask(() => wc.emit('did-finish-load')); },
    removeEntryAtIndex(removed) { assert.equal(removed, 0); entries.splice(removed, 1); index--; return true; },
  };
  wc.loadURL = () => assert.fail('A successful restore uses the seeded history.');
  assert.equal(await primeTabNavigation(wc, saved, urls[1]), true);
  assert.deepEqual(visits, ['about:blank']);
  assert.equal(await resumeTabNavigation(wc, saved.index), true);
  assert.deepEqual(visits, ['about:blank', urls[1]]);
  assert.equal(index, 1);
  assert.deepEqual(entries.map(e => e.url), urls);
  assert.equal(wc.listenerCount('did-fail-load'), 0);
});

test('missing history support keeps the normal inert bootstrap and a failed resume dispatches once', async () => {
  const visits = [];
  assert.equal(await primeTabNavigation({loadURL:async url => visits.push(url)}, makeCheckpoint(), urls[1]), false);
  assert.deepEqual(visits, ['about:blank']);
  const wc = new EventEmitter();
  let attempts = 0;
  wc.navigationHistory = {goToIndex() { attempts++; queueMicrotask(() => wc.emit('did-fail-load', {}, -105, 'Navigation failed', urls[1], true)); }};
  await assert.rejects(resumeTabNavigation(wc, 1), /Navigation failed/);
  assert.equal(attempts, 1);
  assert.equal(wc.listenerCount('did-finish-load'), 0);
});

test('large transient history entries are omitted from durable state while nearby pages and scroll survive', async () => {
  const marker = 'TRANSIENT_FIXTURE_DATA';
  const data = 'data:text/html,' + marker + 'x'.repeat(2 * 1024 * 1024);
  const entries = [
    {url:urls[0], title:'First'}, {url:data, title:marker},
    {url:'blob:https://fixture.test/object', title:marker}, {url:'file:///tmp/fixture',title:marker},
    {url:'chrome://settings/',title:marker}, {url:'https://user:password@fixture.test/',title:marker},
    {url:urls[1],title:'Selected'}, {url:urls[2],title:'Next'},
  ];
  const saved = tabNavigationCheckpoint({url:urls[1],index:6,entries,position:{url:urls[1],x:0,y:900}}, urls[1]);
  assert.deepEqual(saved.entries, [{url:urls[0],title:'First'}, {current:true}, {url:urls[2],title:'Next'}]);
  assert.equal(saved.index, 1);
  assert.equal(saved.omittedEntries, 5);
  const json = JSON.stringify(saved);
  assert.ok(!json.includes(marker) && !json.includes('password'));
  assert.ok(Buffer.byteLength(json) < 1000);
  assert.deepEqual(tabNavigationCheckpoint(JSON.parse(json), urls[1]), saved);
  const transientCurrent = tabNavigationCheckpoint({url:data,index:1,entries:[entries[0],entries[1]],position:{url:data,x:0,y:500}}, data);
  assert.deepEqual(transientCurrent.entries, [{url:urls[0],title:'First'}, {current:true}]);
  assert.equal(transientCurrent.position.y, 500);
  assert.ok(Buffer.byteLength(JSON.stringify(transientCurrent)) < 1000);
  assert.ok(!JSON.stringify(transientCurrent).includes(marker));
});

test('bounded history favors the selected entry and its nearest Back and Forward pages', () => {
  for (const urlSize of [6, 3000]) {
    const entries = Array.from({length:200}, (_, i) => ({url:'https://fixture.test/'+i+'/'+'x'.repeat(urlSize), title:'Example'.repeat(1000)}));
    const index=100, url=entries[index].url;
    const saved=tabNavigationCheckpoint({entries,index,url},url);
    assert.ok(saved.entries.length <= 32);
    assert.ok(Buffer.byteLength(JSON.stringify(saved)) <= 32 * 1024);
    assert.equal(saved.omittedEntries, entries.length - saved.entries.length);
    assert.equal(saved.entries[saved.index-1].url, entries[index-1].url);
    assert.equal(saved.entries[saved.index+1].url, entries[index+1].url);
    assert.ok(saved.entries.every(entry=>entry.current || entry.title.length <= 256));
  }
});
