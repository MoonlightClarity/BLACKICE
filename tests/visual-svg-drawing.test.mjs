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

test('describe hands the model the drawing method, and Draw templates keep their choices when copied', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'draw-guide-'));
  t.after(() => fs.rm(dataDir, {recursive: true, force: true}));
  const guide = await new VisualArtifacts({dataDir}).execute({action: 'describe'});
  assert.match(guide.drawingSkill, /Break the picture into parts/);
  const {PromptTemplateStore} = await import('../lib/prompt-templates.mjs');
  const store = await new PromptTemplateStore({dataDir}).init();
  const copy = await store.import(store.export('builtin_draw_illustration'));
  const style = store.list().find(item => item.id === copy.id).fields.find(field => field.key === 'style');
  assert.ok(style.options.some(option => option.label === 'Photographic'));
  const text = store.render({id: copy.id, values: {task: 'a fox', style: style.options.find(option => option.label === 'Flat vector').text}}).text;
  assert.match(text, /a fox/); assert.match(text, /Flat vector illustration/); assert.doesNotMatch(text, /Lighting|\{\{/);
  const titles = store.list().map(item => item.title);
  for (const title of ['Draw: Person or character', 'Draw: Product shot', 'Draw: Poster, flyer or social post', 'Draw: Comic or storyboard', 'Revise: Change one part', 'Revise: Restyle']) assert.ok(titles.includes(title), title);
  const change = store.render({id: 'builtin_revise_part', values: {task: 'the red umbrella'}}).text;
  const vague = /\b(dramatic|epic|cozy|cosy|moody|serene|whimsical|beautiful|elegant|stunning|friendly|clever|believable|flattering)\b/i;
  for (const item of store.list().filter(entry => /^(Draw|Revise):/.test(entry.title))) for (const field of item.fields) for (const option of field.options || []) assert.doesNotMatch(option.label + ' ' + option.text, vague, item.title + ' / ' + option.label);
  assert.match(store.render({id: 'builtin_draw_illustration', values: {task: 'a fox'}}).text, /## Check\n\nPreview the drawing and confirm/);
  assert.match(change, /## Change\n\nthe red umbrella/); assert.match(change, /Keep everything not named above unchanged/);
  const draw = await fs.readFile(new URL('../public/next/workspaces/draw.mjs', import.meta.url), 'utf8');
  assert.match(draw, /record \? 'Revise:' : 'Draw:'/); assert.match(draw, /try \{ wish = compose\(\); \}/);
  await store.close?.();
});
