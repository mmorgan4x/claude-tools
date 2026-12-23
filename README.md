# claude-tools

Claude Code skills, mods and helper tools for this machine. Code only: logs and data stay in `C:/Users/mmorg/OneDrive/claude/<tool>/` (backed up).

## Install a mod

Type the line for the one you want at the Claude Code prompt:

| Mod | What it does | Install |
|---|---|---|
| [replies-only](mods/replies-only) | Shows only Claude's replies; tool calls, output and diffs are hidden. `/details` toggles. | `/plugin install replies-only --marketplace mmorgan4x/claude-tools` |
| [paste-labels](mods/paste-labels) | Labels long pastes with their first words (Windows only). | `/plugin install paste-labels --marketplace mmorgan4x/claude-tools` |
| [self-compact](mods/self-compact) | Lets Claude compact its own conversation, then continue. | `/plugin install self-compact --marketplace mmorgan4x/claude-tools` |

From a shell, use `claude plugin install <mod> --marketplace mmorgan4x/claude-tools`. The other tools here have paths for my machine in them, so they need editing before they work elsewhere.

## Everything here

| Folder | What | Wired up by |
|---|---|---|
| [skills](skills) | budget, clip, idea, ultrathink, usage-history | junctions `~/.claude/skills/<name>` → here |
| [mods](mods) | budget (usage budgets, auto-resume), self-compact (`request_compact` tool), replies-only (hide all tool calls, `/details`) | `CLAUDE_CODE_PLUGIN_DIRS` in `~/.claude/settings.json` |
| [hours](hours) | hour tracking from hooks, charts | hooks → shim `~/.claude/hours/hours.mjs`; data `OneDrive/claude/hours` |
| [usage](usage) | plan-limit log + report, budget CLI | shims `~/.claude/usage/*.mjs`; data `OneDrive/claude/usage/limits.jsonl` |
| [statusline](statusline) | old status line; now only the `--record-prompt` hook and usage recording | UserPromptSubmit hook in settings |
| [watchdog](watchdog) | kills stuck/RAM-hungry long jobs, flags network outages | run by Claude for long jobs |
| [screenshot](screenshot) | full-screen PNG for Claude to read | `shot.ps1 -Path <png>` |
| [claude-rc](claude-rc) | tray app keeping `claude remote-control` running | `ClaudeRC.ps1 install` → `~/.claude/claude-rc` + task "Claude Remote Control"; also a public gist |

Validate a mod: `claude plugin validate mods/<name>`.
