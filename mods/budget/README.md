# budget mod

Usage budgets for Claude Code sessions, as a mod. Replaces the PostToolUse hook + `budget.mjs wait` for any session where it loads.

- Set / show / clear a budget as before: `node ~/.claude/usage/budget.mjs set '<json>' | show | clear` (files in `~/.claude/usage/budgets/<session>.json`).
- Limits come live from the session (`session.measure`), not from the status-line log.
- Step notes and the 5h pause note are attached to tool results (`[usage budget] ...`).
- At the 5h pause: Claude ends its turn; the mod waits for the reset (+1 min) and resumes the session itself (`pausedUntil` in the budget file, so it survives a reload or restart). Status line: "budget: paused until HH:MM".
- Keep going (rewritten 2026-11-27): whenever a turn ends while the budget has a `goal` and isn't paused, the mod prompts Claude to continue after 20 s (status line "budget: continuing at HH:MM (type to stay)"). Typing anything first cancels that nudge. Typing "pause" / "stop" / "hold" turns keep-going off (`keepGoing: false`), "go" / "continue" / "resume" turns it back on. Two nudged turns in a row without a tool call (Claude says it's blocked on you) stop the nudges until you type. Also nudges when the mod loads mid-run (reload, Claude Code restart).
- Log: every decision goes to `~/.claude/usage/budgets/<session>.mod.log` (last 60 lines), so a stall can be explained.
- Tests: `claude plugin test .` (hooks/keepgoing.test.ts, mocked clock: the 20 s nudge, pause / go, the 5h resume, the blocked stop).
- Past `stop7d` every tool call is refused.
- While it handles a session it marks the budget file `"handler": "mod"`; the old hook then stays quiet (it is still installed as the fallback).
- 2026-11-27 lesson: the old 10-minute idle wait looked like "not working" (the user asked before it fired). Keep the nudge short.

Loaded in every session via `CLAUDE_CODE_PLUGIN_DIRS` in `~/.claude/settings.json`.
- 2026-11-27 bug fixed: after `budget.mjs set` mid-run the old hook took over (set dropped `handler`), wrote `pausedCycle` without `pausedUntil`, and the mod then nudged every 20 s past the 5h pause. Now: `set` keeps `handler`; the mod claims the session on load; "paused for this window" = `pausedUntil` (not `pausedCycle`); `turn.complete` checks the pause too (a turn can end above the limit without a tool call). Tests for both.
