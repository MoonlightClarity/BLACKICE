import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ConversationArchive } from '../lib/conversations.mjs';
import { ConversationFolders } from '../lib/conversation-folders.mjs';
import { createHarnessServer } from '../server.mjs';
import { BrowserWorkspace } from '../lib/browser.mjs';
import { createMissionWorkflow } from '../public/mission-model.mjs';

class MockEngine extends EventEmitter {
  runs = new Map();
  dirtyRuns = new Map();
  executions = new Map();
  persists = 0;
  goalsInvalidated = [];
  goals = { view: () => null, invalidate: id => this.goalsInvalidated.push(id) };
  listRuns() { return [...this.runs.values()]; }
  getRun(id) {
    if (!this.runs.has(id)) throw Error('Cold turn');
    return structuredClone(this.runs.get(id));
  }
  evictRuns(ids) {
    let removed = false;
    for (const id of ids || []) {
      const run = this.runs.get(id);
      if (!run || ['queued', 'running', 'waiting'].includes(run.status) || run.settled === false) continue;
      this.runs.delete(id);
      this.dirtyRuns.delete(id);
      removed = true;
    }
    return removed;
  }
  async persist() { this.persists++; }
}

function makeTurn(id, taskId = id, offsetSec = 0, overrides = {}) {
  const at = new Date(Date.UTC(2026, 0, 1, 0, 0, offsetSec)).toISOString();
  return {
    id, taskId, parentRunId: id === taskId ? null : taskId, createdAt: at, updatedAt: at,
    input: 'Task ' + id, output: 'Done ' + id, status: 'completed', settled: true,
    workflow: { nodes: [] }, nodes: { agent: { directoryContext: { saved: true } } }, events: [],
    ...overrides,
  };
}

async function createTempArchive(t) {
  const dataDir = await fs.mkdtemp(path.join(tmpdir(), 'blackice-large-archive-'));
  const engine = new MockEngine();
  const archive = await new ConversationArchive({ dataDir, engine }).init();
  t.after(async () => {
    archive.io = fs;
    try { await archive.close(); }
    finally { await fs.rm(dataDir, { recursive: true, force: true }); }
  });
  return { dataDir, engine, archive };
}

test('bulkChangeState handles 1,200 archived chats in single atomic state updates for Trash and Restore', async t => {
  const { dataDir, archive } = await createTempArchive(t);
  const total = 1200;
  const targets = [];
  const nextStates = {};
  for (let i = 0; i < total; i++) {
    const id = 'chat-' + String(i).padStart(4, '0');
    const run = makeTurn(id, id, i);
    archive.remember(run);
    await fs.writeFile(path.join(archive.directory, id + '.json'), JSON.stringify(run));
    archive.messages.set(id, []);
    archive.writtenHashes.set(id, 'seed');
    nextStates[id] = { state: 'archived', updatedAt: run.updatedAt, revision: 1 };
    targets.push({ id, runId: id });
  }
  // Keep one active working chat untouched and test mixing an active chat into a Trash batch
  const activeRun = makeTurn('keep-active', 'keep-active', total + 1);
  await archive.capture(activeRun);
  const runningTurn = makeTurn('busy-chat', 'busy-chat', total + 2, { status: 'running', settled: false });
  archive.remember(runningTurn);
  await fs.writeFile(path.join(archive.directory, 'busy-chat.json'), JSON.stringify(runningTurn));
  archive.engine.runs.set('busy-chat', runningTurn);

  await fs.writeFile(archive.stateFile, JSON.stringify(nextStates));
  archive.states = nextStates;
  archive.metadataRevision = 1;

  const trashTargets = [...targets, { id: 'busy-chat', runId: 'busy-chat' }];
  const trashed = await archive.bulkChangeState(trashTargets, 'deleted');
  assert.equal(trashed.updatedIds.length, total);
  assert.equal(trashed.skipped.length, 1);
  assert.equal(trashed.skipped[0].id, 'busy-chat');
  assert.equal(trashed.skipped[0].code, 'CONVERSATION_BUSY');
  assert.equal(archive.metadataRevision, 2);
  assert.equal(archive.list('deleted').length, total);
  assert.equal(archive.list('active').length, 2);

  // Batch restore back to active
  const restored = await archive.bulkChangeState(targets, 'active');
  assert.equal(restored.updatedIds.length, total);
  assert.equal(restored.skipped.length, 0);
  assert.equal(archive.list('active').length, total + 2);
  assert.equal(archive.metadataRevision, 3);
  assert.ok(archive.entries.size >= total + 2);
  assert.ok((await fs.readdir(archive.directory)).length >= total + 2);
});

test('purgeSelected and emptyTrash permanently delete turn files, evict engine memory, and keep disk failures safe', async t => {
  const { dataDir, engine, archive } = await createTempArchive(t);
  await archive.capture(makeTurn('keep-me', 'keep-me', 1));
  await archive.capture(makeTurn('arch-old', 'arch-old', 2));
  await archive.capture(makeTurn('arch-child', 'arch-old', 3));
  await archive.setState('arch-old', 'archived');
  await archive.capture(makeTurn('trash-a', 'trash-a', 4));
  await archive.capture(makeTurn('trash-b', 'trash-b', 5));
  await archive.setState('trash-a', 'deleted');
  await archive.setState('trash-b', 'deleted');
  engine.runs.set('trash-a', makeTurn('trash-a', 'trash-a', 4));

  // Refuses purging active conversation directly
  const activeAttempt = await archive.purgeSelected([{ id: 'keep-me', runId: 'keep-me' }]);
  assert.deepEqual(activeAttempt.purgedIds, []);
  assert.equal(activeAttempt.skipped[0].code, 'CONVERSATION_CHANGED');

  // Simulate partial disk failure for trash-b so its state MUST remain deleted (never zombie active!)
  const realRm = fs.rm.bind(fs);
  archive.io = {
    ...fs,
    rm: async (target, opts) => {
      if (target.endsWith('trash-b.json')) throw Error('simulated permission error');
      return realRm(target, opts);
    },
  };
  const partialTrash = await archive.emptyTrash();
  assert.deepEqual(partialTrash.purgedIds, ['trash-a']);
  assert.equal(partialTrash.skipped[0].id, 'trash-b');
  assert.equal(partialTrash.skipped[0].code, 'CONVERSATION_PURGE_PARTIAL');
  assert.equal(archive.states['trash-a'], undefined);
  assert.equal(archive.states['trash-b']?.state, 'deleted', 'failed disk removal preserves deleted state to prevent resurrecting as active');
  assert.equal(engine.runs.has('trash-a'), false);
  assert.ok(engine.goalsInvalidated.includes('trash-a'));
  assert.equal(engine.persists, 1);

  // Restore real io and finish purging trash-b + archived family arch-old (2 turns)
  archive.io = fs;
  const finish = await archive.purgeSelected([
    { id: 'trash-b', runId: 'trash-b' },
    { id: 'arch-old', runId: 'arch-child' },
  ]);
  assert.deepEqual(finish.purgedIds.sort(), ['arch-old', 'trash-b']);
  assert.equal(finish.removedTurns, 3);

  const filesLeft = (await fs.readdir(archive.directory)).sort();
  assert.deepEqual(filesLeft, ['keep-me.json']);

  const reopened = await new ConversationArchive({ dataDir, engine: new MockEngine() }).init();
  try {
    assert.deepEqual(reopened.list('all').map(item => item.rootId), ['keep-me']);
    assert.equal(reopened.list('deleted').length, 0);
    assert.equal(reopened.list('archived').length, 0);
  } finally {
    await reopened.close();
  }
});

test('HTTP bulk-state and bulk-purge update folder assignments and reject invalid actions', async t => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'blackice-bulk-http-'));
  const driver = { status: () => ({ available: false, contained: false, canShow: false, tabs: [], downloads: [], activeDownloads: 0, folders: [] }) };
  const browser = new BrowserWorkspace({ driver });
  const app = await createHarnessServer({
    port: 0,
    dataDir: path.join(root, 'data'),
    defaultCwd: path.join(root, 'work'),
    runtime: Object.assign(new EventEmitter(), { status: () => ({ connected: false, authenticated: false, models: [] }), start: async () => ({}), close: async () => {}, runAgent: async () => {} }),
    desktop: Object.assign(new EventEmitter(), { status: () => ({ available: false, enabled: false }), setEnabled: async () => ({}) }),
    browser,
    autoAttachDesktop: false,
    remoteAccess: false,
    browserProfiles: { discover: async () => ({ sources: [], imports: [] }), close: async () => {} },
  });
  t.after(async () => {
    await app.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  const baseUrl = await app.listen();
  const initial = await fetch(baseUrl);
  const cookie = initial.headers.get('set-cookie').split(';')[0];
  await initial.text();
  const req = async (route, body) => {
    const res = await fetch(baseUrl + route, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, data: await res.json() };
  };
  await app.conversations.capture(makeTurn('c1', 'c1', 1));
  await app.conversations.capture(makeTurn('c2', 'c2', 2));
  await app.conversations.capture(makeTurn('c3', 'c3', 3));
  // File c1 and c2 in a folder
  const created = await req('/api/conversation-folders/edit', {
    expectedRevision: 0,
    operations: [{ type: 'create_folder', name: 'Batch folder' }],
  });
  const folderId = created.data.folderOrganization.folders[0].id;
  await req('/api/conversation-folders/edit', {
    expectedRevision: created.data.folderOrganization.revision,
    operations: [
      { type: 'assign', rootId: 'c1', folderId },
      { type: 'assign', rootId: 'c2', folderId },
    ],
  });

  const bad = await req('/api/conversations/bulk-state', { action: 'invalid', targets: [{ id: 'c1', runId: 'c1' }] });
  assert.equal(bad.status, 400);

  // Move c1 and c2 to Trash via single bulk-state call
  const moved = await req('/api/conversations/bulk-state', {
    action: 'delete',
    targets: [{ id: 'c1', runId: 'c1' }, { id: 'c2', runId: 'c2' }],
  });
  assert.equal(moved.status, 200);
  assert.deepEqual(moved.data.updatedIds.sort(), ['c1', 'c2']);
  assert.equal(moved.data.conversations, undefined, 'bulk-state does not serialize entire catalog back');
  assert.equal(app.conversations.list('deleted').length, 2);

  // Empty Trash via bulk-purge and verify folder assignments are also cleaned up
  const purged = await req('/api/conversations/bulk-purge', { emptyTrash: true });
  assert.equal(purged.status, 200);
  assert.deepEqual(purged.data.purgedIds.sort(), ['c1', 'c2']);
  assert.equal(app.conversations.list('deleted').length, 0);
  assert.deepEqual(app.conversations.list('all').map(item => item.rootId), ['c3']);

  // Deleting the now-empty folder must succeed without FOLDER_NOT_EMPTY
  const foldersRes = await fetch(baseUrl + '/api/conversation-folders', { headers: { Cookie: cookie } });
  const foldersData = await foldersRes.json();
  const deletedFolder = await req('/api/conversation-folders/edit', {
    expectedRevision: foldersData.folderOrganization.revision,
    operations: [{ type: 'delete_folder', folderId }],
  });
  assert.equal(deletedFolder.status, 200, JSON.stringify(deletedFolder.data));
});
