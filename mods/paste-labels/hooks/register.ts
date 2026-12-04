import type { EngineInterface as Engine, Register } from 'claude-code'

// The engine's collapsed paste: [Pasted text #N] or [Pasted text #N +L lines]
const TAG = /\[Pasted text #(\d+)(?: \+(\d+) lines?)?\]/g
// One long-lived PowerShell prints the clipboard as a base64 line each time it changes, and an
// empty line for short text: only long text is ever collapsed, so short copies (passwords) stay in it.
// The sequence number check avoids opening the clipboard on every tick; base64 avoids code page mangling.
const WATCH = `
Add-Type -Namespace W -Name C -MemberDefinition '[DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();'
$seq = -1
while ($true) {
  $s = [W.C]::GetClipboardSequenceNumber()
  if ($s -ne $seq) {
    $seq = $s
    $t = "$(Get-Clipboard -Raw)"
    if ($t.Length -le 800 -and ($t.TrimEnd() -split [char]10).Count -le 3) { $t = '' }
    [Console]::Out.WriteLine([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($t)))
    [Console]::Out.Flush()
  }
  Start-Sleep -Milliseconds 100
}`
const SETTLE_MS = 150 // the box must hold still this long before a swap
const KEEP = 50
const MAX_FAILED_STARTS = 3
const LABELS = { plugin: 'paste-labels', key: 'labels' } as const

let clipboard = ''                  // latest long clipboard text from the watcher, '' when short
const handled = new Set<string>()  // engine tags already looked at
let lastTag = 0                    // highest paste number seen, for numbering labels of uncollapsed repeats
let queue: Promise<void> = Promise.resolve()

// the engine collapses a paste of more than 3 lines or 800 characters
function isLong(raw: string) {
  return raw.split('\n').length > 3 || raw.length > 800
}

function decode(b64: string) {
  const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0))
  return new TextDecoder().decode(bytes).replace(/\r\n/g, '\n').replace(/\n+$/, '')
}

async function watchClipboard($: Engine) {
  for (let failed = 0; failed < MAX_FAILED_STARTS; ) {
    const startedAt = Date.now()
    let pending = ''
    try {
      for await (const { stream, text } of $.process.spawn({ argv: ['powershell', '-NoProfile', '-NonInteractive', '-Command', WATCH] })) {
        if (stream !== 'stdout') continue
        pending += text
        const end = pending.lastIndexOf('\n')
        if (end < 0) continue
        const lines = pending.slice(0, end).trim().split('\n')
        pending = pending.slice(end + 1)
        clipboard = decode((lines.at(-1) ?? '').trim())
      }
    } catch {
      // failed to start or died; counted below
    }
    // a watcher that ran a while and then died is restarted without counting against it
    failed = Date.now() - startedAt < 10_000 ? failed + 1 : 0
    await $.clock.sleep(5000) // rejects once the module unloads, ending the loop
  }
}

// same length as the engine's tag, so nothing on the line moves when it is swapped
function labelFor(tag: string, n: string, lines: string | undefined, raw: string) {
  const flat = raw.replace(/\s+/g, ' ').trim().replace(/[[\]]/g, '')
  const start = `[#${n} `
  const end = lines ? ` +${lines}]` : ']'
  const room = Math.max(1, tag.length - start.length - end.length)
  return start + (flat.length > room ? `${flat.slice(0, room - 1)}…` : flat.padEnd(room)) + end
}

async function swap($: Engine) {
  // wait until the box holds still: a fill while a paste is still landing freezes it as plain text
  let box = await $.prompt.read()
  for (;;) {
    await $.clock.sleep(SETTLE_MS)
    const again = await $.prompt.read()
    if (again.text === box.text && again.cursor === box.cursor) break
    box = again
  }
  let text = box.text
  let cursor = box.cursor
  const added: Record<string, string> = {}
  // replaces [at, at + length) with insert, keeping the caret on the same character
  const splice = (at: number, length: number, insert: string) => {
    text = text.slice(0, at) + insert + text.slice(at + length)
    if (cursor >= at + length) cursor += insert.length - length
    else if (cursor > at) cursor = at + insert.length
  }

  // the engine can reuse a tag for the same text pasted again, so forget tags no longer in the box
  for (const tag of handled) if (!text.includes(tag)) handled.delete(tag)
  const tags = [...text.matchAll(TAG)]
  tags.forEach(m => (lastTag = Math.max(lastTag, Number(m[1]))))
  const fresh = tags.filter(m => !handled.has(m[0]))
  fresh.forEach(m => handled.add(m[0]))
  const raw = clipboard
  if (!raw) return

  if (fresh.length) {
    // shortcut: the clipboard stands in for the paste, so only the newest tag can be matched to it;
    // older tags keep the engine's text, which still sends correctly
    const newest = fresh.reduce((a, b) => (Number(b[1]) > Number(a[1]) ? b : a))
    // the engine counts lines after the first; any other count means the clipboard is not this paste
    if (raw.split('\n').length === Number(newest[2] ?? 0) + 1) {
      const label = labelFor(newest[0], newest[1]!, newest[2], raw)
      added[label] = raw
      splice(newest.index!, newest[0].length, label)
    }
  }
  // pasting the same text again lands it uncollapsed; fold each copy into a label of its own
  for (let at = text.indexOf(raw); at >= 0; at = text.indexOf(raw)) {
    const n = String(++lastTag)
    const extra = raw.split('\n').length - 1
    const label = labelFor(`[Pasted text #${n}${extra ? ` +${extra} lines` : ''}]`, n, extra ? String(extra) : undefined, raw)
    added[label] = raw
    splice(at, raw.length, label)
  }
  if (text === box.text) return

  // labels live in session state, so a reload between paste and send still expands them
  const { value = {} } = await $.state.get(LABELS)
  const entries = Object.entries({ ...value, ...added })
  await $.state.set(LABELS, Object.fromEntries(entries.slice(-KEEP)))
  await $.prompt.fill({ text, cursor, mode: 'replace' })
}

async function restoreDraft($: Engine, text: string) {
  await $.clock.sleep(0)
  await $.prompt.fill({ text, mode: 'replace' })
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    void watchClipboard($)
    return started
  })

  // a paste raises no prompt.edit; it lands as an engine write. Swaps run one at a time.
  on('prompt.change', { origin: { kind: 'engine' } }, ($, e, next) => {
    if (e.text.includes('[Pasted text #') || (clipboard && e.text.includes(clipboard)))
      queue = queue.then(() => swap($)).catch(() => {})
    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    const { value: labels = {} } = await $.state.get(LABELS)
    let text = e.text
    for (const [label, raw] of Object.entries(labels)) {
      if (text.includes(label)) text = text.split(label).join(raw)
      // an edited label would send its text instead of the paste: refuse, and put the draft back
      else if (text.includes(label.slice(0, label.indexOf(' ') + 1))) {
        void restoreDraft($, e.text)
        return { drop: `paste-labels: label ${label.slice(0, label.indexOf(' '))}] was edited, so its pasted text would be lost. Fix the label or paste again.` }
      }
    }
    return next(text === e.text ? e : { ...e, text })
  }).catch(($, e, next) => next(e)) // a fault here must never block sending
}
