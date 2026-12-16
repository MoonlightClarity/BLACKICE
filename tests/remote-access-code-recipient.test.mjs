import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RemoteSessionStore } from '../lib/remote-access-auth.mjs';

test('a code keeps its recipient and description across a restart', async t => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'blackice-recipient-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const first = new RemoteSessionStore({ dataDir }); await first.init();
  await first.createCode({ recipient: 'Sam', note: 'Laptop' }); await first.close();
  const second = new RemoteSessionStore({ dataDir }); await second.init();
  const [code] = second.status().codes;
  assert.equal(code.recipient, 'Sam'); assert.equal(code.note, 'Laptop'); assert.ok(Date.parse(code.createdAt));
  await second.close();
});
