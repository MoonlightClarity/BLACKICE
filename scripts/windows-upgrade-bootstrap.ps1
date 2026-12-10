# Launch an approved Windows upgrade from a live BLACKICE session. The
# controller and recovery scripts are copied outside the installation BEFORE
# the application shuts down, then an on-demand Windows task runs them.
[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$SetupPath,
  [Parameter(Mandatory)][string]$ReleaseManifestPath,
  [Parameter(Mandatory)][string]$ExpectedExecutableSha256,
  [Parameter(Mandatory)][string]$PreviousVersion,
  [Parameter(Mandatory)][string]$InstallRoot,
  [Parameter(Mandatory)][string]$ProfileRoot,
  [string]$EvidenceRoot=(Join-Path $env:LOCALAPPDATA 'BLACKICE-upgrade-sessions')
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
function Require-Local([string]$p) {
  if(!$p -or $p -cnotmatch '^[A-Za-z]:\\[^\\]' -or $p.Contains('/') -or $p -match '["\r\n]'){throw 'UPGRADE_BOOTSTRAP_LOCAL_PATH_REQUIRED'}
  return [IO.Path]::GetFullPath($p).TrimEnd([char]92)
}
function Safe-Write([string]$path,$value) {
  $temporary=$path+'.'+[guid]::NewGuid().ToString('N')+'.tmp'
  try {
    [IO.File]::WriteAllText($temporary,($value|ConvertTo-Json -Depth 8)+[Environment]::NewLine,[Text.UTF8Encoding]::new($false))
    Move-Item -LiteralPath $temporary -Destination $path -Force
  } finally { if(Test-Path -LiteralPath $temporary){Remove-Item -LiteralPath $temporary -Force} }
}
$setup=Require-Local $SetupPath
$manifestPath=Require-Local $ReleaseManifestPath
$install=Require-Local $InstallRoot
$profile=Require-Local $ProfileRoot
$parent=Require-Local $EvidenceRoot
if($parent.StartsWith($install+'\',[StringComparison]::OrdinalIgnoreCase) -or $setup.StartsWith($install+'\',[StringComparison]::OrdinalIgnoreCase)) {
  throw 'UPGRADE_BOOTSTRAP_MUST_LIVE_OUTSIDE_INSTALL'
}
if($PreviousVersion -notmatch '^\d+\.\d+\.\d+$' -or $ExpectedExecutableSha256 -cnotmatch '^[a-f0-9]{64}$'){
  throw 'UPGRADE_BOOTSTRAP_IDENTITY_INVALID'
}
$pkg=Join-Path $install 'resources\app\package.json'
if(!(Test-Path -LiteralPath $pkg -PathType Leaf) -or
   (Get-Content -LiteralPath $pkg -Raw -Encoding UTF8|ConvertFrom-Json).version -cne $PreviousVersion){
  throw 'UPGRADE_BOOTSTRAP_BASELINE_CHANGED'
}
if(!(Test-Path -LiteralPath (Join-Path $profile 'data\conversation-state.json') -PathType Leaf)){
  throw 'UPGRADE_BOOTSTRAP_PROFILE_MISSING'
}
if(!(Test-Path -LiteralPath $setup -PathType Leaf) -or !(Test-Path -LiteralPath $manifestPath -PathType Leaf)){
  throw 'UPGRADE_BOOTSTRAP_ASSET_MISSING'
}
$manifest=Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8|ConvertFrom-Json
if($manifest.format -ne 1 -or $manifest.product -cne 'BLACKICE' -or $manifest.version -notmatch '^\d+\.\d+\.\d+$' -or
   $manifest.version -ceq $PreviousVersion -or $manifest.artifact.name -cne [IO.Path]::GetFileName($setup) -or
   $manifest.artifact.sha256 -cne (File-Sha256 $setup) -or
   [long]$manifest.artifact.size -ne (Get-Item $setup).Length){
  throw 'UPGRADE_BOOTSTRAP_ASSET_MISMATCH'
}
if(-not ((whoami /groups) -match 'S-1-16-12288')){throw 'UPGRADE_BOOTSTRAP_ELEVATION_REQUIRED'}
$controller=Join-Path $PSScriptRoot 'windows-upgrade-controller.ps1'
$recovery=Join-Path $PSScriptRoot 'windows-upgrade-recovery.ps1'
if(!(Test-Path -LiteralPath $controller -PathType Leaf) -or !(Test-Path -LiteralPath $recovery -PathType Leaf)){
  throw 'UPGRADE_BOOTSTRAP_HELPERS_MISSING'
}
New-Item -ItemType Directory -Force -Path $parent|Out-Null
$lockPath=Join-Path $parent 'bootstrap.lock'
$lock=$null
try{$lock=[IO.File]::Open($lockPath,[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)}
catch{throw 'UPGRADE_BOOTSTRAP_ALREADY_ACTIVE'}
try {
  # Refuse duplicate controllers. This on-demand task has no recurrence or
  # missed scheduled start that could replay an uncertain installation.
  $active=@(Get-ScheduledTask -ErrorAction Stop|Where-Object{
    $_.TaskName -like 'BLACKICE-Upgrade-Controller-*' -or $_.TaskName -like 'BLACKICE-Upgrade-Recover-*'
  })
  if($active.Count){throw 'UPGRADE_BOOTSTRAP_EXISTING_CONTROLLER_OR_RECOVERY_TASK'}
  $id=[guid]::NewGuid().ToString('N')
  $stage=Join-Path $parent ('upgrade-'+$manifest.version+'-'+$id)
  if(Test-Path -LiteralPath $stage){throw 'UPGRADE_BOOTSTRAP_STAGING_EXISTS'}
  New-Item -ItemType Directory -Path $stage|Out-Null
  $externalController=Join-Path $stage 'windows-upgrade-controller.ps1'
  $externalRecovery=Join-Path $stage 'windows-upgrade-recovery.ps1'
  foreach($pair in @(@($controller,$externalController),@($recovery,$externalRecovery))){
    Copy-Item -LiteralPath $pair[0] -Destination $pair[1] -ErrorAction Stop
    if((File-Sha256 $pair[0]) -ne (File-Sha256 $pair[1])){
      throw 'UPGRADE_BOOTSTRAP_COPY_MISMATCH'
    }
  }
  $sessionDir=Join-Path $stage 'session'
  $taskName='BLACKICE-Upgrade-Controller-'+$id
  $exe=Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $q=[string][char]34
  $taskArgs='-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File '+$q+$externalController+$q+
    ' -SetupPath '+$q+$setup+$q+' -ReleaseManifestPath '+$q+$manifestPath+$q+
    ' -ExpectedExecutableSha256 '+$ExpectedExecutableSha256+' -PreviousVersion '+$PreviousVersion+
    ' -InstallRoot '+$q+$install+$q+' -ProfileRoot '+$q+$profile+$q+
    ' -StateDirectory '+$q+$sessionDir+$q+' -ControllerTaskName '+$taskName
  $principal=New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Highest
  $action=New-ScheduledTaskAction -Execute $exe -Argument $taskArgs
  $settings=New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Minutes 45) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
  # Deliberately no time trigger: Start-ScheduledTask is the sole admission.
  $task=Register-ScheduledTask -TaskName $taskName -Action $action -Principal $principal -Settings $settings -ErrorAction Stop
  if($task.Principal.RunLevel -ne 'Highest'){throw 'UPGRADE_BOOTSTRAP_CONTROLLER_NOT_ELEVATED'}
  $record=[ordered]@{format=1;product='BLACKICE';classification='durable-upgrade-bootstrap';phase='registered'
    version=$manifest.version;previousVersion=$PreviousVersion;setupSha256=$manifest.artifact.sha256
    expectedExecutableSha256=$ExpectedExecutableSha256;controllerTaskName=$taskName;sessionDir=$sessionDir
    createdAt=(Get-Date).ToUniversalTime().ToString('o')
  }
  Safe-Write (Join-Path $stage 'bootstrap.json') $record
  try{
    Start-ScheduledTask -TaskName $taskName -ErrorAction Stop
  }catch{
    Unregister-ScheduledTask -TaskName $taskName -Confirm:$false -ErrorAction SilentlyContinue|Out-Null
    throw
  }
  $record.phase='dispatched'
  $record.dispatchedAt=(Get-Date).ToUniversalTime().ToString('o')
  Safe-Write (Join-Path $stage 'bootstrap.json') $record
  [pscustomobject]@{status='dispatched';version=$record.version;controllerTaskName=$taskName;sessionDir=$sessionDir;note='Completion requires an independently verified recovery receipt.'}|ConvertTo-Json -Compress
} finally {
  if($lock){$lock.Dispose()}
}
