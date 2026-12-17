import test from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {VisualArtifacts} from '../lib/visual-artifacts.mjs';

const svg = body => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">${body}</svg>`;

test('a large drawing is saved, edited in place, read in parts, listed and reloaded', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'draw-'));
  t.after(() => fs.rm(dataDir, {recursive: true, force: true}));
  const store = new VisualArtifacts({dataDir});
  const body = '<defs><filter id="soft"><feGaussianBlur stdDeviation="2"/></filter></defs><circle cx="50" cy="50" r="20" fill="#123456" filter="url(#soft)"/>' + '<rect width="1" height="1"/>'.repeat(5000);
  const made = await store.execute({action: 'create', conversationId: 'one', requestId: 'a', document: {version: 2, title: 'Orb', summary: 'A soft orb', kind: 'svg', svg: svg(body)}});
  const edited = await store.execute({action: 'edit', conversationId: 'one', requestId: 'b', artifactId: made.id, expectedRevision: 1,
    edits: [{find: 'fill="#123456"', replace: 'fill="#abcdef"'}], append: '<line x1="0" y1="0" x2="9" y2="9" stroke="#fff"/>'});
  assert.equal(edited.revision, 2);
  const reloaded = await new VisualArtifacts({dataDir}).execute({action: 'read', conversationId: 'one', artifactId: made.id});
  assert.match(reloaded.svg, /#abcdef/); assert.match(reloaded.svg, /<line [^>]+\/><\/svg>$/);
  await assert.rejects(store.execute({action: 'edit', conversationId: 'one', requestId: 'c', artifactId: made.id, expectedRevision: 2, edits: [{find: '<rect width="1" height="1"/>', replace: ''}]}), /more than once/);
  await assert.rejects(store.execute({action: 'edit', conversationId: 'one', requestId: 'd', artifactId: made.id, expectedRevision: 2, append: '<script>x()</script>'}), /not a static image/);
  const [listed] = await store.listAll();
  assert.equal(listed.title, 'Orb'); assert.equal(listed.revision, 2); assert.equal(listed.conversationId, 'one');
});
