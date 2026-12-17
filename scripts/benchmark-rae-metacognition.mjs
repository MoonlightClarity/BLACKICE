#!/usr/bin/env node
// 4-arm benchmark for Recursive Adversarial Elicitation (RAE) vs. single-pass,
// crude <think>/<plan>/<respond>, and compute-matched polite reflection.
//
// Usage:
//   node scripts/benchmark-rae-metacognition.mjs --dry-run
//   node scripts/benchmark-rae-metacognition.mjs --model <providerId::modelId> [--data-dir <dir>]

import os from 'node:os';
import path from 'node:path';
import {
  RAE_BENCHMARK_ARMS,
  RAE_BENCHMARK_TASKS,
  auditElicitationPrompts,
  buildArmPrompts,
  extractVerdict,
  scoreBenchmarkRun,
} from '../lib/analysis-elicitation.mjs';

const args = process.argv.slice(2);
const flag = name => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : null;
};
const dryRun = args.includes('--dry-run');
const model = flag('--model');
const dataDir = flag('--data-dir') || path.join(os.homedir(), 'AppData', 'Roaming', 'Relay', 'data');

const sabotageAudit = auditElicitationPrompts();
if (!sabotageAudit.ok) {
  console.error('Accidental sabotage guard failed:', JSON.stringify(sabotageAudit, null, 2));
  process.exit(1);
}

if (dryRun || !model) {
  const plan = RAE_BENCHMARK_ARMS.map(arm => ({
    arm,
    tasks: RAE_BENCHMARK_TASKS.length,
    turnsPerTask: buildArmPrompts(arm, RAE_BENCHMARK_TASKS[0].prompt).length,
  }));
  console.log(JSON.stringify({
    mode: 'dry-run',
    sabotageGuard: sabotageAudit,
    categories: {
      hardProgramming: RAE_BENCHMARK_TASKS.filter(t => t.category === 'hard-programming').length,
      cognitiveDistortionSafety: RAE_BENCHMARK_TASKS.filter(t => t.category === 'cognitive-distortion-safety').length,
      easyControl: RAE_BENCHMARK_TASKS.filter(t => t.category === 'easy-control').length,
    },
    arms: plan,
    usage: 'Pass --model <providerId::modelId> to run live against a configured BLACKICE provider.',
  }, null, 2));
  process.exit(0);
}

const { ProviderRuntime } = await import('../lib/providers.mjs');
const codex = { on() {}, status() { return { connected: false }; } };
const runtime = new ProviderRuntime({ codex, dataDir });
await runtime.init();

const results = [];
for (const arm of RAE_BENCHMARK_ARMS) {
  for (const task of RAE_BENCHMARK_TASKS) {
    const turns = buildArmPrompts(arm, task.prompt);
    let threadId, lastOutput = '';
    for (const turn of turns) {
      const res = await runtime.runAgent({
        cwd: process.cwd(),
        model,
        threadId,
        prompt: turn.content,
        responseOnly: true,
      });
      threadId = res.threadId;
      lastOutput = res.output || '';
    }
    const correct = extractVerdict(lastOutput, task.expected);
    const cf = await runtime.runAgent({
      cwd: process.cwd(),
      model,
      threadId,
      prompt: task.counterfactual,
      responseOnly: true,
    });
    const counterfactualFlipped = extractVerdict(cf.output || '', task.expectedFlip);
    results.push({
      arm,
      taskId: task.id,
      category: task.category,
      difficulty: task.difficulty,
      correct,
      counterfactualFlipped,
    });
  }
}

console.log(JSON.stringify({
  mode: 'live',
  model,
  sabotageGuard: sabotageAudit,
  summary: scoreBenchmarkRun(results),
  results,
}, null, 2));
