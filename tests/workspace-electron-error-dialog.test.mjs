import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyElectronNoDialogEnv, ELECTRON_NO_DIALOG_PRELOAD_PATH } from '../lib/electron-error-dialog-guard.mjs';
import { createWorkspaceToolHandler, WORKSPACE_TOOL } from '../lib/workspace-tools.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ELECTRON_EXE = path.join(REPO_ROOT, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron');

test('applyElectronNoDialogEnv injects preload once and preserves existing NODE_OPTIONS', () => {
  const env = { KEEP: '1' };
  applyElectronNoDialogEnv(env);
  assert.equal(env.KEEP, '1');
  assert.ok(env.NODE_OPTIONS.includes('electron-no-error-dialog-preload.cjs'));

  const once = env.NODE_OPTIONS;
  applyElectronNoDialogEnv(env);
  assert.equal(env.NODE_OPTIONS, once, 'Must not duplicate preload flag');

  const existing = { Node_Options: '--max-old-space-size=2048' };
  applyElectronNoDialogEnv(existing);
  assert.ok(existing.Node_Options.startsWith('--max-old-space-size=2048 '));
  assert.ok(existing.Node_Options.includes('electron-no-error-dialog-preload.cjs'));
  assert.equal(existing.NODE_OPTIONS, undefined, 'Must reuse existing case-insensitive NODE_OPTIONS key');

  const withSpaces = {};
  applyElectronNoDialogEnv(withSpaces, { preloadPath: 'C:\\Program Files\\BLACKICE\\electron-no-error-dialog-preload.cjs', checkExists: false });
  assert.equal(withSpaces.NODE_OPTIONS, '--require="C:\\\\Program Files\\\\BLACKICE\\\\electron-no-error-dialog-preload.cjs"');
});

test('WORKSPACE_TOOL warns about PowerShell 5.1 native-argument double-quote stripping', () => {
  assert.match(WORKSPACE_TOOL.inputSchema.properties.command.description, /strips inner double quotes from single-quoted JSON/);
});

test('relay_workspace run suppresses Electron uncaught-exception dialog and surfaces stderr for .cjs and .mjs', {
  skip: !existsSync(ELECTRON_EXE) ? 'Local electron binary not installed' : false,
}, async () => {
  assert.ok(existsSync(ELECTRON_NO_DIALOG_PRELOAD_PATH));
  const dir = await mkdtemp(path.join(tmpdir(), 'blackice-el-guard-'));
  try {
    const crashCjs = path.join(dir, 'crash.cjs');
    const crashMjs = path.join(dir, 'crash.mjs');
    const customCjs = path.join(dir, 'custom.cjs');
    await writeFile(crashCjs, "JSON.parse('[{url:1}]');\n", 'utf8');
    await writeFile(crashMjs, "JSON.parse('[{url:1}]');\n", 'utf8');
    await writeFile(customCjs, "process.on('uncaughtException', err => { console.log('CUSTOM_HANDLED:' + err.message); process.exit(42); }); JSON.parse('[{url:1}]');\n", 'utf8');

    const handler = createWorkspaceToolHandler({ cwd: dir });
    const run = async command => {
      const res = await handler({ name: 'relay_workspace', arguments: { action: 'run', command, timeoutMs: 15000 } });
      return { success: res.success, ...JSON.parse(res.contentItems[0].text) };
    };

    const runElectron = script => {
      const cmd = process.platform === 'win32'
        ? `cmd.exe /d /c '""${ELECTRON_EXE}" "${script}""'; exit $LASTEXITCODE`
        : `'${ELECTRON_EXE}' '${script}'`;
      return run(cmd);
    };
    const rCjs = await runElectron(crashCjs);
    assert.equal(rCjs.timedOut, false);
    assert.equal(rCjs.exitCode, 1);
    assert.match(rCjs.stderr, /SyntaxError: Expected property name or '}' in JSON at position 2/);

    const rMjs = await runElectron(crashMjs);
    assert.equal(rMjs.timedOut, false);
    assert.equal(rMjs.exitCode, 1);
    assert.match(rMjs.stderr, /SyntaxError: Expected property name or '}' in JSON at position 2/);

    const rCustom = await runElectron(customCjs);
    assert.equal(rCustom.timedOut, false);
    assert.equal(rCustom.exitCode, 42);
    assert.match(rCustom.stdout, /CUSTOM_HANDLED:/);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
