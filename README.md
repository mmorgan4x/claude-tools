# claude-tools

Mods, skills and helper tools for Claude Code.

## Install a mod

Type the line for the one you want at the Claude Code prompt:

| Mod | What it does | Install |
|---|---|---|
| [replies-only](mods/replies-only) | Shows only Claude's replies; tool calls, output and diffs are hidden. `/details` toggles. | `/plugin install replies-only --marketplace mmorgan4x/claude-tools` |
| [paste-labels](mods/paste-labels) | Labels long pastes with their first words (Windows only). | `/plugin install paste-labels --marketplace mmorgan4x/claude-tools` |
| [self-compact](mods/self-compact) | Lets Claude compact its own conversation, then continue. | `/plugin install self-compact --marketplace mmorgan4x/claude-tools` |
| [session-guard](mods/session-guard) | Warns when a session is open in two windows, or another window moved it past yours. | `/plugin install session-guard --marketplace mmorgan4x/claude-tools` |
| [rc-follow](mods/rc-follow) | Restarts `/remote-control` after the logged-in account changes (e.g. claude-swap). | `/plugin install rc-follow --marketplace mmorgan4x/claude-tools` |
| [session-ids](mods/session-ids) | Lets Claude message another session by its session ID as well as its name. | `/plugin install session-ids --marketplace mmorgan4x/claude-tools` |
| [statusline](mods/statusline) | Status line: last prompt, folder, git, model, context left, 5h/7d usage, cost, progress and session name. | `/plugin install statusline --marketplace mmorgan4x/claude-tools` |

From a shell, use `claude plugin install <mod> --marketplace mmorgan4x/claude-tools`. The other tools are set up by hand; see the table below.

## Everything here

Built for Windows 11 and Claude Code. Logs never go in the repo: they are written to `CLAUDE_TOOLS_DATA` if set, else `OneDrive/claude`, else `~/.claude/tools-data`.

| Folder | What | Wired up by |
|---|---|---|
| [mods](mods) | the seven above, plus budget (usage budgets with auto-resume; needs `usage/`) | `CLAUDE_CODE_PLUGIN_DIRS` in `~/.claude/settings.json`, or the install lines above |
| [skills](skills) | budget, clip, idea, procs, ultrathink, usage-history | links `~/.claude/skills/<name>` → here |
| [statusline](statusline) | status line: folder, git, model, context, plan usage, last prompt, resume command (README: exit guard) | `statusLine` in settings, plus a UserPromptSubmit hook with `--record-prompt` (or the statusline mod instead) |
| [usage](usage) | plan-limit log and report, budget CLI | status line writes the log; launchers `~/.claude/usage/*.mjs` |
| [hours](hours) | hour tracking from hooks, with charts | hooks → launcher `~/.claude/hours/hours.mjs` |
| [proc-watch](proc-watch) | Claude Task Manager: WinUI tray app that tracks each session's processes in a job object and kills leftovers and orphans (`dryRun` in config.json to only log). Unsigned build is blocked by Smart App Control | `dotnet publish app -c Release -p:Platform=x64 -o bin`, then `install.ps1` (logon task ClaudeProcWatch); SessionStart hook `ensure.ps1` |
| [watchdog](watchdog) | kills stuck or RAM-hungry long jobs, flags network outages | run by Claude for long jobs |
| [screenshot](screenshot) | full-screen PNG for Claude to read | `shot.ps1 -Path <png>` |
| [claude-rc](claude-rc) | tray app that keeps `claude remote-control` running; `rc-on-switch.ps1` restarts it after a claude-swap account switch | `ClaudeRC.ps1 install`; logon task "rc on switch" |
| [lib](lib) | helpers shared by hours, usage and statusline | imported |

A launcher is a one-line file that imports the real script, for example `await import('file:///C:/git/claude-tools/usage/usage.mjs');`.

Check a mod: `claude plugin validate mods/<name>` and `claude plugin test mods/<name>`.
