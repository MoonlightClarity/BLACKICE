import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {TaskExternalContextStore, EXTERNAL_CONTEXT_TOOL} from '../lib/task-external-context.mjs';
import {readOnlyToolDenial} from '../lib/worker-permissions.mjs';
import {inFlightEffectSignature, observeGoalToolOutcome, detectUnknownEffectReplay} from '../lib/goal-recovery-policy.mjs';
import {createChatExecutionReview} from '../lib/chat-execution-review.mjs';

function reviewDisposition(call, result) {
  const decisions = [];
  const review = createChatExecutionReview({input: 'Inspect the archived form.', onDecision: row => decisions.push(row)});
  review.started(call);
  review.observe({type: 'tool.result', callId: call.callId, success: result.success});
  review.delivered({call, result});
  review.beforeFinal({output: 'I checked the available archive evidence.'});
  return decisions.at(-1).uncertainToolCount;
}

test('every advertised task archive operation is accessible to read-only workers and has observation semantics end to end', async t => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'blackice-archive-reads-'));
  t.after(() => rm(dataDir, {recursive: true, force: true}));
  const store = new TaskExternalContextStore({dataDir, taskId: 'archive-read-test', thresholdBytes: 128});
  const tabId = 'a9bf61dd-3e1f-40f8-89eb-f02db129edc1';
  const page = {browser: 'relay', tabId, documentId: tabId + ':1', url: 'https://example.test/profile',
    observationReceipt: 'obs-4f46673d-7898-4f66-a628-d738a878b4e7',
    frames: [{frame: '1-1', elements: [{tag: 'input', ref: 'field-1', name: 'fixture', type: 'text'}], text: 'Fixture evidence '.repeat(1500)}]};
  const archived = await store.archiveResult({name: 'relay_browser', arguments: {action: 'snapshot', tabId}},
    {success: true, contentItems: [{type: 'inputText', text: JSON.stringify(page)}]});
  const reference = JSON.parse(archived.contentItems[0].text).reference;
  assert.ok(reference);
  const args = {list: {}, read: {reference}, search: {reference, needle: 'Fixture evidence'}, form_fields: {reference}, discovery_items: {reference}};
  const advertised = EXTERNAL_CONTEXT_TOOL.inputSchema.properties.action.enum;
  assert.deepEqual([...advertised].sort(), Object.keys(args).sort());
  for (const action of advertised) {
    const call = {name: EXTERNAL_CONTEXT_TOOL.name, callId: action, arguments: JSON.stringify({action, ...args[action]})};
    assert.equal(readOnlyToolDenial(call, false), null, action);
    assert.equal(inFlightEffectSignature(call), null, action);
    const result = await store.handle(call);
    assert.equal(result.success, true, action);
    if (action === 'discovery_items') {
      const {discoveryItems} = JSON.parse(result.contentItems[0].text);
      assert.deepEqual(discoveryItems, {items:[],start:0,totalItems:0,omittedItems:0,nextStart:null,sourceTruncated:false});
    }
    assert.equal(observeGoalToolOutcome(call, result).kind, 'observation', action);
    // A missing return/failed read cannot establish an external mutation.
    const failure = {success: false, code: 'CONTEXT_ARCHIVE_NOT_FOUND', contentItems: []};
    const observed = observeGoalToolOutcome(call, failure);
    assert.equal(observed.kind, 'recoverable_read_friction', action);
    assert.equal(reviewDisposition(call, failure), 0, action);
    assert.equal(detectUnknownEffectReplay([{...observed, kind: 'uncertain_external_effect'}], call), null, action);
  }
  const invalid = {name: EXTERNAL_CONTEXT_TOOL.name, callId: 'unknown-ref', arguments: {action: 'form_fields', reference: 'none'}};
  const failure = await store.handle(invalid);
  assert.equal(failure.success, false);
  assert.equal(observeGoalToolOutcome(invalid, failure).kind, 'recoverable_read_friction');
  assert.equal(reviewDisposition(invalid, failure), 0);
});

test('only declared built-in archive reads receive the exemption', () => {
  const failure = {success: false, code: 'REQUEST_INTERRUPTED', contentItems: []};
  for (const [namespace, action] of [['remote', 'form_fields'], ['remote', 'read'], ['', 'get'], ['', 'FORM_FIELDS'], ['', '__proto__']]) {
    const call = {name: EXTERNAL_CONTEXT_TOOL.name, namespace, callId: 'different', arguments: {action}};
    assert.equal(readOnlyToolDenial(call, false).code, 'TASK_PLAN_READ_ONLY', action);
    assert.ok(inFlightEffectSignature(call), action);
    const observed = observeGoalToolOutcome(call, failure);
    assert.equal(observed.kind, 'uncertain_external_effect', action);
    assert.equal(detectUnknownEffectReplay([observed], call).code, 'GOAL_EFFECT_UNRESOLVED', action);
    assert.equal(reviewDisposition(call, failure), 1, action);
  }
});
