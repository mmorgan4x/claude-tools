# statusline mod

The [status line](../../statusline) as a mod: no Node process per redraw and no `settings.json` entries.

```
❯ last prompt (styled like a user message)
📁 folder | 🌿 branch ✓/● ↑↓ | 🤖 model | 🧠 CR: context left | 📋 todos | 📊 5h / 7d | cache | 💰 cost | ⚙ processes      /rc
⏳ progress line
            Session: name                                              claude --resume <session id>
```

Install: `/plugin install statusline --marketplace mmorgan4x/claude-tools`, then remove any `statusLine` entry and the
`statusline.mjs --record-prompt` hook from `~/.claude/settings.json` (the mod replaces both).

- Data is gathered every 5 s (and when a prompt is sent or usage changes) into `$.state`; the render hook only lays it
  out for the footer's width and rows (4 at most; when short it keeps the status line, then ⏳, the prompt, the session row).
- `git status` runs at most once per tick, never two at once, with a 1.5 s timeout; a failure keeps the last good result.
- ⚙: this session's processes and orphans from proc-watch's `~/.claude/proc-watch/state.json`; hidden when that file
  doesn't exist, red `⚙ off` when it is over 2 minutes old.
- ⏳: first line of `~/.claude/progress/<session id>.txt`; hidden after 15 minutes without an update.
- Usage log: same format and place as [usage/record.mjs](../../usage/record.mjs) (`<data>/usage/limits.jsonl`, state in
  `~/.claude/usage/current.json`, read by budget). `$.fs` has no append, so a new line rewrites the log with a version
  check (retried if another session wrote first).
- Not ported (no mod API): effort level, fast mode, agent name, PR and worktree segments.
- Tests: `claude plugin test .`
