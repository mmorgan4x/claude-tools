# Claude usage tracking

Report: `node C:/Users/mmorg/.claude/usage/usage.mjs [days] [--json]` (shim → `usage.mjs` here), or `/usage-history` in Claude Code.

Data: `limits.jsonl` lives in `C:/Users/mmorg/OneDrive/claude/usage` (backed up); code here.

## Plan limits: limits.jsonl

`record.mjs` is called by `~/.claude/statusline.mjs` on each redraw and appends a line when a plan-usage window starts or its percentage rises (idle sessions redraw with stale numbers, so drops within a window are ignored). Only claude.ai plan sessions get these numbers.

| Field | Meaning |
|---|---|
| `t` | ISO time logged (UTC) |
| `win` | `five_hour`, `seven_day` (any other window Claude Code reports is logged too) |
| `pct` | used percentage |
| `resets_at` | window end, epoch seconds (window start = end − 5h / 7d) |
| `session`, `project`, `model` | session that reported it |
| `cost` | that session's API-equivalent cost so far (USD), as Claude Code reports it |

A drop inside the same window (a free reset, a credit) is taken from a session that just made an API call (its cost rose); idle sessions only count when the number rises.
Last-logged state is kept in `~/.claude/usage/current.json` (also the "current numbers" for budgets); deleting it just re-logs the current values.

## Tokens

Read live from transcripts (`~/.claude/projects/**/*.jsonl`, kept forever via `cleanupPeriodDays`), deduplicated by message id. Wtd = input-token equivalents at API price ratios (output ×5, cache write ×1.25 / ×2 for 1h, cache read ×0.1), a rough proxy for what plan limits count.

## Budgets (per session, opt-in): budget.mjs

`/budget` (skill `~/.claude/skills/budget`) turns instructions like "70% of 5h on research, then code; stop at 80% of 7d" into `~/.claude/usage/budgets/<session id>.json`. The global PostToolUse hook `budget.mjs hook` exits at once when the session has no budget file (~0.1 s, no tokens). With one, it reads `~/.claude/usage/current.json` (latest 5h/7d from record.mjs) and:
- adds a one-line `[usage budget]` note to Claude's context when a step's threshold is crossed (each step fires once);
- at `pause5h` (default 95%) tells Claude to run `budget.mjs wait` in the background, which sleeps until the 5h reset, then Claude continues;
- at `stop7d` returns `continue: false`, ending the turn (repeats on every tool call until `budget.mjs clear`).

Commands: `budget.mjs now | set '<json>' | show | clear | wait`. `set/show/clear` use `CLAUDE_CODE_SESSION_ID`, so run them from inside a Claude Code session.

**Mod (2026-11-26):** [mods/budget](../mods/budget/README.md) now handles budgets in every session: live limits from the session, notes on tool results, and at the 5h pause it waits and resumes the session itself (no `budget.mjs wait`). It marks the budget file `"handler": "mod"`, and the hook above then stays quiet; the hook remains the fallback if the mod isn't loaded.
