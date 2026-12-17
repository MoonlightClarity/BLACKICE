import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { batchToolForCatalog } from '../lib/tool-batch.mjs';
import { createProviderExecutionContract, providerExecutionContractRequiresFreshSession } from '../lib/provider-execution-contract.mjs';

const tool = (name, description = 'tool') => ({ name, description, parameters: { type: 'object', properties: {} } });
const base = [tool('relay_workspace'), tool('relay_browser')];

test('relay_goal membership alone does not change the execution contract hash', () => {
  const withoutGoal = createProviderExecutionContract({ dynamicTools: base, planningContractVersion: 14 });
  const withGoal = createProviderExecutionContract({ dynamicTools: [tool('relay_goal'), ...base], planningContractVersion: 14 });
  assert.equal(withGoal.catalogHash, withoutGoal.catalogHash);
  // A Goal turn followed by an ordinary chat turn (and back) must not force a fresh session.
  assert.equal(providerExecutionContractRequiresFreshSession(withGoal, withoutGoal), false);
  assert.equal(providerExecutionContractRequiresFreshSession(withoutGoal, withGoal), false);
});

test('real catalog changes still require a fresh session', () => {
  const saved = createProviderExecutionContract({ dynamicTools: base, planningContractVersion: 14 });
  const changed = createProviderExecutionContract({ dynamicTools: [...base, tool('relay_mcp')], planningContractVersion: 14 });
  assert.notEqual(changed.catalogHash, saved.catalogHash);
  assert.equal(providerExecutionContractRequiresFreshSession(saved, changed), true);
  const redescribed = createProviderExecutionContract({ dynamicTools: [tool('relay_workspace', 'changed description'), ...base.slice(1)], planningContractVersion: 14 });
  assert.equal(providerExecutionContractRequiresFreshSession(saved, redescribed), true);
  // Planning contract version changes still require a fresh session.
  const bumped = createProviderExecutionContract({ dynamicTools: base, planningContractVersion: 15 });
  assert.equal(providerExecutionContractRequiresFreshSession(saved, bumped), true);
});

test('the Goal tool listed inside relay_batch does not change the contract either', () => {
  const attach = tools => [batchToolForCatalog(tools), ...tools];
  const contractOf = dynamicTools => createProviderExecutionContract({ dynamicTools, planningContractVersion: 14 });
  const withGoal = attach([tool('relay_goal'), ...base]), withoutGoal = attach(base);
  assert.equal(contractOf(withGoal).catalogHash, contractOf(withoutGoal).catalogHash);
});

test('a session saved by an earlier Goal turn still resumes', () => {
  const attach = tools => [batchToolForCatalog(tools), ...tools];
  // The earlier hash: the Goal tool removed, relay_batch left as attached.
  const sorted = value => Array.isArray(value) ? value.map(sorted) : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])])) : value;
  const earlier = { version: 1, planningContractVersion: 14, catalogHash: createHash('sha256')
    .update(JSON.stringify(sorted(attach([tool('relay_goal'), ...base]).filter(item => item.name !== 'relay_goal')))).digest('hex') };
  for (const tools of [attach(base), attach([tool('relay_goal'), ...base])]) {
    const next = createProviderExecutionContract({ dynamicTools: tools, planningContractVersion: 14 });
    assert.equal(providerExecutionContractRequiresFreshSession(earlier, next, tools), false);
  }
});
