import test from 'node:test';
import assert from 'node:assert/strict';
import { LineageMap } from '../lib/conversations.mjs';

const entry = (id, parentRunId, taskId = null) => ({ id, parentRunId, taskId });
// The previous walk, kept here as the specification of what a root is.
const reference = (map, start) => {
  let root = start; const seen = new Set();
  while (root.parentRunId && map.has(root.parentRunId) && !seen.has(root.id)) { seen.add(root.id); root = map.get(root.parentRunId); }
  return root.taskId || root.id;
};
const agrees = map => { for (const item of map.values()) assert.equal(map.rootId(item), reference(map, item), item.id); };

test('a turn belongs to the conversation its parent chain ends in', () => {
  const map = new LineageMap();
  map.set('a', entry('a', null, 'task-a')); map.set('b', entry('b', 'a', 'task-a')); map.set('c', entry('c', 'b', 'task-a'));
  assert.equal(map.rootId(map.get('c')), 'task-a');
  map.set('x', entry('x', null)); assert.equal(map.rootId(map.get('x')), 'x');
  agrees(map);
});

test('a missing parent ends the chain, and a parent that arrives later is picked up', () => {
  const map = new LineageMap();
  map.set('child', entry('child', 'late'));
  assert.equal(map.rootId(map.get('child')), 'child');
  map.set('late', entry('late', null, 'task-late'));
  assert.equal(map.rootId(map.get('child')), 'task-late');
  agrees(map);
});

test('changed links, a changed root task, and deletions are never answered from memory', () => {
  const map = new LineageMap();
  for (const [id, parent] of [['a', null], ['b', 'a'], ['c', 'b'], ['d', null], ['e', 'd']]) map.set(id, entry(id, parent));
  agrees(map);
  map.set('c', entry('c', 'e'));
  assert.equal(map.rootId(map.get('c')), 'd'); agrees(map);
  map.set('a', entry('a', null, 'renamed'));
  assert.equal(map.rootId(map.get('b')), 'renamed'); agrees(map);
  map.delete('a');
  assert.equal(map.rootId(map.get('b')), 'b'); agrees(map);
});

test('a parent cycle terminates exactly as the earlier walk did', () => {
  const map = new LineageMap();
  map.set('p', entry('p', 'q')); map.set('q', entry('q', 'p'));
  agrees(map);
});

test('a long conversation answers every turn quickly', () => {
  const map = new LineageMap(); let parent = null;
  for (let index = 0; index < 4000; index++) { const id = 't' + index; map.set(id, entry(id, parent, 'root')); parent = id; }
  const start = performance.now();
  for (let pass = 0; pass < 5; pass++) for (const item of map.values()) assert.equal(map.rootId(item), 'root');
  assert.ok(performance.now() - start < 500, 'twenty thousand lookups on one 4,000-turn chain stay well under half a second');
});
