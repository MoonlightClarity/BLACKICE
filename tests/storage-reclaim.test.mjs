import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { ConversationReclaimer, liveChatIds } from '../lib/conversation-reclaim.mjs';
import { StorageReclaimer } from '../lib/storage-reclaim.mjs';
import { effectLedgers, reclaimEffectReceipts } from '../lib/operational-effect-retention.mjs';

const LEDGER = 'native-effects-' + 'a'.repeat(32) + '.json.effects';

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'blackice-reclaim-'));
  const dataDir = path.join(root, 'data');
  await fs.mkdir(path.join(dataDir, 'conversations'), { recursive: true });
  await fs.mkdir(path.join(dataDir, 'task-state'), { recursive: true });
  await fs.mkdir(path.join(dataDir, 'task-state-archives'), { recursive: true });
  return { root, dataDir };
}

async function writeChat(dataDir, id, { external = 'captured output', review = '{"review":1}', modular = '{"modular":1}', state = '{"task":1}', archive = '{"archive":1}' } = {}) {
  await fs.writeFile(path.join(dataDir, 'conversations', id + '.json'), '{}');
  await fs.mkdir(path.join(dataDir, 'task-external-context', id), { recursive: true });
  await fs.writeFile(path.join(dataDir, 'task-external-context', id, 'capture.txt'), external);
  await fs.mkdir(path.join(dataDir, 'outcome-reviews', id), { recursive: true });
  await fs.writeFile(path.join(dataDir, 'outcome-reviews', id, 'review.json'), review);
  await fs.mkdir(path.join(dataDir, 'modular-outcomes', id), { recursive: true });
  await fs.writeFile(path.join(dataDir, 'modular-outcomes', id, 'modular.json'), modular);
  await fs.writeFile(path.join(dataDir, 'task-state', id + '.json'), state);
  await fs.mkdir(path.join(dataDir, 'task-state-archives', id), { recursive: true });
  await fs.writeFile(path.join(dataDir, 'task-state-archives', id, 'revision.json'), archive);
}

async function writeLedger(dataDir, { taskId, sidecarBody = '{"result":"kept"}' } = {}) {
  const journal = path.join(dataDir, 'task-state', LEDGER);
  const db = new DatabaseSync(journal + '.sqlite');
  db.exec("CREATE TABLE receipts(seq INTEGER PRIMARY KEY AUTOINCREMENT,operation_id TEXT UNIQUE NOT NULL,task_id TEXT NOT NULL,node_id TEXT NOT NULL,adapter TEXT NOT NULL,state TEXT NOT NULL,operation_key TEXT,payload TEXT NOT NULL);");
  db.exec("CREATE TABLE resources(operation_id TEXT NOT NULL,resource_key TEXT NOT NULL,PRIMARY KEY(operation_id,resource_key)) WITHOUT ROWID;");
  const results = path.join(dataDir, 'task-state', LEDGER + '.results');
  await fs.mkdir(results, { recursive: true });
  const sha = 'b'.repeat(64);
  await fs.writeFile(path.join(results, sha + '.json'), sidecarBody);
  const payload = JSON.stringify({ operationId: 'op-1', taskId, nodeId: 'node-1', runId: 'run-1', adapter: 'relay_workspace', state: 'unknown', resources: [], resultRef: { sha256: sha, bytes: sidecarBody.length } });
  db.prepare('INSERT INTO receipts(operation_id,task_id,node_id,adapter,state,payload) VALUES(?,?,?,?,?,?)').run('op-1', taskId, 'node-1', 'relay_workspace', 'unknown', payload);
  db.prepare('INSERT INTO resources(operation_id,resource_key) VALUES(?,?)').run('op-1', 'path:/tmp/x');
  db.close();
  return { sha, results };
}

test('a removed chat takes its captured artifacts with it', async () => {
  const { dataDir } = await fixture();
  await writeChat(dataDir, 'chat-1');
  const reclaimer = new ConversationReclaimer({ dataDir });
  const plan = await reclaimer.plan(['chat-1']);
  assert.equal(plan.roots.length, 1);
  assert.ok(plan.bytes > 0, 'the chat occupies disk');
  assert.ok(plan.details[0].items.some(item => item.kind === 'externalContext'));
  assert.ok(plan.details[0].items.some(item => item.kind === 'taskState'));
  const purged = await reclaimer.purge(['chat-1']);
  assert.ok(purged.bytes > 0);
  assert.equal(purged.errors.length, 0);
  await assert.rejects(fs.stat(path.join(dataDir, 'task-external-context', 'chat-1')), { code: 'ENOENT' });
  await assert.rejects(fs.stat(path.join(dataDir, 'task-state', 'chat-1.json')), { code: 'ENOENT' });
  await assert.rejects(fs.stat(path.join(dataDir, 'task-state-archives', 'chat-1')), { code: 'ENOENT' });
  // The saved conversation file itself belongs to the conversation store.
  await fs.stat(path.join(dataDir, 'conversations', 'chat-1.json'));
});

test('the receipts of a removed chat are freed and their sidecars go with them', async () => {
  const { dataDir } = await fixture();
  await writeChat(dataDir, 'chat-1');
  const { sha, results } = await writeLedger(dataDir, { taskId: 'chat-1' });
  const reclaimer = new ConversationReclaimer({ dataDir });
  const purged = await reclaimer.purge(['chat-1']);
  assert.equal(purged.receipts, 1);
  assert.equal(purged.sidecars, 1);
  await assert.rejects(fs.stat(path.join(results, sha + '.json')), { code: 'ENOENT' });
  const ledgers = await effectLedgers(dataDir);
  assert.equal(ledgers.length, 1);
});

test('a receipt of a live chat survives the reclaim of another chat', async () => {
  const { dataDir } = await fixture();
  await writeChat(dataDir, 'chat-live');
  await writeChat(dataDir, 'chat-gone');
  const { sha, results } = await writeLedger(dataDir, { taskId: 'chat-live' });
  const reclaimer = new ConversationReclaimer({ dataDir });
  await reclaimer.purge(['chat-gone']);
  await fs.stat(path.join(results, sha + '.json'));
  const summary = await reclaimEffectReceipts({ dataDir, taskIds: ['chat-live'] });
  assert.equal(summary.receipts, 1);
});

test('artifacts of a chat that no longer exists are reported as reclaimable', async () => {
  const { dataDir } = await fixture();
  await writeChat(dataDir, 'chat-live');
  await writeChat(dataDir, 'chat-gone');
  await fs.rm(path.join(dataDir, 'conversations', 'chat-gone.json'));
  const live = await liveChatIds(dataDir);
  assert.equal(live.has('chat-gone'), false);
  const reclaimer = new ConversationReclaimer({ dataDir });
  const dead = await reclaimer.deadArtifacts({ live });
  assert.equal(dead.length, 3);
  assert.ok(dead.every(item => item.id === 'chat-gone'));
  const overview = await new StorageReclaimer({ dataDir }).overview();
  const bucket = overview.buckets.find(item => item.id === 'deadChatArtifacts');
  assert.ok(bucket, 'the removed chat is listed');
  assert.ok(bucket.bytes > 0);
});

test('reclaiming removed chat artifacts frees the disk', async () => {
  const { dataDir } = await fixture();
  await writeChat(dataDir, 'chat-gone');
  await fs.rm(path.join(dataDir, 'conversations', 'chat-gone.json'));
  const reclaimer = new StorageReclaimer({ dataDir });
  const result = await reclaimer.apply('deadChatArtifacts');
  assert.ok(result.bytes > 0);
  await assert.rejects(fs.stat(path.join(dataDir, 'task-external-context', 'chat-gone')), { code: 'ENOENT' });
  const again = await reclaimer.overview();
  assert.equal(again.buckets.find(item => item.id === 'deadChatArtifacts'), undefined);
});

test('a leftover temporary file from an interrupted save is reclaimable', async () => {
  const { dataDir } = await fixture();
  const stale = path.join(dataDir, 'runs.json.11111111-2222-3333-4444-555555555555.tmp');
  await fs.writeFile(stale, 'half written');
  const old = new Date(Date.now() - 8 * 60 * 60 * 1000);
  await fs.utimes(stale, old, old);
  const reclaimer = new StorageReclaimer({ dataDir });
  const overview = await reclaimer.overview();
  const bucket = overview.buckets.find(item => item.id === 'staleTemporaryFiles');
  assert.ok(bucket, 'the leftover file is listed');
  assert.ok(bucket.bytes > 0);
  const result = await reclaimer.apply('staleTemporaryFiles');
  assert.equal(result.files, 1);
  await assert.rejects(fs.stat(stale), { code: 'ENOENT' });
});

test('an unsupported reclaim scope is refused', async () => {
  const { dataDir } = await fixture();
  await assert.rejects(new StorageReclaimer({ dataDir }).apply('everything'), { code: 'STORAGE_RECLAIM_INVALID' });
});
