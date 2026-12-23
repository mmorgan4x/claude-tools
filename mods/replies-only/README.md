# replies-only mod

Shows only Claude's replies in the terminal: tool calls, their output and diffs (errors too), and "Background command completed" notices are not drawn.

- Questions, plans and sent files stay visible. ctrl+o shows everything; `/details` turns hiding off or on for the session.
- Needs the fullscreen view (`/tui fullscreen`). In the default view, a resumed session prints its history to scrollback before the mod answers whenever other mods are loaded too, and nothing can redraw it (tested 2026-12-23).
- Off in Oxide, whose Claude Chat extension has its own version ("Terminal look").
