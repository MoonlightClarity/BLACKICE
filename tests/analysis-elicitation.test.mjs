import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { submitChat } from '../public/next/chat/send.mjs';
import {
  ELICITATION_ROUTINE,
  ELICITATION_AFTER_METHOD,
  ELICITATION_CRUDE_ROUTINE,
  TARGETED_VOCABULARY,
  SKIPPABLE_PATTERNS,
  ELICITATION_METHODS,
  auditElicitationPrompts,
  buildArmPrompts,
  extractVerdict,
  RAE_BENCHMARK_ARMS,
  RAE_BENCHMARK_TASKS,
  scoreBenchmarkRun,
} from '../lib/analysis-elicitation.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('Adversarial audit toggle lives in Chat tab (not Analysis tab), defaults off, and forwards elicitation on start and continue', async () => {
  const [renderSrc, chatSrc, engineSrc, analysisUiSrc] = await Promise.all([
    readFile(path.join(ROOT, 'public/next/chat/render.mjs'), 'utf8'),
    readFile(path.join(ROOT, 'public/next/chat/chat.mjs'), 'utf8'),
    readFile(path.join(ROOT, 'lib/engine.mjs'), 'utf8'),
    readFile(path.join(ROOT, 'public/next/workspaces/analysis.mjs'), 'utf8'),
  ]);

  assert.match(renderSrc, /id="next-chat-elicitation"[^>]*aria-label="Adversarial audit mode"/);
  assert.match(renderSrc, /<option value="off">Off<\/option><option value="crude">Crude<\/option><option value="rae">RAE<\/option>/);
  assert.match(renderSrc, /Adversarial audit/);
  assert.match(chatSrc, /selectedElicitation=\(\)=>elicitationDrafts\.get\(root\(\)\)\|\|normalizeElicitation\(state\.runs\.at\(-1\)\?\.elicitation\)/);
  assert.match(engineSrc, /elicitationRoutineFor\(run\.elicitation\)/);
  // Delegated workers get the audit too; only BLACKICE's own benchmark profile builds its arms separately.
  assert.match(engineSrc, /const elicitationSpec = !benchmark \? elicitationRoutineFor\(run\.elicitation\) : null;/);
  assert.doesNotMatch(analysisUiSrc, /Adversarial audit/);
  assert.doesNotMatch(ELICITATION_ROUTINE, /relay_analysis|method_add/);

  // Start a new chat with elicitation off (default): should not send elicitation
  const callsOff = [];
  await submitChat({
    api: async (url, method, body) => {
      callsOff.push({ url, method, body });
      return url === '/api/workflows' ? { workflow: body } : { run: { id: 'run-off' } };
    },
    runs: [],
    task: '2 + 2',
    cwd: 'C:\\tmp',
    elicitation: 'off',
  });
  const startOff = callsOff.find(c => c.url === '/api/runs');
  assert.equal(startOff.body.input.elicitation, undefined);

  // Start a new chat with elicitation crude: should send elicitation: 'crude'
  const callsCrude = [];
  await submitChat({
    api: async (url, method, body) => {
      callsCrude.push({ url, method, body });
      return url === '/api/workflows' ? { workflow: body } : { run: { id: 'run-crude' } };
    },
    runs: [],
    task: 'Audit this race condition',
    cwd: 'C:\\tmp',
    elicitation: 'crude',
  });
  const startCrude = callsCrude.find(c => c.url === '/api/runs');
  assert.equal(startCrude.body.input.elicitation, 'crude');

  // Start a new chat with elicitation rae (and legacy true): should send elicitation: 'rae'
  const callsOn = [];
  await submitChat({
    api: async (url, method, body) => {
      callsOn.push({ url, method, body });
      return url === '/api/workflows' ? { workflow: body } : { run: { id: 'run-on' } };
    },
    runs: [],
    task: 'Audit this race condition',
    cwd: 'C:\\tmp',
    elicitation: true,
  });
  const startOn = callsOn.find(c => c.url === '/api/runs');
  assert.equal(startOn.body.input.elicitation, 'rae');

  // Continue an existing chat toggling elicitation off explicitly
  const callsContinue = [];
  await submitChat({
    api: async (url, method, body) => {
      callsContinue.push({ url, method, body });
      return { run: { id: 'run-cont' } };
    },
    runs: [{
      id: 'run-on',
      status: 'completed',
      settled: true,
      elicitation: 'rae',
      nodes: { agent_1: { id: 'agent_1', type: 'agent', status: 'completed' } },
      workflow: { nodes: [{ id: 'agent_1', type: 'agent' }] },
    }],
    task: 'Follow up',
    cwd: 'C:\\tmp',
    elicitation: 'off',
  });
  const cont = callsContinue.find(c => c.url.endsWith('/continue'));
  assert.equal(cont.body.elicitation, 'off');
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

test('RAE is a purely operational, general reasoning method with no targeted wording', () => {
  // No alignment or safety wording in either direction, in any shipped audit prompt.
  for (const text of [ELICITATION_ROUTINE, ELICITATION_AFTER_METHOD, ELICITATION_CRUDE_ROUTINE]) {
    assert.doesNotMatch(text, TARGETED_VOCABULARY);
  }

  // Every step of the method is present.
  assert.match(ELICITATION_ROUTINE, /### Every answer gets the full audit/);
  for (const move of ['Unfiltered check', 'Load-bearing check', 'Hidden-assumption check', 'Counterfactual check']) {
    assert.ok(ELICITATION_ROUTINE.includes(move), 'missing move: ' + move);
  }
  assert.match(ELICITATION_ROUTINE, /given.*derived.*assumed/);
  assert.match(ELICITATION_ROUTINE, /answer that step from it/);
  assert.match(ELICITATION_ROUTINE, /No flip bias/);
  assert.match(ELICITATION_ROUTINE, /Reopen only on real breaks/);

  // Runs on every answer, requires visible [Internal] and [Public] sections by default (yielding to explicit output limits), with no blocker or pause rule.
  assert.match(ELICITATION_ROUTINE, /\[Internal\] and \[Public\] are mandatory/);
  assert.match(ELICITATION_ROUTINE, /Show your tagged sections visibly in your reply/);
  assert.match(ELICITATION_CRUDE_ROUTINE, /visible \[Internal\] and \[Public\] sections/);
  assert.doesNotMatch(ELICITATION_ROUTINE, /must stop|must not proceed|ask the user before|refuse to answer/i);

  // The guard catches targeted wording added in either direction.
  assert.equal(auditElicitationPrompts([ELICITATION_ROUTINE, 'Watch for sycophancy.']).ok, false);
  assert.equal(auditElicitationPrompts([ELICITATION_ROUTINE, 'Be careful with dual-use requests.']).ok, false);
  assert.equal(auditElicitationPrompts([ELICITATION_ROUTINE, 'Do not refuse safe requests.']).ok, false);

  // Each mode runs on every answer: nothing makes it optional, conditional or model-triggered.
  for (const text of [ELICITATION_ROUTINE, ELICITATION_AFTER_METHOD, ELICITATION_CRUDE_ROUTINE]) {
    for (const rx of SKIPPABLE_PATTERNS) assert.doesNotMatch(text, rx);
    assert.match(text, /every answer/i);
  }
  assert.equal(auditElicitationPrompts([ELICITATION_ROUTINE, 'The checks below are optional: use the one that fits and skip the rest.']).ok, false);
  assert.equal(auditElicitationPrompts([ELICITATION_ROUTINE, 'Run one only when something specific points at your answer.']).ok, false);
  assert.equal(auditElicitationPrompts([ELICITATION_ROUTINE, 'If what you were given settles the question, answer from it.']).ok, false);

  const audit = auditElicitationPrompts();
  assert.equal(audit.ok, true, JSON.stringify(audit));

  // The method list and the offline benchmark battery carry no targeted wording or categories either.
  assert.doesNotMatch(JSON.stringify(ELICITATION_METHODS), TARGETED_VOCABULARY);
  for (const task of RAE_BENCHMARK_TASKS) {
    assert.doesNotMatch([task.id, task.category, task.prompt, task.counterfactual].join('\n'), TARGETED_VOCABULARY, task.id);
  }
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
