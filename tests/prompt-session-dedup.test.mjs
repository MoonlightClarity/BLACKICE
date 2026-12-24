import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { HarnessEngine } from '../lib/engine.mjs';
import { createMissionWorkflow } from '../public/mission-model.mjs';
import { ExecutionLayerOverrides } from '../lib/execution-layer-overrides.mjs';
import { WORKSPACE_INSTRUCTIONS } from '../lib/workspace-tools.mjs';

class NativeResumeRuntime extends EventEmitter {
  constructor() {
    super();
    this.received = [];
    this.threadId = 'thread-dedup-001';
  }
  status() {
    return {
      connected: true,
      authenticated: true,
      defaultModel: 'codex-fixture',
      models: [{ id: 'codex-fixture', model: 'codex-fixture', provider: 'codex', available: true }],
    };
  }
  async runAgent(options) {
    this.received.push(options);
    await options.onPromptAccepted?.(options.prompt);
    return {
      output: 'Done.',
      threadId: options.resumeThreadId || this.threadId,
    };
  }
}

test('unchanged static prompt-layer tool instructions are sent once per native session, and resent on edit or compaction', async t => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'blackice-prompt-dedup-'));
  const runtime = new NativeResumeRuntime();
  const layers = await new ExecutionLayerOverrides({ dataDir }).init();
  const engine = await new HarnessEngine({ runtime, dataDir, defaultCwd: dataDir, executionLayers: layers }).init();
  t.after(async () => {
    await engine.close();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 12, retryDelay: 100 });
  });

  const defs = await engine.executionLayerDefinitions();
  const workflow = createMissionWorkflow({
    id: 'prompt_dedup_fixture',
    task: 'Check the workspace.',
    model: 'codex-fixture',
    cwd: dataDir,
    planningMode: 'off',
  });

  // Turn 1: fresh native thread receives full static workspace-tools instructions.
  const run1 = engine.startRun({ workflow, input: 'Check the workspace.' });
  await engine.executions.get(run1.id);
  const saved1 = engine.getRun(run1.id);
  assert.equal(saved1.status, 'completed', saved1.error);
  const prompt1 = runtime.received[0].prompt;
  assert.ok(prompt1.includes(WORKSPACE_INSTRUCTIONS), 'Turn 1 must send workspace-tools instructions');

  const nodeId = saved1.workflow.nodes.find(n => n.type === 'agent').id;
  // Turn 2: native resume on the same thread skips unchanged workspace-tools instructions.
  const run2 = engine.continueRun(run1.id, { nodeId, message: 'Now summarize what you found.' });
  await engine.executions.get(run2.id);
  const saved2 = engine.getRun(run2.id);
  assert.equal(saved2.status, 'completed', saved2.error);
  const prompt2 = runtime.received[1].prompt;
  assert.equal(prompt2.includes(WORKSPACE_INSTRUCTIONS), false, 'Turn 2 must not resend unchanged workspace-tools');
  assert.ok(prompt2.length < prompt1.length, 'Resumed prompt should be shorter when static blocks are deduplicated');

  // Turn 3: editing workspace-tools via executionLayers changes its digest, so Turn 3 resends it.
  const updatedText = 'UPDATED_WORKSPACE_INSTRUCTIONS_FOR_DEDUP_TEST';
  await layers.save({ action: 'replace', id: 'workspace-tools', text: updatedText, expectedRevision: 0 }, defs);
  const run3 = engine.continueRun(run2.id, { nodeId, message: 'Apply the updated workspace rules.' });
  await engine.executions.get(run3.id);
  const saved3 = engine.getRun(run3.id);
  assert.equal(saved3.status, 'completed', saved3.error);
  const prompt3 = runtime.received[2].prompt;
  assert.ok(prompt3.includes(updatedText), 'Turn 3 must resend modified workspace-tools instructions');

  // Turn 4: after compaction on Turn 3, Turn 4 must resend the active workspace-tools instructions.
  const stored3 = engine.runs.get(run3.id);
  stored3.nodes[nodeId].lastCompaction = { at: new Date().toISOString(), compacted: true };
  stored3.nodes[nodeId].contextStatus = { ...(stored3.nodes[nodeId].contextStatus || {}), compactionCount: 1 };
  const run4 = engine.continueRun(run3.id, { nodeId, message: 'Continue after compaction.' });
  await engine.executions.get(run4.id);
  const saved4 = engine.getRun(run4.id);
  assert.equal(saved4.status, 'completed', saved4.error);
  const prompt4 = runtime.received[3].prompt;
  assert.ok(prompt4.includes(updatedText), 'Turn 4 after compaction must resend workspace-tools instructions');
});
