import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ProviderRuntime } from '../lib/providers.mjs';
import { ProviderStore } from '../lib/provider-store.mjs';

class Native extends EventEmitter {
  status() { return { connected: true, authenticated: true, models: [] }; }
  async close() {}
}
const model = id => ({ id, context_length: 65536, max_output_tokens: 8192 });
const response = ids => new Response(JSON.stringify({ data: ids.map(model) }), { headers: { 'Content-Type': 'application/json' } });
const config = { id: 'gateway', type: 'compatible', baseUrl: 'https://models.example/v1', name: 'Gateway', enabled: true };
async function fixture(t, handler) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'blackice-model-prune-'));
  const runtime = await new ProviderRuntime({ codex: new Native(), dataDir: dir, fetchImpl: handler }).init();
  t.after(async () => { await runtime.close(); await rm(dir, { recursive: true, force: true }); });
  const disk = async () => JSON.parse(await readFile(path.join(dir, 'providers.json'), 'utf8'));
  return { dir, runtime, disk };
}

test('explicit refresh prunes missing saved slugs using the whole catalog, keeps surviving limits and clears an invalid default', async t => {
  const f = await fixture(t, async () => response(['present', 'new-model']));
  const original = await f.runtime.store.save({ ...config, models: [
    { id: 'present', contextWindowTokens: 32768 },
    { id: 'removed/old-v1', contextWindowTokens: 2048 },
    { id: 'removed/old-v2', contextWindowTokens: 4096 }
  ] });
  await f.runtime.store.setDefaultModel('gateway::removed/old-v1');
  const readOnly = await f.runtime.discoverModels('gateway', { refresh: true });
  assert.equal(readOnly.catalogAvailable, true);
  assert.deepEqual(f.runtime.store.get('gateway').models.map(item => item.id), ['present', 'removed/old-v1', 'removed/old-v2'], 'routine catalog reads never edit selections');

  const updated = await f.runtime.discoverModels('gateway', { refresh: true, pruneUnlisted: true, query: 'no-search-results', limit: 1 });
  assert.equal(updated.catalogAvailable, true);
  assert.deepEqual(updated.models, [], 'a search filter cannot affect reconciliation');
  assert.deepEqual(updated.prunedModels, ['removed/old-v1', 'removed/old-v2']);
  assert.deepEqual(updated.selectedModels.map(item => item.id), ['present']);
  assert.deepEqual(updated.selectedPresence, [{ id: 'present', listed: true }]);
  assert.deepEqual(updated.reconciledProvider.models.map(item => item.id), ['present']);
  assert.equal(updated.reconciledProvider.models[0].contextWindowTokens, 32768, 'surviving user limit is preserved');
  assert.notEqual(updated.reconciledProvider.updatedAt, original.updatedAt);
  assert.deepEqual(f.runtime.listProviders()[0].models.map(item => item.id), ['present'], 'model picker status no longer advertises removed slugs');
  assert.equal(f.runtime.store.defaultModel, null, 'default pointing to retired model is cleared');
  const onDisk = (await f.disk()).providers.find(entry => entry.id === 'gateway');
  assert.deepEqual(onDisk.models.map(item => item.id), ['present']);
  const restored = new ProviderStore({ dataDir: f.dir }); await restored.init();
  assert.deepEqual(restored.get('gateway').models.map(item => item.id), ['present'], 'old slugs stay removed after restart');
  assert.equal(restored.defaultModel, null);
});

test('failed or empty provider responses do not delete selections or change revisions', async t => {
  let mode = 'valid';
  const f = await fixture(t, async () => mode === 'error' ? new Response('temporary outage', { status: 503 }) : response(mode === 'empty' ? [] : ['present']));
  const saved = await f.runtime.store.save({ ...config, models: ['present', 'historical'] });
  await f.runtime.discoverModels('gateway', { refresh: true });
  const original = await f.disk();
  for (const failed of ['error', 'empty']) {
    mode = failed;
    const result = await f.runtime.discoverModels('gateway', { refresh: true, pruneUnlisted: true });
    assert.equal(result.catalogAvailable, false);
    assert.equal(result.prunedModels, undefined);
    assert.deepEqual(f.runtime.store.get('gateway').models.map(item => item.id), ['present', 'historical']);
    assert.equal(f.runtime.store.get('gateway').updatedAt, saved.updatedAt);
    assert.deepEqual(await f.disk(), original);
  }
});

test('provider edits made during catalog fetch are not overwritten by reconciliation', async t => {
  let notifyStart, release;
  const started = new Promise(resolve => { notifyStart = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  let held = false;
  const f = await fixture(t, async () => { if (!held) { held = true; notifyStart(); await gate; } return response(['present']); });
  const initial = await f.runtime.store.save({ ...config, models: ['present', 'old'] });
  const pending = f.runtime.discoverModels('gateway', { refresh: true, pruneUnlisted: true });
  await started;
  await f.runtime.store.save({ id: 'gateway', name: 'Edited concurrently', models: ['present', 'old', 'new-private-id'] }, { expectedUpdatedAt: initial.updatedAt });
  release();
  const result = await pending;
  assert.equal(result.prunedModels, undefined);
  assert.equal(f.runtime.store.get('gateway').name, 'Edited concurrently');
  assert.deepEqual(f.runtime.store.get('gateway').models.map(item => item.id), ['present', 'old', 'new-private-id']);
});

test('superseded catalog response cannot prune models that the newer live catalog still lists', async t => {
  let oldStarted, oldRelease, newStarted, newRelease;
  const oldBegan = new Promise(resolve => { oldStarted = resolve; });
  const oldGate = new Promise(resolve => { oldRelease = resolve; });
  const newBegan = new Promise(resolve => { newStarted = resolve; });
  const newGate = new Promise(resolve => { newRelease = resolve; });
  let reads = 0;
  const f = await fixture(t, async () => {
    if (++reads === 1) { oldStarted(); await oldGate; return response(['present']); }
    newStarted(); await newGate; return response(['present', 'kept']);
  });
  await f.runtime.store.save({ ...config, models: ['present', 'kept', 'obsolete'] });
  const old = f.runtime.discoverModels('gateway', { refresh: true, pruneUnlisted: true });
  await oldBegan;
  const newest = f.runtime.discoverModels('gateway', { refresh: true, pruneUnlisted: true });
  await newBegan;
  oldRelease(); await old;
  assert.deepEqual(f.runtime.store.get('gateway').models.map(item => item.id), ['present','kept','obsolete'], 'superseded result must not prune');
  newRelease(); const latest = await newest;
  assert.deepEqual(latest.prunedModels, ['obsolete']);
  assert.deepEqual(f.runtime.store.get('gateway').models.map(item => item.id), ['present','kept']);
});
