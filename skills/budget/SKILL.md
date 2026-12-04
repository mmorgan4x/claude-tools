---
name: budget
description: Set a per-session Claude usage budget tied to the plan's 5-hour / 7-day usage percentages - e.g. "spend 70% of the 5h on research then code", "wait for the reset and continue", "stop at 80% of 7d". Use when the user types /budget, gives instructions about how much of their 5h/7d usage to spend on what, asks to wait for a usage reset, or says "clear budget" / "stop budget" / "how much usage is left".
---

# Usage budget

A PostToolUse hook watches this session's budget file and, when a threshold is crossed, adds a `[usage budget] ...` note to your context (or hard-stops at the 7d limit). Numbers come from the status line, so they lag a little; that is fine. Script: `node C:/Users/mmorg/.claude/usage/budget.mjs` (`now`, `set`, `show`, `clear`, `wait`).

## Setting one

1. Run `budget.mjs now` to see the current 5h / 7d percentages.
2. Turn the user's instructions into JSON and run `budget.mjs set '<json>'` (single-quoted). Fields:
   - `goal`: the user's instruction, verbatim.
   - `stop7d`: hard stop at this 7d % (the hook ends the turn; it cannot be ignored). Omit if none given.
   - `pause5h`: when 5h reaches this %, you are told to pause for the reset. Default 95; leave it unless the user says otherwise (at 100% requests fail and you cannot schedule the wait).
   - `steps`: ordered `{ "cycle": n, "at": pct, "say": "what to do now" }`. `cycle` 1 = the current 5h window, 2 = the next one after a reset, etc. `at` is the absolute 5h % in that window (`at: 0` fires as soon as that window starts). For a 7d threshold use `{ "win": "7d", "at": pct, "say": ... }`.
   - Percentages are of the whole window. If the user says "spend 70% of the 5h" and the window already has usage, treat it as absolute 70% unless they clearly mean a share of what is left; say which you used.
3. Confirm in one line: the phases and thresholds, plus the current numbers.

Example: "70% of 5h on research, last 30% on coding; if you hit the limit wait for the reset, continue testing, then research until 50% of the 5h; always stop at 80% of 7d" →
```json
{"goal":"...","stop7d":80,"steps":[
 {"cycle":1,"at":70,"say":"Research budget used: switch to coding."},
 {"cycle":2,"at":0,"say":"New 5h window: continue testing, then research."},
 {"cycle":2,"at":50,"say":"5h at 50% in window 2: stop, summarize, run budget.mjs clear."}]}
```

## While it runs

- Work on the current phase; switch only when a `[usage budget]` note says so. Don't poll `now` yourself.
- If the note says the budget mod resumes you: write progress notes and end your turn; don't run `wait`.
- Pause note: finish the small step, write brief progress notes (what's done, what's next) in your reply, run `node C:/Users/mmorg/.claude/usage/budget.mjs wait` with the Bash tool's `run_in_background: true`, and end your turn. When it exits you are re-invoked: re-read your notes and continue with the next phase.
- When the budget's last step is done, or the user says stop/clear, run `budget.mjs clear`.
