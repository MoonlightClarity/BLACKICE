import test from 'node:test';
import assert from 'node:assert/strict';
import { createShutdownSteps } from '../lib/shutdown-steps.mjs';

test('a stuck shutdown step is named, later steps still run, and it is awaited at the end', async () => {
  const records = [], order = [];
  let release;
  const stuck = new Promise(resolve => { release = resolve; });
  const toolConnections = { close: () => stuck.then(() => order.push('stuck finished')) };
  const conversations = { close: async () => order.push('conversations') };
  const { cleanup, settleStragglers } = createShutdownSteps({ diagnostics:{record:async value => records.push(value)}, onError:assert.fail, limitMs:20 });
  await cleanup(() => toolConnections.close());
  await cleanup(() => conversations.close());
  assert.deepEqual(order, ['conversations']);
  assert.deepEqual(records.map(row => [row.step, row.outcome]), [['toolConnections.close', 'waiting']]);
  release();
  await settleStragglers();
  assert.deepEqual(order, ['conversations', 'stuck finished']);
  assert.equal(records.at(-1).outcome, 'finished');
});

test('a failing shutdown step is reported and does not stop the sequence', async () => {
  const errors = [];
  const { cleanup } = createShutdownSteps({ diagnostics:{record:async () => {}}, onError:error => errors.push(error.message) });
  await cleanup(() => { throw Error('broken'); });
  await cleanup(async () => errors.push('next'));
  assert.deepEqual(errors, ['broken', 'next']);
});
