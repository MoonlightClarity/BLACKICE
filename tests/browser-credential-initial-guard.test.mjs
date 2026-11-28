import test from 'node:test';
import assert from 'node:assert/strict';
import {BrowserWorkspace} from '../lib/browser.mjs';
import {createBrowserCredentialToolHandler} from '../lib/browser-credential-tools.mjs';
import {ConversationGoals} from '../lib/conversation-goals.mjs';

const expectedUrl = 'https://example.test/login';
const changedUrl = 'https://example.test/redirected';
function fixture(t, mode) {
  let url = mode === 'initial-change' ? changedUrl : expectedUrl;
  const counts = {prepare: 0, secret: 0, input: 0};
  const driver = {
    status: () => ({available: true, contained: true, activeTab: 'owned',
      tabs: [{tabId: 'owned', browser: 'relay', url}]}),
    async prepareCredentialFill() {
      counts.prepare++;
      if (mode === 'prepare-failure') throw Object.assign(Error('PRIVATE_PREPARATION'), {code: 'BROWSER_INPUT_DOCUMENT_CHANGED'});
      if (mode === 'prepared-change') url = changedUrl;
      return async () => {
        counts.input++;
        if (mode === 'partial-input') throw Object.assign(Error('PRIVATE_INPUT'), {
          code: 'BROWSER_CREDENTIAL_FILL_UNCONFIRMED', inputDispatched: true,
        });
        return {filled: true};
      };
    },
  };
  const vault = {
    status: async () => ({available: true, healthy: true}),
    async withSecret(_target, use) { counts.secret++; return use({username: 'candidate', password: 'PRIVATE_PASSWORD'}); },
  };
  const browser = new BrowserWorkspace({driver});
  t.after(() => browser.close());
  const handler = createBrowserCredentialToolHandler({vault, browser, ownerId: 'task:credential-boundary', beforeDispatch: async () => {}});
  const conversations = {states: {root: {}},
    async changeState(rootId, patch) {Object.assign(this.states[rootId], patch);}};
  const manager = new ConversationGoals({engine: {runs: new Map()}, conversations, autoStart: false});
  const run = {id: 'turn', taskId: 'root', goal: {id: 'goal'}, goalEvidence: []};
  const wrapped = manager.wrapTools(run, 'agent', handler);
  const call = {name: 'relay_credentials', callId: 'credential-fill', arguments: {
    action: 'fill', browser: 'relay', tabId: 'owned', credentialId: 'credential_fixture', revision: 1,
    origin: 'https://example.test', expectedUrl, expectedDocumentId: 'owned:1', passwordRef: 'password',
  }};
  return {counts, run, conversations, wrapped, call, restoreUrl: () => {url = expectedUrl;}};
}

test('initial host credential URL refusal is recoverable through Goal without opening the vault or blocking a corrected retry', async t => {
  const c = fixture(t, 'initial-change');
  const first = await c.wrapped(c.call);
  assert.equal(first.code, 'BROWSER_CREDENTIAL_TARGET_CHANGED');
  assert.equal(first.actionDispatched, false);
  assert.equal(first.inputDispatched, false);
  assert.equal(first.credentialStage, 'target-inspection');
  assert.equal(first.credentialCause, 'page-identity-changed');
  assert.deepEqual(c.counts, {prepare: 0, secret: 0, input: 0});
  assert.equal(c.run.goalEvidence.at(-1).kind, 'recoverable_no_dispatch');
  assert.equal((c.conversations.states.root.goalUnresolvedEffects || []).length, 0);
  c.restoreUrl();
  const corrected = await c.wrapped({...c.call, callId: 'credential-corrected'});
  assert.equal(corrected.success, true);
  assert.deepEqual(c.counts, {prepare: 1, secret: 1, input: 1});
  assert.doesNotMatch(JSON.stringify([first, corrected, c.run.goalEvidence]), /PRIVATE_/);
});

for (const mode of ['prepare-failure', 'prepared-change', 'partial-input']) {
  test('credential ' + mode + ' retains unknown-effect replay blocking after preparation begins', async t => {
    const c = fixture(t, mode);
    const first = await c.wrapped(c.call);
    assert.equal(first.success, false);
    assert.equal(first.actionDispatched, undefined);
    assert.notEqual(first.inputDispatched, false);
    assert.equal(c.run.goalEvidence.at(-1).kind, 'uncertain_external_effect');
    assert.equal(c.conversations.states.root.goalUnresolvedEffects.length, 1);
    const beforeRetry = {...c.counts};
    c.restoreUrl();
    const retry = await c.wrapped({...c.call, callId: 'credential-retry'});
    assert.equal(retry.code, 'GOAL_EFFECT_UNRESOLVED');
    assert.deepEqual(c.counts, beforeRetry, 'An uncertain operation must not prepare or fill again.');
    assert.deepEqual(c.counts, {prepare: 1, secret: mode === 'prepare-failure' ? 0 : 1, input: mode === 'partial-input' ? 1 : 0});
    assert.doesNotMatch(JSON.stringify([first, retry, c.run.goalEvidence]), /PRIVATE_/);
  });
}
