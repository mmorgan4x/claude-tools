# Restarts the `claude remote-control` server after cswap switches accounts, so it
# re-registers under the new account (the phone must then be on that account).
# Watches cswap's auto log for switch events and stops the rc process; the
# ClaudeRC tray starts it again. Run at logon (task "rc on switch").
param(
  [string]$Log = "$env:USERPROFILE\OneDrive\claude\cswap\auto.log",
  [int]$PollSeconds = 10
)
$seen = if (Test-Path $Log) { (Get-Item $Log).Length } else { 0 }
while ($true) {
  Start-Sleep $PollSeconds
  if (-not (Test-Path $Log)) { continue }
  $len = (Get-Item $Log).Length
  if ($len -lt $seen) { $seen = 0 }           # log rotated or truncated
  if ($len -eq $seen) { continue }
  $fs = [IO.File]::Open($Log, 'Open', 'Read', 'ReadWrite')
  try {
    $null = $fs.Seek($seen, 'Begin')
    $new = (New-Object IO.StreamReader($fs)).ReadToEnd()
  } finally { $fs.Dispose() }
  $seen = $len
  $switched = $new -split "`n" | Where-Object { $_ -match '"event": "switch"' -and $_ -match '"dryRun": false' }
  if (-not $switched) { continue }
  Start-Sleep 5                                # let the credential swap settle
  Get-CimInstance Win32_Process -Filter "Name='claude.exe'" |
    Where-Object { $_.CommandLine -match '\sremote-control(\s|$)' } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}
