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
