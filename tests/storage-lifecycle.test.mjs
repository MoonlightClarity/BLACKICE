import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { StorageReclaimer } from '../lib/storage-reclaim.mjs';
import { StorageManager } from '../lib/storage-management.mjs';

test('StorageReclaimer previews and removes retired planning-browser data while preserving live conversations and archives', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'blackice-lifecycle-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const dataDir = path.join(root, 'data');

  // Create retired planning-browser data
  await fs.mkdir(path.join(dataDir, 'planning-browser', 'requests'), { recursive: true });
  await fs.writeFile(path.join(dataDir, 'planning-browser', 'requests', 'req-1.json'), '{"retired":true,"pad":"' + 'x'.repeat(256) + '"}');
  await fs.writeFile(path.join(dataDir, 'planning-organization.json'), '{"groups":[]}');
  await fs.writeFile(path.join(dataDir, 'planning-organization.json.bak'), '{"groups":[]}');

  // Create live conversation and context archive that must remain untouched
  await fs.mkdir(path.join(dataDir, 'conversations'), { recursive: true });
  await fs.writeFile(path.join(dataDir, 'conversations', 'chat-keep.json'), '{"id":"chat-keep","pinned":true}');
  await fs.mkdir(path.join(dataDir, 'context-archives'), { recursive: true });
  await fs.writeFile(path.join(dataDir, 'context-archives', 'keep.txt'), 'archived context');

  const reclaimer = new StorageReclaimer({ dataDir });
  const before = await reclaimer.overview();
  const bucket = before.buckets.find(b => b.id === 'retiredPlanningBrowser');
  assert.ok(bucket, 'overview previews retiredPlanningBrowser bucket');
  assert.equal(bucket.files, 3);
  assert.ok(bucket.bytes > 256);

  const result = await reclaimer.apply('retiredPlanningBrowser');
  assert.equal(result.scope, 'retiredPlanningBrowser');
  assert.equal(result.removed, 3);
  assert.equal(result.bytes, bucket.bytes);

  // Retired data is gone
  await assert.rejects(fs.stat(path.join(dataDir, 'planning-browser')), { code: 'ENOENT' });
  await assert.rejects(fs.stat(path.join(dataDir, 'planning-organization.json')), { code: 'ENOENT' });
  await assert.rejects(fs.stat(path.join(dataDir, 'planning-organization.json.bak')), { code: 'ENOENT' });

  // Live conversation and its archive remain intact
  assert.equal(await fs.readFile(path.join(dataDir, 'conversations', 'chat-keep.json'), 'utf8'), '{"id":"chat-keep","pinned":true}');
  assert.equal(await fs.readFile(path.join(dataDir, 'context-archives', 'keep.txt'), 'utf8'), 'archived context');

  // Subsequent overview no longer shows retiredPlanningBrowser
  const after = await reclaimer.overview();
  assert.equal(after.buckets.find(b => b.id === 'retiredPlanningBrowser'), undefined);
});

test('StorageManager retention policy keeps archiveRetentionDays off by default and validates opt-in values', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'blackice-policy-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const dataDir = path.join(root, 'data');
  await fs.mkdir(dataDir, { recursive: true });

  const manager = new StorageManager({ dataDir });
  const initial = await manager.policy();
  assert.equal(initial.autoClearTemporaryOnStartup, false);
  assert.equal(initial.archiveRetentionDays, null);

  const updated = await manager.configurePolicy({ autoClearTemporaryOnStartup: true, archiveRetentionDays: 30 });
  assert.equal(updated.autoClearTemporaryOnStartup, true);
  assert.equal(updated.archiveRetentionDays, 30);

  const reloaded = await manager.policy();
  assert.equal(reloaded.archiveRetentionDays, 30);

  // Clearing back to off (null) works
  const disabled = await manager.configurePolicy({ autoClearTemporaryOnStartup: false, archiveRetentionDays: null });
  assert.equal(disabled.archiveRetentionDays, null);

  await assert.rejects(
    () => manager.configurePolicy({ autoClearTemporaryOnStartup: false, archiveRetentionDays: 0 }),
    /retention/i,
  );
  await assert.rejects(
    () => manager.configurePolicy({ autoClearTemporaryOnStartup: false, archiveRetentionDays: 9999 }),
    /retention/i,
  );
});
