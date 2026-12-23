# Hour tracking data

Written by `hours.mjs` from Claude Code hooks (SessionStart, UserPromptSubmit, PostToolUse, Stop, SessionEnd: `hours.mjs --log`). Data (`hours/log.jsonl`, `hours/manual.jsonl`) lives in the data folder (see the [main README](../README.md)). Nothing leaves the machine.

## log.jsonl (one JSON object per line, appended by hooks)

| Field | When | Meaning |
|---|---|---|
| `t` | always | ISO timestamp (UTC) |
| `event` | always | `SessionStart`, `UserPromptSubmit`, `PostToolUse`, `Stop`, `SessionEnd` |
| `project` | always | git repo folder name, else cwd folder name |
| `cwd` | always | working directory |
| `session` | always | Claude Code session id |
| `repo`, `branch` | inside a git repo | repo root and current branch |
| `prompt` | UserPromptSubmit | full prompt text |
| `tool`, `target` | PostToolUse | tool name and file path / command / URL it touched |
| `source` | SessionStart | startup, resume, clear, compact |
| `reason` | SessionEnd | why the session ended |
| `mode` | when provided | permission mode |
| `transcript`, `host` | SessionStart, UserPromptSubmit | transcript .jsonl path (full conversation) and machine name |
| `movedFrom` | after `hours move` | original project before reassignment |

## manual.jsonl

`{ date: "YYYY-MM-DD", minutes, project, note }`, added with `hours add`, for calls, site visits, etc.

## How totals are computed

Events per project are sorted; a gap over 10 minutes ends a work block; each block counts (last - first) + 5 minutes. Where blocks of different projects overlap, the overlapping minutes are split equally between them, so totals equal wall-clock time (`--raw` gives each project the full time). Manual minutes are added on top. Days run 6 AM to 6 AM local time (`DAY_START_HOUR` in hours.mjs): work after midnight counts for the previous day, and blocks are split at 6 AM. Tool events keep long Claude turns from being split into separate blocks.

## Analysis tips

- What was worked on: `prompt` plus `target` of Edit/Write events.
- Wrong-project time: look for prompts or edited files that belong to another repo, then `hours move`.
- Full detail for a session: open its `transcript` file.

## Charts (charts/)

A snapshot timeline page (sessions as swim lanes: Claude working / your turn counted / idle dropped, plus a projects-at-once strip). Not live; regenerate and republish to update.
- `node charts/gen.mjs log.jsonl data.js`, then put data.js into `template.html` at `/*DATA*/`.
