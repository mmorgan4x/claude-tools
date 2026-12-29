# One-time setup: logon task that runs Claude Task Manager (tray app + watcher) with no time limit, then starts it now.
# Build first: dotnet publish app -c Release -p:Platform=x64 -o bin
$action = New-ScheduledTaskAction -Execute "$PSScriptRoot\bin\ClaudeTaskManager.exe"
$trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew `
    -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -Priority 5  # default 7 (below normal) made adoption take ~40 s per session under load
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName ClaudeProcWatch -Action $action -Trigger $trigger -Settings $settings -Principal $principal `
    -Description 'Tracks Claude session processes and cleans up orphans (~/.claude/proc-watch).' -Force | Out-Null
Start-ScheduledTask -TaskName ClaudeProcWatch
