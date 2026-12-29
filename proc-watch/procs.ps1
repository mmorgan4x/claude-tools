# /procs: show what each Claude session owns (from the watcher's state.json) and kill groups.
#   procs.ps1                      -> sessions, their processes, registry descriptions, orphans
#   procs.ps1 kill-orphans         -> kill every current orphan (dead parent, not in a session job)
#   procs.ps1 kill-session <pid>   -> kill a session's claude.exe and everything in its job
param([Parameter(Position = 0)][ValidateSet('list', 'kill-orphans', 'kill-session')][string]$Cmd = 'list',
      [Parameter(Position = 1)][int]$SessionPid)
$ErrorActionPreference = 'Stop'
$stateFile = Join-Path $HOME '.claude\proc-watch\state.json'
$regFile = Join-Path $HOME '.claude\proc-registry.json'
if (-not (Test-Path $stateFile)) { throw 'No state.json: watcher never ran (run proc-watch\install.ps1)' }
$st = Get-Content $stateFile -Raw | ConvertFrom-Json
$age = [DateTimeOffset]::Now.ToUnixTimeSeconds() - $st.updated
$m = $null
$running = [Threading.Mutex]::TryOpenExisting('Local\ClaudeProcWatch', [ref]$m); if ($m) { $m.Dispose() }

# Kill only if the pid still has the name the state recorded (pid reuse guard).
function Stop-Listed($items) {
    $n = 0
    foreach ($i in $items) {
        $p = Get-Process -Id $i.pid -ErrorAction SilentlyContinue
        if ($p -and $p.ProcessName -eq $i.name) { try { $p.Kill(); $n++ } catch { } }
    }
    $n
}

switch ($Cmd) {
    'list' {
        "watcher: $(if ($running) { 'running' } else { 'NOT RUNNING' }), state ${age}s old"
        $reg = @(); try { $raw = [IO.File]::ReadAllText($regFile); if ($raw.Trim()) { $reg = @($raw | ConvertFrom-Json) } } catch { }
        $st.sessions | Sort-Object count -Descending | ForEach-Object {
            $s = $_
            $top = ($s.procs | Group-Object name | Sort-Object Count -Descending | ForEach-Object { "$($_.Name)x$($_.Count)" }) -join ' '
            $mb = ($s.procs | Measure-Object mb -Sum).Sum
            [pscustomobject]@{ Pid = $s.pid; Session = $s.name; State = $(if ($s.exiting) { 'exiting' } else { 'live' })
                Procs = $s.count; MB = [int]$mb; Top = $top; Cwd = $s.cwd
                Registered = ($reg | Where-Object { $_.ProcId -in $s.procs.pid } | ForEach-Object { "$($_.Desc)$(if ($_.Keep) { ' (keep)' })" }) -join '; ' }
        } | Format-Table -AutoSize -Wrap | Out-String -Width 250
        $o = @($st.orphans)
        if ($o) {
            "orphans: $($o.Count) ($((($o | Group-Object name | ForEach-Object { "$($_.Name)x$($_.Count)" }) -join ' '))), oldest $((($o | Measure-Object ageMin -Maximum).Maximum)) min, $((($o | Measure-Object mb -Sum).Sum)) MB; swept at 30 min"
        } else { 'orphans: 0' }
    }
    'kill-orphans' { "killed $(Stop-Listed $st.orphans) of $(@($st.orphans).Count) orphans" }
    'kill-session' {
        $s = $st.sessions | Where-Object pid -eq $SessionPid
        if (-not $s) { throw "No tracked session with pid $SessionPid" }
        $n = Stop-Listed $s.procs
        "killed $n of $($s.count) processes of session $SessionPid ($($s.name))"
    }
}
