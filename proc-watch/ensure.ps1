# SessionStart hook: start the watcher if it is not running. Always via Task Scheduler, never Start-Process:
# a watcher started from here would be a descendant of this session and land in its job.
$m = $null
if ([Threading.Mutex]::TryOpenExisting('Local\ClaudeProcWatch', [ref]$m)) { $m.Dispose(); exit 0 }
schtasks.exe /Run /TN ClaudeProcWatch *>$null
