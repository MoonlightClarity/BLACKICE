import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { HarnessEngine } from '../lib/engine.mjs';
import { TaskStateStore } from '../lib/task-state.mjs';
import { WORKSPACE_TOOL } from '../lib/workspace-tools.mjs';
import { BLACKICE_CLIENT_INFO } from '../lib/harness-identity.mjs';

const workflow = model => ({
  id: 'followup-handoff',
  name: 'Follow-up handoff',
  nodes: [
    { id: 'input', type: 'input' },
    { id: 'agent', type: 'agent', model, effort: 'high', sandbox: 'danger-full-access', prompt: 'Answer concisely.' },
    { id: 'output', type: 'output' },
  ],
  edges: [
    { source: 'input', target: 'agent' },
    { source: 'agent', target: 'output' },
  ],
  settings: { maxParallel: 1 },
});

async function setup(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'blackice-followup-handoff-'));
  const cwd = path.join(directory, 'workspace');
  await fs.mkdir(cwd);
  const tasks = await new TaskStateStore({ dataDir: directory }).init();
  const model = 'fixture-api::model-1';

  class Runtime extends EventEmitter {
    constructor() {
      super();
      this.calls = [];
    }
    status() {
      return {
        connected: true,
        authenticated: true,
        defaultModel: model,
        models: [{ id: model, supportsTools: true, supportedReasoningEfforts: ['high'], contextWindowTokens: 262144 }],
      };
    }
    async runAgent(options) {
      const threadId = options.threadId || 'provider_' + randomUUID();
      this.calls.push({
        threadId: options.threadId,
        returnedThreadId: threadId,
        toolNames: (options.tools || []).map(tool => tool.name),
        providerExecutionContract: structuredClone(options.providerExecutionContract),
      });
      options.onEvent?.({ type: 'thread', threadId, model, providerId: 'fixture-api' });
      return { output: `Turn ${this.calls.length} complete.`, threadId };
    }
    async close() {}
  }

  const runtime = new Runtime();
  const engine = await new HarnessEngine({ runtime, tasks, dataDir: directory, defaultCwd: cwd }).init();
  engine.analysis = {};
  const settle = async accepted => {
    await engine.executions.get(accepted.id);
    return engine.getRun(accepted.id);
  };
  t.after(async () => {
    await engine.close();
    await tasks.close();
    await fs.rm(directory, { recursive: true, force: true });
  });
  return { engine, runtime, tasks, cwd, directory, model, settle };
}

test('unchanged follow-up reuses the existing provider session and records appVersion', async t => {
  const { engine, runtime, model, settle } = await setup(t);
  const first = await settle(engine.startRun({ workflow: workflow(model), input: 'First message.' }));
  assert.equal(first.status, 'completed');
  assert.equal(first.nodes.agent.appVersion, BLACKICE_CLIENT_INFO.version);

  const second = await settle(engine.continueRun(first.id, { nodeId: 'agent', message: 'Second message.' }, { historyRuns: [first] }));
  assert.equal(second.status, 'completed');
  assert.equal(second.modelHandoff, undefined);
  assert.equal(runtime.calls.length, 2);
  assert.equal(runtime.calls[1].threadId, first.nodes.agent.threadId);
});

test('toggling Analysis on and off hands off cleanly instead of failing with TASK_CONTRACT_FRESH_SESSION_REQUIRED', async t => {
  const { engine, runtime, model, settle } = await setup(t);
  const first = await settle(engine.startRun({ workflow: workflow(model), input: 'Start without analysis.' }));
  assert.equal(first.status, 'completed');
  assert.equal(first.nodes.agent.toolNames.includes('relay_analysis'), false);

  const enabled = await settle(engine.continueRun(first.id, { nodeId: 'agent', message: 'Now enable analysis.', analysis: true }, { historyRuns: [first] }));
  assert.equal(enabled.status, 'completed', enabled.nodes.agent.error);
  assert.equal(enabled.modelHandoff?.reason, 'analysis-tool-scope');
  assert.equal(runtime.calls[1].threadId, undefined);
  assert.equal(enabled.nodes.agent.toolNames.includes('relay_analysis'), true);

  const disabled = await settle(engine.continueRun(enabled.id, { nodeId: 'agent', message: 'Turn analysis back off.', analysis: false }, { historyRuns: [first, enabled] }));
  assert.equal(disabled.status, 'completed', disabled.nodes.agent.error);
  assert.equal(disabled.modelHandoff?.reason, 'analysis-tool-scope');
  assert.equal(runtime.calls[2].threadId, undefined);
  assert.equal(disabled.nodes.agent.toolNames.includes('relay_analysis'), false);
});

test('editing Runtime tool descriptions hands off cleanly on the next follow-up', async t => {
  const { engine, runtime, model, settle } = await setup(t);
  const first = await settle(engine.startRun({ workflow: workflow(model), input: 'First turn.' }));
  assert.equal(first.status, 'completed');

  await engine.toolDescriptions.save(
    {
      name: WORKSPACE_TOOL.name,
      description: WORKSPACE_TOOL.description + ' Updated in Runtime settings.',
      expectedRevision: engine.toolDescriptions.revision,
    },
    engine.nativeToolDefinitions(),
  );

  const second = await settle(engine.continueRun(first.id, { nodeId: 'agent', message: 'Follow-up after Runtime edit.' }, { historyRuns: [first] }));
  assert.equal(second.status, 'completed', second.nodes.agent.error);
  assert.equal(second.modelHandoff?.reason, 'tool-description-change');
  assert.equal(runtime.calls[1].threadId, undefined);
});

test('continuing a chat saved by an older BLACKICE version hands off cleanly on the next follow-up', async t => {
  const { engine, runtime, model, settle } = await setup(t);
  const first = await settle(engine.startRun({ workflow: workflow(model), input: 'Chat started on 2.52.1.' }));
  assert.equal(first.status, 'completed');

  // Simulate a saved run from v2.52.1 (prior version + older catalogHash).
  const stored = engine.runs.get(first.id);
  delete stored.nodes.agent.appVersion;
  stored.nodes.agent.providerExecutionContract = {
    ...stored.nodes.agent.providerExecutionContract,
    catalogHash: '0'.repeat(64),
  };

  const second = await settle(engine.continueRun(first.id, { nodeId: 'agent', message: 'Continue after upgrading to 2.53.0.' }, { historyRuns: [stored] }));
  assert.equal(second.status, 'completed', second.nodes.agent.error);
  assert.equal(second.modelHandoff?.reason, 'app-version-upgrade');
  assert.equal(runtime.calls[1].threadId, undefined);
  assert.equal(second.nodes.agent.appVersion, BLACKICE_CLIENT_INFO.version);
});
