import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AnalysisStore, searchMethods } from '../lib/analysis-store.mjs';
import { analysisPicture } from '../lib/analysis-picture.mjs';
import { createAnalysisToolHandler } from '../lib/analysis-tool.mjs';
import { createHarnessServer } from '../server.mjs';
import { AttachmentStore } from '../lib/attachments.mjs';

async function temporary(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'blackice-analysis-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
const body = result => JSON.parse(result.contentItems[0].text);

test('outline items are added, moved in any order and keep their subtrees', async t => {
  const store = new AnalysisStore({ dataDir: await temporary(t) });
  const { id } = await store.create('Levels');
  await store.apply(id, { op: 'add', items: [{ title: 'Staff' }, { title: 'Manager' }] });
  await store.apply(id, { op: 'add', under: 'O 1', title: 'Evidence', note: 'one system' });
  await store.apply(id, { op: 'move', address: 'O 1', position: 2 });
  let view = await store.get(id);
  assert.deepEqual(view.outline.map(row => row.address + ' ' + row.title), ['O 1 Manager', 'O 2 Staff', 'O 2.1 Evidence']);
  await assert.rejects(store.apply(id, { op: 'move', address: 'O 2', under: 'O 2.1' }), /inside itself/);
  await assert.rejects(store.apply(id, { op: 'edit', address: 'O 9', title: 'x' }), /no outline item/);
  await store.apply(id, { op: 'remove', address: 'O 2' });
  view = await store.get(id);
  assert.equal(view.outline.length, 1);
});

test('a catalog method becomes answerable steps and concurrent edits are all kept', async t => {
  const store = new AnalysisStore({ dataDir: await temporary(t) });
  const { id } = await store.create('Methods');
  const [method] = searchMethods('key assumptions check').methods;
  assert.equal(method.id, 'catalyst-key-assumptions-check');
  const added = await store.apply(id, { op: 'method_add', methodId: method.id });
  assert.equal(added.method, 'M 1');
  assert.doesNotMatch(added.steps[0].instructions, /project goal/);
  await Promise.all([1, 2].map(step => store.apply(id, { op: 'method_respond', method: 'M 1', step, note: 'answer ' + step })));
  assert.deepEqual((await store.get(id)).methods[0].steps.slice(0, 2).map(step => step.response), ['answer 1', 'answer 2']);
});

test('text sources are kept page by page and searchable', async t => {
  const store = new AnalysisStore({ dataDir: await temporary(t) });
  const { id } = await store.create('Sources');
  await store.addSource(id, { name: 'memo', content: 'first page\fsecond page about ice' });
  assert.equal((await store.readSource(id, 'D 1', 2)).text, 'second page about ice');
  assert.equal((await store.searchSources(id, 'ICE')).matches[0].address, 'D 1 P 2');
});

test('a PDF read in pieces is stored one entry per page', async t => {
  const parts = { '1:0': { totalPages: 2, pages: [{ text: 'al' }], nextPage: 1, nextChar: 2 }, '1:2': { totalPages: 2, pages: [{ text: 'pha' }], nextPage: 2, nextChar: 0 }, '2:0': { totalPages: 2, pages: [{ text: 'beta' }], nextPage: null, nextChar: null } };
  const store = new AnalysisStore({ dataDir: await temporary(t), readPdf: async (_, options) => parts[options.startPage + ':' + options.startChar] });
  const { id } = await store.create('PDF');
  await store.addSource(id, { name: 'a.pdf', pdf: Buffer.from('x') });
  assert.equal((await store.readSource(id, 'D 1', 1)).text, 'alpha');
  assert.equal((await store.readSource(id, 'D 1', 2)).text, 'beta');
});

test('the picture escapes content and marks unfinished parts', async t => {
  const store = new AnalysisStore({ dataDir: await temporary(t) });
  const { id } = await store.create('<b>');
  await store.apply(id, { op: 'add', title: '<script>alert(1)</script>' });
  const { svg } = analysisPicture(await store.get(id));
  assert.doesNotMatch(svg, /<script|<b>/);
  assert.match(svg, /no detail/);
});

test('the picture marks what has been tested and what has not', async t => {
  const store = new AnalysisStore({ dataDir: await temporary(t) });
  const { id } = await store.create('Tested');
  await store.apply(id, { op: 'add', items: [{ title: 'One' }, { title: 'Two' }] });
  const [method] = searchMethods('key assumptions check').methods;
  await store.apply(id, { op: 'method_add', methodId: method.id, under: 'O 1' });
  const { svg } = analysisPicture(await store.get(id));
  assert.match(svg, /A filled square marks an item a method has been run against/);
  assert.match(svg, /width="5" height="5" fill="#2f7d95"/);
  assert.match(svg, /1 branch has no method run against them yet/);
});

test('the tool teaches the routine on open, honours the picture switch and read-only turns', async t => {
  const store = new AnalysisStore({ dataDir: await temporary(t) });
  const drawn = [];
  const handle = createAnalysisToolHandler({ store, renderPicture: async compiled => { drawn.push(compiled); return { imageUrl: 'data:image/png;base64,AA==' }; } });
  const call = args => handle({ name: 'relay_analysis', arguments: args });
  assert.equal((await call({ action: 'open' })).code, 'ANALYSIS_NOT_FOUND');
  assert.match(body(await call({ action: 'create', title: 'Fox' })).routine, /Intelligence Analysis Workbench.*ICD-203/);
  assert.equal((await call({ action: 'add', title: 'Eyes' })).success, true);
  assert.equal((await call({ action: 'picture' })).contentItems[1].type, 'inputImage');
  assert.equal(drawn[0].trusted, true);
  await store.apply((await store.list())[0].id, { op: 'settings', picture: false });
  assert.equal((await call({ action: 'picture' })).code, 'ANALYSIS_PICTURE_OFF');
  const reader = createAnalysisToolHandler({ store, canWrite: false });
  assert.equal((await reader({ arguments: { action: 'add', title: 'x' } })).code, 'ANALYSIS_READ_ONLY');
  assert.equal((await reader({ arguments: { action: 'open' } })).success, true);
});

test('the model can rename a workspace and attach a file or pasted text as a citable source', async t => {
  const dir = await temporary(t), store = new AnalysisStore({ dataDir: dir });
  const handle = createAnalysisToolHandler({ store });
  const call = args => handle({ name: 'relay_analysis', arguments: args });
  await call({ action: 'create' });
  await call({ action: 'rename', title: 'Resume screen' });
  const file = path.join(dir, 'memo.md');
  await writeFile(file, 'page one\fpage two');
  assert.equal(body(await call({ action: 'add_source', path: file })).pages, 2);
  assert.equal(body(await call({ action: 'add_source', title: 'Web page', text: 'fetched text' })).pages, 1);
  assert.equal((await call({ action: 'add_source', path: 'memo.md' })).code, 'ANALYSIS_SOURCE_PATH');
  const view = body(await call({ action: 'open' }));
  assert.equal(view.title, 'Resume screen');
  assert.deepEqual(view.sources.map(source => source.name), ['memo.md', 'Web page']);
});

test('the tool exists only where the user turned the Analysis tool on, and the choice carries through replies', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'blackice-analysis-server-')), cwd = path.join(dir, 'workspace'); await mkdir(cwd);
  const calls = [];
  class Runtime extends EventEmitter {
    store = { get: () => ({ baseUrl: 'https://api.example/v1' }) };
    status() { return { connected: true, authenticated: true, defaultModel: 'fixture::remote', models: [{ id: 'fixture::remote', model: 'fixture::remote', supportsTools: true }] }; }
    async runAgent(options) { calls.push(options); return { output: 'done', threadId: 'fixture-' + calls.length }; }
  }
  class Desktop extends EventEmitter { status() { return { available: false, enabled: false }; } async setEnabled() { return this.status(); } }
  const app = await createHarnessServer({ port: 0, dataDir: path.join(dir, 'data'), defaultCwd: cwd, runtime: new Runtime(), desktop: new Desktop() });
  t.after(async () => { await app.close(); await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
  const base = await app.listen(), cookie = (await fetch(base)).headers.get('set-cookie').split(';')[0];
  const request = async (url, method = 'GET', value) => (await fetch(base + url, { method, headers: { cookie, origin: base, 'content-type': 'application/json' }, body: value && JSON.stringify(value) })).json();

  const made = await request('/api/analysis', 'POST', { title: 'Server' });
  await request('/api/analysis/' + made.id + '/ops', 'POST', { op: 'add', title: 'From the tab' });
  assert.equal((await request('/api/analysis/' + made.id)).outline[0].title, 'From the tab');
  assert.match((await request('/api/analysis/' + made.id + '/picture')).svg, /From the tab/);
  assert.equal((await request('/api/analysis')).workspaces.length, 1);

  const folders = async operations => request('/api/analysis/folders', 'POST', { expectedRevision: (await request('/api/analysis')).folderOrganization.revision, operations });
  const folder = (await folders([{ type: 'create_folder', name: 'Job search' }])).folderOrganization.folders[0];
  await folders([{ type: 'assign', rootId: made.id, folderId: folder.id }]);
  assert.equal((await request('/api/analysis')).workspaces[0].folderId, folder.id);
  assert.match((await folders([{ type: 'delete_folder', folderId: folder.id }])).error, /contents/);
  assert.equal((await request('/api/conversation-folders')).folderOrganization.folders.length, 0);
  const exported = await fetch(base + '/api/analysis/' + made.id + '/export?format=markdown', { headers: { cookie } });
  assert.match(exported.headers.get('content-disposition'), /attachment; filename="Server\.md"/);
  assert.match(await exported.text(), /- \*\*1 From the tab\*\*/);

  const saved = await request('/api/analysis/' + made.id + '/checkpoints', 'POST', { label: 'before' });
  await request('/api/analysis/' + made.id + '/ops', 'POST', { op: 'remove', address: 'O 1' });
  assert.equal((await request('/api/analysis/' + made.id + '/checkpoints')).checkpoints.length, 1);
  assert.equal((await request('/api/analysis/' + made.id + '/restore', 'POST', { checkpoint: saved.checkpoint })).outline.length, 1);
  const copied = await request('/api/analysis/' + made.id + '/copy', 'POST', {});
  assert.match(copied.title, /^Copy of /);
  const json = await (await fetch(base + '/api/analysis/' + made.id + '/export?format=json', { headers: { cookie } })).text();
  assert.equal((await request('/api/analysis/import', 'POST', { json })).outline.length, 1);
  assert.match((await request('/api/analysis/import', 'POST', { json: '{"nope":1}' })).error, /not an analysis export/);
  // The undo the tab uses still works, and says whose change it removed.
  const undoMade = await request('/api/analysis', 'POST', { title: 'Undo' });
  await request('/api/analysis/' + undoMade.id + '/ops', 'POST', { op: 'add', title: 'From the tab' });
  const undone = await request('/api/analysis/' + undoMade.id + '/undo', 'POST', {});
  assert.equal(undone.undone, true);
  assert.equal(undone.revision > 0, true);
  assert.equal((await request('/api/analysis/' + undoMade.id)).outline.length, 0, 'the change is gone');
  assert.equal((await fetch(base + '/next/workspaces/analysis.mjs')).status, 200);

  let lastRun;
  const run = async (task, analysis) => {
    const started = app.engine.startRun({ workflow: { name: 'x', nodes: [{ id: 'input', type: 'input' }, { id: 'agent', type: 'agent', model: 'fixture::remote', prompt: 'Reply.' }, { id: 'output', type: 'output' }], edges: [{ source: 'input', target: 'agent' }, { source: 'agent', target: 'output' }] }, input: { task, ...(analysis ? { analysis: true } : {}) } });
    await app.engine.executions.get(started.id);
    lastRun = started.id;
    return calls.at(-1).dynamicTools.map(tool => tool.name);
  };
  // An ordinary chat is not handed the tool, however analytical the question; only the user's own setting does that.
  assert.equal((await run('Why did sales fall last quarter?')).includes('relay_analysis'), false);
  assert.equal((await run('Why did sales fall last quarter?', true)).includes('relay_analysis'), true);
  // Replies in that chat keep it; replies in an ordinary chat never gain it.
  const reply = async (id, analysis) => { app.engine.continueRun(id, { nodeId: 'agent', message: 'And next quarter?', ...(analysis === undefined ? {} : { analysis }) }); await app.engine.executions.get(id); for (let i = 0; i < 200 && app.engine.conversationBusy(app.engine.runs.get(id)); i++) await new Promise(resolve => setTimeout(resolve, 25)); lastRun = [...app.engine.runs.values()].at(-1).id; return calls.at(-1).dynamicTools.map(tool => tool.name); };
  assert.equal((await reply(lastRun)).includes('relay_analysis'), true);
  await run('Why did sales fall?');
  assert.equal((await reply(lastRun)).includes('relay_analysis'), false);
  // The Analysis tool toggle: on lets an ordinary conversation use it from then on; off takes it back.
  assert.equal((await reply(lastRun, true)).includes('relay_analysis'), true);
  assert.equal((await reply(lastRun)).includes('relay_analysis'), true);
  assert.equal((await reply(lastRun, false)).includes('relay_analysis'), false);
});

test('finishing a method sends the model back to the outline, and untested branches are named', async t => {
  const store = new AnalysisStore({ dataDir: await temporary(t) });
  const handle = createAnalysisToolHandler({ store, guide: async () => 'OWNER EDITED' });
  const call = args => handle({ arguments: args });
  assert.equal(body(await call({ action: 'create', title: 'Loop' })).routine, 'OWNER EDITED');
  // A position must name the revision it was read at: the reply carries it.
  const added = body(await call({ action: 'add', items: [{ title: 'A' }, { title: 'B' }] }));
  await call({ action: 'method_add', title: 'Check', steps: ['one', 'two'], under: 'O 1', expectedRevision: added.revision });
  assert.equal(body(await call({ action: 'method_respond', method: 'M 1', step: 1, note: 'x' })).next, undefined);
  assert.match(body(await call({ action: 'method_respond', method: 'M 1', step: 2, note: 'y' })).next, /back|outline/);
  assert.deepEqual(body(await call({ action: 'open' })).untested, ['O 2']);
});

test('an analysis belongs to the chat that made it: nothing is picked up by default, copying leaves the original, and a foreign edit is checkpointed', async t => {
  const store = new AnalysisStore({ dataDir: await temporary(t) });
  const chat = taskId => { const handle = createAnalysisToolHandler({ store, taskId, guide: async () => 'G' }); return async args => { const result = await handle({ arguments: args }); return result.success === false ? result : body(result); }; };
  const one = chat('chat-1'), two = chat('chat-2');
  assert.equal((await one({ action: 'open' })).code, 'ANALYSIS_CHOOSE');
  const made = await one({ action: 'create', title: 'First' });
  await one({ action: 'add', items: [{ title: 'Claim' }] });
  // A second chat is not handed the first chat's work, and is told what exists.
  const refused = await two({ action: 'open' });
  assert.equal(refused.code, 'ANALYSIS_CHOOSE');
  assert.match(refused.contentItems[0].text, /First \(.*1 items.*another chat/);
  assert.equal((await two({ action: 'add', items: [{ title: 'x' }] })).code, 'ANALYSIS_CHOOSE');
  // Building on it is a copy; the original does not change.
  const copy = await two({ action: 'copy', workspace: made.workspace, title: 'Second' });
  await two({ action: 'add', items: [{ title: 'More' }] });
  assert.equal((await two({ action: 'open' })).outline.length, 2);
  assert.equal((await one({ action: 'open' })).outline.length, 1);
  assert.notEqual(copy.workspace, made.workspace);
  // Editing another chat's analysis on purpose saves its earlier state first, and it can be restored.
  const seen = (await two({ action: 'open', workspace: made.workspace })).revision;
  await two({ action: 'edit', workspace: made.workspace, address: 'O 1', title: 'Changed', expectedRevision: seen });
  const saved = (await two({ action: 'checkpoints', workspace: made.workspace })).checkpoints;
  assert.equal(saved.length, 1);
  await two({ action: 'restore', workspace: made.workspace, checkpoint: saved[0].checkpoint });
  assert.equal((await one({ action: 'open' })).outline[0].title, 'Claim');
  assert.equal((await two({ action: 'restore', workspace: made.workspace, checkpoint: 99 })).code, 'ANALYSIS_CHECKPOINT');
});

test('an item can be named by its exact title, and a missing method number is recovered or explained', async t => {
  const store = new AnalysisStore({ dataDir: await temporary(t) });
  const handle = createAnalysisToolHandler({ store, guide: async () => 'G' });
  const call = async args => { const result = await handle({ arguments: args }); return result.success === false ? result : body(result); };
  await call({ action: 'create', title: 'Names' });
  await call({ action: 'add', items: [{ title: 'Evidence base' }, { title: 'Twin' }, { title: 'Twin' }] });
  // A position must name the revision it was read at.
  const at = async () => (await call({ action: 'open' })).revision;
  assert.deepEqual((await call({ action: 'add', under: 'evidence base', items: [{ title: 'Child' }], expectedRevision: await at() })).added, ['O 1.1']);
  // A name that fits more than one item is still a wrong name, not a stale read.
  const ambiguous = await call({ action: 'add', under: 'Twin', items: [{ title: 'x' }] });
  assert.equal(ambiguous.code, 'ANALYSIS_ADDRESS');
  assert.match(ambiguous.contentItems[0].text, /exact title if no other item has it/);
  await call({ action: 'method_add', title: 'Check', steps: ['one'] });
  assert.equal((await call({ action: 'method_respond', address: 'M 1', step: 1, note: 'done' })).revision > 0, true);
  const missing = await call({ action: 'method_respond', step: 1, note: 'again' });
  assert.match(missing.contentItems[0].text, /Give it as "M 1".*M 1 Check/);
});

test('points can be given a role, linked and anchored to a source quote, and the gaps are named', async t => {
  const store = new AnalysisStore({ dataDir: await temporary(t) });
  const handle = createAnalysisToolHandler({ store, guide: async () => 'G' });
  const call = async args => { const result = await handle({ arguments: args }); return result.success === false ? result : body(result); };
  await call({ action: 'create', title: 'Links' });
  await call({ action: 'add_source', title: 'Memo', text: 'The board approved the budget in March.\fNo one objected to the plan.' });
  await call({ action: 'add', items: [{ title: 'H1 the plan was agreed' }, { title: 'Board approved' }, { title: 'Nobody objected' }, { title: 'Why?' }] });
  // A position must name the revision it was read at; the open reply carries it.
  const at = async () => (await call({ action: 'open' })).revision;
  await call({ action: 'facet', address: 'O 1', role: 'hypothesis', confidence: 'medium', tags: ['Plan', 'plan', 'board'], expectedRevision: await at() });
  await call({ action: 'facet', address: 'O 2', role: 'evidence', expectedRevision: await at() });
  await call({ action: 'facet', address: 'O 4', role: 'question', expectedRevision: await at() });
  assert.equal((await call({ action: 'facet', address: 'O 1', role: 'wizard', expectedRevision: await at() })).code, 'ANALYSIS_INVALID');
  let view = await call({ action: 'open' });
  assert.deepEqual(view.outline[0].tags, ['plan', 'board']);
  assert.deepEqual(view.checks.map(check => check.message).sort(), [
    'Evidence with no source anchor (ground it via add_source + ground, or tag prompt-stated facts epistemicStatus="given").', 'Hypothesis with no evidence linked.', 'Nothing has been linked as contradicting or falsifying any hypothesis, so none has been tried against evidence that could refute it.', 'Question still open.',
  ].sort());
  // An anchor must be real text on that page.
  assert.equal((await call({ action: 'ground', address: 'O 2', source: 'D 1', page: 1, quote: 'The board rejected the budget', expectedRevision: await at() })).code, 'ANALYSIS_GROUND');
  assert.equal((await call({ action: 'ground', address: 'O 2', source: 'D 1', page: 1, quote: 'the board approved   the budget', expectedRevision: await at() })).grounded, 'D 1 p.1');
  assert.equal((await call({ action: 'link', address: 'Board approved', to: 'O 1', relation: 'supports', diagnostic: true, expectedRevision: await at() })).linked, 'O 2 supports O 1');
  assert.equal((await call({ action: 'link', address: 'O 1', to: 'O 1', relation: 'supports', expectedRevision: await at() })).code, 'ANALYSIS_INVALID');
  assert.equal((await call({ action: 'link', address: 'O 2', to: 'O 1', relation: 'proves', expectedRevision: await at() })).code, 'ANALYSIS_INVALID');
  view = await call({ action: 'open' });
  assert.deepEqual(view.links, [{ from: 'O 2', to: 'O 1', relation: 'supports', diagnostic: true }]);
  assert.deepEqual(view.outline[1].grounds, [{ source: 'D 1', page: 1, quote: 'the board approved   the budget' }]);
  assert.ok(view.checks.some(check => check.address === 'O 1' && /nothing contradicting/.test(check.message)));
  assert.ok(!view.checks.some(check => check.address === 'O 2'));
  // Moving an item keeps its links; removing it takes them away; removing the source takes its anchors.
  await call({ action: 'move', address: 'O 2', under: 'O 3', expectedRevision: await at() });
  assert.deepEqual((await call({ action: 'open' })).links.map(link => link.from + '>' + link.to), ['O 2.1>O 1']);
  await call({ action: 'remove', address: 'O 2', expectedRevision: await at() });
  assert.equal((await call({ action: 'open' })).links.length, 0);
  await call({ action: 'ground', address: 'O 1', source: 'D 1', page: 2, quote: 'No one objected to the plan', expectedRevision: await at() });
  await store.apply((await store.list())[0].id, { op: 'source_remove', source: 'D 1' });
  assert.equal((await call({ action: 'open' })).outline[0].grounds, undefined);
});


test('the document the user attached is read where it is stored, and a different copy on disk cannot stand in for it', async t => {
  const dir = await temporary(t), attachments = await new AttachmentStore({ dataDir: path.join(dir, 'att') }).init();
  t.after(() => attachments.close());
  const mine = await attachments.importBytes({ name: 'resume.txt', bytes: Buffer.from('CURRENT: led the audit team of twelve.') });
  const stray = path.join(dir, 'resume-old.txt'); await writeFile(stray, 'OLD: led the audit team of forty.');
  const store = new AnalysisStore({ dataDir: dir });
  const call = args => createAnalysisToolHandler({ store, taskId: 'c1', guide: async () => 'G', attachments, attachmentIds: [mine.id] })({ arguments: args });
  await call({ action: 'create', title: 'Review' });
  assert.equal(JSON.parse((await call({ action: 'add_source', attachment: 'resume' })).contentItems[0].text).source, 'D 1');
  assert.equal(JSON.parse((await call({ action: 'read_source', source: 'D 1', page: 1 })).contentItems[0].text).text.includes('CURRENT'), true);
  // Only what is attached to this chat can be named; anything else is refused and the attached files are listed.
  const refused = await call({ action: 'add_source', attachment: 'resume-old' });
  assert.equal(refused.success, false);
  assert.match(refused.contentItems[0].text, /resume\.txt/);
  // A path is for files that are not attachments, and says so.
  assert.match((await call({ action: 'add_source', path: 'resume.docx' })).contentItems[0].text, /attached to this chat is added with attachment/);
});

test('a catalog method is a starting point: steps written for the task replace its generic ones', async t => {
  const store = new AnalysisStore({ dataDir: await temporary(t) });
  const handle = createAnalysisToolHandler({ store, guide: async () => 'G' });
  const call = async args => body(await handle({ arguments: args }));
  await call({ action: 'create', title: 'Fit' });
  const id = (await call({ action: 'methods', query: 'competing hypotheses' })).methods[0].id;
  const asIs = await call({ action: 'method_add', methodId: id });
  assert.ok(asIs.steps.length > 0);
  const adapted = await call({ action: 'method_add', methodId: id, title: 'Which reading of the gap explains the dates?', steps: ['What does each reading predict about the Jul–Oct dates?', 'Which one does the Nov backup contradict?'] });
  assert.equal(adapted.steps.length, 2);
  assert.match((await call({ action: 'open' })).methods[1].name, /Which reading/);
  const unnamed = await call({ action: 'method_add', methodId: id, steps: ['One question'] });
  assert.match((await call({ action: 'open' })).methods[2].name, /\(adapted\)$/);
  assert.equal(unnamed.steps[0].title, 'One question');
});

test('a method is a template: its name and its steps stay editable, and a step may be left unanswered', async t => {
  const store = new AnalysisStore({ dataDir: await temporary(t) });
  const { id } = await store.create('Templates');
  const added = await store.apply(id, { op: 'method_add', title: 'My check', steps: ['one', 'two'] });
  assert.equal(added.method, 'M 1');
  await store.apply(id, { op: 'method_rename', method: 'M 1', title: 'Read it again' });
  await store.apply(id, { op: 'method_step_edit', method: 'M 1', step: 1, title: 'What does it say?', instructions: 'Quote the page.' });
  await store.apply(id, { op: 'method_step_add', method: 'M 1', title: 'And then?' });
  await store.apply(id, { op: 'method_step_remove', method: 'M 1', step: 2 });
  const view = await store.get(id);
  assert.equal(view.methods[0].name, 'Read it again');
  assert.deepEqual(view.methods[0].steps.map(step => step.title), ['What does it say?', 'And then?']);
  assert.equal(view.methods[0].steps[0].instructions, 'Quote the page.');
  // A template is not a form to complete: an unanswered step is allowed and is not flagged.
  assert.deepEqual(view.methods[0].steps.map(step => step.response), ['', '']);
  assert.equal(view.checks.some(check => /method/i.test(check.message)), false);
  // A custom method may go without a name.
  await store.apply(id, { op: 'method_rename', method: 'M 1', title: '' });
  assert.equal((await store.get(id)).methods[0].name, '');
});

test('a custom method may start blank, with no name and no steps', async t => {
  const store = new AnalysisStore({ dataDir: await temporary(t) });
  const { id } = await store.create('Blank');
  const added = await store.apply(id, { op: 'method_add' });
  assert.equal(added.method, 'M 1');
  const view = await store.get(id);
  assert.equal(view.methods[0].name, '');
  assert.deepEqual(view.methods[0].steps, []);
  await store.apply(id, { op: 'method_step_add', method: 'M 1', title: 'First question' });
  assert.deepEqual((await store.get(id)).methods[0].steps.map(step => step.title), ['First question']);
});

test('the catalog says which family a preset belongs to and the steps it would ask', async t => {
  const found = searchMethods('assumption');
  assert.ok(found.total > 1);
  const [first] = found.methods;
  assert.ok(first.cluster, 'a preset names the cluster it belongs to');
  assert.ok(first.stepTitles.length, 'a preset lists the steps it would ask');
  assert.equal(first.steps, first.stepTitles.length);
  const key = found.methods.find(method => method.id === 'catalyst-key-assumptions-check');
  assert.ok(key.cluster, 'a preset found by name still names its cluster');
});

test('a method kept for later is listed, used again in another workspace and can be removed', async t => {
  const store = new AnalysisStore({ dataDir: await temporary(t) });
  const { id } = await store.create('Keep');
  await store.apply(id, { op: 'method_add', title: 'Alternative reading', steps: ['Read it as X', 'Read it as Y'] });
  const saved = await store.saveMethod({ workspace: id, method: 'M 1' });
  assert.equal(saved.name, 'Alternative reading');
  const library = await store.library();
  assert.equal(library.length, 1);
  assert.equal(library[0].steps, 2);
  // The saved method joins another workspace as a working copy of its own.
  const other = await store.create('Another');
  const used = await store.useSavedMethod(other.id, saved.id);
  assert.equal(used.method, 'M 1');
  const view = await store.get(other.id);
  assert.equal(view.methods[0].name, 'Alternative reading');
  assert.deepEqual(view.methods[0].steps.map(step => step.title), ['Read it as X', 'Read it as Y']);
  await store.apply(other.id, { op: 'method_step_edit', method: 'M 1', step: 1, title: 'Edited in the copy' });
  assert.equal((await store.get(other.id)).methods[0].steps[0].title, 'Edited in the copy');
  // The kept original is untouched by edits made to the copy.
  assert.deepEqual((await store.library())[0].stepTitles, ['Read it as X', 'Read it as Y']);
  await store.removeSavedMethod(saved.id);
  assert.equal((await store.library()).length, 0);
  await assert.rejects(store.useSavedMethod(other.id, saved.id), /not in your library/);
});

test('the kept-method library is served over the API, and a kept method is used in any workspace', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'blackice-analysis-library-')), cwd = path.join(dir, 'workspace'); await mkdir(cwd);
  class Runtime extends EventEmitter {
    store = { get: () => ({ baseUrl: 'https://api.example/v1' }) };
    status() { return { connected: true, authenticated: true, defaultModel: 'fixture::remote', models: [{ id: 'fixture::remote', model: 'fixture::remote', supportsTools: true }] }; }
    async runAgent() { return { output: 'done', threadId: 'fixture' }; }
  }
  class Desktop extends EventEmitter { status() { return { available: false, enabled: false }; } async setEnabled() { return this.status(); } }
  const app = await createHarnessServer({ port: 0, dataDir: path.join(dir, 'data'), defaultCwd: cwd, runtime: new Runtime(), desktop: new Desktop() });
  t.after(async () => { await app.close(); await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
  const base = await app.listen(), cookie = (await fetch(base)).headers.get('set-cookie').split(';')[0];
  const request = async (url, method = 'GET', value) => (await fetch(base + url, { method, headers: { cookie, origin: base, 'content-type': 'application/json' }, body: value && JSON.stringify(value) })).json();

  const made = await request('/api/analysis', 'POST', { title: 'Templates' });
  await request('/api/analysis/' + made.id + '/ops', 'POST', { op: 'method_add', title: 'Kept method', steps: ['one', 'two'] });
  const saved = await request('/api/analysis-methods', 'POST', { workspace: made.id, method: 'M 1' });
  assert.equal(saved.name, 'Kept method');
  const library = await request('/api/analysis-methods');
  assert.equal(library.methods.length, 1);
  assert.deepEqual(library.methods[0].stepTitles, ['one', 'two']);
  const other = await request('/api/analysis', 'POST', { title: 'Another' });
  const used = await request('/api/analysis-methods/' + saved.id + '/use', 'POST', { workspace: other.id });
  assert.equal(used.method, 'M 1');
  assert.equal((await request('/api/analysis/' + other.id)).methods[0].name, 'Kept method');
  assert.equal((await request('/api/analysis-methods/' + saved.id, 'DELETE')).removed, saved.id);
  assert.equal((await request('/api/analysis-methods')).methods.length, 0);
});


test('a completely empty method is not saved to the library, and saved methods are not dropped past a hundred', async t => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'blackice-method-library-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const store = new AnalysisStore({ dataDir });
  await assert.rejects(store.saveMethod({}), /name or a step/);
  for (let index = 0; index < 101; index++) await store.saveMethod({ title: 'Method ' + index });
  const library = await store.library();
  assert.equal(library.length, 101); assert.equal(library[0].name, 'Method 0');
});

const weighed = [{ title: 'Answer', role: 'key-judgment', children: [{ title: 'H1', role: 'hypothesis' }, { title: 'H2', role: 'alternative' }] }, { title: 'E1', role: 'evidence' }];
const chatTool = (store, taskId = 'chat-a') => { const handler = createAnalysisToolHandler({ store, taskId, guide: async () => 'routine' }); return input => handler({ arguments: JSON.stringify(input) }); };

test('a depth is reached only when every piece of evidence is judged against every hypothesis still standing', async t => {
  const store = new AnalysisStore({ dataDir: await temporary(t) }), { id } = await store.create('Cells');
  await store.apply(id, { op: 'add', items: weighed });
  await store.apply(id, { op: 'link', address: 'O 2', to: 'O 1.1', relation: 'supports' });
  const open = async () => (await store.get(id)).calibration.gaps.find(gap => gap.criterion === 'evidence_links_l2');
  assert.equal((await open()).observed, '1 of 2 judged');
  assert.match((await open()).message, /O 2 against O 1\.2/);
  await store.apply(id, { op: 'link', address: 'O 2', to: 'O 1.2', relation: 'derived-from' });
  assert.ok(await open(), 'where evidence comes from is not a judgment');
  await store.apply(id, { op: 'facet', address: 'O 1.2', epistemicStatus: 'refuted' });
  assert.ok(await open(), 'calling a hypothesis refuted does not excuse it');
  await store.apply(id, { op: 'link', address: 'O 1.1', to: 'O 1.2', relation: 'falsifies' });
  assert.ok(await open(), 'nor does a rival hypothesis');
  await store.apply(id, { op: 'add', title: 'Rule', role: 'constraint' });
  await store.apply(id, { op: 'link', address: 'O 3', to: 'O 1.2', relation: 'falsifies' });
  assert.equal(await open(), undefined, 'one that something falsifies needs no more');
  await store.apply(id, { op: 'facet', address: 'O 1.2', epistemicStatus: '' });
  await store.apply(id, { op: 'link', address: 'O 2', to: 'O 1.2', relation: 'about' });
  assert.equal(await open(), undefined, 'evidence that does not lean is judged too');
});

test('a rival hypothesis is not evidence, and its link is kept', async t => {
  const store = new AnalysisStore({ dataDir: await temporary(t) }), { id } = await store.create('Rivals');
  await store.apply(id, { op: 'add', items: weighed });
  await store.apply(id, { op: 'link', links: [{ address: 'O 2', to: 'O 1.1', relation: 'supports' }, { address: 'O 1.2', to: 'O 1.1', relation: 'contradicts' }] });
  let view = await store.get(id);
  assert.match(view.checks.filter(check => check.address === 'O 1.1').map(check => check.message).join(' '), /Another explanation is linked against it/);
  assert.equal(view.calibration.metrics.contradictsLinks, 0);
  assert.equal(view.hypothesisMatrix[0].contradicts, 0);
  assert.equal(view.links.length, 2);
  await store.apply(id, { op: 'link', address: 'O 2', to: 'O 1.1', relation: 'contradicts' });
  view = await store.get(id);
  assert.equal(view.hypothesisMatrix[0].contradicts, 1);
});

test('neutral judgments are asked for a reason once they are half of them, and an observed indicator for what shows it', async t => {
  const store = new AnalysisStore({ dataDir: await temporary(t) }), { id } = await store.create('Neutral');
  await store.apply(id, { op: 'add', items: [...weighed, { title: 'E2', role: 'evidence' }, { title: 'Watch', role: 'indicator', epistemicStatus: 'observed' }] });
  const says = async pattern => (await store.get(id)).checks.find(check => pattern.test(check.message));
  await store.apply(id, { op: 'link', links: [{ address: 'O 2', to: 'O 1.1', relation: 'supports' }, { address: 'O 2', to: 'O 1.2', relation: 'contradicts' }, { address: 'O 3', to: 'O 1.1', relation: 'about' }, { address: 'O 3', to: 'O 1.2', relation: 'about' }] });
  assert.match((await says(/neutral/)).message, /^2 of 4 .*O 3 on O 1\.1; O 3 on O 1\.2\./);
  assert.equal((await says(/neutral/)).level, 'info');
  await store.apply(id, { op: 'link', address: 'O 3', to: 'O 1.2', relation: 'about', label: 'Expected under both' });
  assert.equal(await says(/neutral/), undefined);
  assert.equal((await says(/Marked observed/)).address, 'O 4');
  await store.apply(id, { op: 'link', address: 'O 2', to: 'O 4', relation: 'supports' });
  assert.equal(await says(/Marked observed/), undefined);
});

test('a refused create leaves nothing behind, and one that works reads back its addresses', async t => {
  const store = new AnalysisStore({ dataDir: await temporary(t) }), call = chatTool(store);
  assert.equal((await call({ action: 'create', title: 'Broken', items: weighed, links: [{ address: 'O 9', to: 'O 1', relation: 'supports' }] })).success, false);
  assert.equal((await store.list()).length, 0);
  const made = body(await call({ action: 'create', kiq: 'Which?', items: weighed }));
  assert.equal(made.title, 'Which?');
  assert.deepEqual(made.placed, ['O 1 Answer', 'O 1.1 H1', 'O 1.2 H2', 'O 2 E1']);
  // The ids of what was made come with it, so the next call can name the item and not its position.
  assert.deepEqual(made.placedItems.map(item => item.address), ['O 1', 'O 1.1', 'O 1.2', 'O 2']);
  assert.ok(made.placedItems.every(item => item.id));
});

test('undo, saved checkpoints and fixed IDs keep the work and its owner', async t => {
  const store = new AnalysisStore({ dataDir: await temporary(t) }), { id } = await store.create('Kept', { owner: 'chat-a' });
  await store.apply(id, { op: 'brief', depth: 'adversarial' });
  await store.apply(id, { op: 'add', items: weighed });
  const lacks = async () => (await store.get(id)).calibration.gaps.some(gap => /checkpoint/i.test(gap.criterion));
  assert.equal(await lacks(), true);
  await store.checkpoint(id, 'Mine');
  assert.equal(await lacks(), false, 'a saved checkpoint counts toward the deepest level');
  const h2 = (await store.get(id, { ids: true })).outline.find(item => item.title === 'H2');
  await store.apply(id, { op: 'add', title: 'H0', under: 'O 1', position: 1 });
  await store.apply(id, { op: 'edit', address: h2.id, title: 'H2 edited' });
  assert.equal((await store.get(id)).outline.find(item => item.title === 'H2 edited').address, 'O 1.3');
  assert.equal((await store.get(id)).outline.some(item => 'id' in item), false, 'the plain view keeps them out');
  assert.ok((await store.get(id, { ids: true })).outline.every(item => item.id), 'the ids are there to be shown');
  await store.undo(id);
  assert.equal((await store.get(id)).outline.some(item => item.title === 'H2 edited'), false);
  assert.equal((await store.list())[0].owner, 'chat-a');
  for (let i = 0; i < 14; i++) { await store.apply(id, { op: 'edit', address: 'O 2', title: 'E' + i }); await store.checkpoint(id, 'Automatic', { automatic: true }); }
  assert.ok((await store.checkpoints(id)).some(entry => entry.label === 'Mine'), 'automatic checkpoints never push out a saved one');
});

test('the agent is given the stable id of every item and can act on one', async t => {
  const store = new AnalysisStore({ dataDir: await temporary(t) }), call = chatTool(store);
  const made = body(await call({ action: 'create', title: 'Ids', items: [{ title: 'One' }, { title: 'Two' }] }));
  assert.deepEqual(made.placedItems.map(item => item.address), ['O 1', 'O 2']);
  assert.ok(made.placedItems.every(item => item.id), 'what was made comes back with its id');
  const view = body(await call({ action: 'open' }));
  assert.ok(view.outline.every(item => item.id), 'every item comes back with its id');
  const brief = body(await call({ action: 'brief', bluf: 'Plain.' }));
  assert.ok(brief.items.every(item => item.id), 'the brief names the items by id too');
  // An item named by id is stable: it works without saying which revision was read.
  const edited = body(await call({ action: 'edit', address: view.outline[0].id, title: 'One edited' }));
  assert.equal(edited.revision > 0, true);
  assert.equal(body(await call({ action: 'open' })).outline[0].title, 'One edited');
});

test('a positional edit is refused unless it says which revision it read', async t => {
  const store = new AnalysisStore({ dataDir: await temporary(t) }), call = chatTool(store);
  await call({ action: 'create', title: 'Positions', items: [{ title: 'One' }, { title: 'Two' }] });
  const read = body(await call({ action: 'open' }));
  const refused = await call({ action: 'edit', address: 'O 2', title: 'changed' });
  assert.equal(refused.code, 'ANALYSIS_REVISION_REQUIRED');
  assert.match(refused.contentItems[0].text, /expectedRevision/);
  assert.match(refused.contentItems[0].text, /id/, 'it is told to name the item by its id');
  assert.equal(body(await call({ action: 'open' })).outline[1].title, 'Two', 'nothing was changed');
  // Another change makes the revision the agent read stale.
  await call({ action: 'edit', address: read.outline[0].id, title: 'One edited' });
  const stale = await call({ action: 'edit', address: 'O 2', title: 'changed', expectedRevision: read.revision });
  assert.equal(stale.code, 'ANALYSIS_STALE_REVISION');
  assert.equal(stale.revision, read.revision + 1, 'the current revision is returned');
  assert.equal(body(await call({ action: 'open' })).outline[1].title, 'Two', 'still nothing was changed');
  // The revision that is current is accepted.
  const current = body(await call({ action: 'open' }));
  const done = body(await call({ action: 'edit', address: 'O 2', title: 'changed', expectedRevision: current.revision }));
  assert.equal(done.revision, current.revision + 1);
  assert.equal(body(await call({ action: 'open' })).outline[1].title, 'changed');
});

test('undo says whose change it removed and refuses when a newer change arrived', async t => {
  const store = new AnalysisStore({ dataDir: await temporary(t) });
  const one = chatTool(store, 'chat-1'), two = chatTool(store, 'chat-2');
  const made = body(await one({ action: 'create', title: 'Shared', items: [{ title: 'One' }] }));
  const item = body(await one({ action: 'open' })).outline[0].id;
  const edited = body(await two({ action: 'edit', workspace: made.workspace, address: item, title: 'By two' }));
  const undone = await store.undo(made.workspace);
  assert.equal(undone.undone, true, 'the shape the tab expects still holds');
  assert.equal(undone.owner, 'chat-2', 'the undo says whose change it removed');
  assert.equal(undone.revision, edited.revision, 'and the revision that change produced');
  assert.equal(body(await one({ action: 'open' })).outline[0].title, 'One', 'the change is gone');
  // A return to a checkpoint is a newer change that the undo stack does not hold.
  const saved = body(await one({ action: 'checkpoint', workspace: made.workspace, label: 'before' }));
  const later = body(await two({ action: 'edit', workspace: made.workspace, address: item, title: 'Again' }));
  await one({ action: 'restore', workspace: made.workspace, checkpoint: saved.checkpoint });
  await assert.rejects(store.undo(made.workspace), error => error.code === 'ANALYSIS_UNDO_STALE' && error.revision > later.revision);
});

test('undo takes the changes back one at a time', async t => {
  const store = new AnalysisStore({ dataDir: await temporary(t) });
  const one = chatTool(store, 'chat-1'), two = chatTool(store, 'chat-2');
  const made = body(await one({ action: 'create', title: 'Steps', items: [{ title: 'One' }] }));
  const item = body(await one({ action: 'open' })).outline[0].id;
  await two({ action: 'edit', workspace: made.workspace, address: item, title: 'Two' });
  const first = await store.undo(made.workspace);
  assert.equal(first.owner, 'chat-2', 'the newest change goes first');
  const second = await store.undo(made.workspace);
  assert.equal(second.undone, true, 'the change before it is undone too');
  assert.equal(second.owner, 'chat-1');
  assert.equal(body(await one({ action: 'open' })).outline.length, 0);
});
