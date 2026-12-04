# paste-labels

Claude Code collapses a long paste in the prompt box to `[Pasted text #12 +6 lines]`, which says nothing about what you pasted. This mod swaps that tag for a label of the same length that shows the paste's first words, such as `[#12 Sed ut perspiciat… +6]`, so the line does not shift. When you send, each label is replaced by the full pasted text, so the model gets exactly what you pasted.

## How it works

- A PowerShell process started with the session watches the clipboard and passes along only long text (more than 3 lines or 800 characters), the only kind Claude Code collapses. Short copies such as passwords never leave it.
- About 150 ms after a paste, once the box stops changing, the newest tag is matched to the clipboard by its exact line count and swapped for a label. If the clipboard does not match, the original tag stays and still sends correctly.
- Pasting the same text again normally lands it uncollapsed; the mod folds each copy into its own label.

## Limits

- Windows only. On other systems the watcher stops after three failed starts and the mod does nothing.
- With several pastes in quick succession, only the newest gets a label; the others keep the original tag.
- Sending within about 150 ms of a paste sends it with the original tag (still correct).
- Claude Code's "paste again to expand" for long text is replaced by the label behavior.
- If you edit a label, sending is refused with a message, and your draft is put back so you can fix or re-paste it.
