# self-compact

Claude Code mod: gives Claude a `request_compact(instructions, resume)` tool. When the main turn ends it runs the same compaction as `/compact` (with Claude's instructions for what to keep), then sends the resume message so long autonomous work continues. Pressing Esc during that turn cancels it.

Loaded in every session through `CLAUDE_CODE_PLUGIN_DIRS` in `~/.claude/settings.json` (env block). Validate: `claude plugin validate <this folder>`.
