[CmdletBinding()]
param(
  [Parameter(Mandatory)][ValidateSet('Inspect','Enable')][string]$Action,
  [string]$BackupRoot,
  [string]$StatePath
)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
. (Join-Path $PSScriptRoot 'idle-interruptions-native.ps1')
function Assert-IdleLocalPath([string]$Path){
  if(!$Path -or ![IO.Path]::IsPathRooted($Path) -or $Path -match '^[\\/]{2}|[\x00-\x1f\x7f"]'){throw 'A local absolute path is required.'}
}
try{
  if($StatePath){Assert-IdleLocalPath $StatePath}
  if($Action -eq 'Inspect'){$result=Read-IdleState $StatePath}
  else{Assert-IdleLocalPath $BackupRoot;Assert-IdleLocalPath $StatePath;$result=Invoke-IdleEnable $BackupRoot $StatePath}
  $result|ConvertTo-Json -Depth 20 -Compress
}catch{
  @{schemaVersion=1;fatal=($Action -eq 'Inspect');failed=$true}|ConvertTo-Json -Compress
}
