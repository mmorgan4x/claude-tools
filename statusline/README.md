# statusline

Claude Code status line: last prompt, then folder, git, model, context, todos, plan usage, cache, cost, diff, PR, worktree and `/rc`, then session name and resume command. Wired up as `statusLine` in `~/.claude/settings.json` (`node C:/git/claude-tools/statusline/statusline.mjs`), plus a UserPromptSubmit hook with `--record-prompt`. Each redraw also feeds [usage/record.mjs](../usage/record.mjs).

## Always exits fast

Claude Code reruns the script every `refreshInterval` seconds and kills a run that is still going with `taskkill /PID <n> /T /F` (one taskkill and one conhost per kill). With many sessions open, slow runs and kills fed each other: on 2026-12-24, 129 runs were stuck at once and the machine crawled. So the script guards itself:

- a hard exit after 3 s (`HARD_EXIT_MS`, an unref'd timer), whatever is still pending;
- stdin is read until the first complete JSON, end of input, or 1 s (`STDIN_MS`), so a pipe that never closes can't hold it;
- `git status` runs with a 1.5 s timeout, once per folder every 5 s, shared by all sessions in that folder; while one run refreshes, the others show the previous result; a failed or timed-out git keeps the last good result;
- the OneDrive log append in `usage/record.mjs` is async, so a stalled sync can't block the exit timer.

Test it with sample input: `node statusline.mjs < sample.json`, where `sample.json` has `session_id`, `transcript_path`, `workspace.current_dir`, `model`, `context_window`, `cost` and `rate_limits` as Claude Code sends them.
