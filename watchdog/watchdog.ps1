# Watchdog for Claude's long-running jobs. Run it in the background next to a job; it EXITS (which
# alerts Claude) when something needs attention, after fixing what it safely can:
#   - STUCK:   no progress (newest file under -ProgressPath unchanged for -StaleMinutes) -> kills the
#              process trees whose command line contains -Match (only Claude's own job processes).
#   - MEMORY:  free RAM below -MinFreeMB -> kills the same matching process trees.
#   - NETWORK: no internet for -NetDownMinutes -> waits; exits with "NETWORK RESTORED" once it is back
#              so the job can be resumed.
#   - DONE:    the process with -JobPid has exited, or the -ProgressPath file ends in a DONE line
#              unchanged for -DoneGraceMinutes (job finished) -> cleans up leftover matching processes.
# Example:
#   powershell -File watchdog.ps1 -Match "enrich-cache" -ProgressPath "$env:TEMP\enrich-cache" -JobPid 1234
param(
  [Parameter(Mandatory)] [string]$Match,          # substring of the job's command lines, e.g. a profile dir
  [string]$ProgressPath = "",                      # folder/file that changes while the job makes progress
  [int]$JobPid = 0,                                # main job process; when it exits, clean up and stop
  [int]$StaleMinutes = 15,
  [int]$MinFreeMB = 1500,
  [int]$NetDownMinutes = 3,
  [int]$MaxHours = 12,
  [string]$DoneMatch = "^\s*DONE\b",              # last line of a -ProgressPath file that means "finished"
  [int]$DoneGraceMinutes = 5                       # ...and unchanged this long (multi-part jobs write DONE per part),
  [switch]$StayOnNetRestore                         # keep watching after an outage instead of exiting (job retries by itself)
)
$log = Join-Path $PSScriptRoot "watchdog.log"
function Say($m) { $line = "$(Get-Date -Format s) $m"; Add-Content $log $line; Write-Output $line }
function MatchingProcs { Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine -like "*$Match*" -and $_.ProcessId -ne $PID -and $_.CommandLine -notlike "*watchdog.ps1*" } }
function KillMatching($why) {
  $ps = @(MatchingProcs)
  foreach ($p in $ps) { & taskkill /F /T /PID $p.ProcessId 2>$null | Out-Null }
  Say "$why - killed $($ps.Count) matching process(es)"
}
function Online { try { $null = Invoke-WebRequest -Uri "https://api.github.com" -Method Head -TimeoutSec 10 -UseBasicParsing; $true } catch { $false } }

Say "watching '$Match' (progress: '$ProgressPath', job pid: $JobPid)"
$downSince = $null
$deadline = (Get-Date).AddHours($MaxHours)
while ((Get-Date) -lt $deadline) {
  Start-Sleep -Seconds 60

  if ($JobPid -and -not (Get-Process -Id $JobPid -ErrorAction SilentlyContinue)) {
    $left = @(MatchingProcs)
    if ($left.Count) { KillMatching "DONE: job $JobPid exited, cleaning leftovers" } else { Say "DONE: job $JobPid exited, nothing left running" }
    exit 0
  }

  # Worker finished but -JobPid pointed at a launcher that stays alive (2026-12-24: watchdogs outlived
  # their workers by 30+ min): a progress FILE whose last line says DONE, unchanged for the grace time.
  if ($DoneMatch -and $ProgressPath -and (Test-Path $ProgressPath -PathType Leaf)) {
    $item = Get-Item $ProgressPath
    if (((Get-Date) - $item.LastWriteTime).TotalMinutes -ge $DoneGraceMinutes -and ((Get-Content $ProgressPath -Tail 1) -match $DoneMatch)) {
      $left = @(MatchingProcs)
      if ($left.Count) { KillMatching "DONE: progress log says done, cleaning leftovers" } else { Say "DONE: progress log says done" }
      exit 0
    }
  }

  # A failed WMI read (e.g. "Shutting down" when the system is overloaded) used to count as 0 MB free and
  # killed healthy jobs (2026-12-24). Read free RAM straight from the OS counter; skip the check if it fails.
  $freeMB = $null
  try { $freeMB = [math]::Round((Get-Counter '\Memory\Available MBytes' -ErrorAction Stop).CounterSamples[0].CookedValue) } catch {
    try { $os = Get-CimInstance Win32_OperatingSystem -ErrorAction Stop; if ($os.FreePhysicalMemory) { $freeMB = [math]::Round($os.FreePhysicalMemory / 1024) } } catch {}
  }
  if ($null -eq $freeMB) { Say "free RAM unreadable this minute, memory check skipped" }
  elseif ($freeMB -lt $MinFreeMB) { KillMatching "MEMORY: only $freeMB MB free"; exit 2 }

  if ($ProgressPath -and (Test-Path $ProgressPath)) {
    $newest = Get-ChildItem $ProgressPath -Recurse -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    $age = if ($newest) { ((Get-Date) - $newest.LastWriteTime).TotalMinutes } else { 0 }
    if ($age -gt $StaleMinutes) { KillMatching "STUCK: no progress for $([int]$age) min"; exit 3 }
  }

  if (Online) {
    if ($downSince) {
      Say "NETWORK RESTORED after $([int]((Get-Date) - $downSince).TotalMinutes) min"
      if (-not $StayOnNetRestore) { exit 4 }
      $downSince = $null; $script:warned = $false
    }
  } else {
    if (-not $downSince) { $downSince = Get-Date; Say "network down, waiting" }
    elseif (((Get-Date) - $downSince).TotalMinutes -gt $NetDownMinutes -and -not $script:warned) { Say "NETWORK DOWN for $NetDownMinutes+ min (job may be failing fetches)"; $script:warned = $true }
  }
}
Say "max time reached"
