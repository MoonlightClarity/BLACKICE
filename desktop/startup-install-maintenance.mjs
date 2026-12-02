import path from 'node:path';
import { quoteWindowsArgument } from '../lib/desktop-hard-restart.mjs';
import { startupLoginSpec, runStartupPowerShell, STARTUP_COMMANDLINE_NATIVE } from './connection-startup.mjs';

const RUN_KEY = 'Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const APPROVAL_KEY = 'Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run';
const psValue = value => '[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String(\'' + Buffer.from(JSON.stringify(value)).toString('base64') + '\')) | ConvertFrom-Json';
const skipped = reason => ({ changed: false, reason });
const failure = () => Object.assign(new Error('BLACKICE could not verify its startup installation maintenance. Existing startup approval settings were not changed.'), { code: 'CONNECTION_STARTUP_MAINTENANCE_FAILED' });
const reasons = new Set(['migrated', 'entry-absent', 'approval-disabled', 'approval-unknown', 'command-unrecognized', 'already-current', 'different-command', 'legacy-install-exists', 'current-install-unavailable', 'state-changed']);

/** The optional registry paths isolate native tests; the installed entry point
 * always uses the fixed Windows startup keys. No other values are written. */
export function installedStartupMaintenanceScript(spec, { runKey = RUN_KEY, approvalKey = APPROVAL_KEY } = {}) {
  const input = { ...spec, command: [spec.path, ...spec.args].map(quoteWindowsArgument).join(' '), runKey, approvalKey };
  return String.raw`
$ErrorActionPreference = 'Stop'
$inputSpec = ${psValue(input)}
${STARTUP_COMMANDLINE_NATIVE}
function Read-BlackiceStartupEntry {
  $run = $null; $approved = $null
  $value = [ordered]@{ entryExists = $false; kind = $null; command = $null; approvalExists = $false; approvalKind = $null; approvalBytes = $null; approval = 'enabled' }
  try {
    $run = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($inputSpec.runKey, $false)
    if ($null -ne $run -and $run.GetValueNames() -contains $inputSpec.name) {
      $value.entryExists = $true
      $value.kind = [string]$run.GetValueKind($inputSpec.name)
      $raw = $run.GetValue($inputSpec.name, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
      if ($value.kind -eq 'String' -and $raw -is [string]) { $value.command = $raw }
    }
    $approved = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($inputSpec.approvalKey, $false)
    if ($null -ne $approved -and $approved.GetValueNames() -contains $inputSpec.name) {
      $value.approvalExists = $true
      $value.approvalKind = [string]$approved.GetValueKind($inputSpec.name)
      $value.approval = 'unknown'
      $raw = $approved.GetValue($inputSpec.name, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
      if ($value.approvalKind -eq 'Binary' -and $raw -is [byte[]]) {
        $value.approvalBytes = [Convert]::ToBase64String($raw)
        $value.approval = [BlackiceStartupCommandLine]::Approval($raw)
      }
    }
    return $value
  } finally { if ($null -ne $run) { $run.Dispose() }; if ($null -ne $approved) { $approved.Dispose() } }
}
function Get-BlackicePathState([string] $filename) {
  try {
    $item = Get-Item -LiteralPath $filename -Force -ErrorAction Stop
    if ($item.PSIsContainer) { return 'directory' }
    return 'file'
  } catch [System.Management.Automation.ItemNotFoundException] { return 'absent' }
}
function Invoke-BlackiceStartupMaintenance {
  $before = Read-BlackiceStartupEntry
  if (-not $before.entryExists) { return @{ changed = $false; reason = 'entry-absent' } }
  if ($before.approval -eq 'disabled') { return @{ changed = $false; reason = 'approval-disabled' } }
  if ($before.approval -ne 'enabled') { return @{ changed = $false; reason = 'approval-unknown' } }
  if ($before.kind -ne 'String' -or [string]::IsNullOrWhiteSpace($before.command)) { return @{ changed = $false; reason = 'command-unrecognized' } }
  if ([BlackiceStartupCommandLine]::Matches($before.command, $inputSpec.path, [string[]]$inputSpec.args)) { return @{ changed = $false; reason = 'already-current' } }
  if (-not [BlackiceStartupCommandLine]::Matches($before.command, $inputSpec.legacyPath, [string[]]$inputSpec.args)) { return @{ changed = $false; reason = 'different-command' } }
  if ((Get-BlackicePathState $inputSpec.legacyPath) -ne 'absent') { return @{ changed = $false; reason = 'legacy-install-exists' } }
  if ((Get-BlackicePathState $inputSpec.path) -ne 'file') { return @{ changed = $false; reason = 'current-install-unavailable' } }
  $snapshot = $before | ConvertTo-Json -Compress
  $writable = $null
  try {
    $writable = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($inputSpec.runKey, $true)
    if ($null -eq $writable) { return @{ changed = $false; reason = 'state-changed' } }
    # Re-read immediately before writing; no approval setter or key creation.
    $recheck = Read-BlackiceStartupEntry
    if (($recheck | ConvertTo-Json -Compress) -cne $snapshot -or (Get-BlackicePathState $inputSpec.legacyPath) -ne 'absent' -or (Get-BlackicePathState $inputSpec.path) -ne 'file') { return @{ changed = $false; reason = 'state-changed' } }
    $writable.SetValue($inputSpec.name, [string]$inputSpec.command, [Microsoft.Win32.RegistryValueKind]::String)
    $writable.Flush()
  } finally { if ($null -ne $writable) { $writable.Dispose() } }
  $after = Read-BlackiceStartupEntry
  if (-not $after.entryExists -or $after.kind -ne 'String' -or -not [BlackiceStartupCommandLine]::Matches($after.command, $inputSpec.path, [string[]]$inputSpec.args) -or $after.approvalExists -ne $before.approvalExists -or $after.approvalKind -cne $before.approvalKind -or $after.approvalBytes -cne $before.approvalBytes -or (Get-BlackicePathState $inputSpec.path) -ne 'file') { throw 'Startup maintenance readback did not match.' }
  return @{ changed = $true; reason = 'migrated' }
}
Invoke-BlackiceStartupMaintenance | ConvertTo-Json -Compress
`;
}

/** Install maintenance only: never called by status/inspect or normal setup.
 * The former Codex-package-local path is the sole recognized migration source. */
export async function maintainInstalledStartup({ platform = process.platform, packaged = true, executable = process.execPath, profileDir, localAppData = process.env.LOCALAPPDATA, runPowerShell = runStartupPowerShell } = {}) {
  if (platform !== 'win32') return skipped('unsupported');
  if (!packaged) return skipped('not-packaged');
  if (typeof localAppData !== 'string' || !/^[a-z]:[\\/]/i.test(localAppData) || /[\x00-\x1f\x7f"]/.test(localAppData)) return skipped('install-location-unavailable');
  const canonical = path.win32.join(localAppData, 'Programs', 'BLACKICE', 'BLACKICE.exe');
  const spec = startupLoginSpec({ executable, profileDir, packaged: true });
  if (spec.path.toLowerCase() !== canonical.toLowerCase()) return skipped('not-canonical-install');
  const legacyPath = path.win32.join(localAppData, 'Packages', 'OpenAI.Codex_2p2nqsd0c76g0', 'LocalCache', 'Local', 'Programs', 'BLACKICE', 'BLACKICE.exe');
  try {
    const result = JSON.parse(await runPowerShell(installedStartupMaintenanceScript({ ...spec, legacyPath }), { mutation: true }));
    if (!result || !reasons.has(result.reason) || result.changed !== (result.reason === 'migrated')) throw failure();
    return { changed: result.changed, reason: result.reason };
  } catch { throw failure(); }
}
