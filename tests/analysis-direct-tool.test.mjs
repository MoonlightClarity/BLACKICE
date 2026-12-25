import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AnalysisStore } from '../lib/analysis-store.mjs';
import { analysisDirectTool } from '../lib/analysis-tool.mjs';

test('blackice_analysis exposes list, create, open, and write authorization for direct MCP connectors', async t => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'blackice-analysis-direct-'));
  t.after(async () => { await rm(dataDir, { recursive: true, force: true }); });
  const store = new AnalysisStore({ dataDir });
  let closing = false;
  const tool = analysisDirectTool({
    store,
    guide: async () => 'test-routine',
    isClosing: () => closing,
  });

  assert.equal(tool.definition.name, 'blackice_analysis');
  assert.deepEqual(tool.definition.inputSchema.required, ['action', 'requestId']);
  assert.ok(tool.definition.inputSchema.properties.action.enum.includes('list'));
  assert.ok(tool.definition.inputSchema.properties.action.enum.includes('create'));

  const readClient = { id: 'client-1', scopes: ['read'] };
  const writeClient = { id: 'client-1', scopes: ['read', 'files:write'] };

  // Unauthenticated rejected
  await assert.rejects(() => tool.execute({ action: 'list', requestId: 'r0' }, {}), /Authenticated connection required/);

  // Read-only list succeeds with read scope
  const emptyList = await tool.execute({ action: 'list', requestId: 'r1' }, { client: readClient });
  assert.equal(emptyList.success, true);
  assert.deepEqual(JSON.parse(emptyList.contentItems[0].text).workspaces, []);

  // Write action rejected without files:write
  await assert.rejects(
    () => tool.execute({ action: 'create', requestId: 'r2', title: 'Test Assessment' }, { client: readClient }),
    /files:write/
  );

  // Create succeeds with files:write
  const created = await tool.execute({
    action: 'create',
    requestId: 'r3',
    title: 'Connector Assessment',
    kiq: 'Does blackice_analysis work from MCP connectors?',
    depth: 'triage',
    items: [{ title: 'Direct tool exposed', role: 'key-judgment', note: 'Verified via unit test.' }],
  }, { client: writeClient });
  assert.equal(created.success, true);
  const createdBody = JSON.parse(created.contentItems[0].text);
  assert.equal(createdBody.title, 'Connector Assessment');
  assert.ok(createdBody.workspace);

  // List now returns the workspace
  const listed = await tool.execute({ action: 'list', requestId: 'r4' }, { client: readClient });
  const listedBody = JSON.parse(listed.contentItems[0].text);
  assert.equal(listedBody.workspaces.length, 1);
  assert.equal(listedBody.workspaces[0].id, createdBody.workspace);

  // Open works with read-only client
  const opened = await tool.execute({ action: 'open', requestId: 'r5', workspace: createdBody.workspace }, { client: readClient });
  assert.equal(opened.success, true);
  const openedBody = JSON.parse(opened.contentItems[0].text);
  assert.equal(openedBody.title, 'Connector Assessment');
  assert.equal(openedBody.outline.length, 1);

  // Closing blocks writes but allows reads
  closing = true;
  await assert.rejects(
    () => tool.execute({ action: 'rename', requestId: 'r6', workspace: createdBody.workspace, title: 'Blocked' }, { client: writeClient }),
    /closing/
  );
  const stillReads = await tool.execute({ action: 'list', requestId: 'r7' }, { client: readClient });
  assert.equal(stillReads.success, true);
});
test('blackice_analysis carries the revision precondition, the item ids, and who changed the work', async t => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'blackice-analysis-direct-'));
  t.after(async () => { await rm(dataDir, { recursive: true, force: true }); });
  const store = new AnalysisStore({ dataDir });
  const tool = analysisDirectTool({ store, guide: async () => 'test-routine' });
  const client = { id: 'client-1', scopes: ['read', 'files:write'] };
  assert.ok(tool.definition.inputSchema.properties.expectedRevision, 'the property is declared');

  const created = await tool.execute({ action: 'create', requestId: 'r1', title: 'Direct', items: [{ title: 'One' }, { title: 'Two' }] }, { client });
  const made = JSON.parse(created.contentItems[0].text);
  assert.ok(made.placedItems.every(item => item.id), 'what was made comes back with its id');
  const opened = await tool.execute({ action: 'open', requestId: 'r2', workspace: made.workspace }, { client });
  const view = JSON.parse(opened.contentItems[0].text);
  assert.ok(view.outline.every(item => item.id), 'every item comes back with its id');

  // A position that does not say which revision it was read at is refused.
  const refused = await tool.execute({ action: 'edit', requestId: 'r3', workspace: made.workspace, address: 'O 2', title: 'changed' }, { client });
  assert.equal(refused.success, false);
  assert.equal(refused.code, 'ANALYSIS_REVISION_REQUIRED');
  // The revision that is current is accepted.
  const edited = await tool.execute({ action: 'edit', requestId: 'r4', workspace: made.workspace, address: 'O 2', title: 'changed', expectedRevision: view.revision }, { client });
  assert.equal(edited.success, true);
  // The undo says whose change it removed.
  const undone = await store.undo(made.workspace);
  assert.equal(undone.undone, true);
  assert.equal(undone.owner, 'client-1');
});

