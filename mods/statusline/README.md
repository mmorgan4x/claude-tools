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

Optional, flush left: Claude Code insets the status line 2 columns, and only the setting's `padding` moves it. To line it
up with the chat's `❯` rows, add a no-op command for the padding alone (the mod still draws everything; Claude Code
starts the command on each update):

```json
"statusLine": { "type": "command", "command": "cmd /c exit 0", "padding": -2 }
```

Use `true` instead of `cmd /c exit 0` on macOS or Linux.

- Data is gathered on a 5 s tick into `$.state`; the render hook only lays it out (memoized per width/rows) for the
  footer (4 rows at most; when short it keeps the status line, then ⏳, the prompt, the session row). A tick that
  changes nothing doesn't redraw.
- Cost control: `git status` runs on the next tick after a tool call, prompt or turn end, otherwise every 30 s (also
  outside repos), never two at once, 1.5 s timeout, last good result kept. Sessions registry every 10 s, theme every
  60 s, todos after todo/task tool calls or every 60 s, `gh pr view` every 2 min per branch (GitHub remotes, not
  main/master). Event bursts coalesce into one tick.
- 🤖 model `(effort)` from `turn.step` (seeded from `CLAUDE_CODE_EFFORT_LEVEL` / `effortLevel`), `· fast` after `/fast`
  says on (no API reads fast mode, so it starts off), `· agent` from `--agent`. PR from `gh`, 🌳 from
  `.claude/worktrees/<name>` or a linked worktree. Session name from `~/.claude/sessions/<pid>.json` (`/rename`, `--name` or the auto title).
- ⚙: this session's processes and orphans from proc-watch's `~/.claude/proc-watch/state.json`; hidden when that file
  doesn't exist, red `⚙ off` when it is over 2 minutes old.
- ⏳: first line of `~/.claude/progress/<session id>.txt`; hidden after 15 minutes without an update.
- Usage log: same format and place as [usage/record.mjs](../../usage/record.mjs) (`<data>/usage/limits.jsonl`, state in
  `~/.claude/usage/current.json`, read by budget). `$.fs` has no append, so a new line rewrites the log with a version
  check (retried if another session wrote first).
- Tests: `claude plugin test .`
