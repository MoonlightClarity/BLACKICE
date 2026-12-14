import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ProviderRuntime } from '../lib/providers.mjs';

test('a long thread keeps running: older transcript entries move to a history file, none lost', async t => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'relay-history-'));
  const runtime = await new ProviderRuntime({ codex: Object.assign(new EventEmitter(), { close: async () => {} }), dataDir });
  t.after(async () => { await runtime.close(); await rm(dataDir, { recursive: true, force: true }); });
  runtime.historyLimits = { archiveAtChars: 2000, keepChars: 600 };
  const entries = [];
  for (let i = 0; i < 20; i++) entries.push({ role: 'assistant', content: '', tool_calls: [{ id: 'call' + i }] }, { role: 'tool', tool_call_id: 'call' + i, content: 'x'.repeat(200) + i });
  const record = { version: 1, id: 'provider_00000000-0000-0000-0000-000000000000', messages: [], transcript: structuredClone(entries) };
  // A staged copy, as compaction writes it, must move the shared history too.
  await runtime.persistThread({ ...record });
  assert.ok(record.transcript.length < entries.length);
  assert.notEqual(record.transcript[0]?.role, 'tool');
  const readHistory = async () => (await readFile(runtime.historyFile(record.id), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual([...await readHistory(), ...record.transcript], entries);
  const more = { role: 'user', content: 'y'.repeat(2500) };
  record.transcript.push(more);
  await runtime.persistThread(record);
  assert.deepEqual([...await readHistory(), ...record.transcript], [...entries, more]);
  assert.deepEqual((await runtime.readThread(record.id)).transcript, record.transcript);
  assert.match(runtime.transcriptReference(record.id), /history\.jsonl/);
});
