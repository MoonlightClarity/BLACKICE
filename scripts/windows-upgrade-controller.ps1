# Windows upgrade controller. Run elevated *outside* the installation being
# replaced. Keeps an independent scheduled recovery task until the desktop is
# verified ready. Never equates an installer exit or version file with success.
[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$SetupPath,
  [Parameter(Mandatory)][string]$ReleaseManifestPath,
  [Parameter(Mandatory)][string]$ExpectedExecutableSha256,
  [Parameter(Mandatory)][string]$PreviousVersion,
  [Parameter(Mandatory)][string]$InstallRoot,
  [Parameter(Mandatory)][string]$ProfileRoot,
  [Parameter(Mandatory)][string]$StateDirectory,
  [ValidateRange(30,900)][int]$SetupTimeoutSeconds=420,
  [ValidateRange(60,1200)][int]$RecoveryDelaySeconds=120,
  [string]$ControllerTaskName=''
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

function Require-Local([string]$p) {
  if (!$p -or $p -cnotmatch '^[A-Za-z]:\\[^\\]' -or $p.Contains('/')) { throw 'UPGRADE_LOCAL_PATH_REQUIRED' }
  return [IO.Path]::GetFullPath($p).TrimEnd([char]92)
}
function Write-State($s) {
  $s.updatedAt=(Get-Date).ToUniversalTime().ToString('o')
  $temp=$stateFile+'.'+[guid]::NewGuid().ToString('N')+'.tmp'
  try {
    [IO.File]::WriteAllText($temp,($s|ConvertTo-Json -Depth 9)+[Environment]::NewLine,[Text.UTF8Encoding]::new($false))
    Move-Item -LiteralPath $temp -Destination $stateFile -Force
  } finally { if(Test-Path -LiteralPath $temp){Remove-Item -LiteralPath $temp -Force} }
}
function Phase([string]$name) {
  $session.phase=$name
  Write-State $session
}
function Current-Version {
  $package=Join-Path $install 'resources\app\package.json'
  if(!(Test-Path -LiteralPath $package -PathType Leaf)){return $null}
  return (Get-Content -LiteralPath $package -Raw -Encoding UTF8|ConvertFrom-Json).version
}
function Owned-Processes {
  $all=@(Get-CimInstance Win32_Process -ErrorAction Stop)
  return @($all|Where-Object { $_.ExecutablePath -and (Same-InstalledPath $_.ExecutablePath (Join-Path $install 'BLACKICE.exe')) })
}
function Stop-Owned {
  $exe=Join-Path $install 'BLACKICE.exe'
  if (!(Test-Path -LiteralPath $exe -PathType Leaf)) { throw 'UPGRADE_OLD_EXECUTABLE_MISSING' }
  # Use the application's existing quit protocol before any forced teardown.
  $quit=Start-Process -FilePath $exe -ArgumentList '--quit' -PassThru -WindowStyle Hidden
  $null=$quit.WaitForExit(20000)
  for($i=0;$i -lt 16;$i++) {
    if(@(Owned-Processes).Count -eq 0){return}
    Start-Sleep -Seconds 2
  }
  # Only installation-owned child processes can be stopped; never by name alone.
  foreach($item in @(Owned-Processes|Sort-Object @{Expression={if($_.CommandLine -match '--type='){0}else{1}}})) {
    try{Stop-Process -Id $item.ProcessId -Force -ErrorAction Stop}catch{}
  }
  for($i=0;$i -lt 10;$i++) {
    if(@(Owned-Processes).Count -eq 0){return}
    Start-Sleep -Seconds 2
  }
  throw 'UPGRADE_OLD_PROCESSES_REMAIN'
}
function Backup-Profile {
  $root=Join-Path $directory 'profile-backup'
  if(Test-Path -LiteralPath $root){throw 'UPGRADE_PROFILE_BACKUP_EXISTS'}
  New-Item -ItemType Directory -Path (Join-Path $root 'data') -Force|Out-Null
  foreach($file in @('conversation-state.json','conversation-state.json.bak','browser-tabs.json','providers.json','runtime-settings.json','workflows.json','run-state.sqlite','run-state.sqlite-wal','run-state.sqlite-shm')) {
    $from=Join-Path $profile ('data\'+$file)
    if(Test-Path -LiteralPath $from -PathType Leaf){Copy-Item -LiteralPath $from -Destination (Join-Path $root ('data\'+$file)) -ErrorAction Stop}
  }
  foreach($folder in @('conversations','provider-threads','skill-edits','instructions','identity','inbox')) {
    $from=Join-Path $profile ('data\'+$folder)
    if(Test-Path -LiteralPath $from -PathType Container){Copy-Item -LiteralPath $from -Destination (Join-Path $root 'data') -Recurse -ErrorAction Stop}
  }
  $sentinel=Join-Path $root 'data\conversation-state.json'
  if(!(Test-Path -LiteralPath $sentinel -PathType Leaf) -or (Get-Item $sentinel).Length -eq 0){throw 'UPGRADE_PROFILE_BACKUP_MISSING_CONVERSATIONS'}
  return $root
}
$setup=Require-Local $SetupPath
$manifestFile=Require-Local $ReleaseManifestPath
$install=Require-Local $InstallRoot
$profile=Require-Local $ProfileRoot
$directory=Require-Local $StateDirectory
if($directory.StartsWith($install+'\',[StringComparison]::OrdinalIgnoreCase) -or
   $setup.StartsWith($install+'\',[StringComparison]::OrdinalIgnoreCase)) {
  throw 'UPGRADE_CONTROLLER_MUST_LIVE_OUTSIDE_APP'
}
if($ControllerTaskName -and $ControllerTaskName -notmatch '^BLACKICE-Upgrade-Controller-[0-9a-f]{32}$') { throw 'UPGRADE_CONTROLLER_TASK_ID_INVALID' }
if($PreviousVersion -notmatch '^\d+\.\d+\.\d+$' -or $ExpectedExecutableSha256 -cnotmatch '^[a-f0-9]{64}$') {
  throw 'UPGRADE_CONTROLLER_EXPECTED_IDENTITY_INVALID'
}
if(!(Test-Path -LiteralPath $setup -PathType Leaf) -or !(Test-Path -LiteralPath $manifestFile -PathType Leaf)) {
  throw 'UPGRADE_SETUP_OR_MANIFEST_MISSING'
}
if(!(Test-Path -LiteralPath (Join-Path $profile 'data\conversation-state.json') -PathType Leaf)) {
  throw 'UPGRADE_PROFILE_STATE_MISSING'
}
$manifest=Get-Content -LiteralPath $manifestFile -Raw -Encoding UTF8|ConvertFrom-Json
$version=[string]$manifest.version
if($manifest.format -ne 1 -or $manifest.product -cne 'BLACKICE' -or $version -notmatch '^\d+\.\d+\.\d+$' -or
   $version -ceq $PreviousVersion -or $manifest.artifact.name -cne [IO.Path]::GetFileName($setup) -or
   $manifest.artifact.sha256 -cne (File-Sha256 $setup) -or
   [long]$manifest.artifact.size -ne (Get-Item $setup).Length) { throw 'UPGRADE_SETUP_MANIFEST_INVALID' }
if((Current-Version) -cne $PreviousVersion){throw 'UPGRADE_PREVIOUS_VERSION_CHANGED'}
$previousExecutableSha256=(File-Sha256 (Join-Path $install 'BLACKICE.exe'))
if(-not ((whoami /groups) -match 'S-1-16-12288')){throw 'UPGRADE_ELEVATED_CONTEXT_REQUIRED'}
$recoverySource=Join-Path $PSScriptRoot 'windows-upgrade-recovery.ps1'
if(!(Test-Path -LiteralPath $recoverySource -PathType Leaf)){throw 'UPGRADE_RECOVERY_SCRIPT_MISSING'}
if(Test-Path -LiteralPath $directory){throw 'UPGRADE_STATE_DIRECTORY_ALREADY_EXISTS'}
New-Item -ItemType Directory -Path $directory -ErrorAction Stop|Out-Null
$sessionId=[guid]::NewGuid().ToString('N')
$stateFile=Join-Path $directory 'upgrade-session.json'
$watchdog=Join-Path $directory 'windows-upgrade-recovery.ps1'
$taskName='BLACKICE-Upgrade-Recover-'+$sessionId
Copy-Item -LiteralPath $recoverySource -Destination $watchdog -ErrorAction Stop
if((File-Sha256 $recoverySource) -ne (File-Sha256 $watchdog)){
  throw 'UPGRADE_WATCHDOG_COPY_INVALID'
}
$session=[ordered]@{
  format=1; product='BLACKICE';sessionId=([guid]::ParseExact($sessionId,'N')).ToString('D')
  expectedVersion=$version;expectedPreviousVersion=$PreviousVersion
  expectedExecutableSha256=$ExpectedExecutableSha256
  previousExecutableSha256=$previousExecutableSha256
  runtimeManifestSha256=$manifest.runtime.manifest.sha256
  setupPath=$setup;setupSha256=$manifest.artifact.sha256;setupPid=$null
  installRoot=$install;profileRoot=$profile;statePath=$stateFile
  recoveryTaskName=$taskName;controllerTaskName=$ControllerTaskName
  recoveryReportPath=(Join-Path $directory 'upgrade-recovery.json')
  startedAt=(Get-Date).ToUniversalTime().ToString('o')
  recoveryDeadlineAt=(Get-Date).ToUniversalTime().AddMinutes(22).ToString('o')
  phase='preflight';status='started';backupDirectory=$null;errorCode=$null
}
Write-State $session
$registered=$false
$installed=$false
$retireTask=$false
$setupStarted=$false
try {
  # The task belongs to Windows, not the BLACKICE process tree. Do not delete
  # it at the start. It is retired ONLY after verified desktop readiness.
  $exe=Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $taskArgs='-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File '+[char]34+$watchdog+[char]34+
    ' -Mode Recover -StatePath '+[char]34+$stateFile+[char]34
  $action=New-ScheduledTaskAction -Execute $exe -Argument $taskArgs
  $trigger=New-ScheduledTaskTrigger -Once -At ((Get-Date).AddSeconds($RecoveryDelaySeconds))
  $principal=New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Highest
  $settings=New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Minutes 24) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
  $task=Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -ErrorAction Stop
  if($task.Principal.RunLevel -ne 'Highest'){throw 'UPGRADE_WATCHDOG_NOT_ELEVATED'}
  $registered=$true
  Phase 'prepared'
  Stop-Owned
  Phase 'backing-up'
  $session.backupDirectory=Backup-Profile
  Phase 'installing'
  # Wait only for Setup.exe itself, not its potentially long-lived descendants.
  # If completion is uncertain, NEVER start a second setup or roll back across
  # an installer that could still be changing files.
  $args='/S /currentuser /D='+$install
  $setupProcess=Start-Process -FilePath $setup -ArgumentList $args -PassThru -WindowStyle Hidden
  $setupStarted=$true
  $session.setupPid=$setupProcess.Id
  Write-State $session
  if(!$setupProcess.WaitForExit($SetupTimeoutSeconds*1000)){throw 'UPGRADE_INSTALLER_PROCESS_UNSETTLED'}
  if($setupProcess.ExitCode -ne 0){throw ('UPGRADE_INSTALLER_EXIT_'+$setupProcess.ExitCode)}
  Phase 'verifying'
  $recoveryArgs='-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File '+[char]34+$watchdog+[char]34+
    ' -Mode Recover -StatePath '+[char]34+$stateFile+[char]34
  $recovery=Start-Process -FilePath $exe -ArgumentList $recoveryArgs -PassThru -WindowStyle Hidden
  # Waiting for the recovery process TREE would wait for BLACKICE itself,
  # which is deliberately long-lived. Wait for only the recovery supervisor.
  if(!$recovery.WaitForExit(1260000)){throw 'UPGRADE_RECOVERY_PROCESS_UNSETTLED'}
  if($recovery.ExitCode -ne 0){throw ('UPGRADE_RECOVERY_PENDING_OR_FAILED_'+$recovery.ExitCode)}
  $report=Get-Content -LiteralPath $session.recoveryReportPath -Raw -Encoding UTF8|ConvertFrom-Json
  if($report.status -cne 'recovered' -or $report.expectedVersion -cne $version){throw 'UPGRADE_DESKTOP_NOT_VERIFIED'}
  $session.status='completed'
  Phase 'complete'
  $installed=$true
  $retireTask=$true
} catch {
  $session.errorCode=([string]$_.Exception.Message -replace '[^A-Za-z0-9_.-]','_')
  $session.status='interrupted'
  if(!$setupStarted) {
    # No installer effects are possible yet. If shutdown or backup fails,
    # restore the verified original desktop instead of leaving it closed.
    $session.phase='aborted'
    try {
      $oldExe=Join-Path $install 'BLACKICE.exe'
      $oldHash=(File-Sha256 $oldExe)
      if((Current-Version) -ceq $PreviousVersion -and $oldHash -ceq $session.previousExecutableSha256) {
        $present=@(Owned-Processes|Where-Object{$_.CommandLine -notmatch '--type=' -and $_.CommandLine -notmatch '\.mjs'})
        if(!$present.Count) {
          Start-Process -FilePath $oldExe -WorkingDirectory $install|Out-Null
          Start-Sleep -Seconds 2
          $present=@(Owned-Processes|Where-Object{$_.CommandLine -notmatch '--type=' -and $_.CommandLine -notmatch '\.mjs'})
        }
        if($present.Count) {
          $session.status='aborted-original-running'
          $retireTask=$true
        }
      }
    }catch { $session.originalRecoveryError=$_.Exception.GetType().Name }
  } else {
    # Installation may still be changing files. No retry, automatic rollback,
    # or task retirement; the external watchdog checks exact candidate bytes.
    $session.phase='recovering'
  }
  Write-State $session
  throw
} finally {
  if($retireTask -and $registered){Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue|Out-Null}
  if($retireTask -and $ControllerTaskName){Unregister-ScheduledTask -TaskName $ControllerTaskName -Confirm:$false -ErrorAction SilentlyContinue|Out-Null}
  # On unsettled installation the external watchdog is retained; it can also
  # retire the original controller task after independently verifying recovery.
}
