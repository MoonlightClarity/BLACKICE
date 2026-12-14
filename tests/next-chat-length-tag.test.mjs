import test from 'node:test';
import assert from 'node:assert/strict';
import { chatLengthTag } from '../public/next/chat/model.mjs';

const run = compactionCount => ({ nodes: { agent: { contextStatus: { compactionCount } } } });
test('the chat length tag stays off for ordinary chats and marks long ones', () => {
  assert.equal(chatLengthTag([]), '');
  assert.equal(chatLengthTag([run(4)]), '');
  assert.equal(chatLengthTag([run(5)]), 'Long');
  assert.equal(chatLengthTag([run(298)]), 'Very long');
  assert.equal(chatLengthTag(Array.from({ length: 200 }, () => run(0))), '', 'Turns alone do not make a chat long.');
});
