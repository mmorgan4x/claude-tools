import { expect, mock, test } from 'claude-code/testing'

// session-guard on a mocked clock with an in-memory file system.
const SID = 'sess-1'
const TP = 'C:/u/.claude/projects/proj/sess-1.jsonl'
const DIR = 'C:/u/.claude/session-guard/sess-1'
const norm = (p: string) => p.replace(/\\/g, '/').toLowerCase()

function world(on: any, clock: any) {
  const files = new Map<string, { text: string; mtimeMs: number }>()
  const put = (p: string, text: string) => files.set(norm(p), { text, mtimeMs: clock.now() })
  put(TP, '{"type":"user","uuid":"u0"}\n')
  const state = new Map<string, unknown>()
  on('session.id', () => ({ value: SID }))
  on('session.info', () => ({ value: { transcriptPath: TP } }))
  on('state.get', (_: any, e: any) => ({ value: { value: state.get(e.key), version: 1 } }))
  on('state.set', (_: any, e: any) => { state.set(e.key, e.value); return { value: { isSet: true, version: 2 } } })
  on('fs.stat', (_: any, e: any) => {
    const f = files.get(norm(e.path)); if (!f) throw new Error('stat failed: ENOENT')
    return { value: { kind: 'file', size: f.text.length, mtimeMs: f.mtimeMs, isLink: false } }
  })
  on('fs.read', (_: any, e: any) => {
    const f = files.get(norm(e.path)); if (!f) throw new Error('ENOENT')
    const o = e.offset ?? 0
    return { value: f.text.slice(o, e.length === undefined ? undefined : o + e.length) }
  })
  on('fs.write', (_: any, e: any) => { put(e.path, e.text); return { value: undefined } })
  on('fs.remove', (_: any, e: any) => { files.delete(norm(e.path)); return { value: undefined } })
  on('fs.list', (_: any, e: any) => {
    const d = norm(e.path) + '/'
    const out = [...files.entries()].filter(([k]) => k.startsWith(d) && !k.slice(d.length).includes('/'))
      .map(([k, f]) => ({ name: k.slice(d.length), kind: 'file', size: f.text.length, mtimeMs: f.mtimeMs, isLink: false }))
    return { value: out }
  })
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('turn.start', () => ({ turnId: 't' }))
  on('turn.complete', () => ({ text: '' }))
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  const reply = (uuid: string, at?: number) => {
    const f = files.get(norm(TP))!
    put(TP, f.text + JSON.stringify({ type: 'assistant', uuid, timestamp: new Date(at ?? clock.now()).toISOString(), message: { model: 'm' } }) + '\n')
  }
  const otherWindow = (started: number) => put(`${DIR}/other.json`, JSON.stringify({ t: clock.now(), started }))
  return { files, state, reply, otherWindow, info: () => state.get('info') as any }
}
const end = { answer: 'ok', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer' } as any

test('quiet when alone, and own replies during a turn do not count', async ($, on) => {
  const clock = mock.clock(on, { now: Date.parse('2026-12-28T19:00:00Z') })
  const w = world(on, clock)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true } as any)
  await clock.advance(5_000)
  await $.turn.start({ text: 'hi', turnId: 't' } as any)
  w.reply('a1')
  await clock.advance(5_000)
  await $.turn.complete(end)
  await clock.advance(10_000)
  expect(w.info() ?? null).toBe(null)
})

test('another live window shows "twice", its replies make it "both"', async ($, on) => {
  const clock = mock.clock(on, { now: Date.parse('2026-12-28T19:00:00Z') })
  const w = world(on, clock)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true } as any)
  await clock.advance(5_000)
  w.otherWindow(clock.now() - 60_000)
  await clock.advance(5_000)
  expect(w.info()?.kind).toBe('twice')
  w.reply('b1'); w.otherWindow(clock.now() - 60_000)
  await clock.advance(5_000)
  expect(w.info()?.kind).toBe('both')
  expect(w.info()?.foreign).toBe(1)
})

test('replies while idle with no heartbeat seen are "offbranch"', async ($, on) => {
  const clock = mock.clock(on, { now: Date.parse('2026-12-28T19:00:00Z') })
  const w = world(on, clock)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true } as any)
  await clock.advance(10_000)
  w.reply('c1')
  await clock.advance(5_000)
  expect(w.info()?.kind).toBe('offbranch')
})

test('a window that closed after writing gives "closed"', async ($, on) => {
  const clock = mock.clock(on, { now: Date.parse('2026-12-28T19:00:00Z') })
  const w = world(on, clock)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true } as any)
  w.otherWindow(clock.now())
  await clock.advance(10_000)
  w.otherWindow(clock.now())
  w.reply('d1')
  await clock.advance(30_000) // heartbeat now stale
  expect(w.info()?.kind).toBe('closed')
})

test('the band draws the warning on every surface', async ($, on) => {
  const clock = mock.clock(on, { now: Date.parse('2026-12-28T19:00:00Z') })
  const w = world(on, clock)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true } as any)
  w.otherWindow(Date.parse('2026-12-28T18:41:00Z'))
  await clock.advance(5_000)
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ plugin: 'session-guard', component: 'AbovePrompt', surface,
      props: { hasSurvey: false, isCollapsed: false, isWorking: false } } as any)
    const t = await ui.find({ type: 'Text', text: /Session also open in another window/ })
    expect(t).toBeTruthy()
    await ui.unmount()
  }
})

test('a reply written during our own turn but read late still counts as ours', async ($, on) => {
  const clock = mock.clock(on, { now: Date.parse('2026-12-28T19:00:00Z') })
  const w = world(on, clock)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true } as any)
  await clock.advance(5_000)
  await $.turn.start({ text: 'hi', turnId: 't' } as any)
  await clock.advance(1_000)
  const stamped = clock.now()
  await $.turn.complete(end)
  await clock.advance(20_000)
  w.reply('own-late', stamped) // stamped mid-turn, reaches the file (or is read) late
  await clock.advance(10_000)
  expect(w.info() ?? null).toBe(null)
})

test('a reload mid-turn: the engine says busy, so our replies stay ours', async ($, on) => {
  const clock = mock.clock(on, { now: Date.parse('2026-12-28T19:00:00Z') })
  const w = world(on, clock)
  on('session.state', (_: any, e: any) => ({ status: e.status }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true } as any)
  await $.session.state({ status: 'busy' } as any) // what a reload mid-turn raises
  await clock.advance(5_000)
  w.reply('mine-after-reload')
  await clock.advance(10_000)
  expect(w.info() ?? null).toBe(null)
})

test('a long reply stamped before a mid-turn reload is still ours', async ($, on) => {
  const clock = mock.clock(on, { now: Date.parse('2026-12-28T19:00:00Z') })
  const w = world(on, clock)
  on('session.state', (_: any, e: any) => ({ status: e.status }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true } as any)
  await clock.advance(10_000)
  const requestStarted = clock.now()
  await clock.advance(10_000)
  await $.session.state({ status: 'busy' } as any) // reload lands while the reply streams
  await clock.advance(5_000)
  w.reply('long-thinking', requestStarted) // written now, stamped 15 s ago
  await clock.advance(10_000)
  expect(w.info() ?? null).toBe(null)
})

const forkHead = (at: number) => [
  { type: 'history-suppression', sessionId: SID, cause: 'fork_inherit', ts: new Date(at).toISOString() },
  { type: 'derived-from', v: 1, sessionId: SID, sessions: [
    { type: 'claude_code_session', id: 'old-1', via: 'compact' },
    { type: 'claude_code_session', id: 'parent-1', via: 'fork' }] },
  { type: 'user', uuid: 'u0' },
].map(x => JSON.stringify(x)).join('\n') + '\n'

test('a resume that just forked the session shows "forked" with the parent id', async ($, on) => {
  const clock = mock.clock(on, { now: Date.parse('2026-12-28T19:00:00Z') })
  const w = world(on, clock)
  w.files.set(norm(TP), { text: forkHead(clock.now() - 3_000), mtimeMs: clock.now() })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true } as any)
  await clock.advance(5_000)
  expect(w.info()?.kind).toBe('forked')
  expect(w.info()?.forkedFrom).toBe('parent-1')
  const ui = await $.ui.mount({ plugin: 'session-guard', component: 'AbovePrompt', surface: 'terminal',
    props: { hasSurvey: false, isCollapsed: false, isWorking: false } } as any)
  expect(await ui.find({ type: 'Text', text: /claude --resume parent-1/ })).toBeTruthy()
  await ui.unmount()
})

test('an old fork (resumed again later) stays quiet', async ($, on) => {
  const clock = mock.clock(on, { now: Date.parse('2026-12-28T19:00:00Z') })
  const w = world(on, clock)
  w.files.set(norm(TP), { text: forkHead(clock.now() - 3_600_000), mtimeMs: clock.now() })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true } as any)
  await clock.advance(5_000)
  expect(w.info() ?? null).toBe(null)
})
