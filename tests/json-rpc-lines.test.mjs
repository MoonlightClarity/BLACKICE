import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { once } from 'node:events';
import { encodeJsonRpcLine, readJsonRpcLines } from '../lib/json-rpc-lines.mjs';

test('JSON-RPC frames escape Unicode separators without changing literal escape text', () => {
  const message = { text: 'A\u2028B\u2029C\\u2028\\u2029\r\n' };
  const line = encodeJsonRpcLine(message);
  assert.match(line, /^[^\r\n\u2028\u2029]+\n$/);
  assert.deepEqual(JSON.parse(line), message);
});

test('stdio reads LF and CRLF across UTF-8 chunks and delivers an unterminated last record', async () => {
  const input = new PassThrough();
  const lines = [];
  readJsonRpcLines(input, line => lines.push(line));
  const end = once(input, 'end');
  for (const byte of Buffer.from('{"a":"\u2028"}\r\n{"b":"\u2029"}\n{"c":1}')) input.write(Buffer.from([byte]));
  input.end();
  await end;
  assert.deepEqual(lines, ['{"a":"\u2028"}', '{"b":"\u2029"}', '{"c":1}']);
});

test('a stopped reader drops queued lines in the same chunk', () => {
  const input = new PassThrough();
  const lines = [];
  const reader = readJsonRpcLines(input, line => { lines.push(line); reader.close(); });
  input.end('{}\n{}\n{}');
  assert.deepEqual(lines, ['{}']);
});
