import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { startupLoginSpec, loginStartupState, STARTUP_COMMANDLINE_NATIVE } from '../desktop/connection-startup.mjs';
import { maintainInstalledStartup, installedStartupMaintenanceScript } from '../desktop/startup-install-maintenance.mjs';
import { quoteWindowsArgument } from '../lib/desktop-hard-restart.mjs';

const quoteCommand = (executable, args) => [executable, ...args].map(quoteWindowsArgument).join(' ');
const psValue = value => '[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String(\'' + Buffer.from(JSON.stringify(value)).toString('base64') + '\')) | ConvertFrom-Json';
const localAppData = 'C:\\Users\\Test\\AppData\\Local';
const executable = path.win32.join(localAppData, 'Programs', 'BLACKICE', 'BLACKICE.exe');
const profileDir = 'C:\\Users\\Test\\AppData\\Roaming\\Relay';
const options = { platform: 'win32', packaged: true, localAppData, executable, profileDir };
const proof = { entryExists: true, commandMatches: true, argumentsMatch: true, executableMatches: true, executableExists: true, approval: 'enabled' };

test('startup diagnostics distinguish disabled, unknown, mismatched, stale and other existing installation states', () => {
  const state = value => loginStartupState({}, { relatedTask: false }, startupLoginSpec(options), value);
  assert.equal(state(proof).ready, true);
  for (const [value, message] of [
    [{ ...proof, approval: 'disabled' }, /Windows has disabled/],
    [{ ...proof, approval: 'unknown' }, /unrecognized approval/],
    [{ ...proof, commandMatches: false, argumentsMatch: false }, /different profile or launch arguments/],
    [{ ...proof, executableExists: false }, /no longer exists/],
    [{ ...proof, commandMatches: false, executableMatches: false, executableExists: false }, /no longer exists/],
    [{ ...proof, commandMatches: false, executableMatches: false }, /another existing installation/],
    [{ ...proof, executableExists: undefined }, /could not be verified/],
    [{ entryExists: true, approval: 'enabled' }, /could not be verified/],
  ]) {
    const actual = state(value); assert.equal(actual.ready, false); assert.equal(actual.canEnable, false); assert.match(actual.detail, message);
  }
});

test('install maintenance is scoped to packaged Windows and the canonical installation', async () => {
  let calls = 0;
  const runPowerShell = async () => { calls++; throw new Error('must not run'); };
  for (const [extra, reason] of [
    [{ platform: 'linux' }, 'unsupported'],
    [{ packaged: false }, 'not-packaged'],
    [{ localAppData: undefined }, 'install-location-unavailable'],
    [{ localAppData: '\\\\server\\share' }, 'install-location-unavailable'],
    [{ executable: 'C:\\Other\\BLACKICE.exe' }, 'not-canonical-install'],
  ]) {
    const actual = await maintainInstalledStartup({ ...options, ...extra, ...(extra.localAppData === undefined && Object.hasOwn(extra, 'localAppData') ? { localAppData: '' } : {}), runPowerShell });
    assert.deepEqual(actual, { changed: false, reason });
  }
  assert.equal(calls, 0);
});

test('explicit install maintenance uses one settled native operation and returns only a validated receipt', async () => {
  let calls = 0;
  const result = await maintainInstalledStartup({ ...options, runPowerShell: async (script, execution) => {
    calls++; assert.deepEqual(execution, { mutation: true });
    assert.match(script, /CommandLineToArgvW/);
    assert.match(script, /Re-read immediately before writing/);
    assert.doesNotMatch(script, /DeleteValue|CreateSubKey|Set-ExecutionPolicy|Start-Process|RunAs|ScheduledTask/);
    return JSON.stringify({ changed: true, reason: 'migrated', ignored: 'private raw command' });
  } });
  assert.equal(calls, 1); assert.deepEqual(result, { changed: true, reason: 'migrated' });
  for (const value of ['not-json', '{}', '{"changed":false,"reason":"migrated"}', '{"changed":true,"reason":"unknown"}']) {
    await assert.rejects(maintainInstalledStartup({ ...options, runPowerShell: async () => value }), error => error.code === 'CONNECTION_STARTUP_MAINTENANCE_FAILED' && !error.message.includes(value));
  }
  await assert.rejects(maintainInstalledStartup({ ...options, runPowerShell: async () => { throw new Error('private command'); } }), error => error.code === 'CONNECTION_STARTUP_MAINTENANCE_FAILED' && !error.message.includes('private command'));
});

test('native install maintenance preserves registry ownership, approval bytes and current-profile arguments', { skip: process.platform !== 'win32' ? 'Windows registry and native argv parser required' : false }, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'blackice-startup-maintenance-'));
  const registryRoot = 'Software\\BLACKICE\\StartupMaintenanceTests\\' + randomUUID();
  const enabled = [2, 0, 0, 0, 11, 22, 33, 44, 55, 66, 77, 88];
  const changedApproval = [2, 0, 0, 0, 88, 77, 66, 55, 44, 33, 22, 11];
  const scenarios = [
    { label: 'enabled legacy entry migrates once and preserves approval bytes', expected: 'migrated', repeat: true },
    { label: 'missing approval remains absent after migration', approval: null, expected: 'migrated' },
    { label: 'zero-code enabled approval is preserved byte for byte', approval: Array(12).fill(0), expected: 'migrated' },
    { label: 'disabled startup choice is preserved', approval: [3, ...Array(11).fill(0)], expected: 'approval-disabled' },
    { label: 'unknown approval code is preserved', approval: [6, ...Array(11).fill(0)], expected: 'approval-unknown' },
    { label: 'short approval bytes are preserved', approval: [2, 0, 0, 0], expected: 'approval-unknown' },
    { label: 'wrong approval value kind is preserved', approval: 'enabled', expected: 'approval-unknown' },
    { label: 'absent startup entry is not created', absent: true, expected: 'entry-absent' },
    { label: 'expand-string startup entry is preserved', kind: 'ExpandString', expected: 'command-unrecognized' },
    { label: 'same executable with different profile is preserved', mode: 'profile', expected: 'different-command' },
    { label: 'additional arbitrary launch arguments are preserved', mode: 'extra', expected: 'different-command' },
    { label: 'different lifecycle mode is preserved', mode: 'headless', expected: 'different-command' },
    { label: 'unrecognized missing executable is preserved', mode: 'unrecognized', expected: 'different-command' },
    { label: 'still-existing legacy installation is preserved', oldExists: true, expected: 'legacy-install-exists' },
    { label: 'access-denied path inspection preserves the existing command', oldExists: true, readError: true, expected: 'read-failed' },
    { label: 'directory at legacy executable path is preserved', oldDirectory: true, expected: 'legacy-install-exists' },
    { label: 'missing current executable prevents migration', targetAbsent: true, expected: 'current-install-unavailable' },
    { label: 'already-current command is unchanged', mode: 'current', expected: 'already-current' },
    { label: 'a concurrently changed command is preserved by the recheck', race: 'command', expected: 'state-changed' },
    { label: 'concurrently changed approval bytes are preserved by the recheck', race: 'approval', expected: 'state-changed' },
  ];
  try {
    const cases = [];
    for (const [index, scenario] of scenarios.entries()) {
      const appData = path.join(directory, String(index), 'Local');
      const target = path.win32.join(appData, 'Programs', 'BLACKICE', 'BLACKICE.exe');
      const legacyPath = path.win32.join(appData, 'Packages', 'OpenAI.Codex_2p2nqsd0c76g0', 'LocalCache', 'Local', 'Programs', 'BLACKICE', 'BLACKICE.exe');
      const spec = { ...startupLoginSpec({ executable: target, profileDir: path.join(directory, 'Profile With Spaces') }), legacyPath };
      if (!scenario.targetAbsent) { await fs.mkdir(path.dirname(target), { recursive: true }); await fs.writeFile(target, 'fixture'); }
      if (scenario.oldExists) { await fs.mkdir(path.dirname(legacyPath), { recursive: true }); await fs.writeFile(legacyPath, 'fixture'); }
      if (scenario.oldDirectory) await fs.mkdir(legacyPath, { recursive: true });
      let oldArgs = spec.args, oldExe = legacyPath;
      if (scenario.mode === 'profile') oldArgs = ['--background', '--profile-dir', path.join(directory, 'Other Profile')];
      if (scenario.mode === 'extra') oldArgs = [...spec.args, '--quit'];
      if (scenario.mode === 'headless') oldArgs = ['--headless', ...spec.args.slice(1)];
      if (scenario.mode === 'unrecognized') oldExe = path.join(directory, 'Another Installation', 'BLACKICE.exe');
      if (scenario.mode === 'current') oldExe = target;
      const command = quoteCommand(oldExe, oldArgs);
      const input = { ...spec, command: quoteCommand(spec.path, spec.args), runKey: registryRoot + '\\' + index + '\\Run', approvalKey: registryRoot + '\\' + index + '\\Approval' };
      assert.ok(input.runKey.startsWith(registryRoot + '\\')); assert.ok(input.approvalKey.startsWith(registryRoot + '\\'));
      cases.push({ ...scenario, input, command, approval: Object.hasOwn(scenario, 'approval') ? scenario.approval : enabled, kind: scenario.kind || 'String', raceCommand: quoteCommand(legacyPath, [...spec.args, '--quit']), changedApproval });
    }
    // Instrument only the pause before the production recheck to simulate a
    // concurrent writer deterministically. The production helper has no hook.
    const raceInjection = String.raw`
    if ($case.race -eq 'command') {
      $change = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($inputSpec.runKey, $true)
      try { $change.SetValue($inputSpec.name, [string]$case.raceCommand, [Microsoft.Win32.RegistryValueKind]::String) } finally { $change.Dispose() }
    } elseif ($case.race -eq 'approval') {
      $change = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($inputSpec.approvalKey, $true)
      try { $change.SetValue($inputSpec.name, [byte[]]$case.changedApproval, [Microsoft.Win32.RegistryValueKind]::Binary) } finally { $change.Dispose() }
    }
`;
    const body = installedStartupMaintenanceScript(cases[0].input, { runKey: cases[0].input.runKey, approvalKey: cases[0].input.approvalKey })
      .replace(STARTUP_COMMANDLINE_NATIVE, '')
      .replace('    $item = Get-Item', "    if ($case.readError) { throw [UnauthorizedAccessException]::new('Fixture access denied.') }\n    $item = Get-Item")
      .replace(/^\$inputSpec = .+$/m, '$inputSpec = $case.input')
      .replace('    # Re-read immediately before writing;', raceInjection + '    # Re-read immediately before writing;');
    const script = String.raw`
$ErrorActionPreference = 'Stop'
$fixture = ${psValue({ root: registryRoot, cases })}
${STARTUP_COMMANDLINE_NATIVE}
function Invoke-FixtureMaintenance {
${body}
}
$reports = @()
try {
  foreach ($case in $fixture.cases) {
    $run = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($case.input.runKey)
    $approved = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($case.input.approvalKey)
    try {
      $run.SetValue('OtherApplication', 'unrelated command', [Microsoft.Win32.RegistryValueKind]::String)
      $run.SetValue('BLACKICE-other-profile', 'another profile command', [Microsoft.Win32.RegistryValueKind]::String)
      $approved.SetValue('BLACKICE-other-profile', [byte[]]@(3,0,0,0,0,0,0,0,0,0,0,0), [Microsoft.Win32.RegistryValueKind]::Binary)
      if (-not $case.absent) { $run.SetValue($case.input.name, [string]$case.command, [Enum]::Parse([Microsoft.Win32.RegistryValueKind], [string]$case.kind)) }
      if ($null -ne $case.approval) {
        if ($case.approval -is [string]) { $approved.SetValue($case.input.name, [string]$case.approval, [Microsoft.Win32.RegistryValueKind]::String) }
        else { $approved.SetValue($case.input.name, [byte[]]$case.approval, [Microsoft.Win32.RegistryValueKind]::Binary) }
      }
    } finally { $run.Dispose(); $approved.Dispose() }
    try { $result = Invoke-FixtureMaintenance | ConvertFrom-Json }
    catch [UnauthorizedAccessException] { $result = @{ changed = $false; reason = 'read-failed' } }
    $second = $null
    if ($case.repeat) { $second = Invoke-FixtureMaintenance | ConvertFrom-Json }
    $run = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($case.input.runKey, $false)
    $approved = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($case.input.approvalKey, $false)
    try {
      $entryExists = $run.GetValueNames() -contains $case.input.name
      $approvalExists = $approved.GetValueNames() -contains $case.input.name
      $approvalKind = $null; $approvalValue = $null; $kind = $null; $command = $null
      if ($entryExists) { $kind = [string]$run.GetValueKind($case.input.name); $command = $run.GetValue($case.input.name, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames) }
      if ($approvalExists) {
        $approvalKind = [string]$approved.GetValueKind($case.input.name)
        $approvalValue = $approved.GetValue($case.input.name, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
        if ($approvalValue -is [byte[]]) { $approvalValue = [Convert]::ToBase64String($approvalValue) }
      }
      $reports += @{ label = $case.label; result = $result; second = $second; entryExists = $entryExists; kind = $kind; command = $command; approvalExists = $approvalExists; approvalKind = $approvalKind; approvalValue = $approvalValue; unrelated = $run.GetValue('OtherApplication'); otherProfile = $run.GetValue('BLACKICE-other-profile'); otherApproval = [Convert]::ToBase64String($approved.GetValue('BLACKICE-other-profile')) }
    } finally { $run.Dispose(); $approved.Dispose() }
  }
  $reports | ConvertTo-Json -Compress -Depth 12
} finally { [Microsoft.Win32.Registry]::CurrentUser.DeleteSubKeyTree($fixture.root, $false) }
`;
    const file = path.join(directory, 'native-fixtures.ps1');
    await fs.writeFile(file, script, 'utf8');
    const loader = '& ([scriptblock]::Create([IO.File]::ReadAllText((' + psValue(file) + '))))';
    const powershell = path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const { stdout } = await promisify(execFile)(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', Buffer.from(loader, 'utf16le').toString('base64')], { windowsHide: true, timeout: 60000, maxBuffer: 1024 * 1024, encoding: 'utf8' });
    const reports = JSON.parse(stdout);
    assert.equal(reports.length, cases.length);
    for (const [index, current] of cases.entries()) {
      await t.test(current.label, () => {
        const report = reports[index];
        assert.equal(report.label, current.label);
        assert.deepEqual(report.result, { changed: current.expected === 'migrated', reason: current.expected });
        if (current.repeat) assert.deepEqual(report.second, { changed: false, reason: 'already-current' });
        assert.equal(report.entryExists, !current.absent);
        assert.equal(report.kind, current.absent ? null : current.kind);
        assert.equal(report.command, current.absent ? null : current.expected === 'migrated' ? current.input.command : current.race === 'command' ? current.raceCommand : current.command);
        const expectedApproval = current.race === 'approval' ? current.changedApproval : current.approval;
        assert.equal(report.approvalExists, expectedApproval !== null);
        assert.equal(report.approvalKind, expectedApproval === null ? null : typeof expectedApproval === 'string' ? 'String' : 'Binary');
        assert.equal(report.approvalValue, expectedApproval === null ? null : typeof expectedApproval === 'string' ? expectedApproval : Buffer.from(expectedApproval).toString('base64'));
        assert.equal(report.unrelated, 'unrelated command');
        assert.equal(report.otherProfile, 'another profile command');
        assert.equal(report.otherApproval, Buffer.from([3, ...Array(11).fill(0)]).toString('base64'));
      });
    }
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test('packaged updated launch invokes install maintenance without involving normal startup inspections', async () => {
  const main = await fs.readFile(new URL('../desktop/main.mjs', import.meta.url), 'utf8');
  assert.match(main, /if \(process\.platform === 'win32' && app\.isPackaged && process\.argv\.includes\('--updated'\)\)/);
  assert.match(main, /await maintainInstalledStartup\(\{ executable: process\.execPath, profileDir: app\.getPath\('userData'\), packaged: app\.isPackaged \}\)/);
  assert.match(main, /install_maintenance_failed/);
});
