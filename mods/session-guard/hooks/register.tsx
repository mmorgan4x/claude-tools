import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { GuardInfo } from '../types'

// session-guard: warns (band above the prompt) when this session is
//   1. open in another window right now (heartbeat files), or
//   2. moved on by another window: assistant replies appended to the transcript
//      while this window sat idle can only come from another process.
// Cheap: one small heartbeat write, one dir list and one stat every TICK_MS;
// the transcript is read only from the last seen offset, never whole.

const TICK_MS = 5000
const LIVE_MS = 20000 // a heartbeat older than this is a closed window
const STALE_FILE_MS = 3600000 // heartbeat files older than this get deleted
const IDLE_GRACE_MS = 5000 // writes this soon after our own turn are still ours
const MAX_READ = 4 * 1024 * 1024

const instanceId = atom({ plugin: 'session-guard', key: 'instanceId' } as const, '')
const started = atom({ plugin: 'session-guard', key: 'started' } as const, 0)
const info = atom({ plugin: 'session-guard', key: 'info' } as const, null)
const dismissed = atom({ plugin: 'session-guard', key: 'dismissed' } as const, '')

const keyOf = (i: GuardInfo) => `${i.sessionId}|${i.kind}|${i.otherStarted}|${i.foreign}`
const clock = (ms: number) => {
  const d = new Date(ms)
  const h = d.getHours() % 12 || 12
  return `${h}:${String(d.getMinutes()).padStart(2, '0')} ${d.getHours() < 12 ? 'AM' : 'PM'}`
}
// UTF-8 byte length without TextEncoder
const bytes = (s: string) => {
  let n = 0
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c < 0x80) n += 1
    else if (c < 0x800) n += 2
    else if (c >= 0xd800 && c < 0xdc00) { n += 4; i++ }
    else n += 3
  }
  return n
}
const ago = (ms: number) => {
  const m = Math.round(ms / 60000)
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`
}
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`

// module state (restarts on hot reload; that's fine: it just re-baselines)
let sid = ''
let transcript = ''
let seen = 0
let foreign = 0
let lastForeign = 0
let sawOther = false // ever saw another window's heartbeat for this session
let busy = false
let lastTurnEnd = 0
let ticking = false
let me = ''
let myStart = 0
let guardDir = ''

const hbFile = () => `${guardDir}/${me}.json`

async function ensureIdentity($: any) {
  if (me) return
  me = await read($, instanceId)
  myStart = await read($, started)
  if (!me) {
    me = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    myStart = await $.clock.now()
    await update($, instanceId, () => me)
    await update($, started, () => myStart)
  }
}

async function rebase($: any, newSid: string, tp: string) {
  if (guardDir && me) await $.fs.remove(hbFile()).catch(() => {})
  sid = newSid
  transcript = tp
  // <config>/projects/<project>/<sid>.jsonl -> <config>/session-guard/<sid>
  const parts = tp.replace(/\\/g, '/').split('/')
  guardDir = `${parts.slice(0, -3).join('/')}/session-guard/${sid}`
  seen = await $.fs.stat(tp).then((s: any) => s.size).catch(() => 0)
  foreign = 0
  lastForeign = 0
  sawOther = false
}

async function scanTranscript($: any, now: number) {
  const size = await $.fs.stat(transcript).then((s: any) => s.size).catch(() => -1)
  if (size < 0) return
  if (size < seen) seen = size // truncated/rewritten: re-baseline
  if (size === seen) return
  const idle = !busy && now - lastTurnEnd > IDLE_GRACE_MS
  const offset = Math.max(seen, size - MAX_READ)
  const text: string = await $.fs.read(transcript, { offset, length: size - offset }).catch(() => '')
  const end = text.lastIndexOf('\n')
  if (end < 0) return // no complete line yet
  seen = offset + bytes(text.slice(0, end + 1))
  if (!idle) return
  for (const line of text.slice(0, end).split('\n')) {
    if (!line.includes('"assistant"')) continue
    try {
      const d = JSON.parse(line)
      if (d.type !== 'assistant' || !d.uuid || d.isSidechain) continue
      if (d.message?.model === '<synthetic>') continue
      foreign += 1
      lastForeign = Date.parse(d.timestamp) || now
    } catch {}
  }
}

async function others($: any, now: number): Promise<number> {
  // write our heartbeat, then look for live ones that aren't ours
  await $.fs.write(hbFile(), JSON.stringify({ t: now, started: myStart })).catch(() => {})
  const entries = await $.fs.list(guardDir).catch(() => [])
  let oldest = 0
  for (const f of entries) {
    if (f.kind !== 'file' || !f.name.endsWith('.json') || f.name === `${me}.json`) continue
    if (now - f.mtimeMs > STALE_FILE_MS) {
      await $.fs.remove(`${guardDir}/${f.name}`).catch(() => {})
      continue
    }
    if (now - f.mtimeMs > LIVE_MS) continue
    const hb = await $.fs.read(`${guardDir}/${f.name}`).then(JSON.parse).catch(() => null)
    const s = Number(hb?.started) || f.mtimeMs
    if (!oldest || s < oldest) oldest = s
  }
  if (oldest) sawOther = true
  return oldest
}

async function tick($: any) {
  if (ticking) return
  ticking = true
  try {
    await ensureIdentity($)
    const now = await $.clock.now()
    const newSid = await $.session.id().catch(() => '')
    const tp = (await $.session.info().catch(() => ({ transcriptPath: '' }))).transcriptPath
    if (!newSid || !tp) return
    if (newSid !== sid || tp !== transcript) await rebase($, newSid, tp)

    const otherStarted = await others($, now)
    await scanTranscript($, now)

    let next: GuardInfo | null = null
    const base = { otherStarted, foreign, lastForeign, sessionId: sid }
    if (otherStarted && foreign) next = { kind: 'both', ...base }
    else if (otherStarted) next = { kind: 'twice', ...base }
    else if (foreign) next = { kind: sawOther ? 'closed' : 'offbranch', ...base }

    const cur = await read($, info)
    if (JSON.stringify(cur) !== JSON.stringify(next)) await update($, info, () => next)
  } finally {
    ticking = false
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const r = await next(e)
    $.clock.every(TICK_MS, () => void tick($))
    void tick($)
    return r
  })

  on('prompt.submit', async ($, e, next) => {
    busy = true
    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    if (!e.agentId) busy = true
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (!(e as any).agentId) {
      busy = false
      lastTurnEnd = await $.clock.now()
    }
    return next(e)
  })

  on('session.end', async ($, e, next) => {
    if (guardDir && me) await $.fs.remove(hbFile()).catch(() => {})
    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const i = await read($, info)
    if (!i || e.props.hasSurvey || (await read($, dismissed)) === keyOf(i)) return next(e)

    const { Box, Button, Text } = $.ui.resolve(e)
    const resume = `claude --resume ${i.sessionId}`
    const n = plural(i.foreign, 'new reply')
    const msg =
      i.kind === 'twice'
        ? `⚠  This session is also open in another window (started ${clock(i.otherStarted)}): both write to it. /exit here, or restart with --fork-session`
        : i.kind === 'both'
          ? `⚠  Open in another window (started ${clock(i.otherStarted)}) AND it is ahead of you by ${n}: stop here to avoid diverging`
          : i.kind === 'closed'
            ? `⚠  Off main branch: a closed window continued this session (${n}). /exit, then ${resume} to load them`
            : `⚠  Off main branch: another window added ${n} after your last one (${ago(Date.now() - i.lastForeign)}). /exit, then ${resume}`
    const color = i.kind === 'twice' || i.kind === 'both' ? 'error' : 'warning'

    return (
      <Box gap="sm">
        <Text color={color}>{msg}</Text>
        <Button key="dismiss" label="Dismiss" onPress={() => update($, dismissed, () => keyOf(i))} />
      </Box>
    )
  })
}
