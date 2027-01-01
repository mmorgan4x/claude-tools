import { expect, mock, test } from 'claude-code/testing'

const TP = 'C:/u/.claude/projects/p/s.jsonl'
const CFG = 'c:/u/.claude.json'

function world(on: any, clock: any) {
  let acct = { accountUuid: 'A', emailAddress: 'a@x' }
  let mtime = 1
  const ran: string[] = []
  const state = new Map<string, unknown>()
  on('session.info', () => ({ value: { transcriptPath: TP } }))
  on('state.get', (_: any, e: any) => ({ value: { value: state.get(e.key), version: 1 } }))
  on('state.set', (_: any, e: any) => { state.set(e.key, e.value); return { value: { isSet: true, version: 2 } } })
  on('fs.exists', () => ({ value: false }))
  on('fs.stat', (_: any, e: any) => {
    if (e.path.replace(/\\/g, '/').toLowerCase() !== CFG) throw new Error('stat failed: ENOENT ' + e.path)
    return { value: { kind: 'file', size: 10, mtimeMs: mtime, isLink: false } }
  })
  let startup = false
  on('fs.read', () => ({ value: JSON.stringify({ oauthAccount: acct, remoteControlAtStartup: startup }) }))
  on('ui.toast', (_: any, e: any) => { ran.push('toast:' + e.text); return { value: undefined } })
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('command.run', (_: any, e: any) => { ran.push(`${e.command}:${e.origin.kind}`); return { text: '' } })
  return { ran, state, setStartup: (v: boolean) => { startup = v; mtime += 1 }, switchTo: (id: string) => { acct = { accountUuid: id, emailAddress: `${id}@x` }; mtime += 1 } }
}

test('reconnects Remote Control after the account changes, only if it was on', async ($, on) => {
  const clock = mock.clock(on, { now: 0 })
  const w = world(on, clock)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true } as any)
  await clock.advance(5_000)
  w.switchTo('B') // rc off: nothing happens
  await clock.advance(10_000)
  expect(w.ran.length).toBe(0)

  await $.command.run({ command: 'remote-control', args: '', origin: { kind: 'composer' } } as any)
  await clock.advance(5_000)
  w.switchTo('C')
  await clock.advance(20_000)
  expect(w.ran.filter(r => r.endsWith(':plugin')).length).toBe(1)
  await clock.advance(15_000) // no repeat while the account stays put
  expect(w.ran.filter(r => r.endsWith(':plugin')).length).toBe(1)
})

test('with remoteControlAtStartup every session reconnects', async ($, on) => {
  const clock = mock.clock(on, { now: 0 })
  const w = world(on, clock)
  w.setStartup(true)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true } as any)
  await clock.advance(5_000)
  w.switchTo('B')
  await clock.advance(20_000)
  expect(w.ran.filter(r => r.endsWith(':plugin')).length).toBe(1)
})

test('Claude in Chrome: after a switch, checks browsers and toasts a fix when none', async ($, on) => {
  const clock = mock.clock(on, { now: 0 })
  const w = world(on, clock)
  let calls = 0
  on('mcp.call', () => { calls++; return { value: { content: [{ type: 'text', text: 'No connected browsers' }], isError: false } } })
  on('tool.call', () => ({ result: { content: [] } }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true } as any)
  await clock.advance(5_000)
  w.switchTo('B') // chrome never used: nothing
  await clock.advance(10_000)
  expect(calls).toBe(0)
  await $.tool.call({ tool: 'mcp__claude-in-chrome__tabs_context_mcp', input: {} } as any).catch(() => {})
  w.switchTo('C')
  await clock.advance(10_000)
  expect(calls).toBe(1)
  expect(w.ran.some(r => r.startsWith('toast:Claude in Chrome: no browser'))).toBe(true)
})
