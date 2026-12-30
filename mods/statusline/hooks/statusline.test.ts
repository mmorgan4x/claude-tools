import { expect, mock, test } from 'claude-code/testing'

// The status line on a mocked session: files in memory, git answered by a fake process.
const HOME = 'C:/Users/someone'
const SID = 'abc-123'
const NOW = Date.parse('2026-12-29T12:00:00Z')
const norm = (p: string) => p.replace(/\\/g, '/').toLowerCase()
const plain = (s: string) => s.replace(/\x1b\]8;;.*?\x07/g, '').replace(/\x1b\[[0-9;]*m/g, '')

type Opts = { cwd?: string; branch?: string; agentType?: string; effort?: string; notRepo?: boolean }
function world(on: any, files: Record<string, string> = {}, o: Opts = {}) {
  const cwd = o.cwd ?? `${HOME}/proj`
  const fs = new Map<string, { text: string; mtimeMs: number; version: number }>()
  for (const [k, v] of Object.entries(files)) fs.set(norm(k), { text: v, mtimeMs: NOW, version: 1 })
  let gitRuns = 0, ghRuns = 0
  on('env.get', (_: any, e: any) => ({ value: e.name === 'USERPROFILE' ? HOME : e.name === 'CLAUDE_CODE_EFFORT_LEVEL' ? o.effort : undefined }))
  on('session.id', () => ({ value: SID }))
  on('session.info', () => ({ value: { transcriptPath: `${HOME}/.claude/projects/x/${SID}.jsonl`, agentType: o.agentType } }))
  on('session.repo', () => ({ value: { root: cwd, remote: 'https://github.com/someone/proj.git', internal: false, name: null } }))
  on('session.cwd', () => ({ value: cwd }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('session.usage', () => ({
    value: {
      startedAt: 0, context: { window: 1000, tokens: 300, percent: 30 },
      rateLimits: [{ kind: 'five_hour', percentUsed: 42.5, resetsAt: new Date(NOW + 3600_000).toISOString() }],
      cost: { usd: 1.5 },
    },
  }))
  on('process.run', (_: any, e: any) => {
    if (e.argv[0] === 'gh') {
      ghRuns++
      return { value: { exitCode: 0, stdout: JSON.stringify({ number: 7, url: 'https://github.com/someone/proj/pull/7', state: 'OPEN', isDraft: false, reviewDecision: 'APPROVED' }), stderr: '' } }
    }
    gitRuns++
    if (o.notRepo) return { value: { exitCode: 128, stdout: '', stderr: 'not a git repository' } }
    return { value: { exitCode: 0, stdout: `# branch.oid 1234567890\n# branch.head ${o.branch ?? 'main'}\n# branch.ab +2 -0\n1 .M N... x\n`, stderr: '' } }
  })
  on('fs.exists', (_: any, e: any) => ({ value: fs.has(norm(e.path)) || norm(e.path).endsWith('/onedrive') }))
  on('fs.stat', (_: any, e: any) => {
    if (norm(e.path).endsWith('/statusline/.claude-plugin/plugin.json')) return { value: JSON.stringify({ version: '9.9.9' }) }
    const f = fs.get(norm(e.path)); if (!f) throw new Error('ENOENT')
    return { value: { kind: 'file', size: f.text.length, mtimeMs: f.mtimeMs, isLink: false, version: f.version } }
  })
  on('fs.read', (_: any, e: any) => {
    if (norm(e.path).endsWith('/statusline/.claude-plugin/plugin.json')) return { value: JSON.stringify({ version: '9.9.9' }) }
    const f = fs.get(norm(e.path)); if (!f) throw new Error('ENOENT')
    const off = e.offset ?? 0
    return { value: f.text.slice(off, e.length != null ? off + e.length : undefined) }
  })
  on('fs.write', (_: any, e: any) => {
    const f = fs.get(norm(e.path))
    if (e.ifVersion != null && (f?.version ?? 0) !== e.ifVersion) return { value: { isWritten: false, version: f?.version ?? 0 } }
    fs.set(norm(e.path), { text: e.text, mtimeMs: NOW, version: (f?.version ?? 0) + 1 })
    return { value: e.ifVersion != null ? { isWritten: true, version: (f?.version ?? 0) + 1 } : undefined }
  })
  on('fs.list', (_: any, e: any) => {
    const dir = norm(e.path) + '/'
    const names = [...fs.keys()].filter((k) => k.startsWith(dir) && !k.slice(dir.length).includes('/')).map((k) => k.slice(dir.length))
    if (!names.length) throw new Error('ENOENT')
    return { value: names.map((name) => ({ name, kind: 'file', size: 1 })) }
  })
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('session.measure', (_: any, e: any) => ({ changed: e.changed }))
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  on('command.run', (_: any, e: any) => ({ text: e.args === 'off' ? 'Fast mode OFF' : 'Fast mode ON' }))
  on('tool.call', () => ({ result: {} }))
  let text = ''
  on('ui.render', { component: 'StatusLine' }, (_: any, e: any) => { text = e.props.text ?? ''; return { type: 'Box', props: {} } })
  return { fs, gitRuns: () => gitRuns, ghRuns: () => ghRuns, text: () => text }
}

async function draw($: any, w: any, columns = 200, maxRows = 5) {
  const ui = await $.ui.mount({
    plugin: 'statusline', surface: 'terminal', component: 'StatusLine',
    props: { text: null, isManaged: false, isWorking: false, maxRows, columns },
  })
  await ui.unmount()
  return plain(w.text())
}

test('draws folder, git, model, context left, usage, cost, progress and resume', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const w = world(on, {
    [`${HOME}/.claude/progress/${SID}.txt`]: 'build ███░░ 60% (3/5) 14:05\nignored',
    [`${HOME}/.claude/proc-watch/state.json`]: JSON.stringify({ updated: NOW / 1000, sessions: [{ sessionId: SID, count: 3 }], orphans: [{}] }),
    [`${HOME}/.claude/sessions/42.json`]: JSON.stringify({ sessionId: SID, name: 'my work', nameSource: 'user', bridgeSessionId: 'session_x', updatedAt: 1 }),
  }, { branch: 'feature', agentType: 'reviewer', effort: 'high' })
  await $.session.start({ cwd: `${HOME}/proj`, surface: 'terminal', isInteractive: true } as any)
  await clock.advance(5_000) // git result lands on the next tick
  await $.prompt.submit({ text: 'fix the thing\nsecond line' } as any)
  const text = await draw($, w)
  const rows = text.split('\n')
  expect(rows[0]).toContain('❯ fix the thing')
  expect(rows[1]).toContain('📁 ~/proj')
  expect(rows[1]).toContain('🌿 feature ● ↑2')
  expect(rows[1]).toContain('🤖 Opus 5.5 (high) · reviewer')
  expect(rows[1]).toContain('PR #7 approved')
  expect(rows[1]).toContain('/rc')
  expect(rows[1]).toContain('🧠 CR: 70%')
  expect(rows[1]).toContain('5h: 43% (59m)')
  expect(rows[1]).toContain('💰 $1.50')
  expect(rows[1]).toContain('⚙  3 +1 orphan')
  expect(rows[2]).toMatch(/^⏳ build ███░░ 60% \(3\/5\) (2:05\sPM|14:05)$/)
  expect(rows[3]).toContain(`claude --resume ${SID}`)
  expect(rows[3]).toMatch(/claude --resume \S+  v9\.9\.9$/)
  expect(rows[3]).toContain('Session: my work')
  expect(w.gitRuns()).toBeLessThan(3)
  expect(w.ghRuns()).toBe(1)
})

test('few rows keep the status line first; a stale progress file is hidden', async ($, on) => {
  mock.clock(on, { now: NOW })
  const w = world(on, { [`${HOME}/.claude/progress/${SID}.txt`]: 'old job' })
  w.fs.get(norm(`${HOME}/.claude/progress/${SID}.txt`))!.mtimeMs = NOW - 16 * 60_000
  await $.session.start({ cwd: `${HOME}/proj`, surface: 'terminal', isInteractive: true } as any)
  const one = await draw($, w, 200, 1)
  expect(one.split('\n').length).toBe(1)
  expect(one).toContain('📁 ~/proj')
  expect(await draw($, w)).not.toContain('⏳')
})

test('logs a rising 5h % to limits.jsonl in the old format', async ($, on) => {
  mock.clock(on, { now: NOW })
  const w = world(on)
  await $.session.start({ cwd: `${HOME}/proj`, surface: 'terminal', isInteractive: true } as any)
  const log = w.fs.get(norm(`${HOME}/OneDrive/claude/usage/limits.jsonl`))?.text ?? ''
  const line = JSON.parse(log.trim().split('\n').pop()!)
  expect(line.win).toBe('five_hour')
  expect(line.pct).toBe(42.5)
  expect(line.session).toBe(SID)
  expect(line.project).toBe('proj')
  expect(line.model).toBe('claude-opus-5-5')
  expect(JSON.parse(w.fs.get(norm(`${HOME}/.claude/usage/current.json`))!.text).five_hour.pct).toBe(42.5)
})

test('worktree folder shows 🌳; no PR lookup on main', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const w = world(on, {}, { cwd: `${HOME}/proj/.claude/worktrees/wt1` })
  await $.session.start({ cwd: `${HOME}/proj`, surface: 'terminal', isInteractive: true } as any)
  await clock.advance(5_000)
  expect(await draw($, w)).toContain('🌳 wt1')
  expect(w.ghRuns()).toBe(0)
})

test('/fast on shows fast, /fast off hides it', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const w = world(on)
  await $.session.start({ cwd: `${HOME}/proj`, surface: 'terminal', isInteractive: true } as any)
  await $.command.run({ command: 'fast', args: '' } as any)
  await clock.advance(1_000)
  expect(await draw($, w)).toContain('· fast')
  await $.command.run({ command: 'fast', args: 'off' } as any)
  await clock.advance(1_000)
  expect(await draw($, w)).not.toContain('fast')
})

test('idle: git every 30 s, not every tick; a tool call refreshes it on the next tick', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const w = world(on)
  await $.session.start({ cwd: `${HOME}/proj`, surface: 'terminal', isInteractive: true } as any)
  await clock.advance(5_000) // the start counts as activity
  const base = w.gitRuns()
  await clock.advance(60_000)
  expect(w.gitRuns() - base).toBeLessThanOrEqual(2)
  const before = w.gitRuns()
  await $.tool.call({ tool: 'Bash', command: 'ls' } as any)
  await clock.advance(5_000)
  expect(w.gitRuns()).toBe(before + 1)
})

test('outside a repo git is not retried every tick', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  const w = world(on, {}, { notRepo: true })
  await $.session.start({ cwd: `${HOME}/proj`, surface: 'terminal', isInteractive: true } as any)
  await clock.advance(60_000)
  expect(w.gitRuns()).toBeLessThanOrEqual(4)
  expect(await draw($, w)).not.toContain('🌿')
})
