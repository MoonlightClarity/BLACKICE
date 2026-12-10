# Standalone, evidence-bound recovery for a Windows BLACKICE upgrade.
# This file MUST live outside the application installation that the upgrade replaces.
# It never runs an installer, rolls back files, or touches an active Goal.
[CmdletBinding()]
param(
  [Parameter(Mandatory)][ValidateSet('Inspect','Recover')][string]$Mode,
  [Parameter(Mandatory)][string]$StatePath
)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
function File-Sha256([string]$file) {
  # Use the built-in cryptographic implementation rather than the optional
  # PowerShell Get-FileHash command (not reliably present on hosted Windows).
  $algorithm=[Security.Cryptography.SHA256]::Create()
  try {
    $stream=[IO.File]::OpenRead($file)
    try { return ([BitConverter]::ToString($algorithm.ComputeHash($stream))).Replace('-','').ToLowerInvariant() }
    finally { $stream.Dispose() }
  } finally { $algorithm.Dispose() }
}

# Normalize existing Win32 short (8.3) and long paths before identity checks.
# Matching only raw strings can miss a running installer or duplicate a desktop.
Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class BlackiceUpgradeRecoveryLongPath {
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
  private static extern uint GetLongPathNameW(string input,StringBuilder output,uint capacity);
  public static string Expand(string input) {
    var absolute=System.IO.Path.GetFullPath(input);
    var buffer=new StringBuilder(32768);
    uint length=GetLongPathNameW(absolute,buffer,(uint)buffer.Capacity);
    if(length==0 || length>=buffer.Capacity) throw new InvalidOperationException("Cannot resolve executable identity.");
    return buffer.ToString().TrimEnd('\\');
  }
}
"@ -ErrorAction Stop
function Same-InstalledPath([string]$a,[string]$b) {
  if (!$a -or !$b) { return $false }
  try {
    $left=[BlackiceUpgradeRecoveryLongPath]::Expand($a)
    $right=[BlackiceUpgradeRecoveryLongPath]::Expand($b)
    return [string]::Equals($left,$right,[StringComparison]::OrdinalIgnoreCase)
  } catch { return $false }
}

function Valid-Sha([string]$value) { return $value -cmatch '^[a-f0-9]{64}$' }
function Full-Local([string]$value) {
  if (!$value -or $value -cnotmatch '^[A-Za-z]:\\[^\\]' -or $value.Contains('/')) { throw 'UPGRADE_RECOVERY_INVALID_LOCAL_PATH' }
  $p=[IO.Path]::GetFullPath($value).TrimEnd([char]92)
  if ($p.Length -le 3) { throw 'UPGRADE_RECOVERY_ROOT_FORBIDDEN' }
  return $p
}
function Read-Record([string]$file) {
  if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw 'UPGRADE_RECOVERY_STATE_MISSING' }
  return (Get-Content -LiteralPath $file -Raw -Encoding UTF8 | ConvertFrom-Json)
}
function Save-Record([string]$file,$record) {
  $temp=$file+'.'+[guid]::NewGuid().ToString('N')+'.tmp'
  try {
    [IO.File]::WriteAllText($temp,($record|ConvertTo-Json -Depth 9)+[Environment]::NewLine,[Text.UTF8Encoding]::new($false))
    Move-Item -LiteralPath $temp -Destination $file -Force
  } finally { if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp -Force } }
}
function Installed-Candidate($session) {
  $exe=Join-Path $session.installRoot 'BLACKICE.exe'
  $package=Join-Path $session.installRoot 'resources\app\package.json'
  $uninstall=Join-Path $session.installRoot 'Uninstall BLACKICE.exe'
  if (!(Test-Path -LiteralPath $exe -PathType Leaf) -or !(Test-Path -LiteralPath $package -PathType Leaf) -or
      !(Test-Path -LiteralPath $uninstall -PathType Leaf)) { return @{ready=$false;reason='candidate-files-incomplete'} }
  $stage='installed-version'
  try {
    $current=(Get-Content -LiteralPath $package -Raw -Encoding UTF8 | ConvertFrom-Json).version
    if ($current -cne $session.expectedVersion) { return @{ready=$false;reason='installed-version-differs'} }
    $stage='executable-version'
    $binary=(Get-Item -LiteralPath $exe).VersionInfo.ProductVersion
    if ($binary -cnotmatch ('^'+[regex]::Escape($session.expectedVersion)+'(?:\.0)?$')) {
      return @{ready=$false;reason='executable-version-differs'}
    }
    $stage='executable-hash'
    $hash=(File-Sha256 $exe)
    if ($hash -cne $session.expectedExecutableSha256) { return @{ready=$false;reason='executable-hash-differs'} }
    $stage='runtime-manifest'
    if ($session.runtimeManifestSha256) {
      $runtimeRoot=Join-Path $session.installRoot 'resources\llama.cpp'
      $runtime=Join-Path $runtimeRoot 'manifest.json'
      if (!(Test-Path -LiteralPath $runtime -PathType Leaf)) { return @{ready=$false;reason='runtime-manifest-missing'} }
      if ((File-Sha256 $runtime) -cne $session.runtimeManifestSha256) {
        return @{ready=$false;reason='runtime-manifest-differs'}
      }
      # Production runtime manifests bind the shipped DLL/executable bytes.
      # Verify every listed file as well as the manifest before relaunching.
      $stage='runtime-record'
      $runtimeRecord=Get-Content -LiteralPath $runtime -Raw -Encoding UTF8|ConvertFrom-Json
      if ($runtimeRecord.PSObject.Properties['files'] -and @($runtimeRecord.files).Count -gt 0) {
        $items=@($runtimeRecord.files)
        if ($items.Count -gt 200) { return @{ready=$false;reason='runtime-inventory-unbounded'} }
        $seen=@{}
        $stage='runtime-file-inventory'
        foreach($entry in $items) {
          $relative=[string]$entry.path
          if ($relative -notmatch '^(?:LICENSE|(?:cpu|vulkan|patches)/[A-Za-z0-9][A-Za-z0-9._-]*)$' -or
              $seen.ContainsKey($relative.ToLowerInvariant()) -or $entry.sha256 -cnotmatch '^[a-f0-9]{64}$') {
            return @{ready=$false;reason='runtime-inventory-invalid'}
          }
          $seen[$relative.ToLowerInvariant()]=$true
          $target=Join-Path $runtimeRoot ($relative.Replace('/',[char]92))
          if (!(Test-Path -LiteralPath $target -PathType Leaf) -or (Get-Item -LiteralPath $target).Length -ne [long]$entry.size -or
              (File-Sha256 $target) -cne $entry.sha256) {
            return @{ready=$false;reason='runtime-file-mismatch'}
          }
        }
      }
    }
    $stage='profile-state'
    if (!(Test-Path -LiteralPath (Join-Path $session.profileRoot 'data\conversation-state.json') -PathType Leaf)) {
      return @{ready=$false;reason='profile-state-missing'}
    }
    return @{ready=$true;reason='verified-candidate';exe=$exe}
  } catch {
    # Do not disclose exception messages or private paths in diagnostics.
    # Stage and exception type allow platform-specific failures to be reproduced.
    return @{ready=$false;reason='installed-read-error';stage=$stage;errorClass=$_.Exception.GetType().Name}
  }
}
function Main-Processes([string]$exe) {
  $rows=@(Get-CimInstance Win32_Process -ErrorAction Stop | Where-Object {
    $_.ExecutablePath -and (Same-InstalledPath $_.ExecutablePath $exe) -and
    $_.CommandLine -notmatch '--type=' -and $_.CommandLine -notmatch '\.mjs'
  })
  return @($rows)
}
function Installer-Active($session) {
  $processes=@(Get-CimInstance Win32_Process -ErrorAction Stop)
  foreach($p in $processes) {
    if ($p.ExecutablePath -and (Same-InstalledPath $p.ExecutablePath $session.setupPath)) { return $true }
    if ($session.setupPid -and $p.ProcessId -eq [int]$session.setupPid) {
      $created=$p.CreationDate
      if ($created -and ([datetime]$created).ToUniversalTime() -ge [datetime]$session.startedAt) { return $true }
    }
  }
  return $false
}
function Ready-Desktop($session) {
  $marker=Join-Path $session.profileRoot 'desktop-runtime.json'
  if (!(Test-Path -LiteralPath $marker -PathType Leaf)) { return $false }
  try {
    $runtime=Read-Record $marker
    $exe=Join-Path $session.installRoot 'BLACKICE.exe'
    if (!$runtime.pid -or !(Same-InstalledPath $runtime.executable $exe) -or $runtime.lifecycle.mode -ne 'window') { return $false }
    $main=@(Main-Processes $exe)
    if (@($main|Where-Object ProcessId -eq $runtime.pid).Count -eq 0) { return $false }
    $uri=[uri]$runtime.url
    if ($uri.Scheme -ne 'http' -or $uri.Host -ne '127.0.0.1' -or $uri.Port -le 0 -or
        $uri.UserInfo -or $uri.AbsolutePath -ne '/') { return $false }
    $root=Invoke-WebRequest -Uri $uri.AbsoluteUri -SessionVariable browserSession -UseBasicParsing -TimeoutSec 4
    if ($root.StatusCode -ne 200) { return $false }
    $status=Invoke-RestMethod -Uri ([uri]::new($uri,'/api/status')) -WebSession $browserSession -TimeoutSec 4
    # The user may minimize the desktop after startup. Require an authenticated
    # window-mode runtime with its exact live process, not foreground visibility.
    return $status.version -ceq $session.expectedVersion -and $status.desktopLifecycle.mode -eq 'window'
  } catch { return $false }
}
function Report($session,[string]$status,[string]$reason,[bool]$launched) {
  return [ordered]@{
    format=1; product='BLACKICE'; classification='external-upgrade-recovery'
    sessionId=$session.sessionId; expectedVersion=$session.expectedVersion; status=$status
    reason=$reason; launchedByRecovery=$launched; checkedAt=(Get-Date).ToUniversalTime().ToString('o')
  }
}
function Retire-Watchdog($session) {
  if ($session.recoveryTaskName) {
    Unregister-ScheduledTask -TaskName $session.recoveryTaskName -Confirm:$false -ErrorAction SilentlyContinue | Out-Null
  }
  if ($session.PSObject.Properties['controllerTaskName'] -and $session.controllerTaskName -match '^BLACKICE-Upgrade-Controller-[0-9a-f]{32}$') {
    Unregister-ScheduledTask -TaskName $session.controllerTaskName -Confirm:$false -ErrorAction SilentlyContinue | Out-Null
  }
}
$stateFile=Full-Local $StatePath
$session=Read-Record $stateFile
if ($session.format -ne 1 -or $session.product -cne 'BLACKICE' -or
    $session.sessionId -notmatch '^[0-9a-f-]{36}$' -or
    $session.expectedVersion -notmatch '^\d+\.\d+\.\d+$' -or
    !(Valid-Sha $session.expectedExecutableSha256)) { throw 'UPGRADE_RECOVERY_STATE_INVALID' }
$session.installRoot=Full-Local $session.installRoot
$session.profileRoot=Full-Local $session.profileRoot
$session.setupPath=Full-Local $session.setupPath
$session.recoveryReportPath=Full-Local $session.recoveryReportPath
if ($session.runtimeManifestSha256 -and !(Valid-Sha $session.runtimeManifestSha256)) { throw 'UPGRADE_RECOVERY_RUNTIME_SHA_INVALID' }
if ($session.recoveryTaskName -and $session.recoveryTaskName -notmatch '^BLACKICE-Upgrade-Recover-[0-9a-f]{32}$') {
  throw 'UPGRADE_RECOVERY_TASK_INVALID'
}
$deadline=[datetime]$session.recoveryDeadlineAt
if ($deadline.Kind -ne 'Utc') { $deadline=$deadline.ToUniversalTime() }
$observed=Installed-Candidate $session
if ($Mode -eq 'Inspect') {
  $main=@()
  if($observed.ready){$main=@(Main-Processes $observed.exe)}
  $ready=if($main.Count){Ready-Desktop $session}else{$false}
  $report=Report $session 'inspected' $observed.reason $false
  $report.candidateVerified=$observed.ready
  if($observed.ContainsKey('stage')){$report.readStage=$observed.stage}
  if($observed.ContainsKey('errorClass')){$report.errorClass=$observed.errorClass}
  $report.runningMainCount=$main.Count
  $report.desktopReady=$ready
  $report | ConvertTo-Json -Depth 6 -Compress
  exit 0
}
# The exclusive handle prevents the primary runner and independent scheduler from
# launching the same candidate concurrently. No setup or rollback can be replayed.
$lock=$stateFile+'.recovery.lock'
$handle=$null
# A one-shot scheduled watchdog MUST NOT give up if the primary controller
# is already verifying startup; otherwise a subsequent controller crash would
# leave no recovery path. Wait for the exclusive lease to become free.
while (!$handle -and (Get-Date).ToUniversalTime() -lt $deadline) {
  try { $handle=[IO.File]::Open($lock,[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None) }
  catch [System.IO.IOException] { Start-Sleep -Seconds 2 }
}
if (!$handle) {
  $report=Report $session 'blocked' 'recovery-lease-not-acquired' $false
  Save-Record $session.recoveryReportPath $report
  $report|ConvertTo-Json -Compress
  exit 2
}
$launched=$false
try {
  if ($session.phase -in @('complete','rolled-back') -or $session.status -eq 'completed') {
    $report=Report $session 'no-action' 'upgrade-session-already-settled' $false
    Save-Record $session.recoveryReportPath $report
    Retire-Watchdog $session
    $report|ConvertTo-Json -Compress
    exit 0
  }
  if ($session.phase -notin @('installing','verifying','launching','recovering')) {
    throw 'UPGRADE_RECOVERY_UNAUTHORIZED_PHASE'
  }
  $reason='candidate-not-yet-verified'
  while ((Get-Date).ToUniversalTime() -lt $deadline) {
    if (Installer-Active $session) { $reason='installer-still-active'; Start-Sleep -Seconds 3; continue }
    $first=Installed-Candidate $session
    if (!$first.ready) { $reason=$first.reason; Start-Sleep -Seconds 3; continue }
    Start-Sleep -Seconds 2
    if (Installer-Active $session) { $reason='installer-resumed'; continue }
    $second=Installed-Candidate $session
    if (!$second.ready) { $reason=$second.reason; continue }
    $main=@(Main-Processes $second.exe)
    if (!$main.Count -and !$launched) {
      Start-Process -FilePath $second.exe -WorkingDirectory $session.installRoot | Out-Null
      $launched=$true
      $reason='launched-awaiting-desktop-readiness'
    }
    if (Ready-Desktop $session) {
      $report=Report $session 'recovered' 'verified-desktop-mode-and-authenticated-status' $launched
      Save-Record $session.recoveryReportPath $report
      Retire-Watchdog $session
      $report | ConvertTo-Json -Compress
      exit 0
    }
    $reason='desktop-not-ready'
    Start-Sleep -Seconds 3
  }
  $report=Report $session 'blocked' $reason $launched
  Save-Record $session.recoveryReportPath $report
  $report|ConvertTo-Json -Compress
  exit 2
} catch {
  $report=Report $session 'failed' ([string]$_.Exception.Message -replace '[^a-zA-Z0-9_.-]','_') $launched
  Save-Record $session.recoveryReportPath $report
  $report |ConvertTo-Json -Compress
  exit 1
} finally { if ($handle) { $handle.Dispose() } }
