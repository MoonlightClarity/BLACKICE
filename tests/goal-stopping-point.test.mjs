import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { ConversationGoals, validateGoalInput } from '../lib/conversation-goals.mjs';

function makeHarness() {
  const engine = new EventEmitter();
  engine.runs = new Map();
  engine.closed = false;
  engine.runtime = {};
  engine.executionStatus = () => ({ availableSlots: 2 });
  engine.conversationBusy = () => false;
  engine.restoreArchivedRun = () => {};
  engine.persist = async () => {};
  const dispatched = [];
  engine.continueRun = (runId, options, meta) => {
    dispatched.push({ runId, options, meta });
    return { id: 'run_next_' + dispatched.length };
  };

  const rootRun = {
    id: 'run_root',
    status: 'completed',
    settled: true,
    workflow: { nodes: [{ id: 'agent_1', type: 'agent', model: 'primary::model' }] },
    nodes: { agent_1: { output: 'Initial output' } },
  };
  engine.runs.set(rootRun.id, rootRun);

  const states = {};
  const conversations = {
    states,
    async resolveRootId(id) { return id; },
    async changeState(id, patch) {
      states[id] = { ...(states[id] || {}), ...patch };
      return states[id];
    },
    async family() {
      return { rootId: 'run_root', state: 'active', runs: [rootRun] };
    },
  };

  let now = Date.parse('2026-12-24T12:00:00.000Z');
  const scheduled = [];
  const goals = new ConversationGoals({
    engine,
    conversations,
    autoStart: true,
    continuationDelayMs: 10,
    retryDelayMs: 1000,
    maxRetryDelayMs: 10000,
    now: () => now,
    setTimer: (fn, delay) => {
      const handle = { fn, delay, cleared: false };
      scheduled.push(handle);
      return handle;
    },
    clearTimer: handle => { if (handle) handle.cleared = true; },
  });

  async function settleTurn(run) {
    if (states.run_root?.goal) states.run_root.goal.currentRunId = run.id;
    await goals.settled('run_root', run);
  }

  return { engine, conversations, goals, dispatched, scheduled, settleTurn, advance: ms => { now += ms; } };
}

test('validateGoalInput accepts opt-in stopping options and rejects invalid configurations', () => {
  const defaults = validateGoalInput({ objective: 'Keep working' });
  assert.equal(defaults.providerFailurePolicy, undefined);
  assert.equal(defaults.idleTurnLimit, undefined);

  const paused = validateGoalInput({ objective: 'Work', providerFailurePolicy: 'pause' });
  assert.equal(paused.providerFailurePolicy, 'pause');
  assert.equal(paused.providerFailureLimit, 3);

  const fb = validateGoalInput({
    objective: 'Work',
    providerFailurePolicy: 'fallback',
    providerFailureLimit: 2,
    fallbackModel: 'openai::gpt-5',
    idleTurnLimit: 4,
  });
  assert.equal(fb.providerFailurePolicy, 'fallback');
  assert.equal(fb.providerFailureLimit, 2);
  assert.equal(fb.fallbackModel, 'openai::gpt-5');
  assert.equal(fb.idleTurnLimit, 4);

  assert.throws(() => validateGoalInput({ objective: 'Work', providerFailurePolicy: 'fallback' }), /fallbackModel/);
  assert.throws(() => validateGoalInput({ objective: 'Work', providerFailurePolicy: 'stop' }), /retry, pause, or fallback/);
  assert.throws(() => validateGoalInput({ objective: 'Work', providerFailureLimit: 0 }), /positive whole number/);
  assert.throws(() => validateGoalInput({ objective: 'Work', idleTurnLimit: 0 }), /positive whole number/);
});

test('default settings keep retrying 429 provider failures without pausing', async () => {
  const { goals, settleTurn } = makeHarness();
  await goals.init();
  await goals.control('run_root', { action: 'set', objective: 'Default retry behavior' });
  const goal = goals.raw('run_root');

  for (let i = 1; i <= 4; i++) {
    await settleTurn({
      id: `run_429_${i}`,
      status: 'failed',
      settled: true,
      errorCode: 'PROVIDER_RATE_LIMIT',
      error: 'HTTP 429 rate limited',
      goal: { id: goal.id, generation: goal.generation },
    });
  }

  const after = goals.raw('run_root');
  assert.equal(after.status, 'waiting');
  assert.equal(after.providerFailureCount, 4);
  await goals.close();
});

test('providerFailurePolicy pause stops after configured 429 attempts and resets after a useful tool result', async () => {
  const { goals, settleTurn } = makeHarness();
  await goals.init();
  await goals.control('run_root', {
    action: 'set',
    objective: 'Pause on repeated 429s',
    providerFailurePolicy: 'pause',
    providerFailureLimit: 2,
  });
  const goal = goals.raw('run_root');

  // 1st 429 -> still waiting
  await settleTurn({
    id: 'run_429_1',
    status: 'failed',
    settled: true,
    errorCode: 'PROVIDER_RATE_LIMIT',
    error: 'HTTP 429 rate limited',
    goal: { id: goal.id, generation: goal.generation },
  });
  assert.equal(goals.raw('run_root').status, 'waiting');
  assert.equal(goals.raw('run_root').providerFailureCount, 1);

  // Useful tool result resets provider failure count
  await settleTurn({
    id: 'run_ok_1',
    status: 'completed',
    settled: true,
    goal: { id: goal.id, generation: goal.generation },
    goalEvidence: [{ tool: 'relay_workspace', action: 'read', success: true }],
  });
  assert.equal(goals.raw('run_root').providerFailureCount, 0);

  // Two consecutive 429s -> pauses cleanly
  await settleTurn({
    id: 'run_429_2',
    status: 'failed',
    settled: true,
    errorCode: 'PROVIDER_RATE_LIMIT',
    error: 'HTTP 429 rate limited',
    goal: { id: goal.id, generation: goal.generation },
  });
  assert.equal(goals.raw('run_root').status, 'waiting');

  await settleTurn({
    id: 'run_429_3',
    status: 'failed',
    settled: true,
    errorCode: 'PROVIDER_RATE_LIMIT',
    error: 'HTTP 429 rate limited',
    goal: { id: goal.id, generation: goal.generation },
  });
  const paused = goals.raw('run_root');
  assert.equal(paused.status, 'paused');
  assert.match(paused.lastReason, /Paused after 2 consecutive provider failures/);
  await goals.close();
});

test('providerFailurePolicy fallback switches to fallbackModel and pauses if fallback also hits limit', async () => {
  const { goals, dispatched, settleTurn, advance } = makeHarness();
  await goals.init();
  await goals.control('run_root', {
    action: 'set',
    objective: 'Fallback on repeated 429s',
    providerFailurePolicy: 'fallback',
    providerFailureLimit: 2,
    fallbackModel: 'backup::model',
  });
  const goal = goals.raw('run_root');

  await settleTurn({
    id: 'run_fb_1',
    status: 'failed',
    settled: true,
    errorCode: 'PROVIDER_RATE_LIMIT',
    error: 'HTTP 429',
    goal: { id: goal.id, generation: goal.generation },
  });
  await settleTurn({
    id: 'run_fb_2',
    status: 'failed',
    settled: true,
    errorCode: 'PROVIDER_RATE_LIMIT',
    error: 'HTTP 429',
    goal: { id: goal.id, generation: goal.generation },
  });

  const switched = goals.raw('run_root');
  assert.equal(switched.status, 'waiting');
  assert.equal(switched.activeFallbackModel, 'backup::model');
  assert.equal(switched.providerFailureCount, 0);
  assert.match(switched.lastReason, /Switching to fallback model backup::model/);

  advance(50);
  await goals.dispatch('run_root');
  assert.ok(dispatched.length >= 1);
  assert.equal(dispatched.at(-1).options.model, 'backup::model');

  // If the fallback model also fails twice, pause instead of looping forever
  await settleTurn({
    id: 'run_fb_3',
    status: 'failed',
    settled: true,
    errorCode: 'PROVIDER_RATE_LIMIT',
    error: 'HTTP 429 on fallback',
    goal: { id: goal.id, generation: goal.generation },
  });
  await settleTurn({
    id: 'run_fb_4',
    status: 'failed',
    settled: true,
    errorCode: 'PROVIDER_RATE_LIMIT',
    error: 'HTTP 429 on fallback',
    goal: { id: goal.id, generation: goal.generation },
  });
  const paused = goals.raw('run_root');
  assert.equal(paused.status, 'paused');
  assert.match(paused.lastReason, /fallback model backup::model/);
  await goals.close();
});

test('idleTurnLimit pauses manual-mode idle turns without marking complete and resets on useful tool result', async () => {
  const { goals, settleTurn } = makeHarness();
  await goals.init();
  await goals.control('run_root', {
    action: 'set',
    objective: 'Manual mode with idle pause',
    completionMode: 'manual',
    idleTurnLimit: 2,
  });
  const goal = goals.raw('run_root');

  // 1st idle toolless turn
  await settleTurn({
    id: 'run_idle_1',
    status: 'completed',
    settled: true,
    goal: { id: goal.id, generation: goal.generation },
    goalEvidence: [],
  });
  assert.equal(goals.raw('run_root').status, 'active');
  assert.equal(goals.raw('run_root').consecutiveIdleTurns, 1);

  // Useful tool result resets consecutive idle turns
  await settleTurn({
    id: 'run_work_1',
    status: 'completed',
    settled: true,
    goal: { id: goal.id, generation: goal.generation },
    goalEvidence: [{ tool: 'relay_workspace', action: 'write', success: true }],
  });
  assert.equal(goals.raw('run_root').consecutiveIdleTurns, 0);

  // Two consecutive idle toolless turns -> pauses (never completes)
  await settleTurn({
    id: 'run_idle_2',
    status: 'completed',
    settled: true,
    goal: { id: goal.id, generation: goal.generation },
    goalEvidence: [],
  });
  assert.equal(goals.raw('run_root').status, 'active');

  await settleTurn({
    id: 'run_idle_3',
    status: 'completed',
    settled: true,
    goal: { id: goal.id, generation: goal.generation },
    goalEvidence: [],
  });
  const paused = goals.raw('run_root');
  assert.equal(paused.status, 'paused');
  assert.notEqual(paused.status, 'completed');
  assert.equal(paused.lastReason, 'The agent reports no remaining work.');
  await goals.close();
});

test('manual-mode instructions and continuation prompts never instruct relay_goal complete and push back on idle turns', async () => {
  const { goals, settleTurn, engine } = makeHarness();
  await goals.init();
  await goals.control('run_root', {
    action: 'set',
    objective: 'Keep upgrading the HTML5 game until stopped',
    completionMode: 'manual',
  });
  const goal = goals.raw('run_root');
  const inst = goals.instructions({ id: 'run_root', goal: { id: goal.id, generation: goal.generation } });
  assert.match(inst, /Manual-stop Goal/i);
  assert.match(inst, /owner—not the model—decides when to stop/i);
  assert.doesNotMatch(inst, /Call relay_goal complete only when/i);

  // Settle an idle toolless turn and inspect the dispatched continuation prompt
  await settleTurn({
    id: 'run_idle_manual_1',
    status: 'completed',
    settled: true,
    goal: { id: goal.id, generation: goal.generation },
    goalEvidence: [],
  });
  let dispatchedMessage = '';
  engine.continueRun = (_id, opts) => {
    dispatchedMessage = opts.message;
    return { id: 'run_next', status: 'running' };
  };
  await goals.dispatch('run_root');
  assert.match(dispatchedMessage, /consecutive idle turns: 1/i);
  assert.match(dispatchedMessage, /you do NOT decide when enough work is done/i);
  assert.doesNotMatch(dispatchedMessage, /call relay_goal complete once the whole objective is verified/i);
  await goals.close();
});
