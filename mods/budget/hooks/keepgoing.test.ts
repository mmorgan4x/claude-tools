import { expect, mock, test } from 'claude-code/testing'

// The budget mod's keep-going and resume, on a mocked clock. Files live in memory; prompt.submit is recorded.
const HOME = 'C:\\Users\\someone'
const DIR = 'C:/Users/someone/.claude/usage/budgets'
const SID = 'test-session'

const norm = (p: string) => p.replace(/\\/g, '/').toLowerCase()
function world(on: any, budget: Record<string, unknown>, rateLimits: any[] = []) {
  const files = new Map<string, string>([[norm(`${DIR}/${SID}.json`), JSON.stringify(budget)]])
  const submitted: string[] = []
  on('env.get', (_: any, e: any) => ({ value: e.name === 'USERPROFILE' ? HOME : undefined }))
  on('session.info', () => ({ value: { transcriptPath: `C:/x/${SID}.jsonl` } }))
  on('session.usage', () => ({ value: { startedAt: 0, rateLimits } }))
  on('fs.read', (_: any, e: any) => {
    if (!files.has(norm(e.path))) throw new Error('ENOENT')
    return { value: files.get(norm(e.path)) }
  })
  on('fs.write', (_: any, e: any) => { files.set(norm(e.path), e.text); return { value: undefined } })
  on('ui.status', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  on('prompt.submit', (_: any, e: any) => { submitted.push(e.text); return { text: e.text } })
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('turn.start', () => ({ turnId: 't' }))
  on('turn.complete', () => ({ text: '' }))
  on('tool.call', () => ({ result: {} }))
  return { files, submitted, budget: () => JSON.parse(files.get(norm(`${DIR}/${SID}.json`))!), log: () => files.get(norm(`${DIR}/${SID}.mod.log`)) || '' }
}
const end = { answer: 'done', durationMs: 1, isAborted: false, turnId: 't', reason: 'completed' } as any

test('a turn that ends is followed by a keep-going prompt after 20 s', async ($, on) => {
  const clock = mock.clock(on, { now: Date.parse('2026-11-27T19:00:00Z') })
  const w = world(on, { goal: 'build the roadmap', pause5h: 95, steps: [] })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true } as any)
  await $.turn.start({ text: 'go', turnId: 't' } as any)
  await $.tool.call({ tool: 'Bash', command: 'ls' } as any)
  await $.turn.complete(end)
  await clock.advance(19_000)
  expect(w.submitted.length).toBe(0)
  await clock.advance(2_000)
  expect(w.submitted.length).toBe(1)
  expect(w.submitted[0]).toMatch(/Keep going/)
  expect(w.log()).toMatch(/nudge: submitted/)
})

test('typing within the 20 s cancels the nudge; "pause" turns keep-going off, "go" back on', async ($, on) => {
  const clock = mock.clock(on, { now: Date.parse('2026-11-27T19:00:00Z') })
  const w = world(on, { goal: 'g', pause5h: 95, steps: [] })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true } as any)
  await $.turn.complete(end)
  await $.prompt.submit({ text: 'pause' } as any)
  await clock.advance(60_000)
  expect(w.submitted.length).toBe(1) // only the person's own prompt reached the engine
  expect(w.budget().keepGoing).toBe(false)
  await $.turn.complete(end)
  await clock.advance(60_000)
  expect(w.submitted.length).toBe(1)
  await $.prompt.submit({ text: 'go' } as any)
  expect(w.budget().keepGoing).toBe(true)
  await $.turn.complete(end)
  await clock.advance(21_000)
  expect(w.submitted.at(-1)).toMatch(/Keep going/)
})

test('while paused for the 5h limit it waits for the reset instead of nudging', async ($, on) => {
  const now = Date.parse('2026-11-27T19:00:00Z')
  const clock = mock.clock(on, { now })
  const w = world(on, { goal: 'g', pause5h: 95, steps: [], pausedUntil: now / 1000 + 3600 })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true } as any)
  await $.turn.complete(end)
  await clock.advance(30 * 60_000)
  expect(w.submitted.length).toBe(0)
  await clock.advance(31 * 60_000)
  expect(w.submitted.length).toBe(1)
  expect(w.submitted[0]).toMatch(/5h window has reset/)
})

test('two nudged turns in a row without work stop the nudges (Claude is blocked)', async ($, on) => {
  const clock = mock.clock(on, { now: Date.parse('2026-11-27T19:00:00Z') })
  const w = world(on, { goal: 'g', pause5h: 95, steps: [] })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true } as any)
  await $.turn.complete(end)
  await clock.advance(21_000) // nudge 1
  await $.turn.start({ text: '', turnId: 't' } as any)
  await $.turn.complete(end) // no tool calls
  await clock.advance(21_000) // nudge 2
  await $.turn.start({ text: '', turnId: 't' } as any)
  await $.turn.complete(end) // no tool calls again
  await clock.advance(60_000)
  expect(w.submitted.length).toBe(2)
})

// 2026-11-27 bug: a budget re-set mid-window got pausedCycle from the old hook but no pausedUntil; above pause5h the
// mod kept nudging every 20 s instead of waiting for the reset.
test('above pause5h a turn that ends pauses until the reset, even with a stale pausedCycle and no tool call', async ($, on) => {
  const now = Date.parse('2026-11-27T19:00:00Z')
  const clock = mock.clock(on, { now })
  const reset = now / 1000 + 7200
  const w = world(on, { goal: 'g', pause5h: 93, steps: [], cycles: [reset], pausedCycle: 1 },
    [{ kind: 'five_hour', percentUsed: 94, resetsAt: new Date(reset * 1000).toISOString() }, { kind: 'seven_day', percentUsed: 80 }])
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true } as any)
  await $.turn.start({ text: '', turnId: 't' } as any)
  await $.turn.complete(end)
  await clock.advance(60 * 60_000)
  expect(w.submitted.filter((t) => /Keep going/.test(t)).length).toBe(0)
  expect(w.budget().pausedUntil).toBe(reset)
  expect(w.budget().handler).toBe('mod')
  await clock.advance(62 * 60_000)
  expect(w.submitted.at(-1)).toMatch(/5h window has reset/)
})

test('below pause5h it still nudges', async ($, on) => {
  const now = Date.parse('2026-11-27T19:00:00Z')
  const clock = mock.clock(on, { now })
  const reset = now / 1000 + 7200
  const w = world(on, { goal: 'g', pause5h: 95, steps: [] }, [{ kind: 'five_hour', percentUsed: 50, resetsAt: new Date(reset * 1000).toISOString() }])
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true } as any)
  await $.turn.start({ text: '', turnId: 't' } as any)
  await $.tool.call({ tool: 'Bash', command: 'ls' } as any)
  await $.turn.complete(end)
  await clock.advance(21_000)
  expect(w.submitted.at(-1)).toMatch(/Keep going/)
  expect(w.budget().pausedUntil).toBe(undefined)
})
