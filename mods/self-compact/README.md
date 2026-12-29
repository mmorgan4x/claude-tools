# self-compact

Claude Code mod: gives Claude a `request_compact(instructions, resume)` tool. When the main turn ends it runs the same compaction as `/compact` (with Claude's instructions for what to keep), then sends the resume message so long autonomous work continues. Pressing Esc during that turn cancels it.

Loaded in every session through `CLAUDE_CODE_PLUGIN_DIRS` in `~/.claude/settings.json` (env block). Validate: `claude plugin validate <this folder>`.

Context-size nudge: Claude can't see its context size, so on its own it asked to compact far too late (650k+ in a 1M window). After each main-loop request the mod reads the context size from the response's usage; once it passes 100k, the next tool result carries a hidden reminder to save notes and call `request_compact` at the next natural break, then again every 50k more (auto-compact, set to ~200k, is only the backstop). It re-arms after a compaction. Constants `NUDGE_AT` / `NUDGE_STEP` in `hooks/register.ts`.
