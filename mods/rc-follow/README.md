# rc-follow

Claude Code mod: when a session has Remote Control on (you ran `/remote-control`) and the logged-in account changes under it (e.g. claude-swap's auto-switch), Claude Code drops the bridge ("Remote Control disconnected — signed-in claude.ai account changed"). This mod notices the change and runs `/remote-control` again, so the session reappears on your phone under the new account. It passes the session's title (`/rename` or the auto title) so the phone doesn't list it under a generic name. A toast says so.

How: every 5 s it stats `~/.claude.json` (or `$CLAUDE_CONFIG_DIR/.claude.json`) and re-reads `oauthAccount.accountUuid` only when the file changed. Sessions count as having Remote Control when you ran `/remote-control` in them or when "Enable Remote Control for all sessions" (`remoteControlAtStartup`) is on; others are left alone.

Your phone (app or claude.ai/code) has to be signed in to the account that is now active. Tip: app on one account, phone browser on the other.

Claude in Chrome: in sessions that used a `claude-in-chrome` tool, after a switch it calls `list_connected_browsers` (which redials the server). If no browser answers, a toast says to sign the Chrome extension in to the new account, then `/mcp` > claude-in-chrome > Reconnect. The extension only pairs with the account Claude Code is on, and a mod can't sign it in.

The `claude remote-control` server (rc server) is handled outside: [claude-rc/rc-on-switch.ps1](../../claude-rc/rc-on-switch.ps1) restarts it after a switch.

Check: `claude plugin validate mods/rc-follow` and `claude plugin test mods/rc-follow`.

On demand: the mod gives Claude a `remote_control` tool. Asked to "rc" (by you or another session), Claude calls it and `/remote-control` runs when the turn ends, with the session's name; later account switches then follow it too.
