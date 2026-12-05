import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ConversationArchive } from '../lib/conversations.mjs';

class Engine extends EventEmitter {
  runs = new Map();
  persists = 0;
  listRuns() { return [...this.runs.values()]; }
  getRun(id) {
    if (!this.runs.has(id)) throw Error('Cold turn');
    return structuredClone(this.runs.get(id));
  }
  async persist() { this.persists++; }
}

function turn(id, taskId = id, second = 0) {
  const at = new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();
  return { id, taskId, parentRunId: id === taskId ? null : taskId, createdAt: at, updatedAt: at,
    input: 'Saved ' + id, output: 'Answer ' + id, status: 'completed', settled: true,
    workflow: { nodes: [] }, nodes: { agent: { directoryContext: { previous: true } } }, events: [] };
}

async function fixture(t) {
  const dataDir = await fs.mkdtemp(path.join(tmpdir(), 'blackice-bulk-archive-'));
  const engine = new Engine(), archive = await new ConversationArchive({ dataDir, engine }).init();
  t.after(async () => {
    archive.io = fs;
    try { await archive.close(); }
    finally { await fs.rm(dataDir, { recursive: true, force: true }); }
  });
  return { dataDir, engine, archive };
}

test('bulk archive reserves one exact snapshot, publishes once, and reads only the turns being retired', async t => {
  const { dataDir, engine, archive } = await fixture(t);
  const targets = [];
  for (let i = 0; i < 101; i++) {
    const run = turn('chat-' + i);
    await archive.capture(run);
    targets.push({ id: run.id, runId: run.id });
  }
  const child = turn('child', 'chat-0', 1);
  await archive.capture(child);
  targets[0].runId = 'child';
  for (const id of ['busy','stale','already','not-selected']) await archive.capture(turn(id));
  await archive.capture(turn('latest', 'stale', 2));
  await archive.setState('already', 'archived');
  const busy = turn('still-stopping', 'busy', 1);
  busy.status = 'cancelled'; busy.settled = false;
  await archive.capture(busy);
  engine.runs.set(busy.id, busy);
  engine.runs.set(child.id, child);
  for (const [id,runId] of [['busy',busy.id],['stale','stale'],['already','already'],['unknown','unknown']]) targets.push({ id,runId });
  const revision = archive.metadataRevision, publications = [], reads = [], writes = [];
  archive.on('metadata.updated', event => publications.push(event));
  archive.family = async () => assert.fail('Bulk archive hydrated a transcript');
  const read = archive.readFile.bind(archive);
  archive.readFile = async id => { reads.push(id); return read(id); };
  archive.io = { ...fs, rename: async (from, to) => {
    writes.push(to);
    if (to === archive.stateFile + '.bak') {
      assert.throws(() => archive.assertRunAdmission(turn('new', 'chat-100')), {code:'CONVERSATION_TRANSITION'});
      assert.doesNotThrow(() => archive.assertRunAdmission(turn('other', 'not-selected')));
    }
    return fs.rename(from, to);
  }};
  const result = await archive.archiveSelected(targets);
  assert.deepEqual(result.archivedIds, targets.slice(0, 101).map(target => target.id));
  assert.deepEqual(result.skipped.map(({id,code}) => [id,code]), [
    ['busy','CONVERSATION_BUSY'],['stale','CONVERSATION_CHANGED'],['already','CONVERSATION_CHANGED'],['unknown','CONVERSATION_CHANGED']
  ]);
  assert.equal(result.retirements.size, 101);
  assert.equal(engine.persists, 1);
  assert.equal(publications.length, 1);
  assert.equal(archive.metadataRevision, revision + 1);
  assert.equal(writes.filter(file => file === archive.stateFile).length, 2, 'Publish exact journal and then its completion');
  assert.equal(writes.filter(file => file === archive.stateFile + '.bak').length, 1);
  assert.deepEqual(reads.sort(), [...result.archivedIds,child.id].sort());
  assert.equal(archive.transitions.size, 0);
  const repeat = await archive.archiveSelected(targets);
  assert.deepEqual(repeat.archivedIds, []);
  assert.equal(archive.metadataRevision, revision + 1);
  assert.equal(engine.persists, 1);
  assert.equal(publications.length, 1);
  const reopened = await new ConversationArchive({ dataDir, engine: new Engine() }).init();
  try {
    assert.equal(reopened.list('archived').length, 102);
    const saved = await reopened.get('chat-100');
    assert.equal(saved.output, 'Answer chat-100');
    assert.equal(saved.receiptDiagnosticsRemoved, true);
    assert.equal(saved.nodes.agent.directoryContext, undefined);
    assert.equal((await reopened.get('stale')).receiptDiagnosticsRemoved, undefined);
  } finally { await reopened.close(); }
});

test('bulk archive distinguishes failed publication from durable archive with unfinished Receipts cleanup', async t => {
  const { archive } = await fixture(t);
  for (const id of ['one','two']) await archive.capture(turn(id));
  const targets = ['one','two'].map(id => ({ id,runId:id }));
  assert.throws(() => archive.archiveSelected([targets[0],targets[0]]), {status:400});
  let failedFile = archive.stateFile;
  archive.io = { ...fs, rename: async (from, to) => {
    if (to === failedFile) throw Error('fixture disk failure');
    return fs.rename(from,to);
  }};
  await assert.rejects(archive.archiveSelected(targets), /fixture disk failure/);
  assert.equal(archive.list('active').length, 2);
  assert.equal(archive.retiredReceiptIds.size, 0);
  assert.equal(archive.transitions.size, 0);
  failedFile = path.join(archive.directory,'one.json');
  const result = await archive.archiveSelected(targets);
  assert.deepEqual(result.archivedIds, ['one','two']);
  assert.match(result.receiptCleanupError, /cleanup could not finish/);
  assert.equal(archive.list('active').length, 0);
  assert.ok(archive.retiredReceiptIds.has('two'));
  assert.deepEqual(archive.states.one.receiptPurgePending, ['one']);
  assert.deepEqual(archive.states.two.receiptPurgePending, ['two']);
  assert.equal(archive.transitions.size, 0);
  failedFile = null;
  await archive.setState('one','active');
  assert.equal(archive.states.one.receiptPurgePending, undefined);
  assert.equal((await archive.readFile('one')).receiptDiagnosticsRemoved,true);
});
