# session-guard

Claude Code mod: a band above the prompt warns when a session is used by two windows at once.

| Band | When |
|---|---|
| ⚠  Session also open in another window (since 2:41 PM) | another live window has the same session (red) |
| ⚠  Session's other window is N replies ahead: stop here | both: open elsewhere and it added replies (red) |
| ⚠  Resume forked a new session: <id> was still open. Close that window, then /exit + claude --resume <id> | this window's resume made a new session id (a fork) because Claude Code thought the old one was still open, often a window still shutting down (red; only within 2 min of the fork) |
| ⚠  Session off main branch: another window added N replies. /exit + --resume | replies were appended while this window sat idle, from a window without this mod (yellow) |
| ⚠  Session off main branch: a closed window added N replies. /exit + --resume | same, from a window that has since closed (yellow) |

Debug: each window's heartbeat file (`~/.claude/session-guard/<session id>/<instance>.json`) holds the band it shows (`kind`), `foreign` and `busy`.

Each band has a Dismiss button; it comes back if the situation changes (more replies, another window).

How it works: every 5 s each window writes a heartbeat file to `~/.claude/session-guard/<session id>/` and lists the others (live = written in the last 20 s). It also stats the transcript and reads only the bytes added since the last check: an assistant reply read while this window is idle and stamped after its last turn ended came from another process (a reply is stamped when its request started and can reach the file later, so only the stamp is trusted). No processes are started; the transcript is never read whole.

Fork check: Claude Code writes `history-suppression` (cause `fork_inherit`, with a time) and `derived-from` (`via: "fork"`, the parent id) near the top of a forked transcript; the mod reads the first 64 KB once per session. Claude Code has no setting to stop these forks, and mods get no hook at resume, so the band is the guard. To avoid it, let the old window exit fully before resuming.

Limits: replies another window writes while this one is mid-turn are not counted. A window without this mod shows up only through its replies (the "off main branch" band).

Fix: `/exit`, then `claude --resume <id>` to load the newest branch, or start the second window with `--fork-session` to give it its own copy.

Check: `claude plugin validate mods/session-guard` and `claude plugin test mods/session-guard`.
