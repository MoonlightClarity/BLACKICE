# Runs from the new NSIS installer, before modifying an existing installation.
# Normal desktop shutdown intentionally retains remote access. Updating does not.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$InstallRoot)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'

# Win32 process ExecutablePath may contain an 8.3 short directory name (for
# example RUNNER~1) although the installed path uses the long spelling.
# Compare the actual expanded filesystem paths rather than raw WMI strings.
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class BlackiceUpgradeLongPath {
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern uint GetLongPathNameW(string shortPath, StringBuilder longPath, uint capacity);
  public static string Expand(string input) {
    var absolute = System.IO.Path.GetFullPath(input);
    var buffer = new StringBuilder(32768);
    uint count = GetLongPathNameW(absolute, buffer, (uint)buffer.Capacity);
    if (count == 0 || count >= buffer.Capacity)
      throw new InvalidOperationException("Could not resolve BLACKICE executable identity.");
    return buffer.ToString().TrimEnd('\\');
  }
}
'@

try {
  $root=[IO.Path]::GetFullPath($InstallRoot).TrimEnd([IO.Path]::DirectorySeparatorChar)
  $expected=[IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'Programs\BLACKICE')).TrimEnd([IO.Path]::DirectorySeparatorChar)
  if ($root -ine $expected) { throw 'Only the existing per-user BLACKICE installation can be updated.' }
  $exe=Join-Path $root 'BLACKICE.exe'
  if (!(Test-Path -LiteralPath $exe -PathType Leaf)) { exit 0 }
  $expectedExe=[BlackiceUpgradeLongPath]::Expand($exe)
  function Get-BlackiceProcesses {
    @(Get-CimInstance Win32_Process -Filter "Name='BLACKICE.exe'" -ErrorAction Stop | Where-Object {
      $_.ExecutablePath -and [BlackiceUpgradeLongPath]::Expand($_.ExecutablePath) -ieq $expectedExe
    })
  }
  $observerScript=[regex]::Escape((Join-Path $root 'resources\app\lib\desktop-exit-observer.mjs'))
  function Is-BlackiceExitObserver($p) {
    return [string]$p.CommandLine -match ('(?:^|\s)"?' + $observerScript + '"?\s+--watch-primary(?:\s|$)')
  }
  function Is-BlackiceMain($p) {
    $command=[string]$p.CommandLine
    return !(Is-BlackiceExitObserver $p) -and $command -notmatch '(?i)--type=' -and $command -notmatch '(?i)remote-availability-worker\.mjs' -and $command -notmatch '(?i)(?:^|\s)--quit(?:\s|$)'
  }
  function Is-BlackiceHelper($p) {
    $command=[string]$p.CommandLine
    return $command -match '(?i)--type=(?:crashpad-handler|renderer|gpu-process|utility|zygote)' -or $command -match '(?i)remote-availability-worker\.mjs' -or $command -match '(?i)(?:^|\s)--quit(?:\s|$)'
  }
  $owners=@(Get-BlackiceProcesses | Where-Object { Is-BlackiceMain $_ })
  if ($owners.Count) {
    Start-Process -FilePath $exe -ArgumentList '--quit' -WindowStyle Hidden | Out-Null
    $deadline=(Get-Date).AddSeconds(60)
    do {
      Start-Sleep -Milliseconds 250
      $owners=@(Get-BlackiceProcesses | Where-Object { Is-BlackiceMain $_ })
    } while ($owners.Count -and (Get-Date) -lt $deadline)
    if ($owners.Count) { throw 'BLACKICE declined or did not complete normal shutdown.' }
  }
  # The observer pins the primary process handle and must finish writing its exit code.
  $deadline=(Get-Date).AddSeconds(15)
  while (@(Get-BlackiceProcesses | Where-Object { Is-BlackiceExitObserver $_ }).Count) {
    if ((Get-Date) -ge $deadline) { throw 'The desktop exit observer did not finish.' }
    Start-Sleep -Milliseconds 200
  }
  # Detached availability and Crashpad processes are allowed during normal
  # shutdown. Retire only these exact installation-owned helpers for upgrades.
  $remaining=@(Get-BlackiceProcesses)
  if (@($remaining | Where-Object { !(Is-BlackiceHelper $_) }).Count) {
    throw 'An unrecognized BLACKICE process still uses the installation.'
  }
  foreach ($process in $remaining) {
    if (@(Get-BlackiceProcesses | Where-Object { Is-BlackiceMain $_ }).Count) {
      throw 'BLACKICE was reopened during the update.'
    }
    $current=Get-CimInstance Win32_Process -Filter "ProcessId=$($process.ProcessId)" -ErrorAction SilentlyContinue
    if (!$current -or !$current.ExecutablePath -or [BlackiceUpgradeLongPath]::Expand($current.ExecutablePath) -ine $expectedExe -or $current.CreationDate -ne $process.CreationDate) { continue }
    if (!(Is-BlackiceHelper $current)) { throw 'The helper process identity changed.' }
    Stop-Process -Id $process.ProcessId -Force -ErrorAction Stop
  }
  $deadline=(Get-Date).AddSeconds(15)
  do {
    $remaining=@(Get-BlackiceProcesses)
    if (!$remaining.Count) { exit 0 }
    Start-Sleep -Milliseconds 250
  } while ((Get-Date) -lt $deadline)
  throw 'Old BLACKICE helper processes did not release the installation.'
} catch {
  [Console]::Error.WriteLine('BLACKICE_UPDATE_PROCESS_EXIT_FAILED')
  exit 1
}
