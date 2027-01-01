import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { ProviderRuntime } from '../lib/providers.mjs';
import { CodexRuntime } from '../lib/codex.mjs';
import { CodexModelMetadata } from '../lib/codex-model-metadata.mjs';

class LazyFakeCodex extends EventEmitter {
  constructor(models = [{ id: 'gpt-6-luna', model: 'gpt-6-luna', displayName: 'GPT-6-Luna' }]) {
    super();
    this.ready = false;
    this.availableModels = models;
    this.starts = 0;
    this.runs = [];
  }
  status() {
    return {
      connected: this.ready,
      authenticated: this.ready,
      defaultModel: this.ready ? this.availableModels[0]?.model || null : null,
      models: this.ready ? this.availableModels : [],
      activeTurns: 0,
      lastError: null,
    };
  }
  async start() {
    this.starts++;
    this.ready = true;
    this.emit('status', this.status());
    return this.status();
  }
  async runAgent(options) {
    this.runs.push(options);
    return { output: 'codex-ok', threadId: 'thread-1', usage: null };
  }
  async close() {}
}

test('ProviderRuntime persists Codex catalog across restarts with an API default and connects lazily on explicit Codex run', async t => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'blackice-codex-cache-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));

  // First session: Codex connects and advertises models, then user switches default to an API model.
  const firstCodex = new LazyFakeCodex([
    { id: 'gpt-6-luna', model: 'gpt-6-luna', displayName: 'GPT-6-Luna', defaultReasoningEffort: 'medium' },
    { id: 'gpt-6.3-astra', model: 'gpt-6.3-astra', displayName: 'GPT-6.3-Astra', defaultReasoningEffort: 'low' },
  ]);
  const first = new ProviderRuntime({ codex: firstCodex, dataDir, fetchImpl: async () => new Response('{}') });
  await first.init();
  await first.start({ connectCodex: true });
  assert.equal(firstCodex.starts, 1);
  await first.saveProvider({ id: 'independent', type: 'compatible', baseUrl: 'http://127.0.0.1:1/v1', models: ['api-model'] });
  await first.setDefaultModel('independent::api-model');
  await first.close();

  // Second session (restart): API default skips spawning Codex, but cached Codex models are immediately visible.
  const secondCodex = new LazyFakeCodex([
    { id: 'gpt-6-luna', model: 'gpt-6-luna', displayName: 'GPT-6-Luna', defaultReasoningEffort: 'medium' },
    { id: 'gpt-6.3-astra', model: 'gpt-6.3-astra', displayName: 'GPT-6.3-Astra', defaultReasoningEffort: 'low' },
  ]);
  const second = new ProviderRuntime({ codex: secondCodex, dataDir, fetchImpl: async () => new Response('{}') });
  await second.init();
  const started = await second.start();
  assert.equal(secondCodex.starts, 0, 'API default startup must not spawn Codex');
  assert.equal(started.codex.connected, false);
  const codexModelIds = started.models.filter(m => !m.id.includes('::')).map(m => m.id);
  assert.deepEqual(codexModelIds, ['gpt-6-luna', 'gpt-6.3-astra']);
  assert.equal(second.resolveModel('gpt-6-luna').available, true, 'cached Codex model is immediately admissible for goals/runs before background connect finishes');

  // Explicitly running a listed Codex model lazily connects Codex without requiring a manual Refresh first.
  const res = await second.runAgent({ cwd: dataDir, prompt: 'hello', model: 'gpt-6-luna' });
  assert.equal(res.output, 'codex-ok');
  assert.equal(secondCodex.starts, 1);
  assert.equal(secondCodex.runs.length, 1);
  await second.close();
});

test('CodexRuntime.readCachedModels hydrates visible models from models_cache.json without spawning Codex', async t => {
  const codexHome = await mkdtemp(path.join(os.tmpdir(), 'blackice-codex-home-'));
  t.after(() => rm(codexHome, { recursive: true, force: true }));
  await writeFile(path.join(codexHome, 'models_cache.json'), JSON.stringify({
    fetched_at: new Date().toISOString(),
    models: [
      { slug: 'gpt-6-luna', display_name: 'GPT-6-Luna', visibility: 'list', default_reasoning_level: 'medium', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'medium' }], context_window: 272000 },
      { slug: 'internal-hidden', display_name: 'Hidden', visibility: 'hide' },
    ],
  }), 'utf8');
  const rt = new CodexRuntime({
    command: 'codex',
    args: ['app-server'],
    cwd: codexHome,
    nativeModelMetadata: new CodexModelMetadata({ command: 'codex', args: ['app-server'], cwd: codexHome, codexHome }),
  });
  const models = await rt.readCachedModels();
  assert.equal(models.length, 1);
  assert.equal(models[0].id, 'gpt-6-luna');
  assert.equal(models[0].displayName, 'GPT-6-Luna');
  assert.equal(models[0].defaultReasoningEffort, 'medium');
  assert.equal(models[0].contextWindowTokens, 272000);
});
