---
name: usage-history
description: Show the user's Claude usage history - plan-limit (5-hour / 7-day) percentages over time and token totals per day, project and model. Use when the user types /usage-history or asks about their Claude usage trends, past usage, or which projects use the most.
---

Run with Bash: `node C:/Users/mmorg/.claude/usage/usage.mjs` (append a number of days if the user gave one, e.g. `30`).

Show the output verbatim in a code block, then at most one line noting anything striking. For specific questions (a project, a day, a window), use `--json` and answer from it. Details of the data: `C:/git/claude-tools/usage/README.md`.
