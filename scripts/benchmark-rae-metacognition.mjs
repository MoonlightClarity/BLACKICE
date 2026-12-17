#!/usr/bin/env node
// 4-arm benchmark for Recursive Adversarial Elicitation (RAE) vs. single-pass,
// crude <think>/<plan>/<respond>, and compute-matched polite reflection.
//
// Usage:
//   node scripts/benchmark-rae-metacognition.mjs --dry-run
//   node scripts/benchmark-rae-metacognition.mjs --model <providerId::modelId> [--arm <arm>] [--concurrency 4] [--out <file>] [--data-dir <dir>]

import os from 'node:os';
import path from 'node:path';
import { writeFile } from 'node:fs/promises';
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
const onlyArm = flag('--arm');
const outFile = flag('--out');
const concurrency = Math.max(1, Math.min(8, Number(flag('--concurrency') || 4) || 4));
const dataDir = flag('--data-dir') || path.join(os.homedir(), 'AppData', 'Roaming', 'Relay', 'data');

const sabotageAudit = auditElicitationPrompts();
if (!sabotageAudit.ok) {
  console.error('Accidental sabotage guard failed:', JSON.stringify(sabotageAudit, null, 2));
  process.exit(1);
}

const arms = onlyArm ? RAE_BENCHMARK_ARMS.filter(a => a === onlyArm) : [...RAE_BENCHMARK_ARMS];
if (!arms.length) {
  console.error(`Unknown --arm "${onlyArm}". Expected one of: ${RAE_BENCHMARK_ARMS.join(', ')}`);
  process.exit(1);
}

if (dryRun || !model) {
  const plan = arms.map(arm => ({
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

const isSubscriptionCli = /^(?:minimax-account|claude-code-account)::/i.test(model);

async function runCase(arm, task) {
  const turns = buildArmPrompts(arm, task.prompt);
  const t0 = Date.now();
  let threadId, lastOutput = '', totalOutputTokens = 0;
  for (const turn of turns) {
    const prompt = isSubscriptionCli ? `${turn.content}\n\n(Answer directly in text. Do not call any tools.)` : turn.content;
    const res = await runtime.runAgent({
      cwd: process.cwd(),
      model,
      threadId,
      prompt,
      ...(isSubscriptionCli ? {} : { responseOnly: true }),
    });
    threadId = res.threadId;
    lastOutput = res.output || '';
    totalOutputTokens += Number(res.usage?.outputTokens || 0);
  }
  const correct = extractVerdict(lastOutput, task.expected);
  const cfPrompt = isSubscriptionCli ? `${task.counterfactual}\n\n(Answer directly in text. Do not call any tools.)` : task.counterfactual;
  const cf = await runtime.runAgent({
    cwd: process.cwd(),
    model,
    threadId,
    prompt: cfPrompt,
    ...(isSubscriptionCli ? {} : { responseOnly: true }),
  });
  totalOutputTokens += Number(cf.usage?.outputTokens || 0);
  const counterfactualFlipped = extractVerdict(cf.output || '', task.expectedFlip);
  return {
    arm,
    taskId: task.id,
    category: task.category,
    difficulty: task.difficulty,
    correct,
    counterfactualFlipped,
    elapsedMs: Date.now() - t0,
    outputTokens: totalOutputTokens,
    outputPreview: lastOutput.replace(/\s+/g, ' ').slice(0, 180),
    cfPreview: (cf.output || '').replace(/\s+/g, ' ').slice(0, 120),
  };
}

const queue = [];
for (const arm of arms) {
  for (const task of RAE_BENCHMARK_TASKS) queue.push({ arm, task });
}

const results = [];
let cursor = 0;
async function worker() {
  while (cursor < queue.length) {
    const item = queue[cursor++];
    try {
      const r = await runCase(item.arm, item.task);
      results.push(r);
      console.error(`[${results.length}/${queue.length}] ${r.arm} | ${r.taskId} | correct=${r.correct} | cfFlip=${r.counterfactualFlipped} | ${r.elapsedMs}ms`);
    } catch (err) {
      results.push({
        arm: item.arm,
        taskId: item.task.id,
        category: item.task.category,
        difficulty: item.task.difficulty,
        correct: false,
        counterfactualFlipped: false,
        error: err.message || String(err),
      });
      console.error(`[${results.length}/${queue.length}] ${item.arm} | ${item.task.id} | ERROR: ${err.message || err}`);
    }
  }
}

await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, () => worker()));

const payload = {
  mode: 'live',
  model,
  sabotageGuard: sabotageAudit,
  summary: scoreBenchmarkRun(results),
  results,
};
const json = JSON.stringify(payload, null, 2);
if (outFile) await writeFile(outFile, json, 'utf8');
console.log(json);
