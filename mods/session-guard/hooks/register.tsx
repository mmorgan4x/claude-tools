import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { GuardInfo } from '../types'

// session-guard: warns (band above the prompt) when this session is
//   1. open in another window right now (heartbeat files), or
//   2. moved on by another window: assistant replies appended to the transcript
//      while this window sat idle can only come from another process, or
//   3. forked at resume: Claude Code gives a resumed session a new id (a fork) when it
//      thinks the old one is still open; the new transcript's head says so.
// Cheap: one small heartbeat write, one dir list and one stat every TICK_MS;
// the transcript is read only from the last seen offset, never whole.

const TICK_MS = 5000
const LIVE_MS = 20000 // a heartbeat older than this is a closed window
const STALE_FILE_MS = 3600000 // heartbeat files older than this get deleted
const IDLE_GRACE_MS = 5000 // replies stamped this close to our own turn are still ours
const MAX_READ = 4 * 1024 * 1024
const FORK_RECENT_MS = 120000 // a fork this close to this window's start happened at its resume
const VERSION = 6 // bump on behaviour changes; shown in the heartbeat file

const instanceId = atom({ plugin: 'session-guard', key: 'instanceId' } as const, '')
const started = atom({ plugin: 'session-guard', key: 'started' } as const, 0)
const info = atom({ plugin: 'session-guard', key: 'info' } as const, null)
const dismissed = atom({ plugin: 'session-guard', key: 'dismissed' } as const, '')
const turnsAtom = atom({ plugin: 'session-guard', key: 'turns' } as const, [] as Array<[number, number]>)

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

// module state (restarts on hot reload; that's fine: it just re-baselines)
let sid = ''
let transcript = ''
let seen = 0
let foreign = 0
let lastForeign = 0
let sawOther = false // ever saw another window's heartbeat for this session
let busy = false
// this window's own turns as [start, end] (end 0 while running), by clock time;
// a reply is ours if its timestamp falls in one (plus grace), whenever we read it
let turns: Array<[number, number]> = []
let ticking = false
let lastKind = ''
let lastForeignUuid = ''
let loadedAt = 0 // when this copy started watching this transcript
let me = ''
let myStart = 0
let guardDir = ''
let forkedFrom = '' // parent session id when this window's resume forked it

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
  loadedAt = await $.clock.now()
  sawOther = false
  forkedFrom = await forkParent($, tp, loadedAt)
}

// Claude Code writes, near the top of a forked transcript, a history-suppression line
// (cause fork_inherit, with a time) and a derived-from line naming the parent via "fork".
async function forkParent($: any, tp: string, now: number): Promise<string> {
  const head: string = await $.fs.read(tp, { offset: 0, length: 65536 }).catch(() => '')
  let at = 0
  let parent = ''
  for (const line of head.split('\n')) {
    if (line.includes('"fork_inherit"')) {
      try { at = Date.parse(JSON.parse(line).ts) || 0 } catch {}
    } else if (!parent && line.includes('"derived-from"')) {
      try {
        const d = JSON.parse(line)
        const f = (d.sessions ?? []).find((x: any) => x?.via === 'fork' && x.id && x.id !== d.sessionId)
        if (f) parent = String(f.id)
      } catch {}
    }
  }
  return parent && at && Math.abs(now - at) < FORK_RECENT_MS ? parent : ''
}

// Another window's reply: read while this window is idle AND stamped after this
// window's last turn ended (or after this copy loaded). A reply's timestamp is when
// its request started and it can reach the file well after, so our own late
// writes always carry a time inside our turn and never pass this.
function isForeign(ts: number) {
  if (busy) return false
  const lastEnd = turns.reduce((m, [, e]) => Math.max(m, e), loadedAt)
  return ts > lastEnd + IDLE_GRACE_MS
}

async function ownTurnStart($: any) {
  busy = true
  turns = await read($, turnsAtom)
  if (turns.some(([, e]) => e === 0)) return
  const now = await $.clock.now()
  turns = turns.filter(([, e]) => e === 0 || now - e < 86400000).concat([[now, 0]])
  await update($, turnsAtom, () => turns)
}

async function ownTurnEnd($: any) {
  busy = false
  const now = await $.clock.now()
  turns = (await read($, turnsAtom)).map(([s, e]) => [s, e === 0 ? now : e] as [number, number])
  await update($, turnsAtom, () => turns)
}

async function scanTranscript($: any, now: number) {
  const size = await $.fs.stat(transcript).then((s: any) => s.size).catch(() => -1)
  if (size < 0) return
  if (size < seen) seen = size // truncated/rewritten: re-baseline
  if (size === seen) return
  const offset = Math.max(seen, size - MAX_READ)
  const text: string = await $.fs.read(transcript, { offset, length: size - offset }).catch(() => '')
  const end = text.lastIndexOf('\n')
  if (end < 0) return // no complete line yet
  seen = offset + bytes(text.slice(0, end + 1))
  for (const line of text.slice(0, end).split('\n')) {
    if (!line.includes('"assistant"')) continue
    try {
      const d = JSON.parse(line)
      if (d.type !== 'assistant' || !d.uuid || d.isSidechain) continue
      if (d.message?.model === '<synthetic>') continue
      const ts = Date.parse(d.timestamp)
      if (!ts || !isForeign(ts)) continue
      foreign += 1
      lastForeign = ts
      lastForeignUuid = String(d.uuid)
    } catch {}
  }
}

async function others($: any, now: number): Promise<number> {
  // write our heartbeat, then look for live ones that aren't ours
  // kind/foreign/busy are for debugging: cat the file to see what this window shows
  await $.fs.write(hbFile(), JSON.stringify({ v: VERSION, t: now, started: myStart, kind: lastKind, foreign, busy, turns: turns.slice(-3), lastForeignUuid, lastForeignTs: lastForeign })).catch(() => {})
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

    // module variables restart on a hot reload; the turn list lives in $.state
    turns = await read($, turnsAtom)
    busy = turns.some(([, e]) => e === 0)
    const otherStarted = await others($, now)
    await scanTranscript($, now)

    let next: GuardInfo | null = null
    const base = { otherStarted, foreign, lastForeign, sessionId: sid, forkedFrom }
    if (otherStarted && foreign) next = { kind: 'both', ...base }
    else if (otherStarted) next = { kind: 'twice', ...base }
    else if (forkedFrom) next = { kind: 'forked', ...base }
    else if (foreign) next = { kind: sawOther ? 'closed' : 'offbranch', ...base }

    lastKind = next?.kind ?? ''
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
    await ownTurnStart($)
    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    if (!e.agentId) await ownTurnStart($)
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (!(e as any).agentId) await ownTurnEnd($)
    return next(e)
  })

  // the engine's own word on whether a turn runs; raised again when this copy
  // loads or reloads while the session is busy, so a reload mid-turn is covered
  on('session.state', async ($, e, next) => {
    if (e.status === 'busy' && !busy) await ownTurnStart($)
    else if (e.status === 'idle' && busy) await ownTurnEnd($)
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
    const n = `${i.foreign} ${i.foreign === 1 ? 'reply' : 'replies'}`
    const msg =
      i.kind === 'forked'
        ? `⚠  Resume forked a new session: ${i.forkedFrom.slice(0, 8)} was still open. Close that window, then /exit + claude --resume ${i.forkedFrom}`
        : i.kind === 'twice'
        ? `⚠  Session also open in another window (since ${clock(i.otherStarted)})`
        : i.kind === 'both'
          ? `⚠  Session's other window is ${n} ahead: stop here`
          : i.kind === 'closed'
            ? `⚠  Session off main branch: a closed window added ${n}. /exit + --resume`
            : `⚠  Session off main branch: another window added ${n}. /exit + --resume`
    const color = i.kind === 'twice' || i.kind === 'both' || i.kind === 'forked' ? 'error' : 'warning'

    return (
      <Box gap="sm">
        <Text color={color}>{msg}</Text>
        <Button key="dismiss" label="Dismiss" onPress={() => update($, dismissed, () => keyOf(i))} />
      </Box>
    )
  })
}
