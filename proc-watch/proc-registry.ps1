# Shared registry of processes started by Claude sessions, so any session can see, prune, or kill them.
# Usage:
#   proc-registry.ps1 add -Desc "docs-ui #842" (-ProcId N | -Port N) [-Session s] [-Keep]
#     -Keep: proc-watch will not kill it when its session exits
#   proc-registry.ps1 list                                         -> prunes dead entries, prints table
#   proc-registry.ps1 kill (-Id N | -ProcId N | -Port N | -OlderThanMinutes N)
#   proc-registry.ps1 remove -Id N
param(
    [Parameter(Position = 0, Mandatory)][ValidateSet('add', 'list', 'kill', 'remove')][string]$Cmd,
    [string]$Desc,
    [int]$ProcId,
    [int]$Port,
    [int]$Id,
    [string]$Session = $env:CLAUDE_SESSION_ID,
    [int]$OlderThanMinutes,
    [switch]$Keep
)
$ErrorActionPreference = 'Stop'
$file = Join-Path $HOME '.claude\proc-registry.json'
$mutex = [System.Threading.Mutex]::new($false, 'Global\ClaudeProcRegistry')

function Read-Registry {
    if (-not (Test-Path $file)) { return @() }
    $raw = [IO.File]::ReadAllText($file)
    if ([string]::IsNullOrWhiteSpace($raw)) { return @() }
    @($raw | ConvertFrom-Json)
}
function Save-Registry($items) {
    [IO.File]::WriteAllText($file, (ConvertTo-Json @($items) -Depth 3))
}
# Start time guards against Windows reusing a dead PID for an unrelated process.
function Test-Alive($e) {
    $p = Get-Process -Id $e.ProcId -ErrorAction SilentlyContinue
    $p -and $p.StartTime.Ticks -eq [long]$e.ProcStart
}
function Get-ListenPid([int]$p) {
    (Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1).OwningProcess
}
function Stop-Tree([int]$p) { taskkill /PID $p /T /F *>$null }

if (-not $mutex.WaitOne(10000)) { throw 'Registry lock timeout' }
try {
    $items = @(Read-Registry | Where-Object { Test-Alive $_ })

    switch ($Cmd) {
        'add' {
            if (-not $Desc) { throw '-Desc required' }
            if (-not $ProcId -and $Port) { $ProcId = Get-ListenPid $Port }
            if (-not $ProcId) { throw 'Need -ProcId, or -Port with a listening process' }
            $p = Get-Process -Id $ProcId
            $next = 1 + [int](@($items.Id) + 0 | Measure-Object -Maximum).Maximum
            $items += [pscustomobject]@{
                Id = $next; ProcId = $ProcId; ProcName = $p.ProcessName; ProcStart = $p.StartTime.Ticks
                Port = if ($Port) { $Port } else { $null }; Desc = $Desc; Cwd = (Get-Location).Path
                Session = $Session; Started = (Get-Date).ToString('yyyy-MM-dd HH:mm'); Keep = [bool]$Keep
            }
            "Registered Id $next (pid $ProcId)"
        }
        'list' {
            if ($items) { $items | Format-Table Id, ProcId, Port, Started, Keep, Desc, Session, Cwd -AutoSize | Out-String -Width 300 }
            else { 'No live entries' }
        }
        'kill' {
            $targets = @(if ($Id) { $items | Where-Object Id -eq $Id }
                elseif ($ProcId) { $items | Where-Object ProcId -eq $ProcId }
                elseif ($Port) { $items | Where-Object Port -eq $Port }
                elseif ($OlderThanMinutes) { $items | Where-Object { [datetime]$_.Started -lt (Get-Date).AddMinutes(-$OlderThanMinutes) } }
                else { throw 'Need -Id, -ProcId, -Port, or -OlderThanMinutes' })
            if (-not $targets) { 'No matching entry' }
            foreach ($t in $targets) { Stop-Tree $t.ProcId; "Killed Id $($t.Id) pid $($t.ProcId): $($t.Desc)" }
            $items = @($items | Where-Object { $_.Id -notin $targets.Id })
        }
        'remove' { $items = @($items | Where-Object Id -ne $Id); "Removed Id $Id" }
    }
    Save-Registry $items
}
finally { $mutex.ReleaseMutex() }
