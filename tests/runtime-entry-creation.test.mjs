import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {ExecutionLayerOverrides} from '../lib/execution-layer-overrides.mjs';
import {ToolDescriptionOverrides} from '../lib/tool-description-overrides.mjs';
import {createHarnessServer} from '../server.mjs';
import {
  runtimeSkillsFixture, mountRuntime, selectRuntimeSkill, waitFor, deferred
} from './fixture-runtime-skills.mjs';

const groups = [
  ['runtime:system', 'System instructions'],
  ['runtime:planning', 'Planning & routing'],
  ['runtime:execution', 'Execution & browser']
];
const layerFields = [
  'new-description', 'new-source-label', 'new-role', 'new-order',
  'new-enabled', 'new-layer-category'
];
const visible = node => {
  if (!node) return false;
  for (let current = node; current; current = current.parentElement)
    if (current.hidden) return false;
  return true;
};
const maximumLength = node => Number(node.maxLength ?? node.getAttribute('maxlength'));
const mutations = calls => calls.filter(call => call.method !== 'GET');
const creations = calls => calls.filter(call =>
  call.route === '/api/execution-layers' && call.method === 'PUT' && call.value?.action === 'add');
const placements = calls => calls.filter(call =>
  call.route === '/api/runtime/organization' && call.method === 'POST' && call.value?.action === 'assign_runtime');

async function choose(f, selector, value) {
  const control = f.$(selector);
  assert.ok(control, 'Control exists: ' + selector);
  control.value = value;
  await control.dispatch('change', {}, true);
}

async function entryFixture(t) {
  const f = await runtimeSkillsFixture(t);
  const layers = await new ExecutionLayerOverrides({dataDir: f.dataDir}).init();
  const tools = await new ToolDescriptionOverrides({dataDir: f.dataDir}).init();
  const definitions = [
    {id: 'core', title: 'System instructions', text: 'Fixture core', role: 'developer'},
    {id: 'planning', title: 'Planning fixture', text: 'Plan fixture work.', role: 'developer'},
    {id: 'browser-signin', title: 'Browser fixture', text: 'Inspect fixture pages.', role: 'prompt'}
  ];
  const toolDefinitions = [
    {name: 'relay_workspace', description: 'Existing workspace tool.', inputSchema: {
      type: 'object', properties: {action: {type: 'string', enum: ['inspect']}}, required: ['action']
    }},
    {name: 'relay_browser', description: 'Existing browser tool.', inputSchema: {
      type: 'object', properties: {action: {type: 'string', enum: ['snapshot']}}, required: ['action']
    }}
  ];
  let hook = null;
  f.setHook(async call => {
    if (hook) {
      const value = await hook(call);
      if (value !== undefined) return value;
    }
    if (call.route === '/api/execution-layers')
      return call.method === 'GET' ? layers.list(definitions) : layers.save(call.value, definitions);
    if (call.route === '/api/tool-descriptions')
      return call.method === 'GET' ? tools.list(toolDefinitions) : tools.save(call.value, toolDefinitions);
  });
  await f.click('#runtime-refresh');
  await waitFor(() => f.$('[data-runtime-item="tool:relay_workspace"]'), 'fixture host tools loaded');
  return {...f, layers, tools, definitions, toolDefinitions, setEntryHook(value) { hook = value; }};
}

class NoModelRuntime extends EventEmitter {
  status() { return {connected: true, authenticated: true, models: [], activeTurns: 0}; }
  async start() { return this.status(); }
  async close() {}
  async runAgent() { throw Error('Entry creation acceptance must not start a model.'); }
}

async function nativeFixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'runtime-entry-creation-'));
  let app, base, cookie;
  const calls = [];
  t.after(async () => {
    await app?.close();
    await rm(root, {recursive: true, force: true, maxRetries: 10, retryDelay: 100});
  });
  const open = async () => {
    app = await createHarnessServer({
      runtime: new NoModelRuntime(), dataDir: root, defaultCwd: root,
      port: 0, remoteAccess: false
    });
    base = await app.listen();
    cookie = (await fetch(base)).headers.get('set-cookie').split(';')[0];
  };
  await open();
  const api = async (route, method = 'GET', value) => {
    calls.push({route, method, value});
    const response = await fetch(new URL(route, base), {
      method, headers: {Cookie: cookie, 'Content-Type': 'application/json'},
      ...(method === 'GET' ? {} : {body: JSON.stringify(value)})
    });
    const result = await response.json();
    if (!response.ok)
      throw Object.assign(Error(result.error?.message || result.error || 'Request failed'), {status: response.status});
    return result;
  };
  const f = mountRuntime(t, api);
  await waitFor(() => f.$('#runtime-status').textContent.includes('runtime sources loaded'), 'native Runtime load');
  return {
    ...f, root, api, calls,
    async restart() { f.ui.leave(); await app.close(); await open(); f.ui.enter(); },
    async state() { return api('/api/runtime/organization'); }
  };
}

test('Add distinguishes real entry types, shows supported fields and retains separate drafts', async t => {
  const f = await entryFixture(t);
  await f.click('#runtime-add');
  assert.equal(f.$('#runtime-new-kind').value, 'skill', 'automatic initial core selection is not an instruction creation choice');
  assert.deepEqual(f.$('#runtime-new-kind').querySelectorAll('option').map(option => [option.value, option.textContent]), [
    ['skill', 'Skill or method'], ['layer', 'Instruction'], ['tool', 'Internal tool (configure existing)']
  ]);
  assert.equal(maximumLength(f.$('#runtime-new-text')), 200000);
  assert.match(f.$('#runtime-new-text').closest('label').textContent, /Markdown/i);
  for (const id of layerFields) assert.equal(visible(f.$('#runtime-' + id)), false, id + ' is not a skill field');
  assert.equal(visible(f.$('#runtime-new-tool')), false);
  await f.input('#runtime-new-title', 'Skill draft');
  await f.input('#runtime-new-text', '# Skill draft\r\n\r\nKeep skill text π.\r\n');

  await choose(f, '#runtime-new-kind', 'layer');
  assert.equal(maximumLength(f.$('#runtime-new-text')), 24000);
  for (const id of layerFields) assert.equal(visible(f.$('#runtime-' + id)), true, id + ' is an instruction field');
  assert.deepEqual(f.$('#runtime-new-layer-category').querySelectorAll('option').map(option => [option.value, option.textContent]), groups);
  await f.input('#runtime-new-title', 'Instruction draft');
  await f.input('#runtime-new-text', 'Keep instruction text.');
  await f.input('#runtime-new-description', 'Instruction purpose.');
  await choose(f, '#runtime-new-layer-category', 'runtime:planning');

  await choose(f, '#runtime-new-kind', 'tool');
  assert.equal(visible(f.$('#runtime-new-tool')), true);
  assert.equal(visible(f.$('#runtime-new-title')), false);
  assert.equal(visible(f.$('#runtime-new-text')), false);
  for (const id of layerFields) assert.equal(visible(f.$('#runtime-' + id)), false);
  assert.match(f.$('#runtime-create').textContent, /Configure tool/i);
  await choose(f, '#runtime-new-tool', 'relay_workspace');

  await choose(f, '#runtime-new-kind', 'skill');
  assert.equal(f.$('#runtime-new-title').value, 'Skill draft');
  assert.equal(f.$('#runtime-new-text').value, '# Skill draft\r\n\r\nKeep skill text π.\r\n');
  await choose(f, '#runtime-new-kind', 'layer');
  assert.equal(f.$('#runtime-new-title').value, 'Instruction draft');
  assert.equal(f.$('#runtime-new-text').value, 'Keep instruction text.');
  assert.equal(f.$('#runtime-new-description').value, 'Instruction purpose.');
  assert.equal(f.$('#runtime-new-layer-category').value, 'runtime:planning');
  assert.equal(mutations(f.calls).length, 0, 'choosing types and entering drafts do not create or change runtime records');
});

test('explicit instruction and tool context seed Add without offering executable tool creation', async t => {
  const f = await entryFixture(t);
  await f.click('[data-runtime-item="layer:planning"]');
  await f.click('#runtime-add');
  assert.equal(f.$('#runtime-new-kind').value, 'layer');
  assert.equal(f.$('#runtime-new-layer-category').value, 'runtime:planning');
  await f.click('#runtime-new-cancel');

  await f.click('[data-runtime-item="tool:relay_workspace"]');
  await f.click('#runtime-add');
  assert.equal(f.$('#runtime-new-kind').value, 'tool');
  assert.equal(f.$('#runtime-new-tool').value, 'relay_workspace');
  await choose(f, '#runtime-new-tool', 'relay_browser');
  await f.$('#runtime-new-form').dispatch('submit');
  await waitFor(() => f.$('#runtime-heading').textContent === 'relay_browser'
    && f.$('#runtime-new-form').hidden, 'existing browser tool editor');
  assert.equal(f.$('#runtime-text').value, 'Existing browser tool.');
  assert.equal(mutations(f.calls).length, 0, 'configure opens an existing descriptor without create or update requests');
  assert.deepEqual(toolsNames(f), ['relay_browser', 'relay_workspace']);
});

function toolsNames(f) { return f.tools.list(f.toolDefinitions).tools.map(tool => tool.name); }

test('skill creation submits exact Markdown only, keeps owner drafts and honors a queued selection', async t => {
  const f = await entryFixture(t);
  await selectRuntimeSkill(f, f.alpha);
  const ownerDraft = f.alpha.content + 'Unsaved owner work.\r\n';
  await f.input('#runtime-text', ownerDraft);
  await f.click('#runtime-add');
  assert.equal(f.$('#runtime-new-kind').value, 'skill');
  const content = '---\r\ndescription: Keep this metadata exactly.\r\nscope: fixture\r\n---\r\n~~~md\r\n# Example only\r\n~~~\r\n# Created method\r\n\r\nExact new instructions π.\r\n';
  await f.input('#runtime-new-title', 'Created method');
  await f.input('#runtime-new-text', content);
  const gate = deferred();
  f.setEntryHook(async call => {
    if (call.route === '/api/skills' && call.method === 'POST') await gate.promise;
  });
  const first = f.$('#runtime-new-form').dispatch('submit');
  await waitFor(() => f.calls.some(call => call.route === '/api/skills' && call.method === 'POST'), 'skill create admitted');
  await f.$('#runtime-new-form').dispatch('submit');
  f.ui.openSkillId(f.beta.id);
  gate.resolve();
  await first;
  await waitFor(() => f.$('#runtime-heading').textContent === f.beta.title, 'latest queued selection');
  const posts = f.calls.filter(call => call.route === '/api/skills' && call.method === 'POST');
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0].value, {content});
  const created = (await f.catalog.list({source: 'user'})).entries.find(row => row.title === 'Created method');
  assert.ok(created);
  assert.equal((await f.catalog.detail({id: created.id})).content, content);
  assert.deepEqual(await f.catalog.detail({id: f.alpha.id}), f.alpha, 'opening Add never saves the old owner draft');
  await selectRuntimeSkill(f, f.beta);
  f.ui.openSkillId(f.alpha.id);
  await waitFor(() => f.$('#runtime-text').value === ownerDraft, 'old owner draft survives Add and creation');
});

test('skill creation retains a draft whose composed Markdown exceeds the document limit', async t => {
  const f = await entryFixture(t);
  await f.click('#runtime-add');
  const content = 'x'.repeat(200000);
  await f.input('#runtime-new-title', 'A generated heading also occupies the document');
  await f.input('#runtime-new-text', content);
  await f.$('#runtime-new-form').dispatch('submit');
  assert.equal(f.$('#runtime-new-form').hidden, false);
  assert.ok(f.$('#runtime-new-text').value === content, 'the rejected draft is retained exactly');
  assert.match(f.mount.textContent, /200[,\s]?000/);
  assert.deepEqual((await f.catalog.list({source: 'user'})).entries.map(row => row.id).sort(), [f.alpha.id, f.beta.id].sort());
});

test('instruction categories persist through native HTTP restart without changing existing owner documents', async t => {
  const f = await nativeFixture(t);
  const owner = await f.api('/api/skills', 'POST', {content: '# Owner career method\r\n\r\nPreserve this fixture content exactly.\r\n'});
  const deleted = await f.api('/api/skills', 'POST', {content: '# Retired career method\n\nKeep the deletion.\n'});
  const tombstone = await f.api('/api/skills/' + deleted.id, 'DELETE', {expectedRevision: deleted.revision});
  const soulBefore = await readFile(path.join(f.root, 'identity', 'SOUL.md'));
  const created = [];

  for (const [folderId, label] of groups) {
    await f.click('#runtime-add');
    await choose(f, '#runtime-new-kind', 'layer');
    await f.input('#runtime-new-title', 'Owner ' + label);
    await f.input('#runtime-new-description', 'Fixture instruction purpose.');
    await f.input('#runtime-new-source-label', 'Owner fixture');
    await f.input('#runtime-new-text', 'Apply the ' + label + ' fixture guidance.');
    await choose(f, '#runtime-new-role', 'prompt');
    await choose(f, '#runtime-new-layer-category', folderId);
    await f.input('#runtime-new-order', '17');
    f.$('#runtime-new-enabled').checked = true;
    await f.$('#runtime-new-form').dispatch('submit');
    await waitFor(() => f.$('#runtime-new-form').hidden, 'native instruction created');
    const catalog = await f.api('/api/execution-layers');
    const item = catalog.layers.find(row => row.custom && row.title === 'Owner ' + label);
    assert.ok(item, 'native layer exists for ' + label);
    assert.equal(item.role, 'prompt', 'delivery role is distinct from category');
    assert.equal(item.order, 17);
    assert.equal(item.description, 'Fixture instruction purpose.');
    assert.equal(item.source, 'Owner fixture');
    assert.equal((await f.state()).runtimeAssignments['layer:' + item.id], folderId);
    created.push({id: item.id, title: item.title, folderId});
  }

  await f.restart();
  await waitFor(() => f.$('#runtime-status').textContent.includes('runtime sources loaded'), 'Runtime reload after restart');
  const state = await f.state(), layers = await f.api('/api/execution-layers');
  for (const item of created) {
    assert.equal(state.runtimeAssignments['layer:' + item.id], item.folderId);
    assert.ok(layers.layers.some(row => row.id === item.id && row.title === item.title));
    const button = f.$('[data-runtime-item="layer:' + item.id + '"]');
    assert.ok(button, 'created item remains visible');
    assert.equal(button.closest('.runtime-category').querySelector('[data-toggle-category]').dataset.toggleCategory, item.folderId);
  }
  assert.deepEqual(await f.api('/api/skills/' + owner.id), owner);
  const removed = (await f.api('/api/skills?source=deleted')).entries.find(row => row.id === deleted.id);
  assert.equal(removed.deleted, true);
  assert.equal(removed.revision, tombstone.revision);
  assert.ok((await readFile(path.join(f.root, 'identity', 'SOUL.md'))).equals(soulBefore), 'unrelated identity bytes remain unchanged');
  assert.equal(creations(f.calls).length, 3);
});

test('a created instruction survives placement conflict and retry never creates a duplicate', async t => {
  const f = await entryFixture(t), createGate = deferred(), retryGate = deferred();
  let advanced = false, retryHeld = false;
  f.setEntryHook(async call => {
    if (call.route === '/api/execution-layers' && call.method === 'PUT' && call.value?.action === 'add')
      await createGate.promise;
    if (call.route === '/api/runtime/organization' && call.method === 'POST' && call.value?.action === 'assign_runtime') {
      if (!advanced) {
        advanced = true;
        const state = await f.folders.read();
        await f.folders.mutate({
          action: 'create', id: 'independent-category', name: 'Independent owner category',
          parentId: null, expectedRevision: state.revision
        });
      } else {
        retryHeld = true;
        await retryGate.promise;
      }
    }
  });
  await f.click('#runtime-add');
  await choose(f, '#runtime-new-kind', 'layer');
  await choose(f, '#runtime-new-layer-category', 'runtime:planning');
  await f.input('#runtime-new-title', 'One durable instruction');
  await f.input('#runtime-new-text', 'Do not duplicate this instruction.');
  const first = f.$('#runtime-new-form').dispatch('submit');
  await waitFor(() => creations(f.calls).length === 1, 'instruction create admitted');
  await f.$('#runtime-new-form').dispatch('submit');
  assert.equal(creations(f.calls).length, 1);
  createGate.resolve();
  await first;
  await waitFor(() => visible(f.$('#runtime-new-placement-retry')), 'placement recovery offered');
  const created = f.layers.list(f.definitions).layers.filter(row => row.custom);
  assert.equal(created.length, 1);
  assert.equal(created[0].title, 'One durable instruction');
  assert.equal(f.$('#runtime-create').disabled, true, 'completed creation cannot be repeated');
  assert.match(f.mount.textContent, /created/i);
  assert.match(f.mount.textContent, /categor|placement/i);
  assert.match(f.mount.textContent, /changed|failed|could not|not saved/i);
  assert.equal(placements(f.calls).length, 1);
  assert.equal((await f.folders.read()).runtimeAssignments['layer:' + created[0].id], undefined);
  await f.$('#runtime-new-form').dispatch('submit');
  assert.equal(creations(f.calls).length, 1, 'resubmitting a partial creation cannot issue another create');

  const retry = f.click('#runtime-new-placement-retry');
  await waitFor(() => retryHeld, 'placement retry admitted');
  assert.equal(f.$('#runtime-new-placement-retry').disabled, true);
  await f.click('#runtime-new-placement-retry');
  assert.equal(placements(f.calls).length, 2, 'only one retry is admitted');
  retryGate.resolve();
  await retry;
  await waitFor(async () => (await f.folders.read()).runtimeAssignments['layer:' + created[0].id] === 'runtime:planning', 'existing item placed');
  assert.equal(creations(f.calls).length, 1);
  assert.equal(f.layers.list(f.definitions).layers.filter(row => row.custom).length, 1);
  assert.equal(placements(f.calls)[1].value.itemKey, 'layer:' + created[0].id);
  assert.equal(placements(f.calls)[1].value.expectedRevision, 1, 'retry uses the fresh organization revision');
  assert.equal((await f.folders.read()).folders[0].id, 'independent-category', 'concurrent owner organization is kept');
});

test('a stale layer revision preserves the complete creation draft and existing owner layer', async t => {
  const f = await entryFixture(t);
  await f.click('#runtime-add');
  await choose(f, '#runtime-new-kind', 'layer');
  await f.input('#runtime-new-title', 'Uncommitted owner instruction');
  await f.input('#runtime-new-description', 'Keep this draft purpose.');
  await f.input('#runtime-new-text', 'Keep this draft instruction.');
  await choose(f, '#runtime-new-layer-category', 'runtime:system');
  const external = await f.layers.save({
    action: 'add', title: 'Concurrent owner instruction', role: 'developer',
    text: 'The existing owner write wins.', expectedRevision: f.layers.revision
  }, f.definitions);
  await f.$('#runtime-new-form').dispatch('submit');
  assert.equal(f.$('#runtime-new-form').hidden, false);
  assert.equal(f.$('#runtime-new-title').value, 'Uncommitted owner instruction');
  assert.equal(f.$('#runtime-new-description').value, 'Keep this draft purpose.');
  assert.equal(f.$('#runtime-new-text').value, 'Keep this draft instruction.');
  assert.equal(f.$('#runtime-new-layer-category').value, 'runtime:system');
  assert.match(f.mount.textContent, /changed|revision|reload/i);
  const custom = f.layers.list(f.definitions).layers.filter(row => row.custom);
  assert.equal(custom.length, 1);
  assert.equal(custom[0].id, external.affected);
  assert.equal(placements(f.calls).length, 0, 'failed creation cannot assign an unrelated item');
});

for (const phase of ['create', 'placement']) {
  for (const lifecycle of ['leave and reenter', 'destroy']) {
    test('instruction ' + phase + ' completion survives ' + lifecycle + ' without duplicate effects or stale UI errors', async t => {
      const f = await entryFixture(t), gate = deferred();
      let held = false;
      f.setEntryHook(async call => {
        const creating = call.route === '/api/execution-layers' && call.method === 'PUT' && call.value?.action === 'add';
        const placing = call.route === '/api/runtime/organization' && call.method === 'POST' && call.value?.action === 'assign_runtime';
        if (!held && (phase === 'create' ? creating : placing)) {
          held = true;
          await gate.promise;
        }
      });
      await f.click('#runtime-add');
      await choose(f, '#runtime-new-kind', 'layer');
      await choose(f, '#runtime-new-layer-category', 'runtime:planning');
      await f.input('#runtime-new-title', 'Lifecycle ' + phase + ' ' + lifecycle);
      await f.input('#runtime-new-text', 'Complete the explicitly requested instruction and category once.');
      const pending = f.$('#runtime-new-form').dispatch('submit');
      try {
        await waitFor(() => held, phase + ' request held');
        if (lifecycle === 'destroy') f.ui.destroy();
        else f.ui.leave();
        gate.resolve();
        await assert.doesNotReject(pending, 'view lifecycle must not turn a committed creation into an uncaught UI error');
        const custom = f.layers.list(f.definitions).layers.filter(row => row.custom);
        assert.equal(custom.length, 1);
        assert.equal((await f.folders.read()).runtimeAssignments['layer:' + custom[0].id], 'runtime:planning');
        assert.equal(creations(f.calls).length, 1);
        assert.equal(placements(f.calls).length, 1);
        if (lifecycle === 'destroy') {
          assert.equal(f.mount.children.length, 0, 'completed callbacks cannot repopulate the destroyed view');
        } else {
          f.ui.enter();
          await waitFor(() => f.$('[data-runtime-item="layer:' + custom[0].id + '"]')
            && f.$('#runtime-heading').textContent === custom[0].title, 'confirmed created item after reentry');
          assert.doesNotMatch(f.$('#runtime-new-status').textContent, /could not|failed|not confirmed|uncertain/i);
          assert.equal(visible(f.$('#runtime-new-placement-retry')), false, 'successful placement needs no failure recovery');
          await f.click('#runtime-add');
          await choose(f, '#runtime-new-kind', 'layer');
          await f.input('#runtime-new-title', 'A subsequent independent draft');
          await f.input('#runtime-new-text', 'This is a new draft, not a replay.');
          assert.equal(f.$('#runtime-create').disabled, false, 'confirmed completion does not leave an uncertainty lock');
          assert.equal(creations(f.calls).length, 1, 'opening a later draft has no create effect');
        }
      } finally {
        gate.resolve();
        await pending.catch(() => {});
      }
    });
  }
}

test('response-loss review refreshes the catalog and retains the uncertainty lock and draft if that read fails', async t => {
  const f = await entryFixture(t);
  let committed, failReview = false;
  f.setEntryHook(async call => {
    if (call.route === '/api/skills' && call.method === 'POST') {
      committed = await f.catalog.create({value: call.value});
      throw Error('Fixture response was lost after the skill committed.');
    }
    const url = new URL(call.route, 'http://fixture');
    if (failReview && call.method === 'GET' && url.pathname === '/api/skills'
      && url.searchParams.get('source') !== 'deleted')
      throw Error('Fixture current catalog is temporarily unavailable.');
  });
  await f.click('#runtime-add');
  const title = 'Committed despite response loss';
  const content = '# Committed despite response loss\r\n\r\nPreserve this uncertain creation draft π.\r\n';
  await f.input('#runtime-new-title', title);
  await f.input('#runtime-new-text', content);
  await f.$('#runtime-new-form').dispatch('submit');
  assert.ok(committed, 'the original request actually committed before its response was lost');
  assert.equal(f.$('#runtime-new-form').hidden, false);
  assert.equal(f.$('#runtime-create').disabled, true);
  assert.match(f.$('#runtime-new-cancel').textContent, /Close and review list/i);
  const creates = () => f.calls.filter(call => call.route === '/api/skills' && call.method === 'POST');
  const reads = () => f.calls.filter(call => call.method === 'GET'
    && new URL(call.route, 'http://fixture').pathname === '/api/skills'
    && new URL(call.route, 'http://fixture').searchParams.get('source') !== 'deleted');
  const beforeReview = reads().length;
  failReview = true;
  await f.click('#runtime-new-cancel');
  assert.ok(reads().length > beforeReview, 'review fetches the current catalog rather than selecting the stale cache');
  assert.equal(f.$('#runtime-new-form').hidden, false, 'a failed review does not dismiss the uncertain creation');
  assert.equal(f.$('#runtime-new-title').value, title);
  assert.equal(f.$('#runtime-new-text').value, content);
  assert.equal(f.$('#runtime-create').disabled, true, 'uncertainty still prevents another creation');
  assert.match(f.$('#runtime-new-status').textContent, /response.*lost/i);
  assert.match(f.$('#runtime-new-status').textContent, /catalog.*unavailable/i);
  await f.$('#runtime-new-form').dispatch('submit');
  assert.equal(creates().length, 1, 'a failed review must not unlock a duplicate POST');

  const failedReads = reads().length;
  failReview = false;
  await f.click('#runtime-new-cancel');
  await waitFor(() => f.$('#runtime-new-form').hidden, 'successful current catalog review');
  assert.ok(reads().length > failedReads, 'successful retry performs a fresh catalog read');
  await f.input('#runtime-search', title);
  assert.ok(f.$('[data-runtime-item="skill:' + committed.id + '"]'), 'the already-created ID is discoverable from the refreshed list');
  assert.equal(creates().length, 1);
  assert.equal((await f.catalog.detail({id: committed.id})).content, content);
  assert.deepEqual(await f.catalog.detail({id: f.alpha.id}), f.alpha);
});

test('an obsolete post-create catalog read cannot reopen Add after a newer reentry refresh succeeds', async t => {
  const f = await entryFixture(t), oldRefresh = deferred();
  let refreshes = 0, oldHeld = false;
  f.setEntryHook(async call => {
    const url = new URL(call.route, 'http://fixture');
    if (call.method === 'GET' && url.pathname === '/api/skills'
      && url.searchParams.get('source') !== 'deleted' && creations(f.calls).length) {
      refreshes++;
      if (refreshes === 1) {
        oldHeld = true;
        await oldRefresh.promise;
      }
    }
  });
  await f.click('#runtime-add');
  await choose(f, '#runtime-new-kind', 'layer');
  await choose(f, '#runtime-new-layer-category', 'runtime:planning');
  await f.input('#runtime-new-title', 'Confirmed before overlapping refreshes');
  await f.input('#runtime-new-text', 'One durable instruction with two view reads.');
  const pending = f.$('#runtime-new-form').dispatch('submit');
  try {
    await waitFor(() => oldHeld, 'older post-create catalog read held');
    const created = f.layers.list(f.definitions).layers.find(row => row.custom);
    assert.ok(created);
    assert.equal((await f.folders.read()).runtimeAssignments['layer:' + created.id], 'runtime:planning');
    f.ui.leave();
    f.ui.enter();
    await waitFor(() => refreshes >= 2
      && f.$('#runtime-heading').textContent === created.title
      && f.$('#runtime-text').value === created.text
      && f.$('#runtime-new-form').hidden, 'newer reentry refresh displays the confirmed item');
    oldRefresh.resolve();
    await assert.doesNotReject(pending);
    assert.equal(f.$('#runtime-new-form').hidden, true, 'stale read completion does not reopen creation');
    assert.equal(f.$('#runtime-heading').textContent, created.title);
    assert.doesNotMatch(f.$('#runtime-new-status').textContent, /could not|failed|not confirmed|uncertain/i);
    assert.equal(visible(f.$('#runtime-new-placement-retry')), false);
    assert.equal(creations(f.calls).length, 1);
    assert.equal(placements(f.calls).length, 1);
    assert.equal(f.layers.list(f.definitions).layers.filter(row => row.custom).length, 1);
  } finally {
    oldRefresh.resolve();
    await pending.catch(() => {});
  }
});
