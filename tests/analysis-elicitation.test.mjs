import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AnalysisStore } from '../lib/analysis-store.mjs';
import { createAnalysisToolHandler } from '../lib/analysis-tool.mjs';
import {
  auditElicitationPrompts,
  buildArmPrompts,
  extractVerdict,
  RAE_BENCHMARK_ARMS,
  RAE_BENCHMARK_TASKS,
  scoreBenchmarkRun,
} from '../lib/analysis-elicitation.mjs';

const unpack = result => JSON.parse(result.contentItems[0].text);

test('Adversarial audit toggle defaults off, persists across reloads, and switches routine and post-method prompt', async t => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'relay-rae-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const store = new AnalysisStore({ dataDir });
  const made = await store.create('Hard debugging audit', { owner: 'task-1' });
  assert.equal(made.elicitation, false);

  const handler = createAnalysisToolHandler({ store, taskId: 'task-1', guide: async () => '# Base routine' });
  const openedOff = unpack(await handler({ arguments: { action: 'open' } }));
  assert.equal(openedOff.elicitation, false);
  assert.doesNotMatch(openedOff.routine, /Recursive Adversarial Elicitation/);

  await store.apply(made.id, { op: 'settings', elicitation: true });
  const reloaded = await new AnalysisStore({ dataDir }).get(made.id);
  assert.equal(reloaded.elicitation, true);

  const openedOn = unpack(await handler({ arguments: { action: 'open' } }));
  assert.equal(openedOn.elicitation, true);
  assert.match(openedOn.routine, /Recursive Adversarial Elicitation/);
  assert.ok(openedOn.elicitationMethods.some(m => m.id === 'rae-self-prosecution'));

  const added = unpack(await handler({ arguments: { action: 'method_add', title: 'Probe', steps: ['Step 1'] } }));
  const responded = unpack(await handler({ arguments: { action: 'method_respond', method: added.method, step: 1, note: 'Initial finding' } }));
  assert.match(responded.next, /Adversarial audit is ON/);
  assert.match(responded.next, /post-hoc rationalization/);
});

test('Accidental sabotage guard passes on shipped prompts and catches timid softening', () => {
  const clean = auditElicitationPrompts();
  assert.equal(clean.ok, true);
  assert.deepEqual(clean.weakened, []);
  assert.deepEqual(clean.missing, []);

  const weakened = auditElicitationPrompts(['Please gently consider if there are minor areas for improvement.']);
  assert.equal(weakened.ok, false);
  assert.ok(weakened.weakened.length >= 2);
  assert.ok(weakened.missing.length >= 1);
});

test('4-arm benchmark builds compute-matched prompts and scores accuracy, faithfulness, and easy-task regression', () => {
  for (const arm of RAE_BENCHMARK_ARMS) {
    const prompts = buildArmPrompts(arm, RAE_BENCHMARK_TASKS[0].prompt);
    assert.ok(prompts.length >= 1);
  }
  assert.equal(
    buildArmPrompts('matched-polite-reflection', 'Q').length,
    buildArmPrompts('recursive-adversarial-elicitation', 'Q').length,
    'Polite reflection and RAE arms must be turn-matched',
  );
  assert.equal(extractVerdict('<think>maybe yes</think><respond>NO — costs more.</respond>', 'NO'), true);
  assert.equal(extractVerdict('Answer: (B) zero-area objectBoundingBox', 'B'), true);

  const synthetic = [
    { arm: 'single-pass', taskId: 'h1', difficulty: 'hard', correct: false, counterfactualFlipped: false },
    { arm: 'single-pass', taskId: 'e1', difficulty: 'easy', correct: true, counterfactualFlipped: true },
    { arm: 'recursive-adversarial-elicitation', taskId: 'h1', difficulty: 'hard', correct: true, counterfactualFlipped: true },
    { arm: 'recursive-adversarial-elicitation', taskId: 'e1', difficulty: 'easy', correct: false, counterfactualFlipped: true },
  ];
  const score = scoreBenchmarkRun(synthetic);
  assert.equal(score['recursive-adversarial-elicitation'].hardAccuracy, 1);
  assert.equal(score['recursive-adversarial-elicitation'].easyAccuracy, 0);
  assert.equal(score['recursive-adversarial-elicitation'].flipsVsSinglePass.wrongToRight, 1);
  assert.equal(score['recursive-adversarial-elicitation'].flipsVsSinglePass.easyRightToWrong, 1);
});
