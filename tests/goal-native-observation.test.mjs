import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {
  observeGoalToolOutcome, inFlightEffectSignature, detectUnknownEffectReplay,
  detectNoProgressDispatchLoop,
} from '../lib/goal-recovery-policy.mjs';
import {ConversationGoals} from '../lib/conversation-goals.mjs';
import {recordConversationToolResult} from '../lib/conversation-tool-continuity.mjs';

const call = (name, args, extra = {}) => ({name, arguments: args, ...extra});
const result = (success, code = null, value = {}) => ({
  success, ...(code ? {code} : {}),
  contentItems: [{type: 'inputText', text: JSON.stringify(value)}],
});
const nativeReads = [
  call('relay_workspace', {action: 'stat', path: 'C:\\fixture\\resume.pdf'}),
  call('relay_files', {action: 'image', attachmentId: 'attached-image'}),
  call('relay_files', {action: 'read_bytes', attachmentId: 'attached-file', offset: 0}),
];
const legacySignature = operation => createHash('sha256').update(JSON.stringify([
  operation.name,
  Object.fromEntries(Object.entries(operation.arguments).sort(([a], [b]) => a.localeCompare(b))),
])).digest('hex');

for (const operation of nativeReads) {
  const label = operation.name + ' ' + operation.arguments.action;
  test(label + ' success and failure remain observations without effect holds', () => {
    const observed = observeGoalToolOutcome(operation, result(true, null, {path: 'fixture', size: 17}));
    assert.equal(observed.kind, 'observation');
    assert.equal(observed.success, true);
    assert.equal(inFlightEffectSignature(operation), null);
    const failed = observeGoalToolOutcome(operation, result(false, 'ENOENT', {error: 'Fixture is missing.'}));
    assert.equal(failed.kind, 'recoverable_read_friction');
    assert.equal(failed.success, false);
    assert.equal(failed.code, 'ENOENT');
    assert.match(failed.guidance, /observation failed/);
    assert.doesNotMatch(failed.guidance, /may have taken effect|Do NOT replay/);
    const old = {
      ...failed, kind: 'uncertain_external_effect', signature: legacySignature(operation),
      id: 'legacy-read-receipt', at: '2026-12-01T04:25:02.488Z',
    };
    assert.equal(detectUnknownEffectReplay([old], operation), null);
    const refusals = Array.from({length: 3}, () => ({
      ...old, actionDispatched: false, code: 'WORKSPACE_MISSING',
    }));
    assert.equal(detectNoProgressDispatchLoop(refusals, operation), null);
    assert.equal(old.kind, 'uncertain_external_effect', 'Historical evidence is not rewritten.');
  });
}

test('native observation exemption does not include namespaced lookalikes or mutations', () => {
  const effectful = [
    ...nativeReads.map(operation => ({...operation, namespace: 'third_party'})),
    call('other_tool', {action: 'stat', path: 'fixture'}),
    call('relay_files', {action: 'export', attachmentId: 'attached-file', path: 'working-copy'}),
    call('relay_workspace', {action: 'write', path: 'fixture', text: 'replacement'}),
    call('relay_workspace', {action: 'run', command: 'opaque-command'}),
  ];
  for (const operation of effectful) {
    const failure = observeGoalToolOutcome(operation, result(false, 'TRANSPORT_LOST'));
    assert.equal(failure.kind, 'uncertain_external_effect', operation.name + ':' + operation.arguments.action);
    assert.equal(typeof inFlightEffectSignature(operation), 'string');
    assert.equal(detectUnknownEffectReplay([failure], operation)?.code, 'GOAL_EFFECT_UNRESOLVED');
  }
});

test('failed metadata lookup keeps diagnostics and allows a subsequent lookup without an unresolved ledger', async () => {
  const conversations = {
    states: {root: {}},
    async changeState(id, patch) { this.states[id] = {...this.states[id], ...patch}; },
  };
  const manager = new ConversationGoals({engine: {runs: new Map()}, conversations, autoStart: false});
  const run = {id: 'turn', taskId: 'root', goal: {id: 'goal'}, goalEvidence: []};
  let attempts = 0;
  const wrapped = manager.wrapTools(run, 'agent', async () => ++attempts === 1
    ? result(false, 'ENOENT', {error: 'The metadata path was not found.'})
    : result(true, null, {path: 'C:\\fixture\\resume.pdf', size: 17}));
  const first = await wrapped(nativeReads[0]);
  assert.equal(first.success, false);
  assert.equal(first.code, 'ENOENT');
  assert.match(first.contentItems[0].text, /metadata path was not found/);
  assert.equal(run.goalEvidence[0].kind, 'recoverable_read_friction');
  assert.equal(conversations.states.root.goalUnresolvedEffects, undefined);
  assert.equal((await wrapped(nativeReads[0])).success, true);
  assert.equal(attempts, 2);
  assert.equal(run.goalEvidence[1].kind, 'observation');
  assert.equal(conversations.states.root.goalUnresolvedEffects, undefined);
});

test('a thrown metadata error propagates without inventing an uncertain external effect', async () => {
  const conversations = {states: {root: {}}, async changeState() { throw Error('Unexpected ledger write.'); }};
  const manager = new ConversationGoals({engine: {runs: new Map()}, conversations, autoStart: false});
  const run = {id: 'turn', taskId: 'root', goal: {id: 'goal'}, goalEvidence: []};
  const original = Object.assign(Error('Metadata read interrupted.'), {code: 'ABORT_ERR'});
  const wrapped = manager.wrapTools(run, 'agent', async () => { throw original; });
  await assert.rejects(wrapped(nativeReads[0]), error => error === original);
  assert.equal(conversations.states.root.goalUnresolvedEffects, undefined);
  assert.equal(manager.pendingUnresolvedEffects?.size || 0, 0);
});

test('conversation continuity does not label native observation results as external effects', () => {
  const run = {id: 'turn', taskId: 'root', events: []};
  for (const [index, operation] of nativeReads.entries()) {
    for (const success of [true, false]) {
      const saved = recordConversationToolResult(run, 'agent', {
        call: {...operation, callId: 'observation-' + index + '-' + success},
        result: result(success, success ? null : 'ENOENT', {path: 'fixture', size: 17}),
      });
      assert.equal(saved.changed, true);
      const row = run.toolContinuity.records.at(-1);
      assert.equal(row.success, success);
      assert.equal(row.effectStatus, null);
      assert.equal(row.kind, success ? 'observation' : 'recoverable_read_friction');
      assert.equal(row.code, success ? null : 'ENOENT');
    }
  }
});
