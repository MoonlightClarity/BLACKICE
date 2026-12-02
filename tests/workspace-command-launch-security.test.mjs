import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { EventEmitter } from 'node:events';
import { StringDecoder } from 'node:string_decoder';
import path from 'node:path';
import vm from 'node:vm';
import {FIND_FILES_TOOL,validateFileSearchCall} from '../lib/file-search-contract.mjs';
import {attachWorkspaceCommandOutcome} from '../lib/workspace-command-outcome.mjs';
import { literalExcerpt } from '../lib/literal-search-excerpt.mjs';
import { searchDocumentExtensions } from '../lib/workspace-document-search.mjs';
import { PDF_LIMITS } from '../lib/pdf-documents.mjs';
import { XLSX_ROWS, XLSX_COLUMNS } from '../lib/spreadsheet-documents.mjs';

// Evaluate the exact implementation with inert dependencies. No real subprocess,
// filesystem mutation, provider, network, or blocked incident payload can run.
const source = await readFile(new URL('../lib/workspace-tools.mjs', import.meta.url), 'utf8');
function fixture({ platform = 'win32', failure, observed = false, synchronous = false, output = 'ok' } = {}) {
  const launches = [];
  const spawn = (executable, args, options) => {
    launches.push({ executable, args, options });
    if (synchronous) throw Object.assign(new Error('launch refused'), { code: failure });
    const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
    if (observed || !failure) child.pid = 123;
    queueMicrotask(() => {
      if (observed || !failure) child.emit('spawn');
      if (failure) child.emit('error', Object.assign(new Error('launch refused'), { code: failure }));
      else { child.stdout.emit('data', Buffer.from(output)); child.stderr.emit('data', Buffer.from('diagnostic')); }
      child.emit('close', failure ? null : 0, null);
    });
    return child;
  };
  const sandbox = { literalExcerpt, searchDocumentExtensions, FIND_FILES_TOOL, validateFileSearchCall, attachWorkspaceCommandOutcome, PDF_LIMITS, XLSX_ROWS, XLSX_COLUMNS, spawn, fs: { stat: async () => ({ isDirectory: () => true }), readdir: async () => [] }, path, StringDecoder,
    process: { platform, env: { BLACKICE_RESTART_ORIGIN: 'stale', NODE_TEST_CONTEXT: 'child-v8', KEEP: 'value' } },
    DESKTOP_RESTART_ORIGIN_ENV: 'BLACKICE_RESTART_ORIGIN', setTimeout, clearTimeout, AbortSignal, Buffer, TextDecoder };
  // Strip complete ESM re-exports before declaration keywords; imported contracts are injected above.
  const transformed = source.replace(/^import .*;\n/gm, '').replace(/^export \{[^\r\n]*\} from [^\r\n]*;\r?\n/gm, '').replace(/^export /gm, '');
  vm.runInNewContext(transformed + '\nthis.api = { createWorkspaceToolHandler, WORKSPACE_INSTRUCTIONS, processFailure };', sandbox);
  const handler = sandbox.api.createWorkspaceToolHandler({ cwd: '/fixture' });
  const run = async (command = 'Write-Output "plain text"') => {
    const result = await handler({ name: 'relay_workspace', arguments: { action: 'run', command } });
    return { success: result.success, ...JSON.parse(result.contentItems[0].text) };
  };
  const search = async () => {
    const result = await handler({ name: 'relay_workspace', arguments: { action: 'search', query: 'fixture' } });
    return { success: result.success, ...JSON.parse(result.contentItems[0].text) };
  };
  return { launches, run, search, instructions: sandbox.api.WORKSPACE_INSTRUCTIONS, processFailure: sandbox.api.processFailure };
}

test('PowerShell receives ordinary inline command without hidden/policy switches', async () => {
  const f = fixture(); const r = await f.run('Write-Output "quotes; $literal"');
  assert.equal(r.success, true); assert.equal(f.launches.length, 1);
  const launch = f.launches[0]; assert.equal(launch.executable, 'powershell.exe');
  assert.deepEqual(Array.from(launch.args.slice(0, 4)), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command']);
  assert.equal(launch.args.length, 5); assert.ok(launch.args[4].endsWith('\nWrite-Output "quotes; $literal"'));
  assert.ok(launch.args[4].includes("$PSDefaultParameterValues['Get-Content:Encoding']='UTF8'"),'UTF-8 default must be scoped to the command process');
  assert.ok(!launch.args.some(arg => /Bypass|EncodedCommand|WindowStyle|ExecutionPolicy/i.test(arg)));
  assert.equal(launch.options.windowsHide, true); // Only suppress console-window creation; captured output is retained.
  assert.equal(launch.options.env.BLACKICE_RESTART_ORIGIN, undefined);
  assert.equal(launch.options.env.NODE_TEST_CONTEXT, undefined, 'Nested commands must not inherit Node test-runner worker state.');
  assert.equal(launch.options.env.KEEP, 'value'); assert.equal(r.stdout, 'ok'); assert.equal(r.stderr, 'diagnostic');
});
test('POSIX shell receives original command and Unicode output is retained', async () => {
  const f = fixture({ platform: 'linux', output: 'café ☃' }); const command = 'printf "%s" "a b" | cat';
  const r = await f.run(command); assert.equal(r.stdout, 'café ☃');
  assert.equal(f.launches[0].executable, '/bin/sh'); assert.deepEqual(Array.from(f.launches[0].args), ['-c', command]);
});
for (const failure of ['EPERM', 'EACCES', 'ENOENT']) {
  for (const synchronous of [false, true]) test(`${failure} ${synchronous ? 'throw' : 'error event'} is one launch, not a retry`, async () => {
    const f = fixture({ failure, synchronous }); const r = await f.run();
    assert.equal(r.success, false); assert.equal(r.code, failure); assert.equal(f.launches.length, 1);
    assert.equal(r.launch.stage, 'process_start_not_observed'); assert.equal(r.launch.processStartObserved, false);
    assert.equal(r.launch.executionOutcome, 'unknown'); assert.equal(r.launch.automaticRetry, false);
    assert.equal(r.launch.securityBlockConfirmed, false); assert.equal(r.launch.securityBlockPossible, failure !== 'ENOENT');
    assert.equal(r.launch.pid, null); assert.equal(r.actionDispatched, undefined);
    assert.ok(!JSON.stringify(r).includes('Write-Output'));
    assert.match(r.recovery, /does not confirm a protection denial/);
    assert.match(r.recovery, /Correct the cause and use an available supported route/);
    assert.doesNotMatch(r.recovery, /Stop and inspect|Do not retry through another shell|approved security review/);
  });
}
for (const failure of ['ERROR_VIRUS_INFECTED', 'ERROR_VIRUS_DELETED']) test(`${failure} retains the reported host denial without replaying or claiming independent confirmation`, async () => {
  const f = fixture({ failure }); const r = await f.run();
  assert.equal(r.success, false); assert.equal(r.code, failure);
  assert.equal(f.launches.length, 1); assert.equal(r.launch.automaticRetry, false);
  assert.equal(r.launch.securityBlockPossible, true); assert.equal(r.launch.securityBlockConfirmed, false);
  assert.match(r.recovery, /operating system reported a protection denial/);
  assert.match(r.recovery, /resolve that actual denial before retrying/);
  assert.match(r.recovery, /Do not use another route to evade it/);
});

test('error after observed process start preserves uncertain outcome and known PID', async () => {
  const f = fixture({ failure: 'EPERM', observed: true }); const r = await f.run();
  assert.equal(r.launch.stage, 'process_started'); assert.equal(r.launch.processStartObserved, true);
  assert.equal(r.launch.pid, 123); assert.equal(r.launch.executionOutcome, 'unknown'); assert.equal(f.launches.length, 1);
});
test('ordinary workspace addendum omits retired global policy and direct-connector protocol', () => {
  const f = fixture();
  // Runtime launch metadata and failure behavior are checked above; they are unchanged.
  assert.match(f.instructions, /exitCode/);
  assert.match(f.instructions, /Timeout or cancellation/);
  assert.doesNotMatch(f.instructions, /After a confirmed security block|For direct connector calls|requestId|same connection/);
});
test('added launch metadata is bounded without exposing arguments', () => {
  const f = fixture(); const error = f.processFailure(Object.assign(new Error('denied'), { code: 'EPERM' }),
    { executable: 'x'.repeat(10000), cwd: 'y'.repeat(10000) });
  assert.equal(error.launch.executable.length, 240); assert.equal(error.launch.cwd.length, 1024);
  assert.equal(error.launch.executionOutcome, 'unknown'); assert.ok(JSON.stringify(error.launch).length < 1800);
});
test('search keeps the ENOENT-only filesystem fallback, never on permission denial', async () => {
  const absent = fixture({ failure: 'ENOENT' }); const fallback = await absent.search();
  assert.equal(fallback.success, true); assert.equal(fallback.engine, 'filesystem'); assert.equal(absent.launches.length, 1);
  const denied = fixture({ failure: 'EPERM' }); const refusal = await denied.search();
  assert.equal(refusal.success, false); assert.equal(refusal.code, 'EPERM'); assert.equal(refusal.engine, undefined);
  assert.equal(denied.launches.length, 1);
});
