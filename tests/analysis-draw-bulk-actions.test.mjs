import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { VisualArtifacts, handleVisualHttp, visualTool } from '../lib/visual-artifacts.mjs';
import { AnalysisStore } from '../lib/analysis-store.mjs';
import { createAnalysisToolHandler, analysisDirectTool } from '../lib/analysis-tool.mjs';
import { ConversationFolders } from '../lib/conversation-folders.mjs';

const sampleSvgDoc = title => ({
  version: 2,
  kind: 'svg',
  title,
  svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="#223344"/></svg>'
});

test('VisualArtifacts.delete removes selected drawings, cleans folders, and supports delete all', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'blackice-visual-delete-'));
  const events = [];
  const folders = await new ConversationFolders({ dataDir, file: 'draw-folders-v1.json' }).init();
  const store = new VisualArtifacts({
    dataDir,
    folders,
    assertConversation: async () => {},
    onChange: event => events.push(event)
  });
  try {
    const a1 = await store.execute({ action: 'create', conversationId: 'conv-1', requestId: 'req-1', document: sampleSvgDoc('One') });
    const a2 = await store.execute({ action: 'create', conversationId: 'conv-1', requestId: 'req-2', document: sampleSvgDoc('Two') });
    const b1 = await store.execute({ action: 'create', conversationId: 'conv-2', requestId: 'req-3', document: sampleSvgDoc('Three') });

    const createdFolder = await store.execute({ action: 'folder_create', name: 'Icons' });
    assert.ok(createdFolder.folder?.id);
    const assigned = await store.execute({ action: 'folder_assign', artifactIds: [a1.id, a2.id], folderId: createdFolder.folder.id });
    assert.deepEqual(assigned.assigned.sort(), [a1.id, a2.id].sort());
    assert.equal(folders.forConversation(a1.id).folderId, createdFolder.folder.id);

    const partial = await store.delete({
      items: [
        { conversationId: 'conv-1', artifactId: a1.id },
        { conversationId: 'conv-2', artifactId: b1.id }
      ]
    });
    assert.equal(partial.deletedCount, 2);
    assert.equal(folders.forConversation(a1.id).folderId, null);
    assert.equal(folders.forConversation(a2.id).folderId, createdFolder.folder.id);
    assert.ok(events.some(e => e.type === 'visual.updated' && e.data.deletedIds?.includes(a1.id)));

    const wiped = await store.delete({ all: true });
    assert.equal(wiped.deletedCount, 1);
    assert.equal((await store.listAll()).length, 0);
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('Analysis agent tool can create, rename, assign, and delete its own folders', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'blackice-analysis-folders-'));
  const store = new AnalysisStore({ dataDir });
  const folders = await new ConversationFolders({ dataDir, file: 'analysis-folders-v1.json' }).init();
  let notified = 0;
  try {
    const handler = createAnalysisToolHandler({
      store,
      folders,
      onFoldersChange: () => { notified++; },
      taskId: 'chat-1',
    });
    const parse = res => JSON.parse(res.contentItems[0].text);

    const createdFolder = parse(await handler({ arguments: { action: 'folder_create', name: 'Research' } }));
    assert.equal(createdFolder.folder.name, 'Research');
    assert.equal(notified, 1);

    const made = parse(await handler({ arguments: { action: 'create', title: 'Alpha Brief', folderId: createdFolder.folder.id } }));
    assert.equal(made.folderId, createdFolder.folder.id);
    assert.equal(folders.forConversation(made.workspace).folderId, createdFolder.folder.id);

    const listed = parse(await handler({ arguments: { action: 'folders' } }));
    assert.equal(listed.workspaces[0].folderId, createdFolder.folder.id);

    await handler({ arguments: { action: 'folder_rename', folderId: createdFolder.folder.id, name: 'Deep Research' } });
    assert.equal(folders.snapshot().folders[0].name, 'Deep Research');

    await handler({ arguments: { action: 'folder_assign', workspace: made.workspace, folderId: '' } });
    assert.equal(folders.forConversation(made.workspace).folderId, null);

    await handler({ arguments: { action: 'folder_delete', folderId: createdFolder.folder.id } });
    assert.equal(folders.snapshot().folders.length, 0);

    const direct = analysisDirectTool({ store, folders });
    const directList = parse(await direct.execute({ action: 'list', requestId: 'r1' }, { client: { id: 'c1', scopes: ['read', 'files:write'] } }));
    assert.ok(directList.folderOrganization);
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('handleVisualHttp supports folders and delete routes, and all three tabs expose parity controls', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'blackice-visual-http-delete-'));
  const folders = await new ConversationFolders({ dataDir, file: 'draw-folders-v1.json' }).init();
  const store = new VisualArtifacts({ dataDir, folders, assertConversation: async () => {} });
  const mutations = new Set();
  try {
    const a1 = await store.execute({ action: 'create', conversationId: 'conv-a', requestId: 'r1', document: sampleSvgDoc('Alpha') });
    let statusCode = 0, payload = null;
    const json = (_res, code, data) => { statusCode = code; payload = data; };

    const handledFolder = await handleVisualHttp({
      req: { method: 'POST', url: '/api/visuals/folders' },
      res: {},
      pathname: '/api/visuals/folders',
      body: async () => ({ expectedRevision: 0, operations: [{ type: 'create_folder', name: 'Logos', parentId: null }] }),
      json,
      store,
      mutations
    });
    assert.equal(handledFolder, true);
    assert.equal(statusCode, 200);
    assert.equal(payload.folderOrganization.folders[0].name, 'Logos');

    const handledSingle = await handleVisualHttp({
      req: { method: 'DELETE', url: `/api/conversations/conv-a/visuals/${a1.id}` },
      res: {},
      pathname: `/api/conversations/conv-a/visuals/${a1.id}`,
      body: async () => ({}),
      json,
      store,
      mutations
    });
    assert.equal(handledSingle, true);
    assert.equal(payload.deletedCount, 1);

    const directApiSource = await fs.readFile(path.resolve('lib/direct-execution-api.mjs'), 'utf8');
    for (const action of ['collection_create', 'collection_rename', 'collection_move', 'collection_remove', 'tab_collect']) {
      assert.ok(directApiSource.includes(`'${action}'`), `direct-execution-api.mjs missing ${action}`);
    }
    const visualDef = visualTool(store).definition;
    for (const action of ['folders', 'folder_create', 'folder_rename', 'folder_delete', 'folder_assign', 'delete']) {
      assert.ok(visualDef.inputSchema.properties.action.enum.includes(action), `visualTool missing ${action}`);
    }
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});
