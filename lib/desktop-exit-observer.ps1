param([Parameter(Mandatory=$true)][string]$SessionDirectory)
$ErrorActionPreference = 'Stop'
$encoding = [Text.UTF8Encoding]::new($false)

function Write-Record([string]$Path, $Record) {
    $temporary = $Path + '.' + [Guid]::NewGuid().ToString('N') + '.tmp'
    try {
        $bytes = $encoding.GetBytes(($Record | ConvertTo-Json) + [Environment]::NewLine)
        $stream = [IO.File]::Open($temporary, 'CreateNew', 'Write', 'None')
        try { $stream.Write($bytes, 0, $bytes.Length); $stream.Flush($true) } finally { $stream.Dispose() }
        try { [IO.File]::Move($temporary, $Path) }
        catch [IO.IOException] {
            if (-not [IO.File]::Exists($Path)) { throw }
            [IO.File]::Replace($temporary, $Path, [System.Management.Automation.Language.NullString]::Value)
        }
    } finally { [IO.File]::Delete($temporary) }
}

$target = $null
try {
    $marker = [IO.File]::ReadAllText((Join-Path $SessionDirectory 'started.json')) | ConvertFrom-Json
    $target = [Diagnostics.Process]::GetProcessById([int]$marker.pid)
    # Open and retain this process object's real handle before checking identity or waiting.
    $null = $target.Handle
    $created = $target.StartTime.ToUniversalTime()
    $sessionStart = [DateTimeOffset]::Parse($marker.startedAt).UtcDateTime
    if ($created -ge $sessionStart.AddMilliseconds(1)) { throw 'The PID belongs to a later process.' }
    Write-Record (Join-Path $SessionDirectory 'watching.json') ([ordered]@{
        pid = [int]$marker.pid; processStartedAt = $created.ToString('o'); observedAt = [DateTime]::UtcNow.ToString('o')
    })
    $target.WaitForExit()
    # ExitCode is Int32 in .NET; keep every bit of the Windows DWORD, including NTSTATUS codes.
    $code = [BitConverter]::ToUInt32([BitConverter]::GetBytes([int]$target.ExitCode), 0)
    $clean = [IO.File]::Exists((Join-Path $SessionDirectory 'clean.json'))
    $result = [ordered]@{
        schema = 1
        kind = 'desktop_main_exit'
        status = 'observed'
        sessionId = $marker.sessionId
        pid = [int]$marker.pid
        version = $marker.version
        startedAt = $marker.startedAt
        processStartedAt = $created.ToString('o')
        exitedAt = $target.ExitTime.ToUniversalTime().ToString('o')
        cleanShutdownCompleted = $clean
        exitCode = $code
        exitCodeHex = ('0x{0:X8}' -f $code)
    }
    Write-Record (Join-Path $SessionDirectory 'exit.json') $result
    $crashes = [IO.Directory]::GetParent($SessionDirectory).Parent.FullName
    $report = Join-Path $crashes ('main-exit-' + $marker.sessionId + '.json')
    if ($clean -and $code -eq 0) { [IO.File]::Delete($report) }
    else { Write-Record $report $result }
} catch {
    # Startup reconciliation reports unavailable evidence separately from an observed exit.
    Write-Record (Join-Path $SessionDirectory 'observer-error.json') ([ordered]@{
        at = [DateTime]::UtcNow.ToString('o'); reason = 'observer_failed'; errorType = $_.Exception.GetType().Name
    })
    exit 1
} finally {
    if ($null -ne $target) { $target.Dispose() }
}
