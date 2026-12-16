import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readFile, writeFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const run = promisify(execFile);
const script = path.join(import.meta.dirname, '..', 'scripts', 'compact-operational-effects.mjs');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

async function journal(records) {
  const profile = await mkdtemp(path.join(tmpdir(), 'blackice-effects-journal-'));
  const directory = path.join(profile, 'data', 'task-state');
  await mkdir(directory, { recursive: true });
  const base = path.join(directory, 'native-effects-journal.json.effects');
  const db = new DatabaseSync(base + '.sqlite');
  db.exec('CREATE TABLE receipts(seq INTEGER PRIMARY KEY AUTOINCREMENT,operation_id TEXT UNIQUE NOT NULL,task_id TEXT NOT NULL,node_id TEXT NOT NULL,adapter TEXT NOT NULL,state TEXT NOT NULL,operation_key TEXT,payload TEXT NOT NULL);');
  const insert = db.prepare('INSERT INTO receipts(operation_id,task_id,node_id,adapter,state,operation_key,payload) VALUES(?,?,?,?,?,?,?)');
  for (const record of records) insert.run(record.operationId, 'task', 'agent', record.adapter || 'relay_browser', record.state || 'unknown', 'operation:' + record.operationId, JSON.stringify(record));
  db.close();
  return { profile, base };
}

const oversized = () => ({ operationId: 'op-1', taskId: 'task', runId: 'run', nodeId: 'agent', adapter: 'relay_browser', action: 'click', effect: 'commit', operationKey: 'operation:op-1', resources: [], state: 'unknown', deliveryState: 'returned', descriptor: { effect: 'commit', operationKey: 'operation:op-1', resources: [] }, evidence: [], interpretations: [], result: { success: true, contentItems: [{ type: 'inputText', text: 'x'.repeat(200 * 1024) }] } });

test('compaction moves an oversized result into a verified sidecar and keeps the receipt', async t => {
  const record = oversized();
  const { profile, base } = await journal([record]);
  t.after(async () => { await rm(profile, { recursive: true, force: true }); });
  await run(process.execPath, [script, profile], { timeout: 120000 });
  const db = new DatabaseSync(base + '.sqlite');
  let rows;
  try { rows = db.prepare('SELECT payload FROM receipts').all(); } finally { db.close(); }
  assert.equal(rows.length, 1, 'the receipt is retained');
  const row = JSON.parse(rows[0].payload);
  assert.equal(row.result, undefined, 'the oversized result leaves the journal row');
  assert.ok(row.resultRef, 'the receipt keeps a reference');
  const bytes = await readFile(path.join(base + '.results', row.resultRef.sha256 + '.json'));
  assert.equal(bytes.length, row.resultRef.bytes);
  assert.equal(digest(bytes), row.resultRef.sha256);
  assert.deepEqual(JSON.parse(bytes.toString('utf8')), record.result);
});

test('compaction rewrites a corrupt sidecar instead of trusting its presence', async t => {
  const { profile, base } = await journal([oversized()]);
  t.after(async () => { await rm(profile, { recursive: true, force: true }); });
  const record = oversized();
  const expected = Buffer.from(JSON.stringify(record.result), 'utf8');
  const sha256 = digest(expected);
  await mkdir(base + '.results', { recursive: true });
  await writeFile(path.join(base + '.results', sha256 + '.json'), Buffer.from('corrupted'));
  await run(process.execPath, [script, profile], { timeout: 120000 });
  const bytes = await readFile(path.join(base + '.results', sha256 + '.json'));
  assert.equal(digest(bytes), sha256, 'the corrupt sidecar is rewritten with the real result');
  const db = new DatabaseSync(base + '.sqlite');
  let row;
  try { row = JSON.parse(db.prepare('SELECT payload FROM receipts').all()[0].payload); } finally { db.close(); }
  assert.equal(row.result, undefined, 'the inline result is dropped only after the sidecar verifies');
  assert.equal(row.resultRef.sha256, sha256);
});

test('compaction refuses to run while BLACKICE owns the profile', async t => {
  const { profile, base } = await journal([oversized()]);
  t.after(async () => { await rm(profile, { recursive: true, force: true }); });
  await writeFile(path.join(profile, 'desktop-runtime.json'), JSON.stringify({ pid: process.pid, version: '2.40.197' }));
  await assert.rejects(() => run(process.execPath, [script, profile], { timeout: 120000 }), /BLACKICE is running/);
  const db = new DatabaseSync(base + '.sqlite');
  let row;
  try { row = JSON.parse(db.prepare('SELECT payload FROM receipts').all()[0].payload); } finally { db.close(); }
  assert.ok(row.result, 'the receipt is untouched when the app still owns the journal');
});

test('prune keeps a referenced sidecar and removes an unreferenced one', async t => {
  const { profile, base } = await journal([oversized()]);
  t.after(async () => { await rm(profile, { recursive: true, force: true }); });
  await run(process.execPath, [script, profile], { timeout: 120000 });
  const directory = base + '.results';
  const referenced = (await readdir(directory)).find(name => name.endsWith('.json'));
  assert.ok(referenced, 'the migrated result has a sidecar');
  const orphan = path.join(directory, 'f'.repeat(64) + '.json');
  await writeFile(orphan, 'orphan');
  await run(process.execPath, [script, profile, '--prune'], { timeout: 120000 });
  assert.ok((await readdir(directory)).includes(referenced), 'a referenced sidecar survives the prune');
  assert.ok(!(await readdir(directory)).includes(path.basename(orphan)), 'an unreferenced sidecar is removed');
});

test('a legacy patch refusal keeps its inline result', async t => {
  const record = oversized();
  record.adapter = 'relay_workspace';
  record.action = 'patch';
  record.effect = 'interact';
  record.deliveryState = 'returned';
  const { profile, base } = await journal([record]);
  t.after(async () => { await rm(profile, { recursive: true, force: true }); });
  await run(process.execPath, [script, profile], { timeout: 120000 });
  const db = new DatabaseSync(base + '.sqlite');
  let row;
  try { row = JSON.parse(db.prepare('SELECT payload FROM receipts').all()[0].payload); } finally { db.close(); }
  assert.ok(row.result, 'the legacy refusal result stays inline');
  assert.equal(row.resultRef, undefined, 'it is not moved into a sidecar');
});
