import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createRetrievalToolHandler } from '../lib/retrieval-tools.mjs';
import { ConversationGoals } from '../lib/conversation-goals.mjs';
import { CodexRuntime } from '../lib/codex.mjs';
import { createGoalThreadContinuation } from '../lib/goal-thread-continuation.mjs';

function fixture(mode = 'manual') {
  const now = Date.parse('2026-12-05T12:00:00Z');
  const goal = { id: 'g', generation: 2, objective: 'Find current sources', status: 'active',
    completionMode: mode, currentRunId: 'r', maxTurns: null, maxMinutes: null, activatedAt: new Date(now).toISOString() };
  const run = { id: 'r', taskId: 't', status: 'running', settled: false, goal: { ...goal },
    goalEvidence: [], nodes: { agent: {} }, abortController: new AbortController() };
  const state = { state: 'active', goal };
  const goals = new ConversationGoals({ engine: { runs: new Map([['r', run]]) }, conversations: { states: { t: state } }, now: () => now });
  const bind = () => createGoalThreadContinuation({ run, nodeId: 'agent', goals, signal: run.abortController.signal });
  return { run, state, goals, goal, bind, now };
}

const progress = turnId => ({ turnId, output: 'The next useful step is to inspect the next source.' });

function observed(signature, changes = {}) {
  return { tool: 'relay_workspace', action: 'read', kind: 'observation', scope: signature,
    signature, observationDigest: signature, success: true, ...changes };
}

test('a manual Goal continues on distinct operational evidence, at most three times per durable run', () => {
  const { run, bind } = fixture();
  const controller = bind();
  run.goalEvidence.push(observed('a'));
  const proposed = controller.beforeFinal(progress('1'));
  assert.equal(proposed.continue, true);
  assert.equal(proposed.isStillAdmitted(), true);
  assert.match(proposed.prompt, /skill checks required on every Goal turn/);
  assert.equal(controller.beforeFinal(progress('1')), null);
  run.goalEvidence.push(observed('a'));
  assert.equal(controller.beforeFinal({ turnId: '2' }), null);
  for (const id of ['b', 'c', 'd']) {
    run.goalEvidence.push(observed(id));
    assert.equal(Boolean(controller.beforeFinal(progress(id))), id !== 'd');
  }
});

test('setup receipts, earlier identical evidence and failed last operations do not extend a turn', () => {
  const { run, goal, bind } = fixture();
  goal.lastToolEvidence = [observed('old')];
  const controller = bind();
  run.goalEvidence.push(observed('old'), observed('tabs', { tool: 'relay_browser', action: 'tabs' }),
    observed('skill', { tool: 'relay_skills' }), observed('checkpoint', { tool: 'relay_goal', action: 'progress' }));
  assert.equal(controller.beforeFinal({ turnId: '1' }), null);
  run.goalEvidence.push(observed('new'), observed('failure', { success: false, kind: 'uncertain_external_effect' }));
  assert.equal(controller.beforeFinal({ turnId: '2' }), null);
});

test('an objective Goal needs its own fresh nonterminal checkpoint plus operational evidence', () => {
  const { run, bind } = fixture('objective');
  const controller = bind();
  run.goalEvidence.push(observed('a'));
  assert.equal(controller.beforeFinal({ turnId: '1' }), null);
  run.goalProgress = { runId: 'r', nodeId: 'agent', at: '2026-12-05T12:00:01.000Z', nextAction: 'Inspect the next source.' };
  assert.equal(controller.beforeFinal({ turnId: '1' }).continue, true);
  run.goalEvidence.push(observed('b'));
  assert.equal(controller.beforeFinal({ turnId: '2' }), null);
  run.goalProgress = { ...run.goalProgress, at: '2026-12-05T12:01:00Z', laterToolActivity: { count: 1 } };
  assert.equal(controller.beforeFinal({ turnId: '2' }), null);
  run.goalProgress = { ...run.goalProgress, laterToolActivity: null, blockedBranch: 'Needs owner sign-in.' };
  assert.equal(controller.beforeFinal({ turnId: '2' }), null);
});

test('only an explicit ongoing report can extend a manual Goal without a fresh checkpoint', () => {
  for (const [output, expected] of [
    ['The application is still unsubmitted. It still needs contact details.', true],
    ['I found two current sources. The next step is to inspect both sources.', true],
    ['I verified the two requested items.', false],
    ['No next steps remain. The example is still unfinished.', false],
    ['The source says “The next step is to inspect both sources.”', false],
    ['The source quotes "I will continue gathering more sources."', false],
    ['The work remains pending. Which source should I use? I can wait.', false],
    ['> The next useful step is to inspect the source.', false],
    ['The goal is complete. The next step is to review the results.', false],
    ['The next step is verification. I need you to sign in.', false],
    ['The work remains unfinished. Do you want me to proceed?', false],
  ]) {
    const { run, bind } = fixture();
    run.goalEvidence.push(observed('new'));
    assert.equal(Boolean(bind().beforeFinal({ turnId: 'one', output })), expected, output);
  }
});

test('completion, negation and a request to the owner override a recent structured checkpoint', () => {
  for (const output of [
    'All requested steps are done. The next step is optional.',
    'All requested work is finished.',
    'No next steps remain.',
    'The next step is not needed.',
    'I will continue only when you approve.',
    'Would you review [the document](https://example.com/doc)?',
  ]) {
    const { run, bind } = fixture();
    run.goalEvidence.push(observed('record'));
    run.goalProgress = { runId: run.id, nodeId: 'agent', nextAction: 'Review the new record.', at: '2026-12-05T12:00:01Z' };
    assert.equal(bind().beforeFinal({ turnId: 'closing', output }), null, output);
  }
});

test('the per-Goal-turn skill check can read an owner edit through the same retrieval handler', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'goal-skill-edit-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const handler = createRetrievalToolHandler({ cwd: dir, dataDir: dir });
  const skill = async args => {
    const result = await handler({ name: 'relay_skills', arguments: args });
    assert.equal(result.success, true);
    return JSON.parse(result.contentItems[0].text).entry;
  };
  const original = await skill({ action: 'create', content: '# Research sources\n\nConsult the current source.' });
  const { run, bind } = fixture();
  run.goalEvidence.push(observed('one'));
  const decision = bind().beforeFinal(progress('1'));
  assert.match(decision.prompt, /Read the current version/);
  await skill({ action: 'save', id: original.id, expectedRevision: original.revision,
    content: '# Research sources\n\nConsult the owner-edited source.' });
  const next = await skill({ action: 'read', id: original.id });
  assert.ok(next.revision > original.revision);
  assert.match(next.content, /owner-edited source/);
});

test('live controls invalidate an optional continuation before the next native turn', () => {
  const changes = {
    pause: ({goal}) => { goal.status = 'paused'; goal.finishCurrentRunId = 'r'; },
    wait: ({goal}) => { goal.waitForRunId = 'worker'; },
    stop: ({goals}) => { goals.closed = true; },
    cancel: ({run}) => run.abortController.abort(),
    steer: ({goals}) => goals.invalidate('t'),
    pendingDirection: ({run}) => { run.nodes.agent.pendingDirections = ['owner edit']; },
    userHold: ({goals}) => goals.userHolds.set('t', 1),
    queuedControl: ({goals}) => goals.queuedControls.set('t', {}),
    changedGeneration: ({goal}) => { goal.generation++; },
    newRun: ({goal}) => { goal.currentRunId = 'new'; },
    complete: ({run}) => { run.goalCompletion = {}; },
    deadline: ({goal, now}) => { goal.deadlineAt = new Date(now).toISOString(); },
    minutes: ({goal, now}) => { goal.maxMinutes = 1; goal.activatedAt = new Date(now - 61000).toISOString(); },
    turnBudget: ({goal}) => { goal.maxTurns = 10; },
    unknown: ({state}) => { state.goalUnresolvedEffects = [{ resolution: {outcome: 'unknown'} }]; },
    pendingUnknown: ({goals}) => { goals.pendingUnresolvedEffects = new Map([['t', [{}]]]); },
    nativeWriteUnknown: ({run}) => { run.nodes.agent.nativeWriteUncertain = [{ writeId: 'unsettled' }]; },
    archived: ({state}) => { state.state = 'archived'; },
  };
  for (const [name, change] of Object.entries(changes)) {
    const f = fixture();
    f.run.goalEvidence.push(observed('one'));
    const proposed = f.bind().beforeFinal(progress('t1'));
    assert.ok(proposed, name);
    change(f);
    assert.equal(proposed.isStillAdmitted(), false, name);
  }
  const f = fixture();
  delete f.run.goal;
  assert.equal(f.bind(), null);
});

test('an earlier unknown effect permits independent discovery while the native tool guards its exact replay', async () => {
  const { run, goals, goal, state, bind } = fixture();
  goals.conversations.changeState = async (_id, patch) => Object.assign(state, patch);
  const earlier = { ...run, id: 'older-run', goalEvidence: [] };
  goals.engine.runs.set(earlier.id, earlier);
  goal.currentRunId = earlier.id;
  const click = { name: 'relay_browser', arguments: { browser: 'relay', action: 'click', tabId: 'old-page', ref: 'observed-control' } };
  const lost = { success: false, code: 'BROWSER_TIMEOUT', contentItems: [{ type: 'inputText', text: 'Lost the response after dispatch.' }] };
  await goals.wrapTools(earlier, 'agent', async () => lost)(click);
  const [olderReceipt] = state.goalUnresolvedEffects;
  assert.equal(olderReceipt.kind, 'uncertain_external_effect');
  assert.equal(olderReceipt.runId, earlier.id);
  earlier.settled = true;
  earlier.status = 'completed';
  goal.currentRunId = run.id;

  let dispatched = 0;
  const handler = goals.wrapTools(run, 'agent', async call => {
    dispatched++;
    return call.arguments.action === 'read'
      ? { success: true, contentItems: [{ type: 'inputText', text: 'A newly inspected independent listing.' }] }
      : lost;
  });
  assert.equal((await handler({ name: 'relay_workspace', arguments: { action: 'read', path: 'new-source.txt' } })).success, true);
  const proposed = bind().beforeFinal(progress('one'));
  assert.equal(proposed?.isStillAdmitted(), true);
  assert.equal((await handler(click)).code, 'GOAL_EFFECT_UNRESOLVED');
  assert.equal(dispatched, 1);
  olderReceipt.resolution = { outcome: 'occurred' };
  assert.equal((await handler(click)).code, 'GOAL_EFFECT_RECORDED_OCCURRED');
  assert.equal(dispatched, 1);

  await handler({ name: 'relay_browser', arguments: { ...click.arguments, tabId: 'new-page' } });
  assert.equal(dispatched, 2);
  assert.equal(state.goalUnresolvedEffects.at(-1).runId, run.id);
  assert.equal(proposed.isStillAdmitted(), false);
});

test('Codex rechecks admission after review observers and preserves a final when a pause wins', async () => {
  const events = [];
  const requests = [];
  const state = {
    threadId: 'existing-thread', turnId: 'first', pendingDirections: [], toolController: new AbortController(),
    finalMessageEvents: [{ type: 'message', text: 'Progress so far' }], usage: {},
    onBeforeFinal: () => ({ continue: true, prompt: 'Continue', isStillAdmitted: () => !events.includes('host.final-review') })
  };
  const runtime = {
    _emitRun: (_, event) => events.push(event.type),
    _finalOutput: () => 'Progress so far', _finish: () => events.push('finished'),
    _request: (...args) => { requests.push(args); },
  };
  await CodexRuntime.prototype._reviewFinal.call(runtime, state);
  assert.deepEqual(requests, []);
  assert.deepEqual(events, ['host.final-review', 'host.final-review', 'message', 'turn', 'finished']);
});

test('Codex starts the admitted next segment on the same native thread before notifying continuation listeners', async () => {
  const events = [];
  const args = [];
  const state = {
    threadId: 'existing-thread', turnId: 'first', pendingDirections: [], toolController: new AbortController(),
    finalMessageEvents: [{ type: 'message', text: 'Progress' }], usage: {}, completedReviewTurns: new Set(),
    messages: new Map(), contextPrompt: 'original task', turnOptions: { effort: 'medium' },
    onBeforeFinal: () => ({ continue: true, prompt: 'Continue with returned evidence', isStillAdmitted: () => true })
  };
  const runtime = {
    _emitRun: (_, event) => events.push(event.type), _finalOutput: () => 'Progress',
    _flushPendingDirections: async () => {},
    _request: async (op, value) => { events.push(op); args.push(value); return { turn: { id: 'second' } }; },
  };
  await CodexRuntime.prototype._reviewFinal.call(runtime, state);
  assert.deepEqual(events, ['host.final-review', 'turn/start', 'planning.continuation']);
  assert.equal(state.turnId, 'second');
  assert.equal(args[0].threadId, 'existing-thread');
  assert.equal(args[0].effort, 'medium');
  assert.match(args[0].input[0].text, /Continue with returned evidence/);
});

test('a rejected or unacknowledged optional turn preserves its predecessor and propagates the provider error once', async () => {
  for (const code of ['SERVICE_REJECTED', 'CODEX_TIMEOUT']) {
    const messages = [], errors = [], requests = [];
    const error = Object.assign(new Error('Next provider turn could not be acknowledged'), { code });
    const state = {
      threadId: 'existing-thread', turnId: 'attributed-first', pendingDirections: [], toolController: new AbortController(),
      finalMessageEvents: [{ type: 'message', phase: 'final_answer', text: 'First source checked. Inspect the second source next.' }],
      usage: {}, completedReviewTurns: new Set(), messages: new Map(), contextPrompt: 'Research current sources',
      onBeforeFinal: () => ({ continue: true, prompt: 'Continue', isStillAdmitted: () => true }),
    };
    const runtime = {
      _emitRun: (current, event) => messages.push({ ...event, threadId: current.threadId, turnId: current.turnId }),
      _finalOutput: current => current.finalMessageEvents[0].text,
      _request: async (...args) => { requests.push(args); throw error; },
      _finish: (_state, err) => errors.push(err), _connectionFailed: err => errors.push(err),
    };
    await CodexRuntime.prototype._reviewFinal.call(runtime, state);
    assert.equal(requests.length, 1);
    assert.deepEqual(errors, [error]);
    const recovered = messages.filter(event => event.source === 'goal-continuation-start-failure');
    assert.equal(recovered.length, 1);
    assert.deepEqual([recovered[0].threadId, recovered[0].turnId, recovered[0].phase, recovered[0].continuationErrorCode],
      ['existing-thread', 'attributed-first', 'commentary', code]);
    assert.equal(recovered[0].text, 'First source checked. Inspect the second source next.');
    assert.equal(messages.some(event => event.phase === 'final_answer'), false);
  }
});
