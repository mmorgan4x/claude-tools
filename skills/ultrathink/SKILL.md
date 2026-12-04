---
name: ultrathink
description: Answer the request with ultrathink, the deepest reasoning, for this turn. A shortcut so the user can type /ul and Tab instead of writing the keyword.
argument-hint: "[request, or blank to re-think the last one]"
disable-model-invocation: true
---

Use ultrathink for this request: $ARGUMENTS

If nothing follows the colon above, apply the deep pass to the user's previous message instead: re-examine the last answer or the task in progress, test the assumptions it rests on, and correct anything that turns out wrong.

Reason more, not write more: the reply keeps the session's usual length and style.
