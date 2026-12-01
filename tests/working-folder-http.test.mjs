import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHarnessServer} from '../server.mjs';

test('working-folder HTTP validation accepts an absolute directory and rejects unusable paths', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'blackice-working-folder-'));
  const folder = path.join(root, 'workspace');
  const file = path.join(root, 'note.txt');
  await mkdir(folder);
  await writeFile(file, 'fixture');
  const runtime = Object.assign(new EventEmitter(), {
    status: () => ({connected:true, authenticated:true, models:[]}),
    async start() {}, async close() {},
    async runAgent() { throw Error('Folder validation must not start a model.'); }
  });
  const app = await createHarnessServer({runtime, dataDir:path.join(root, 'data'),
    defaultCwd:root, port:0, remoteAccess:false});
  t.after(async () => {
    await app.close();
    await rm(root, {recursive:true, force:true});
  });
  const base = await app.listen();
  const home = await fetch(base);
  const cookie = home.headers.get('set-cookie').split(';')[0];
  await home.text();
  const post = cwd => fetch(base + '/api/runtime/working-folder', {
    method:'POST', headers:{Cookie:cookie, 'Content-Type':'application/json'},
    body:JSON.stringify({cwd}),
  });

  const valid = await post(folder + path.sep + '.');
  assert.equal(valid.status, 200);
  assert.deepEqual(await valid.json(), {cwd:folder});
  for (const cwd of [path.join(root, 'missing'), file, 'relative-folder', '']) {
    const rejected = await post(cwd);
    assert.equal(rejected.status, 400, cwd);
    const body = await rejected.json();
    assert.match(body.error, /working folder/i);
    assert.equal(body.cwd, undefined);
  }
});
