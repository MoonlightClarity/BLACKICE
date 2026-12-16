import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { ConversationReclaimer, liveChatIds } from '../lib/conversation-reclaim.mjs';
import { StorageReclaimer } from '../lib/storage-reclaim.mjs';
import { effectLedgers, effectReceiptOwners, reclaimEffectReceipts, reclaimOrphanSidecars } from '../lib/operational-effect-retention.mjs';
import { DirectExecutionJobs } from '../lib/direct-execution-jobs.mjs';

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

test('an empty selection never removes every receipt in the profile', async () => {
  const { dataDir } = await fixture();
  await writeChat(dataDir, 'chat-live');
  const { sha, results } = await writeLedger(dataDir, { taskId: 'chat-live' });
  const summary = await reclaimEffectReceipts({ dataDir, taskIds: [] });
  assert.equal(summary.receipts, 0, 'nothing was removed');
  assert.equal(summary.sidecars, 0);
  // The live chat keeps its receipt and its result.
  const ledgers = await effectLedgers(dataDir);
  const owners = effectReceiptOwners(ledgers[0].sqlite);
  assert.equal(owners.length, 1);
  assert.equal(owners[0].task_id, 'chat-live');
  await fs.stat(path.join(results, sha + '.json'));
});

test('a result another receipt still points at is not removed', async () => {
  const { dataDir } = await fixture();
  await writeChat(dataDir, 'chat-gone');
  await writeChat(dataDir, 'chat-live');
  const { sha, results } = await writeLedger(dataDir, { taskId: 'chat-live' });
  // A second chat points at the same captured result.
  const ledgers = await effectLedgers(dataDir);
  const db = new DatabaseSync(ledgers[0].sqlite);
  db.prepare('INSERT INTO receipts(operation_id,task_id,node_id,adapter,state,payload) VALUES(?,?,?,?,?,?)').run('op-2', 'chat-gone', 'node-1', 'relay_workspace', 'unknown',
    JSON.stringify({ operationId: 'op-2', taskId: 'chat-gone', nodeId: 'node-1', runId: 'run-1', adapter: 'relay_workspace', state: 'unknown', resources: [], resultRef: { sha256: sha, bytes: 20 } }));
  db.close();
  const reclaimer = new ConversationReclaimer({ dataDir });
  await reclaimer.purge(['chat-gone']);
  // The live chat still needs that result.
  await fs.stat(path.join(results, sha + '.json'));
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
  const kinds = dead.filter(item => item.id === 'chat-gone').map(item => item.kind);
  assert.ok(kinds.includes('externalContext'));
  assert.ok(kinds.includes('outcomeReviews'));
  assert.ok(kinds.includes('modularOutcomes'));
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

test('a chat that is still running is not treated as a removed chat', async () => {
  const { dataDir } = await fixture();
  await writeChat(dataDir, 'chat-running');
  await fs.rm(path.join(dataDir, 'conversations', 'chat-running.json'));
  const reclaimer = new StorageReclaimer({ dataDir, liveIds: ['chat-running'] });
  const dead = await reclaimer.deadArtifacts();
  assert.equal(dead.filter(item => item.id === 'chat-running').length, 0, 'a running chat keeps its artifacts');
});

test('task continuity of a removed chat is reclaimable', async () => {
  const { dataDir } = await fixture();
  await writeChat(dataDir, 'chat-gone');
  await fs.rm(path.join(dataDir, 'conversations', 'chat-gone.json'));
  const reclaimer = new StorageReclaimer({ dataDir });
  const dead = await reclaimer.deadArtifacts();
  const kinds = dead.filter(item => item.id === 'chat-gone').map(item => item.kind);
  assert.ok(kinds.includes('taskState'), 'the task continuity file is listed');
  assert.ok(kinds.includes('taskStateArchives'), 'the task continuity archive is listed');
  const result = await reclaimer.apply('deadChatArtifacts');
  assert.ok(result.bytes > 0);
  await assert.rejects(fs.stat(path.join(dataDir, 'task-state', 'chat-gone.json')), { code: 'ENOENT' });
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

test('only settled direct action records are reclaimed', async () => {
  const { dataDir } = await fixture();
  const jobs = new DirectExecutionJobs({ dataDir });
  await jobs.init();
  const insert = (id, owner, terminal, status) => jobs.db.prepare('INSERT INTO jobs(id,owner_id,request_id,request_digest,status,terminal,created_at,metadata,browser_owner) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(id, 'owner', 'req-' + id, 'a'.repeat(64), status, terminal, new Date().toISOString(), '{}', owner);
  insert('done', 'connector-1', 1, 'succeeded');
  insert('busy', 'connector-1', 0, 'running');
  const result = await jobs.reclaimOwners(['connector-1']);
  assert.equal(result.rows, 1, 'only the settled record was removed');
  const left = jobs.db.prepare('SELECT id FROM jobs').all().map(row => row.id);
  assert.deepEqual(left, ['busy']);
  await jobs.close();
});

test('the execution journal of a removed chat is reclaimable', async () => {
  const { dataDir } = await fixture();
  await writeChat(dataDir, 'chat-gone');
  await fs.writeFile(path.join(dataDir, 'task-state', 'chat-gone.execution.json'), '{"receipts":[]}');
  await fs.rm(path.join(dataDir, 'conversations', 'chat-gone.json'));
  const reclaimer = new StorageReclaimer({ dataDir });
  const dead = await reclaimer.deadArtifacts();
  const kinds = dead.filter(item => item.id === 'chat-gone').map(item => item.kind);
  assert.ok(kinds.includes('taskState'), 'the execution journal is listed with the task continuity');
  const result = await reclaimer.apply('deadChatArtifacts');
  assert.ok(result.bytes > 0);
  await assert.rejects(fs.stat(path.join(dataDir, 'task-state', 'chat-gone.execution.json')), { code: 'ENOENT' });
});

test('a live chat is honoured even when no conversation file is saved', async () => {
  const { dataDir } = await fixture();
  await fs.rm(path.join(dataDir, 'conversations'), { recursive: true, force: true });
  const live = await liveChatIds(dataDir, fs, ['run-live']);
  assert.equal(live.has('run-live'), true, 'the caller knew this chat was live');
});

test('a running chat keeps its artifacts even without a saved conversation', async () => {
  const { dataDir } = await fixture();
  await writeChat(dataDir, 'chat-running');
  await fs.rm(path.join(dataDir, 'conversations', 'chat-running.json'));
  const reclaimer = new StorageReclaimer({ dataDir, liveIds: ['chat-running'] });
  const dead = await reclaimer.deadArtifacts();
  assert.equal(dead.filter(item => item.id === 'chat-running').length, 0, 'a running chat keeps its artifacts');
});

test('a captured result nothing points at is removed by the sweep', async () => {
  const { dataDir } = await fixture();
  await writeChat(dataDir, 'chat-live');
  await writeLedger(dataDir, { taskId: 'chat-live' });
  const orphan = path.join(dataDir, 'task-state', LEDGER + '.results', 'c'.repeat(64) + '.json');
  await fs.writeFile(orphan, '{"result":"orphaned"}');
  const old = new Date(Date.now() - 60 * 60 * 1000);
  await fs.utimes(orphan, old, old);
  const reclaimer = new StorageReclaimer({ dataDir });
  const overview = await reclaimer.overview();
  assert.ok(overview.buckets.find(item => item.id === 'orphanSidecars'), 'the unreferenced result is listed');
  const result = await reclaimer.apply('orphanSidecars');
  assert.equal(result.removed, 1);
  await assert.rejects(fs.stat(orphan), { code: 'ENOENT' });
});

test('a result that appeared during the sweep is left to a later sweep', async () => {
  const { dataDir } = await fixture();
  await writeChat(dataDir, 'chat-live');
  await writeLedger(dataDir, { taskId: 'chat-live' });
  const fresh = path.join(dataDir, 'task-state', LEDGER + '.results', 'd'.repeat(64) + '.json');
  await fs.writeFile(fresh, '{"result":"in flight"}');
  // The sweep began a second ago: this result appeared while it was running.
  const result = await reclaimOrphanSidecars({ dataDir, startedAt: Date.now() - 1000 });
  assert.equal(result.sidecars, 0, 'nothing was removed');
  assert.equal(result.skipped, 1);
  await fs.stat(fresh);
});

test('the reclaim of a removed chat takes the lock the operational guard publishes under', async () => {
  const { dataDir } = await fixture();
  await writeChat(dataDir, 'chat-gone');
  await writeLedger(dataDir, { taskId: 'chat-gone' });
  const keys = [];
  const store = { enqueue: (key, operation) => { keys.push(key); return operation(); } };
  const reclaimer = new ConversationReclaimer({ dataDir, store });
  await reclaimer.purge(['chat-gone']);
  assert.ok(keys.includes('native-effects-' + 'a'.repeat(32)), 'the ledger lock was taken');
});

test('a sweep removes every unreferenced result even in small batches', async () => {
  const { dataDir } = await fixture();
  await writeChat(dataDir, 'chat-live');
  await writeLedger(dataDir, { taskId: 'chat-live' });
  const results = path.join(dataDir, 'task-state', LEDGER + '.results');
  const orphans = [];
  for (let index = 0; index < 5; index++) {
    const file = path.join(results, String(index).repeat(64) + '.json');
    await fs.writeFile(file, '{"result":"orphaned"}');
    const old = new Date(Date.now() - 60 * 60 * 1000);
    await fs.utimes(file, old, old);
    orphans.push(file);
  }
  const summary = await reclaimOrphanSidecars({ dataDir, chunkSize: 2 });
  assert.equal(summary.sidecars, 5, 'every unreferenced result was removed');
  assert.equal(summary.locked, false, 'the report says the ledger lock was not available');
  for (const file of orphans) await assert.rejects(fs.stat(file), { code: 'ENOENT' });
});

test('the storage report says when the ledger lock is not available', async () => {
  const { dataDir } = await fixture();
  const overview = await new StorageReclaimer({ dataDir }).overview();
  assert.ok(overview.problems.some(item => item.scope === 'operationalLedgerLock'), 'the missing lock is reported');
});

test('an unsupported reclaim scope is refused', async () => {
  const { dataDir } = await fixture();
  await assert.rejects(new StorageReclaimer({ dataDir }).apply('everything'), { code: 'STORAGE_RECLAIM_INVALID' });
});
