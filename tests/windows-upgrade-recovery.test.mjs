import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID, createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const recovery = path.join(root, 'scripts/windows-upgrade-recovery.ps1');
const controller = path.join(root, 'scripts/windows-upgrade-controller.ps1');
const bootstrap = path.join(root, 'scripts/windows-upgrade-bootstrap.ps1');
const fixtureSource = path.join(root, 'tests/fixtures/windows-upgrade-recovery-desktop.cs');
const powershell = path.join(process.env.WINDIR || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const json = value => JSON.parse(value.replace(/^\uFEFF/, '').trim());

function ps(args, { env, timeout = 25000 } = {}) {
  const result = spawnSync(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', ...args],
    { encoding: 'utf8', windowsHide: true, timeout, env: env || process.env, maxBuffer: 256000 });
  if (result.error) throw result.error;
  return { code: result.status, out: result.stdout.trim(), err: result.stderr.trim() };
}

// Windows can return the same owned executable as RUNNER~1 or RunnerAdmin.
// Resolve both spellings before terminating any fixture process; a name-only
// process kill could terminate an unrelated BLACKICE installation.
async function stopOwnedFixture(exe) {
  const expected = (await fs.realpath(exe)).toLowerCase();
  const suffix = ('\\' + path.basename(path.dirname(path.dirname(exe))) + '\\app\\BLACKICE.exe').toLowerCase();
  const inspected = ps(['-Command',
    '$ErrorActionPreference="Stop";ConvertTo-Json -InputObject @(Get-CimInstance Win32_Process -Filter "Name=\'BLACKICE.exe\'" | Select-Object ProcessId,ExecutablePath) -Compress'],
    { timeout: 15000 });
  assert.equal(inspected.code, 0, inspected.err);
  const processes = json(inspected.out);
  for (const entry of processes) {
    if (!Number.isSafeInteger(entry.ProcessId) || entry.ProcessId < 1 || !entry.ExecutablePath) continue;
    const resolved = await fs.realpath(entry.ExecutablePath).catch(() => null);
    if (resolved?.toLowerCase() !== expected) continue;
    const stopping = ps(['-Command',
      '$ErrorActionPreference="Stop";' +
      '$p=Get-CimInstance Win32_Process -Filter ("ProcessId="+$env:BI_FIXTURE_PID);' +
      'if($p -and $p.Name -ceq "BLACKICE.exe" -and $p.ExecutablePath -and ' +
      '$p.ExecutablePath.ToLowerInvariant().EndsWith($env:BI_FIXTURE_SUFFIX)){' +
      'Stop-Process -Id $p.ProcessId -Force -ErrorAction Stop;' +
      'Wait-Process -Id $p.ProcessId -Timeout 10 -ErrorAction SilentlyContinue}'],
      { env: { ...process.env, BI_FIXTURE_PID: String(entry.ProcessId), BI_FIXTURE_SUFFIX: suffix }, timeout: 18000 });
    assert.equal(stopping.code, 0, stopping.err);
  }
}

function session({ dir, install, profile, exeHash, runtimeHash, version = '9.9.9', deadlineMs = 55000, phase = 'installing' }) {
  return {
    format: 1, product: 'BLACKICE', sessionId: randomUUID(), expectedVersion: version,
    expectedExecutableSha256: exeHash, runtimeManifestSha256: runtimeHash,
    installRoot: install, profileRoot: profile, setupPath: path.join(dir, 'unused-setup.exe'),
    setupPid: null, startedAt: new Date(Date.now() - 120000).toISOString(),
    recoveryDeadlineAt: new Date(Date.now() + deadlineMs).toISOString(),
    recoveryTaskName: 'BLACKICE-Upgrade-Recover-' + randomUUID().replaceAll('-', ''),
    recoveryReportPath: path.join(dir, 'report-' + randomUUID() + '.json'),
    phase, status: 'started',
  };
}

test('Windows upgrade scripts parse, package the safe bootstrap, and never wait on the desktop process tree', async () => {
  if (process.platform !== 'win32') return;
  const script = [
    '$ErrorActionPreference="Stop";',
    'foreach($name in @($env:BI_CONTROLLER,$env:BI_RECOVERY,$env:BI_BOOTSTRAP)){',
    '  $tokens=$null;$errors=$null;',
    '  [Management.Automation.Language.Parser]::ParseFile($name,[ref]$tokens,[ref]$errors)|Out-Null;',
    '  if(@($errors).Count){throw "SCRIPT_PARSE_ERROR"}',
    '}',
    '"PARSE_OK"',
  ].join(' ');
  const result = ps(['-Command', script], { env: {
    ...process.env, BI_CONTROLLER: controller, BI_RECOVERY: recovery, BI_BOOTSTRAP: bootstrap,
  } });
  assert.equal(result.code, 0, result.err);
  assert.match(result.out, /PARSE_OK/);
  const [launcher, runner, watchdog, builder] = await Promise.all([
    fs.readFile(bootstrap, 'utf8'), fs.readFile(controller, 'utf8'),
    fs.readFile(recovery, 'utf8'), fs.readFile(path.join(root, 'desktop/electron-builder.yml'), 'utf8'),
  ]);
  for (const name of ['windows-upgrade-bootstrap.ps1', 'windows-upgrade-controller.ps1', 'windows-upgrade-recovery.ps1']) {
    assert.match(builder, new RegExp('scripts/' + name.replaceAll('.', '\\.')));
  }
  assert.match(launcher, /Start-ScheduledTask/);
  assert.match(launcher, /New-ScheduledTaskAction/);
  assert.doesNotMatch(launcher, /New-ScheduledTaskTrigger/);
  assert.ok(launcher.indexOf('Copy-Item -LiteralPath $pair[0]') < launcher.indexOf('Start-ScheduledTask'),
    'Controller and recovery scripts must be staged outside the installation before dispatch.');
  assert.ok(runner.indexOf('Register-ScheduledTask') < runner.indexOf('\n  Stop-Owned'),
    'The watchdog must be registered before stopping BLACKICE.');
  assert.match(runner, /\$setupProcess\.WaitForExit\(\$SetupTimeoutSeconds\*1000\)/);
  assert.doesNotMatch(runner, /Start-Process[^\n]*-Wait/);
  assert.match(runner, /\$recovery\.WaitForExit\(1260000\)/);
  for (const source of [launcher, runner, watchdog]) {
    assert.match(source, /function File-Sha256/);
    assert.match(source, /\[Security\.Cryptography\.SHA256\]::Create\(\)/);
    assert.doesNotMatch(source, /^[^#\r\n]*\bGet-FileHash\b/m,
      'Hash checks cannot depend on PowerShell module command discovery.');
  }
  assert.match(watchdog, /ValidateSet\('Inspect','Recover'\)/);
  for (const source of [runner, watchdog]) {
    assert.match(source, /GetLongPathNameW/);
    assert.match(source, /function Same-InstalledPath/);
    assert.match(source, /Same-InstalledPath \$_\.ExecutablePath/);
  }
  assert.match(watchdog, /Same-InstalledPath \$runtime\.executable \$exe/);
});

test('recovery refuses mismatched candidates and launches only a verified disposable desktop', { timeout: 120000 }, async t => {
  if (process.platform !== 'win32') return t.skip('Windows-only disposable native fixture.');
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'blackice-recovery-test-'));
  const app = path.join(temp, 'app');
  const profile = path.join(temp, 'profile');
  const exe = path.join(app, 'BLACKICE.exe');
  const runtime = path.join(app, 'resources/llama.cpp/manifest.json');
  const packageFile = path.join(app, 'resources/app/package.json');
  await fs.mkdir(path.dirname(packageFile), { recursive: true });
  await fs.mkdir(path.dirname(runtime), { recursive: true });
  await fs.mkdir(path.join(profile, 'data'), { recursive: true });
  let stopped = false;
  t.after(async () => {
    if (!stopped) await stopOwnedFixture(exe);
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 30, retryDelay: 300 });
  });
  const build = ps(['-Command', '$ErrorActionPreference="Stop";Add-Type -TypeDefinition ([IO.File]::ReadAllText($env:BI_FIXTURE_SOURCE)) -OutputAssembly $env:BI_FIXTURE_EXE -OutputType ConsoleApplication -ErrorAction Stop'],
    { env: { ...process.env, BI_FIXTURE_SOURCE: fixtureSource, BI_FIXTURE_EXE: exe }, timeout: 45000 });
  assert.equal(build.code, 0, build.err);
  await fs.writeFile(packageFile, '{"version":"9.9.9"}');
  const nativeFile = path.join(path.dirname(runtime), 'cpu/ggml.dll');
  const nativeBytes = Buffer.from('SYNTHETIC_NATIVE_GGML_FOR_RECOVERY_TEST');
  await fs.mkdir(path.dirname(nativeFile), { recursive: true });
  await fs.writeFile(nativeFile, nativeBytes);
  await fs.writeFile(runtime, JSON.stringify({files: [{path: 'cpu/ggml.dll', size: nativeBytes.length, sha256: sha(nativeBytes)}]}));
  await fs.writeFile(path.join(profile, 'data/conversation-state.json'), '{"sentinel":"preserved"}');
  await fs.writeFile(path.join(app, 'Uninstall BLACKICE.exe'), 'not an installer');
  const exeHash = sha(await fs.readFile(exe));
  const runtimeHash = sha(await fs.readFile(runtime));
  const env = { ...process.env, BLACKICE_RECOVERY_FIXTURE_PROFILE: profile };
  const run = (mode, file) => ps(['-File', recovery, '-Mode', mode, '-StatePath', file], { env, timeout: 65000 });
  const base = session({ dir: temp, install: app, profile, exeHash, runtimeHash });

  const validState = path.join(temp, 'valid-session.json');
  await fs.writeFile(validState, JSON.stringify(base));
  const before = run('Inspect', validState);
  assert.equal(before.code, 0, before.err);
  const observed = json(before.out);
  assert.equal(observed.status, 'inspected');
  assert.equal(observed.candidateVerified, true, JSON.stringify(observed));
  assert.equal(observed.runningMainCount, 0);
  assert.equal(observed.desktopReady, false);
  assert.equal(await fs.readFile(path.join(profile, 'data/conversation-state.json'), 'utf8'), '{"sentinel":"preserved"}');
  await fs.writeFile(nativeFile, Buffer.from('SYNTHETIC_RUNTIME_TAMPERED'));
  const nativeInvalid = json(run('Inspect', validState).out);
  assert.equal(nativeInvalid.candidateVerified, false);
  assert.equal(nativeInvalid.reason, 'runtime-file-mismatch', 'A matching manifest with modified DLL bytes must not authorize restart.');
  await fs.writeFile(nativeFile, nativeBytes);
  assert.equal(json(run('Inspect', validState).out).candidateVerified, true);

  const savedRuntime=await fs.readFile(runtime);
  const invalidManifest=Buffer.from('{not-valid-json');
  await fs.writeFile(runtime, invalidManifest);
  const invalidStatePath=path.join(temp, 'invalid-runtime-record.json');
  await fs.writeFile(invalidStatePath, JSON.stringify({...base,sessionId:randomUUID(),runtimeManifestSha256:sha(invalidManifest)}));
  const invalidRecord=json(run('Inspect', invalidStatePath).out);
  assert.equal(invalidRecord.reason, 'installed-read-error');
  assert.equal(invalidRecord.readStage, 'runtime-record');
  assert.match(invalidRecord.errorClass, /^[A-Za-z]+Exception$/);
  await fs.writeFile(runtime, savedRuntime);

  const wrongHashState = path.join(temp, 'wrong-hash.json');
  const wrong = { ...session({ dir: temp, install: app, profile, exeHash: '0'.repeat(64), runtimeHash }), recoveryDeadlineAt: new Date(Date.now() + 1500).toISOString() };
  await fs.writeFile(wrongHashState, JSON.stringify(wrong));
  const bad = run('Inspect', wrongHashState);
  assert.equal(bad.code, 0, bad.err);
  assert.equal(json(bad.out).candidateVerified, false);
  assert.equal(json(bad.out).reason, 'executable-hash-differs');
  const blocked = run('Recover', wrongHashState);
  assert.equal(blocked.code, 2, blocked.err);
  assert.equal(json(blocked.out).status, 'blocked');
  assert.equal(json(blocked.out).launchedByRecovery, false);
  assert.equal(await fs.readFile(path.join(profile, 'data/conversation-state.json'), 'utf8'), '{"sentinel":"preserved"}');

  const mismatchedVersion = session({ dir: temp, install: app, profile, exeHash, runtimeHash, version: '9.9.8' });
  const wrongVersionPath = path.join(temp, 'wrong-version.json');
  await fs.writeFile(wrongVersionPath, JSON.stringify(mismatchedVersion));
  assert.equal(json(run('Inspect', wrongVersionPath).out).reason, 'installed-version-differs');

  const recovered = run('Recover', validState);
  assert.equal(recovered.code, 0, recovered.err);
  assert.equal(json(recovered.out).status, 'recovered');
  assert.equal(json(recovered.out).launchedByRecovery, true);
  assert.equal(json(recovered.out).reason, 'verified-desktop-mode-and-authenticated-status');
  const marker = json(await fs.readFile(path.join(profile, 'desktop-runtime.json'), 'utf8'));
  assert.ok(Number.isInteger(marker.pid) && marker.pid > 0);
  // Windows may return an 8.3 alias (RUNNER~1) for the same executable.
  // Compare the filesystem-resolved identities instead of raw path spellings.
  assert.equal((await fs.realpath(marker.executable)).toLowerCase(), (await fs.realpath(exe)).toLowerCase());
  const second = run('Recover', validState);
  assert.equal(second.code, 0, second.err);
  assert.equal(json(second.out).status, 'recovered');
  assert.equal(json(second.out).launchedByRecovery, false);
  assert.equal(await fs.readFile(path.join(profile, 'data/conversation-state.json'), 'utf8'), '{"sentinel":"preserved"}');
  await stopOwnedFixture(exe);
  stopped = true;
});
