# Claude usage tracking

Report: `node ~/.claude/usage/usage.mjs [days] [--json]` (shim → `usage.mjs` here), or `/usage-history` in Claude Code.

Data: `usage/limits.jsonl` in the data folder (see the [main README](../README.md)).

## Plan limits: limits.jsonl

`record.mjs` is called by the [status line](../statusline/statusline.mjs) on each redraw and appends a line when a plan-usage window starts or its percentage rises (idle sessions redraw with stale numbers, so drops within a window are ignored). Only claude.ai plan sessions get these numbers.

| Field | Meaning |
|---|---|
| `t` | ISO time logged (UTC) |
| `win` | `five_hour`, `seven_day` (any other window Claude Code reports is logged too) |
| `pct` | used percentage |
| `resets_at` | window end, epoch seconds (window start = end − 5h / 7d) |
| `session`, `project`, `model` | session that reported it |
| `cost` | that session's API-equivalent cost so far (USD), as Claude Code reports it |

A drop inside the same window (a free reset, a credit) is taken from a session that just made an API call (its cost passed the highest seen for it); idle sessions only count when the number rises.
Last-logged state is kept in `~/.claude/usage/current.json` (also the "current numbers" for budgets); deleting it just re-logs the current values.

## Tokens

Read live from transcripts (`~/.claude/projects/**/*.jsonl`, kept forever via `cleanupPeriodDays`), deduplicated by message id. Wtd = input-token equivalents at API price ratios (output ×5, cache write ×1.25 / ×2 for 1h, cache read ×0.1), a rough proxy for what plan limits count.

## Budgets (per session, opt-in): budget.mjs

`/budget` (skill) turns instructions like "70% of 5h on research, then code; stop at 80% of 7d" into `~/.claude/usage/budgets/<session id>.json`. Nothing happens in a session without that file.

The [budget mod](../mods/budget/README.md) does the work: live limits, notes when a step's threshold is crossed, pause and resume at the 5h limit, and a stop at the 7d cap. It marks the file `"handler": "mod"`.

If the mod isn't loaded, the PostToolUse hook `budget.mjs hook` is the fallback: same notes and 7d stop, but at the 5h pause (default 95%) Claude has to run `budget.mjs wait` in the background itself.

Commands: `budget.mjs now | set '<json>' | show | clear | wait`. `set`, `show` and `clear` use `CLAUDE_CODE_SESSION_ID`, so run them from inside a Claude Code session.
