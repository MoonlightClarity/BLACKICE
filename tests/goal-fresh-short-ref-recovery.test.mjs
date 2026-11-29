import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { ConversationGoals } from '../lib/conversation-goals.mjs';
import { observeGoalToolOutcome } from '../lib/goal-recovery-policy.mjs';

const url = 'https://fixture.invalid/form?step=1', documentId = 'form:1';
const call = arguments_ => ({ name: 'relay_browser', arguments: arguments_ });
const response = (success, data, code) => ({
  success, ...(code ? { code } : {}),
  contentItems: data === undefined ? [] : [{ type: 'inputText', text: JSON.stringify(data) }],
});
function fixture(action = 'fill') {
  const conversations = { states: { fixture: {} } };
  const manager = new ConversationGoals({ engine: { runs: new Map() }, conversations, autoStart: false });
  manager.raw = () => ({ lastToolEvidence: [] });
  const run = { id: 'turn', taskId: 'fixture', goal: { id: 'goal' }, goalEvidence: [] };
  const state = { refs: ['fresh-ref', 'old-ref'], url, documentId, snapshotSuccess: true, protectedContent: false };
  const edits = [];
  const edit = (ref = 'fresh-ref', extra = {}) => call({
    action, tabId: 'form', ref, ...(action === 'fill' ? { text: 'Supported answer' } : { value: 'yes' }), ...extra,
  });
  const guarded = manager.wrapTools(run, 'agent', async operation => {
    const args = operation.arguments;
    if (['snapshot', 'read'].includes(args.action)) {
      if (args.action === 'snapshot' && !state.snapshotSuccess) return response(false, undefined, 'BROWSER_ACTION_FAILED');
      return response(true, {
        tabId: args.tabId, url: state.url, documentId: state.documentId,
        ...(state.protectedContent ? { protectedContent: true } : {}),
        frames: [{ url: state.url, elements: state.refs.map(ref => ({ ref, name: ref, tag: action === 'fill' ? 'input' : 'select', type: 'text', value: '' })) }],
      });
    }
    edits.push(structuredClone(args));
    if (args.ref === 'old-ref') return { ...response(false, { actionDispatched: false }, 'BROWSER_REF_STALE'), actionDispatched: false };
    return response(true, { receipt: { [action === 'fill' ? 'filled' : 'selected']: true } });
  });
  return { state, run, conversations, edits, edit, guarded,
    snapshot: (tabId = 'form') => guarded(call({ action: 'snapshot', tabId })),
    read: () => guarded(call({ action: 'read', tabId: 'form' })),
    async failures(extra = {}) {
      for (let i = 0; i < 3; i++) {
        const result = await guarded(edit('old-ref', { ...extra, requestId: 'refusal-' + i }));
        assert.equal(result.code, 'BROWSER_REF_STALE');
      }
      assert.equal(edits.length, 3);
    },
    async newerSnapshot(tabId = 'form') { await delay(3); return this.snapshot(tabId); },
  };
}
async function denied(f, operation, code = 'GOAL_REPLAN_REQUIRED') {
  const before = f.edits.length, result = await f.guarded(operation);
  assert.equal(result.success, false);
  assert.equal(result.code, code);
  assert.equal(f.edits.length, before, 'A refused retry must not reach the adapter.');
}

for (const action of ['fill', 'select']) {
  test('a newer exact host snapshot admits a fresh short-form ' + action + ' after stale refusals', async () => {
    const f = fixture(action), operation = f.edit();
    await f.failures();
    await denied(f, operation);
    await f.newerSnapshot();
    await denied(f, f.edit('guessed-ref'));
    await denied(f, f.edit('old-ref'));
    const result = await f.guarded(operation);
    assert.equal(result.success, true, 'Valid short-form arguments must not require model repetition of host document identity.');
    assert.equal(f.edits.length, 4);
    assert.deepEqual(f.edits[3], operation.arguments, 'Recovery evidence must not rewrite the caller action.');
    assert.equal(Object.hasOwn(f.edits[3], 'expectedUrl'), false);
    assert.equal(Object.hasOwn(f.edits[3], 'expectedDocumentId'), false);
  });
}

for (const scenario of [
  'same refused ref', 'unseen ref', 'older snapshot', 'replacement snapshot', 'later read replaces refs',
  'later read changes document', 'another tab snapshot', 'failed snapshot', 'protected snapshot',
]) {
  test('short-form recovery rejects ' + scenario, async () => {
    const f = fixture();
    if (scenario === 'older snapshot') { await f.snapshot(); await delay(3); }
    await f.failures();
    if (scenario === 'failed snapshot') f.state.snapshotSuccess = false;
    if (scenario === 'protected snapshot') f.state.protectedContent = true;
    if (scenario !== 'older snapshot') await f.newerSnapshot(scenario === 'another tab snapshot' ? 'other-tab' : 'form');
    if (scenario === 'replacement snapshot' || scenario === 'later read replaces refs') {
      f.state.refs = ['replacement-ref'];
      if (scenario === 'replacement snapshot') await f.newerSnapshot(); else await f.read();
    }
    if (scenario === 'later read changes document') { f.state.documentId = 'form:2'; await f.read(); }
    await denied(f, f.edit(scenario === 'same refused ref' ? 'old-ref' : scenario === 'unseen ref' ? 'guessed-ref' : 'fresh-ref'));
  });
}

for (const scenario of ['URL mismatch', 'document mismatch', 'explicit null identity']) {
  test('short-form recovery rejects an explicit ' + scenario, async () => {
    const f = fixture();
    const old = scenario === 'URL mismatch' ? { expectedUrl: url } :
      scenario === 'document mismatch' ? { expectedDocumentId: documentId } : {};
    await f.failures(old); await f.newerSnapshot();
    const invalid = scenario === 'URL mismatch' ? { expectedUrl: 'https://fixture.invalid/form?step=2' } :
      scenario === 'document mismatch' ? { expectedDocumentId: 'different-document' } : { expectedDocumentId: null };
    await denied(f, f.edit('fresh-ref', invalid));
  });
}

test('a current snapshot cannot clear an unresolved effect for the exact fresh short-form action', async () => {
  const f = fixture(), operation = f.edit();
  await f.failures();
  const saved = { ...observeGoalToolOutcome(operation, response(false, undefined, 'TRANSPORT_LOST')),
    id: 'unresolved-receipt', at: new Date().toISOString(), runId: 'earlier-turn' };
  assert.equal(saved.kind, 'uncertain_external_effect');
  f.conversations.states.fixture.goalUnresolvedEffects = [structuredClone(saved)];
  await f.newerSnapshot();
  await denied(f, operation, 'GOAL_EFFECT_UNRESOLVED');
  assert.deepEqual(f.conversations.states.fixture.goalUnresolvedEffects, [saved]);
});

test('a fresh ref does not clear another repeated precondition refusal', async () => {
  const f = fixture(); await f.failures();
  for (const row of f.run.goalEvidence) if (row.code === 'BROWSER_REF_STALE') row.code = 'BROWSER_OWNER_CHANGED';
  await f.newerSnapshot();
  await denied(f, f.edit());
});

test('legacy full document-reference history still permits a different exact current ref', async () => {
  const f = fixture(), identity = { expectedUrl: url, expectedDocumentId: documentId };
  await f.failures(identity);
  for (const row of f.run.goalEvidence) delete row.requestedReferenceTarget;
  await f.newerSnapshot();
  await denied(f, f.edit('old-ref', identity));
  assert.equal((await f.guarded(f.edit('fresh-ref', identity))).success, true);
  assert.equal(f.edits.length, 4);
});

test('legacy short-ref history without exact reference evidence stays conservative', async () => {
  const f = fixture(); await f.failures();
  for (const row of f.run.goalEvidence) delete row.requestedReferenceTarget;
  await f.newerSnapshot();
  await denied(f, f.edit());
});
