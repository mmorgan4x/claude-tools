# session-guard

Claude Code mod: a band above the prompt warns when a session is used by two windows at once.

| Band | When |
|---|---|
| ⚠ This session is also open in another window (started 2:41 PM) | another live window has the same session (red) |
| ⚠ Open in another window AND it is ahead of you by N new replies | both of the above (red) |
| ⚠ Off main branch: another window added N new replies after your last one | replies were appended while this window sat idle, and no other window with this mod was seen (yellow) |
| ⚠ Off main branch: a closed window continued this session | same, from a window that has since closed (yellow) |

Each band has a Dismiss button; it comes back if the situation changes (more replies, another window).

How it works: every 5 s each window writes a heartbeat file to `~/.claude/session-guard/<session id>/` and lists the others (live = written in the last 20 s). It also stats the transcript and reads only the bytes added since the last check: assistant replies that appear while this window has no turn running came from another process. No processes are started; the transcript is never read whole.

Limits: replies another window writes while this one is mid-turn are not counted. A window without this mod shows up only through its replies (the "off main branch" band).

Fix: `/exit`, then `claude --resume <id>` to load the newest branch, or start the second window with `--fork-session` to give it its own copy.

Check: `claude plugin validate mods/session-guard` and `claude plugin test mods/session-guard`.
