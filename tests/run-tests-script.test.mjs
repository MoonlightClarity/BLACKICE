import test from 'node:test';
import assert from 'node:assert/strict';
import { selectTests, parseArgs, TEST_GROUPS } from '../scripts/run-tests.mjs';

test('run-tests selects domain groups deterministically and rejects unknown groups', () => {
  const sample = [
    'browser-driver.test.mjs',
    'firefox-driver.test.mjs',
    'firefox-lazy.test.mjs',
    'provider-catalog.test.mjs',
    'planning-graph.test.mjs',
    'skill-store.test.mjs',
    'direct-connector.test.mjs',
  ];
  assert.deepEqual(selectTests(sample, { group: 'firefox' }), ['firefox-driver.test.mjs', 'firefox-lazy.test.mjs']);
  assert.deepEqual(selectTests(sample, { group: 'browser' }), ['browser-driver.test.mjs']);
  assert.deepEqual(selectTests(sample, { group: 'providers' }), ['provider-catalog.test.mjs']);
  assert.deepEqual(selectTests(sample, { group: 'planning' }), ['planning-graph.test.mjs']);
  assert.deepEqual(selectTests(sample, { group: 'skills' }), ['skill-store.test.mjs']);
  assert.deepEqual(selectTests(sample, { group: 'direct' }), ['direct-connector.test.mjs']);
  assert.ok(Object.keys(TEST_GROUPS).length >= 6);
  assert.throws(() => selectTests(sample, { group: 'nonexistent' }), /Unknown test group/);
});

test('run-tests shards partition the full file list cleanly with no overlaps or drops', () => {
  const files = Array.from({ length: 19 }, (_, idx) => `suite-${String(idx).padStart(2, '0')}.test.mjs`);
  const shards = [1, 2, 3, 4].map(i => selectTests(files, { shard: `${i}/4` }));
  const combined = shards.flat().sort();
  assert.deepEqual(combined, [...files].sort());
  assert.equal(new Set(combined).size, files.length);
  assert.throws(() => selectTests(files, { shard: '0/4' }), /Invalid shard/);
  assert.throws(() => selectTests(files, { shard: '5/4' }), /Invalid shard/);
  assert.throws(() => selectTests(files, { shard: 'bad' }), /Invalid shard/);
});

test('run-tests parses CLI options and rejects invalid concurrency or unknown flags', () => {
  assert.deepEqual(parseArgs(['--group', 'firefox', '--concurrency', '2', '--dry-run']), {
    group: 'firefox',
    shard: null,
    concurrency: 2,
    dryRun: true,
    listGroups: false,
  });
  assert.throws(() => parseArgs(['--concurrency', '0']), /Invalid concurrency/);
  assert.throws(() => parseArgs(['--bogus']), /Unknown or incomplete option/);
});
