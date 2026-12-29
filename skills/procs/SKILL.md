---
name: procs
description: Show which Claude session owns which processes (git, node, python, servers), orphan counts, and kill a session's leftovers or all orphans. Use when Matt says "procs", "what processes", "what's running", "orphans", "kill orphans", "why so many node/git", "computer slow", or /procs.
---

Data comes from the proc-watch watcher (`~/.claude/proc-watch/`, watcher in `app/Core/Watcher.cs`).

1. Run `pwsh -NoProfile -File "$HOME/.claude/proc-watch/procs.ps1"` and show the output table as is.
2. If it says `NOT RUNNING` or state is older than 120 s: run `schtasks /Run /TN ClaudeProcWatch`, wait 5 s, rerun step 1. Still stale → show last 20 lines of `~/.claude/proc-watch/watch.log`.
3. Kill only on request:
   - orphans: `procs.ps1 kill-orphans` (no confirm needed).
   - a session: `procs.ps1 kill-session <claude pid>`. Live session other than this one → confirm first, naming the session.
4. Questions about what was killed earlier: grep `watch.log` for `kill`.
