import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { VisualArtifacts, visualTool } from '../lib/visual-artifacts.mjs';

test('Draw workspace wires initAttachmentsUI for reference images and forwards attachmentIds to submitChat', async () => {
  const source = await readFile(new URL('../public/next/workspaces/draw.mjs', import.meta.url), 'utf8');
  assert.match(source, /import\s*\{\s*initAttachmentsUI\s*\}\s*from\s*'\.\.\/\.\.\/attachments-ui\.mjs'/);
  assert.match(source, /el\('form',\s*\{\s*className:\s*'next-draw-composer'/);
  assert.match(source, /id:\s*'next-draw-attachments'/);
  assert.match(source, /accept:\s*'image\/\*'/);
  assert.match(source, /button:\s*'Attach reference images'/);
  assert.match(source, /attachmentIds:\s*attached/);
  assert.match(source, /inspect the attached reference image\(s\) first/i);
  assert.match(source, /attachmentsUI\?\.destroy\?\.\(\)/);
  assert.match(source, /send\.disabled\s*=\s*Boolean\(work\)\s*\|\|\s*attachmentsPending/);
});

test('Draw workspace CSS styles reference image attachment controls and visible remove button', async () => {
  const css = await readFile(new URL('../public/next/draw.css', import.meta.url), 'utf8');
  assert.match(css, /\.next-draw\s+#next-draw-attachments\.attachments-composer/);
  assert.match(css, /\.next-draw\s+#next-draw-attachments\s+\.attachment-chip>button\{[^}]*font-size:14px/);
  assert.match(css, /\.next-draw-composer\.dragging-attachments/);
});

test('blackice_visual advertises the Draw tab and lists all Draw tab drawings without conversationId', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'blackice-draw-test-'));
  try {
    const store = new VisualArtifacts({ dataDir: dir });
    const tool = visualTool(store);
    assert.match(tool.definition.description, /Draw tab/);
    assert.match(tool.definition.description, /action:"list" without conversationId/);

    const client = { id: 'test-client', scopes: ['read', 'files:write'] };
    await tool.execute({
      action: 'create',
      requestId: 'req-create-1',
      conversationId: 'conv-alpha',
      document: { version: 2, kind: 'svg', title: 'Alpha Sketch', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="20"/></svg>' },
    }, { client });

    const listed = await tool.execute({ action: 'list', requestId: 'req-list-all' }, { client });
    const parsed = JSON.parse(listed.contentItems[0].text);
    assert.equal(parsed.automatic, true);
    assert.equal(parsed.drawings.length, 1);
    assert.equal(parsed.drawings[0].title, 'Alpha Sketch');
    assert.equal(parsed.drawings[0].conversationId, 'conv-alpha');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('blackice_frontend description names BLACKICE UI tabs including Draw', async () => {
  const source = await readFile(new URL('../lib/frontend-devtools-tool.mjs', import.meta.url), 'utf8');
  assert.match(source, /Chat, Browser, Analysis, Draw, Runtime, and Config tabs/);
});
