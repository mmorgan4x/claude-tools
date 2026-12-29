# session-ids

Claude Code mod: address another session by its session ID, not only its name.

- `SendMessage` with `to` set to a session ID (full, or its first 8+ characters, e.g. `28a69d1e`) is sent to that session's current name. An ambiguous prefix is refused with the matches listed.
- `ListAgents` results also give Claude each live session's ID (`name = id`).

How: Claude Code keeps a registry of live sessions in `~/.claude/sessions/<pid>.json` (`sessionId`, `name`); the mod reads it when one of those two tools runs. Nothing runs otherwise.

Check: `claude plugin validate mods/session-ids` and `claude plugin test mods/session-ids`.
