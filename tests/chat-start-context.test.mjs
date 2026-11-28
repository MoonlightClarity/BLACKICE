import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chatGPTStartChatTool } from '../lib/chatgpt-start-chat.mjs';
import { DirectExecutionAPI } from '../lib/direct-execution-api.mjs';
import { normalizeContextOptions } from '../lib/context.mjs';

const client = { id: 'context-launch-fixture', kind: 'chatgpt', scopes: ['read'] };
const base = { message: 'Complete the authorized task and preserve its evidence.', planningMode: 'off', directoryMode: 'off' };
const settle = async (api, jobId) => {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const job = await api.getJob(jobId, client);
    if (job.settled) return job;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.fail('The context launch did not settle.');
};

test('direct launch preserves structured context requests without changing the task or omitted defaults', async () => {
  const starts = [], engine = { startRun: value => {
    starts.push(value);
    return { id: 'fixture-' + starts.length, status: 'queued' };
  } };
  const tool = chatGPTStartChatTool({ engine, defaultCwd: tmpdir() });
  const choices = [undefined, { preset: 'model' }, { preset: 'extended', windowTokens: null },
    { preset: 'custom', windowTokens: 640000, autoCompact: false, outputReserveTokens: 8192, headroomTokens: 4096 },
    { preset: '900k' }];
  for (const [index, context] of choices.entries()) {
    const args = { ...base, requestId: 'structured-' + index, goal: { deadlineAt: '2099-01-01T00:00:00Z' },
      ...(context === undefined ? {} : { context }) };
    const original = structuredClone(args), durable = tool.durableArguments(args);
    const receipt = JSON.parse((await tool.execute(args, { client })).contentItems[0].text);
    const run = starts.at(-1);
    assert.equal(run.input.task, base.message);
    assert.equal(run.input.goal.objective, base.message);
    assert.equal(receipt.completed, false);
    assert.deepEqual(args, original, 'Selecting context must not mutate the caller request.');
    if (context === undefined) {
      assert.equal(Object.hasOwn(run.workflow.settings, 'context'), false);
      assert.equal(Object.hasOwn(durable, 'context'), false);
      assert.equal(Object.hasOwn(receipt, 'context'), false);
    } else {
      const normalized = normalizeContextOptions(context);
      assert.deepEqual(run.workflow.settings.context, normalized, 'The engine reads the authored workflow context.');
      assert.deepEqual(durable.context, normalized);
      assert.deepEqual(receipt.context, normalized, 'Admission reports the request, without claiming provider capacity.');
    }
  }
});

test('context is admitted, deduplicated and validated through the real direct API', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'blackice-chat-context-direct-'));
  const cwd = path.join(root, 'workspace'); await mkdir(cwd);
  const starts = [];
  const engine = { startRun: value => { starts.push(value); return { id: 'context-run', status: 'queued' }; } };
  const api = await new DirectExecutionAPI({ dataDir: path.join(root, 'profile'), allowedRoot: cwd,
    additionalTools: [chatGPTStartChatTool({ engine, defaultCwd: cwd })] }).init();
  t.after(async () => { await api.close(); await rm(root, { recursive: true, force: true }); });
  const args = { ...base, requestId: 'context-exact-once', context: { preset: 'extended', windowTokens: null } };
  const admitted = await api.call('blackice_start_chat', args, client);
  const result = await settle(api, admitted.jobId);
  assert.equal(result.status, 'succeeded');
  assert.deepEqual(starts[0].workflow.settings.context, normalizeContextOptions(args.context));
  const repeated = await api.call('blackice_start_chat', args, client);
  assert.equal(repeated.jobId, admitted.jobId);
  assert.equal(starts.length, 1);
  await assert.rejects(api.call('blackice_start_chat', { ...args, context: { preset: 'model' } }, client),
    { code: 'DIRECT_REQUEST_CONFLICT' });
  for (const [index, context] of [null, { preset: 'invented' }, { preset: 'custom', windowTokens: '900000' },
    { preset: 'custom', windowTokens: Number.MAX_SAFE_INTEGER + 1 }, { preset: 'extended', windowTokens: 0 },
    { preset: 'extended', autoCompact: 'false' }, { preset: 'extended', hiddenSetting: true }].entries()) {
    await assert.rejects(api.call('blackice_start_chat', { ...base, requestId: 'invalid-context-' + index, context }, client),
      { code: 'DIRECT_REQUEST_INVALID' });
  }
  assert.equal(starts.length, 1, 'Invalid context requests never admit another model run.');
});

test('semantic context errors are rejected before importing attachments or admitting a model', async () => {
  let imports = 0, starts = 0;
  const attachments = { init: async () => { imports++; }, importPath: async () => { imports++; }, importBytes: async () => { imports++; } };
  const tool = chatGPTStartChatTool({ engine: { startRun() { starts++; } }, attachments, defaultCwd: tmpdir() });
  for (const context of [{ preset: 'custom' }, { preset: 'custom', windowTokens: 4096, outputReserveTokens: 4096 },
    { preset: 'extended', compactAtTokens: -1 }]) {
    await assert.rejects(tool.execute({ ...base, requestId: 'bad-budget', attachmentPaths: ['unused-fixture.pdf'], context }, { client }),
      { code: 'INVALID_CONTEXT' });
  }
  assert.equal(imports, 0);
  assert.equal(starts, 0);
});
