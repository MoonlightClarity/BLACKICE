import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../public/next/workspaces/settings-remote-gpu.mjs', import.meta.url), 'utf8');

test('the Add models form stays editable while a GPU is loading or running', () => {
  assert.match(source, /add\.disabled = busy;/);
  assert.match(source, /remove\.disabled = busy \|\| !chosen\(value\)\?\.own;/);
  assert.match(source, /for \(const control of \[repo, file, context\]\) control\.disabled = false;/);
  assert.match(source, /gpu\.disabled = working \|\| live;/);
  assert.doesNotMatch(source, /for \(const control of Object\.values\(fields\)\) control\.disabled/);
});

test('adding while a GPU is held only lists the model and never reconfigures the run', () => {
  const handler = source.slice(source.indexOf("add.addEventListener('click'"), source.indexOf("remove.addEventListener('click'"));
  assert.ok(handler.indexOf('if (held)') > handler.indexOf("act('add-model'"));
  assert.ok(handler.indexOf('if (held)') < handler.indexOf("act('settings'"));
});
