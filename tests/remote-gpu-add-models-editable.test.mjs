import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { normalizeModelInput, validateSettings } from '../lib/remote-gpu.mjs';

const source = await readFile(new URL('../public/next/workspaces/settings-remote-gpu.mjs', import.meta.url), 'utf8');

test('deprecated Colab GPU hides setup card when stopped and disables editing controls when deprecated', () => {
  assert.match(source, /if \(deprecated && !hasActiveSession\) \{\s*card\.hidden = true;/);
  assert.match(source, /add\.disabled = busy \|\| deprecated;/);
  assert.match(source, /remove\.disabled = busy \|\| deprecated \|\| !chosen\(value\)\?\.own;/);
  assert.match(source, /for \(const control of \[repo, file, context\]\) control\.disabled = deprecated;/);
  assert.match(source, /gpu\.disabled = working \|\| live \|\| deprecated;/);
  assert.doesNotMatch(source, /for \(const control of Object\.values\(fields\)\) control\.disabled/);
});

test('adding while a GPU is held only lists the model and never reconfigures the run', () => {
  const handler = source.slice(source.indexOf("add.addEventListener('click'"), source.indexOf("remove.addEventListener('click'"));
  assert.ok(handler.indexOf('if (held)') > handler.indexOf("act('add-model'"));
  assert.ok(handler.indexOf('if (held)') < handler.indexOf("act('settings'"));
});

test('Add models marks fields edited on input, notifies onChanged, and reports inline feedback next to the form', () => {
  assert.match(source, /addEventListener\('input'/);
  assert.match(source, /next-remote-gpu-model-feedback/);
  assert.match(source, /const entry = typed\(\);/);
  const addHandler = source.slice(source.indexOf("add.addEventListener('click'"), source.indexOf("remove.addEventListener('click'"));
  const removeHandler = source.slice(source.indexOf("remove.addEventListener('click'"));
  assert.match(addHandler, /onChanged\(\)/, 'adding a model refreshes the Chat model picker');
  assert.match(removeHandler, /onChanged\(\)/, 'removing a model refreshes the Chat model picker');
  assert.match(source, /item\.contextLength === ctx/, 'chosen matches contextLength so custom context variants are distinct');
});

test('normalizeModelInput extracts repo and gguf file from Hugging Face URLs', () => {
  const fromBlob = normalizeModelInput({
    modelRepo: 'https://huggingface.co/unsloth/Qwen3-32B-GGUF/blob/main/Q4_K_M/Qwen3-32B-Q4_K_M.GGUF?download=true',
    modelFile: '',
  });
  assert.equal(fromBlob.modelRepo, 'unsloth/Qwen3-32B-GGUF');
  assert.equal(fromBlob.modelFile, 'Q4_K_M/Qwen3-32B-Q4_K_M.GGUF');
  const validated = validateSettings({ ...fromBlob, contextLength: 65536 });
  assert.equal(validated.modelRepo, 'unsloth/Qwen3-32B-GGUF');
  assert.equal(validated.modelFile, 'Q4_K_M/Qwen3-32B-Q4_K_M.GGUF');

  const fromResolve = normalizeModelInput({
    modelRepo: 'https://huggingface.co/unsloth/Qwen3-32B-GGUF',
    modelFile: 'https://huggingface.co/unsloth/Qwen3-32B-GGUF/resolve/main/Qwen3-32B-Q4_K_M.gguf',
  });
  assert.equal(fromResolve.modelRepo, 'unsloth/Qwen3-32B-GGUF');
  assert.equal(fromResolve.modelFile, 'Qwen3-32B-Q4_K_M.gguf');
});
