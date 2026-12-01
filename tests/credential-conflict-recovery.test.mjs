import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {createCipheriv, createDecipheriv, randomBytes} from 'node:crypto';
import {BrowserCredentialVault, BROWSER_CREDENTIAL_LIMITS} from '../lib/browser-credentials.mjs';
import {createBrowserCredentialToolHandler} from '../lib/browser-credential-tools.mjs';
import {ConversationGoals} from '../lib/conversation-goals.mjs';

const origin = 'https://credential-fixture.test';
const username = 'existing@example.test';
const password = 'PRIVATE_PASSWORD_FIXTURE_6173';
const receipt = result => JSON.parse(result.contentItems[0].text);

async function fixture(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'blackice-credential-conflict-'));
  const key = randomBytes(32);
  const vault = await new BrowserCredentialVault({
    dataDir,
    storageBackend: 'dpapi',
    isEncryptionAvailable: () => true,
    encryptSecret(value) {
      const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv);
      const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), body]);
    },
    decryptSecret(value) {
      const bytes = Buffer.from(value), decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
      decipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8');
    },
  }).init();
  t.after(async () => { await vault.close(); await fs.rm(dataDir, {recursive: true, force: true}); });
  await vault.save({origin, username, password, requestId: 'initial'}, {source: 'user', expectedRevision: 0});
  const conversations = {
    states: {root: {}},
    async changeState(id, patch) { this.states[id] = {...this.states[id], ...patch}; },
  };
  const manager = new ConversationGoals({engine: {runs: new Map()}, conversations, autoStart: false});
  const run = {id: 'turn', taskId: 'root', goal: {id: 'goal'}, goalEvidence: []};
  const wrap = selectedVault => manager.wrapTools(run, 'agent',
    createBrowserCredentialToolHandler({vault: selectedVault, ownerId: 'fixture-owner', beforeDispatch: async () => {}}));
  return {vault, conversations, run, wrap};
}

for (const action of ['save', 'generate', 'update']) {
  test('real duplicate ' + action + ' retains no-dispatch evidence and unchanged vault bytes through Goal recovery', async t => {
    const c = await fixture(t);
    let other;
    if (action === 'update') {
      other = await c.vault.save({origin, username: 'other@example.test', password, requestId: 'other'},
        {source: 'user', expectedRevision: (await c.vault.status()).revision});
    }
    const revision = (await c.vault.status()).revision;
    const before = await fs.readFile(c.vault.store.file);
    const operation = {name: 'relay_credentials', arguments: {
      action, origin, username, requestId: 'duplicate_' + action,
      ...(action === 'generate' ? {} : {password, expectedRevision: revision}),
      ...(other ? {credentialId: other.credentialId, revision: other.revision} : {}),
    }};
    const wrapped = c.wrap(c.vault);
    const failure = await wrapped(operation);
    assert.equal(failure.success, false);
    assert.equal(receipt(failure).code, 'CREDENTIAL_EXISTS');
    assert.equal(failure.actionDispatched, false);
    assert.equal(receipt(failure).actionDispatched, false);
    assert.equal(c.run.goalEvidence.at(-1).kind, 'recoverable_no_dispatch');
    assert.equal(c.conversations.states.root.goalUnresolvedEffects, undefined);
    assert.deepEqual(await fs.readFile(c.vault.store.file), before, 'A duplicate must not change encrypted vault bytes.');
    assert.equal((await c.vault.status()).revision, revision);
    assert.equal(JSON.stringify(failure).includes(password), false);
    assert.match(receipt(failure).error, /already have a saved login/);
    if (action === 'save') {
      const corrected = {name: 'relay_credentials', arguments: {
        ...operation.arguments, username: 'corrected@example.test', requestId: 'corrected_save',
      }};
      assert.equal((await wrapped(corrected)).success, true);
      assert.equal((await c.vault.status()).revision, revision + 1);
      assert.equal(c.conversations.states.root.goalUnresolvedEffects, undefined);
    }
  });
}


for (const [action, condition] of [
  ['save', 'stale-vault'], ['update', 'stale-vault'], ['update', 'stale-entry'],
  ['update', 'removed-entry'], ['save', 'full-vault'], ['generate', 'full-vault'],
]) {
  test('real ' + action + ' rejected by ' + condition + ' is recoverable without a vault write', async t => {
    const c = await fixture(t);
    const original = (await c.vault.list({origin}))[0];
    if (condition === 'stale-entry') {
      await c.vault.save({origin, username, password, credentialId: original.credentialId,
        revision: original.revision, requestId: 'refresh_entry'},
      {source: 'user', expectedRevision: (await c.vault.status()).revision});
    } else if (condition === 'removed-entry') {
      await c.vault.delete({credentialId: original.credentialId, revision: original.revision, requestId: 'remove_entry'},
        {source: 'user', expectedRevision: (await c.vault.status()).revision});
    } else if (condition === 'full-vault') {
      await c.vault.store.run(async (state, persist) => {
        const seed = state.entries[0];
        for (let i = state.entries.length; i < BROWSER_CREDENTIAL_LIMITS.entries; i++) {
          state.entries.push({...seed, credentialId: 'credential_capacity_' + i, username: 'capacity-' + i + '@example.test'});
        }
        state.revision++; state.updatedAt = new Date().toISOString();
        await persist(state);
      });
      assert.equal((await c.vault.status()).entries.length, BROWSER_CREDENTIAL_LIMITS.entries);
    }
    const revision = (await c.vault.status()).revision;
    const before = await fs.readFile(c.vault.store.file);
    const operation = {name: 'relay_credentials', arguments: {
      action, origin, username: 'new@example.test', requestId: 'rejected_' + action + '_' + condition,
      ...(action === 'generate' ? {} : {password, expectedRevision: condition === 'stale-vault' ? revision - 1 : revision}),
      ...(action === 'update' ? {credentialId: original.credentialId, revision: original.revision} : {}),
    }};
    const failure = await c.wrap(c.vault)(operation);
    assert.equal(failure.success, false);
    assert.equal(receipt(failure).code, condition.startsWith('stale-') ? 'CREDENTIAL_REVISION_CONFLICT' : 'BROWSER_CREDENTIAL_FAILED');
    assert.equal(failure.actionDispatched, false);
    assert.equal(receipt(failure).actionDispatched, false);
    assert.equal(c.run.goalEvidence.at(-1).kind, 'recoverable_no_dispatch');
    assert.equal(c.conversations.states.root.goalUnresolvedEffects, undefined);
    assert.deepEqual(await fs.readFile(c.vault.store.file), before, 'A precommit rejection must not change encrypted vault bytes.');
    assert.equal((await c.vault.status()).revision, revision);
    assert.equal(JSON.stringify(failure).includes(password), false);
    assert.equal(typeof receipt(failure).error, 'string');
  });
}

for (const code of ['CREDENTIAL_EXISTS', 'CREDENTIAL_STORAGE', 'CREDENTIAL_REVISION_CONFLICT', 'CREDENTIAL_MISSING', 'CREDENTIAL_LIMIT']) {
  test('an unmarked ' + code + ' failure after a real save remains uncertain and redacted', async t => {
    const c = await fixture(t);
    const revision = (await c.vault.status()).revision;
    const before = await fs.readFile(c.vault.store.file);
    const selectedVault = {
      status: (...args) => c.vault.status(...args),
      async save(...args) {
        await c.vault.save(...args);
        throw Object.assign(Error(password + ' PRIVATE_POSTCOMMIT_FAILURE'), {code});
      },
    };
    const wrapped = c.wrap(selectedVault);
    const operation = {name: 'relay_credentials', arguments: {
      action: 'save', origin, username: 'new@example.test', password,
      expectedRevision: revision, requestId: 'postcommit_' + code,
    }};
    const failure = await wrapped(operation);
    assert.equal(failure.success, false);
    assert.equal(failure.actionDispatched, undefined);
    assert.equal(receipt(failure).actionDispatched, undefined);
    assert.equal(c.run.goalEvidence.at(-1).kind, 'uncertain_external_effect');
    assert.equal(c.conversations.states.root.goalUnresolvedEffects.length, 1);
    assert.notDeepEqual(await fs.readFile(c.vault.store.file), before, 'The control must establish an actual prior save.');
    assert.equal((await c.vault.status()).revision, revision + 1);
    assert.equal(JSON.stringify(failure).includes(password), false);
    assert.doesNotMatch(JSON.stringify(failure), /PRIVATE_POSTCOMMIT_FAILURE/);
    const retry = await wrapped(operation);
    assert.equal(retry.code, 'GOAL_EFFECT_UNRESOLVED');
    assert.equal((await c.vault.status()).revision, revision + 1, 'Unknown outcomes must not be replayed.');
  });
}
