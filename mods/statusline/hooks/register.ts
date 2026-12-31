// Status line as a mod: a port of ../../../statusline/statusline.mjs (no Node, no settings.json entries).
// Rows (up to 4, fewer when the footer has less room):
//   ❯ last prompt (drawn like a user message)
//   📁 folder | ⎇ branch ✓/● ↑↓ | 🤖 model | 🧠 CR: context left | 📋 todos | 📊 5h / 7d | cache | 💰 cost
//     | ⚙ processes (proc-watch)                                             /rc (right edge)
//   ⏳ progress (first line of ~/.claude/progress/<session>.txt, updated in the last 15 min)
//   Session: name (centred) … claude --resume <session id> (right edge)
// Data is gathered every TICK_MS (and on prompt submit / usage change) into $.state; the render hook only lays it out,
// so a redraw never touches the disk or runs git. Also logs 5h/7d usage to <data>/usage/limits.jsonl like
// usage/record.mjs did.
import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'
import type { Segment, View } from '../types'

const view = atom({ plugin: 'statusline', key: 'view' } as const, null)
const fastMode = atom({ plugin: 'statusline', key: 'fast' } as const, null)
// Last effort the main loop sent: in $.state so a mod reload doesn't blank "(medium)" until the next request.
const effortSeen = atom({ plugin: 'statusline', key: 'effort' } as const, '')

const TICK_MS = 5000
const GIT_TIMEOUT_MS = 1500
const CTX_WARN_LEFT = 25
const CTX_CRIT_LEFT = 10
const RATE_CRIT_PCT = 80
const DIR_MAX = 40
const TAIL_BYTES = 256 * 1024
const CHUNK = 4 * 1024 * 1024
const SEP = ' | '
const PROC_STALE_S = 120
const PROGRESS_STALE_MS = 15 * 60 * 1000
const JITTER_S = 120
// How often each part is refreshed. A tick runs every TICK_MS but only does the parts that are due, so an idle session
// costs a few small file reads every 5 s and one git status every 30 s.
const GIT_IDLE_MS = 30_000 // git status while nothing happened; after a tool call, prompt or turn end: next tick
const SESSIONS_MS = 10_000 // ~/.claude/sessions (/rc badge, session name)
const STYLE_MS = 60_000 // settings.json theme -> prompt row colours
const TODOS_MS = 60_000 // todo/task files; also right after a todo/task tool call
const PR_TTL_MS = 120_000 // gh pr view per branch (GitHub remotes only, not on main/master)
const KICK_MS = 400 // coalesces bursts of events into one tick

const PALETTE: Record<string, number[]> = {
  dim: [153, 153, 153], white: [204, 204, 204], red: [220, 90, 90], green: [80, 200, 80], yellow: [255, 193, 7],
  orange: [215, 119, 87], blue: [177, 185, 249], cyan: [72, 150, 140], magenta: [175, 135, 255],
}
const colour = (name: string) => (s: unknown) => `\x1b[38;2;${PALETTE[name]!.join(';')}m${s}\x1b[0m`
const dim = colour('dim'), white = colour('white'), red = colour('red'), green = colour('green')
const yellow = colour('yellow'), orange = colour('orange'), blue = colour('blue'), cyan = colour('cyan')
const magenta = colour('magenta')
const link = (url: string, text: string) => `\x1b]8;;${url}\x07${text}\x1b]8;;\x07`
const width = (s: string) =>
  [...s.replace(/\x1b\]8;;.*?\x07/g, '').replace(/\x1b\[[0-9;]*m/g, '')].reduce(
    (n, ch) => n + ((ch.codePointAt(0) ?? 0) >= 0x1f300 ? 2 : 1), 0)
const clip = (s: string, max: number) => { const c = [...s]; return c.length > max ? c.slice(0, Math.max(0, max - 1)).join('') + '…' : s }

function duration(secs: number) {
  secs = Math.max(0, Math.round(secs))
  if (secs < 60) return '<1m'
  const d = Math.floor(secs / 86400), h = Math.floor((secs % 86400) / 3600), m = Math.floor((secs % 3600) / 60)
  if (d) return h ? `${d}d ${h}h` : `${d}d`
  if (h) return m ? `${h}h ${m}m` : `${h}h`
  return `${m}m`
}

// ---- module state (refilled by the first tick after a reload) ----
let home = ''
let claudeDir = ''
let dataDir = ''
let sid = ''
let transcript = ''
let agentType = ''
let version = '' // this mod's, from plugin.json, drawn dim after the resume command
let effort = '' // from turn.step (the main loop's requests); seeded from CLAUDE_CODE_EFFORT_LEVEL / settings effortLevel
let lastCwd = ''
let lastModel = ''
let gitBusy = false
let gitResult: { branch: string; ahead: number; behind: number; dirty: number } | null = null
let gitDir = ''
let activity = true // something may have changed files: refresh git on the next tick
let todosDirty = true
let prompt = { text: '', at: 0 }
let ticking = false
let seeded = false
let kickTimer: { cancel(): void } | null = null
let lastViewJson = ''
const dueAt: Record<string, number> = {}
// True when `key` was last done over `ms` ago (and marks it done now).
const due = (key: string, ms: number, now: number) => (now - (dueAt[key] ?? -Infinity) >= ms ? ((dueAt[key] = now), true) : false)
const cached: {
  todos: number; badge: string; name: string; style: View['style']
  worktree: { cwd: string; name: string }; repo: { cwd: string; github: boolean }
  pr: { key: string; at: number; text: string }; prBusy: boolean
} = { todos: 0, badge: '', name: '', style: null, worktree: { cwd: '', name: '' }, repo: { cwd: '', github: false }, pr: { key: '', at: 0, text: '' }, prBusy: false }

async function readJson($: any, path: string): Promise<any> {
  try { return JSON.parse(String(await $.fs.read(path))) } catch { return null }
}

async function init($: any) {
  if (sid) return
  home = String((await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME')) ?? '').replace(/\\/g, '/')
  claudeDir = `${home}/.claude`
  const custom = await $.env.get('CLAUDE_TOOLS_DATA')
  const oneDrive = `${home}/OneDrive`
  dataDir = custom || ((await $.fs.exists(oneDrive).catch(() => false)) ? `${oneDrive}/claude` : `${claudeDir}/tools-data`)
  try { sid = String(await $.session.id()) } catch {}
  try { transcript = (await $.session.info()).transcriptPath || '' } catch {}
  if (!sid && transcript) sid = transcript.split(/[\\/]/).pop()!.replace(/\.jsonl$/, '')
  sid = sid.replace(/[^\w-]/g, '')
  try { agentType = (await $.session.info()).agentType || '' } catch {}
  try { version = String(JSON.parse(String(await $.fs.read(`${$.plugin.root}/.claude-plugin/plugin.json`))).version ?? '') } catch {}
  const envEffort = String((await $.env.get('CLAUDE_CODE_EFFORT_LEVEL').catch(() => '')) ?? '')
  if (envEffort && !/^(unset|auto)$/i.test(envEffort)) effort ||= envEffort
  else effort ||= String((await readJson($, `${claudeDir}/settings.json`))?.effortLevel ?? '')
}

// The TICK_MS loop. A hot reload (e.g. a cswap account switch) stops `every` and resets this flag, and
// session.start doesn't fire again, so any hook that runs (render, kick) restarts it.
let timerOn = false
function ensureTimer($: any) {
  if (timerOn) return
  try { $.clock.every(TICK_MS, () => { tick($) }); timerOn = true } catch {}
}

// Runs fn after KICK_MS unless a run is already queued: many events in a burst make one tick.
function kick($: any) {
  ensureTimer($)
  if (kickTimer) return
  kickTimer = $.clock.after(KICK_MS, () => { kickTimer = null; tick($) })
}

function shortDir(dir: string) {
  const sep = dir.includes('\\') ? '\\' : '/'
  let p = dir.split(/[\\/]/).join(sep)
  const h = home.split(/[\\/]/).join(sep)
  if (p.toLowerCase() === h.toLowerCase()) return '~'
  if (h && p.toLowerCase().startsWith(h.toLowerCase() + sep)) p = '~' + p.slice(h.length)
  if (p.length <= DIR_MAX) return p
  const parts = p.split(sep)
  for (let keep = Math.min(3, parts.length - 1); keep >= 1; keep--) {
    const short = '…' + sep + parts.slice(-keep).join(sep)
    if (short.length <= DIR_MAX) return short
  }
  return '…' + p.slice(-(DIR_MAX - 1))
}

const projectName = (cwd: string) => {
  const p = cwd.replace(/\\/g, '/')
  return p.toLowerCase() === home.toLowerCase() ? '~' : p.split('/').filter(Boolean).pop() || ''
}

// git status at most once per tick, never two at a time; a failure or timeout keeps the last good result.
async function refreshGit($: any, dir: string) {
  if (gitBusy) return
  gitBusy = true
  try {
    const r = await $.process.run(['git', '--no-optional-locks', '-C', dir, 'status', '--porcelain=v2', '--branch'],
      { cwd: dir, timeoutMs: GIT_TIMEOUT_MS })
    if (r.exitCode !== 0) { if (gitResult || gitDir !== dir) kick($); gitResult = null; gitDir = dir; return }
    const info = { branch: '', oid: '', ahead: 0, behind: 0, dirty: 0 }
    for (const line of String(r.stdout).split('\n')) {
      if (line.startsWith('# branch.head ')) info.branch = line.slice(14).trim()
      else if (line.startsWith('# branch.oid ')) info.oid = line.slice(13, 20)
      else if (line.startsWith('# branch.ab ')) {
        const m = line.match(/\+(\d+) -(\d+)/)
        if (m) [info.ahead, info.behind] = [Number(m[1]), Number(m[2])]
      } else if (line.trim() && !line.startsWith('#')) info.dirty++
    }
    if (info.branch === '(detached)') info.branch = info.oid
    const changed = gitDir !== dir || JSON.stringify(gitResult) !== JSON.stringify(info)
    gitResult = info
    gitDir = dir
    if (changed) kick($)
  } catch {
    if (gitDir !== dir) { gitResult = null; gitDir = dir } // timed out: keep the last good result for this folder
  } finally { gitBusy = false }
}

// Reduces a transcript user entry to one display line; '' for entries that aren't typed prompts.
function promptText(content: any): string {
  if (Array.isArray(content)) {
    if (content.some((b) => b?.type === 'tool_result')) return ''
    content = content.filter((b) => b?.type === 'text').map((b) => b.text).join('\n')
  }
  if (typeof content !== 'string') return ''
  const command = content.match(/<command-name>([^<]+)<\/command-name>/)
  if (command) {
    const args = content.match(/<command-args>([^<]*)<\/command-args>/)
    return `${command[1]} ${args ? args[1] : ''}`.trim()
  }
  const text = content.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim()
  if (!text || text.startsWith('<') || text.startsWith('[Request interrupted')) return ''
  return (text.split('\n')[0] ?? '').replace(/\s+/g, ' ').trim()
}

// Last typed prompt from the transcript's tail: only on load (a resumed session); after that prompt.submit sets it.
async function seedPrompt($: any) {
  if (seeded || !transcript || prompt.text) return
  seeded = true // once per load, found or not (a new session has no prompt yet)
  try {
    const { size } = await $.fs.stat(transcript)
    const start = Math.max(0, size - TAIL_BYTES)
    const lines = String(await $.fs.read(transcript, { offset: start, length: size - start })).split('\n')
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i] ?? ''
      if (!line.includes('"type":"user"') || line.includes('"toolUseResult"')) continue
      let entry: any
      try { entry = JSON.parse(line) } catch { continue }
      if (entry.type !== 'user' || entry.isSidechain || entry.isMeta) continue
      const text = promptText(entry.message?.content)
      if (text) { if (!prompt.text) prompt = { text, at: Date.parse(entry.timestamp) || 0 }; return }
    }
  } catch {}
}

async function procText($: any, now: number) {
  const st = await readJson($, `${claudeDir}/proc-watch/state.json`)
  if (!st) return '' // watcher never ran on this PC
  if (!st.updated || now - st.updated > PROC_STALE_S) return red('⚙  off')
  const own = (st.sessions || []).find((s: any) => s.sessionId === sid)?.count ?? 0
  const orphans = (st.orphans || []).length
  return '⚙  ' + white(own) + (orphans ? ' ' + orange(`+${orphans} orphan${orphans === 1 ? '' : 's'}`) : '')
}

async function progressLine($: any, nowMs: number) {
  try {
    const file = `${claudeDir}/progress/${sid}.txt`
    if (nowMs - (await $.fs.stat(file)).mtimeMs > PROGRESS_STALE_MS) return ''
    return localTimes((String(await $.fs.read(file)).split(/\r?\n/, 1)[0] ?? '').trim())
  } catch { return '' }
}

// Jobs write 24-hour "HH:MM"; show those clock times in the user's locale ("2:05 PM" in en-US).
let timeFmt: Intl.DateTimeFormat | null | undefined
function localTimes(line: string) {
  return line.replace(/\b([01]?\d|2[0-3]):([0-5]\d)\b(?!\s*[AaPp]\.?[Mm])(?!:\d)/g, (_m, h: string, mm: string) => {
    if (timeFmt === undefined) { try { timeFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }) } catch { timeFmt = null } }
    const H = Number(h)
    if (timeFmt) return timeFmt.format(new Date(2000, 0, 1, H, Number(mm)))
    return `${H % 12 || 12}:${mm} ${H < 12 ? 'AM' : 'PM'}`
  })
}

async function openTodos($: any) {
  let items: any[] = []
  try {
    const dir = `${claudeDir}/todos`
    let newest = '', at = -1
    for (const f of await $.fs.list(dir)) {
      if (!f.name.startsWith(`${sid}-`) || !f.name.endsWith('.json')) continue
      const m = (await $.fs.stat(`${dir}/${f.name}`)).mtimeMs
      if (m > at) [newest, at] = [f.name, m]
    }
    if (newest) items = (await readJson($, `${dir}/${newest}`)) || []
  } catch {}
  try {
    const dir = `${claudeDir}/tasks/${sid}`
    for (const f of await $.fs.list(dir)) if (f.name.endsWith('.json')) items.push(await readJson($, `${dir}/${f.name}`))
  } catch {}
  cached.todos = items.filter((t) => t?.status === 'pending' || t?.status === 'in_progress').length
}

const BASE_COLOURS: Record<string, Record<string, string>> = {
  dark: { text: 'rgb(255,255,255)', inactive: 'rgb(153,153,153)' },
  light: { text: 'rgb(0,0,0)', inactive: 'rgb(102,102,102)' },
}
const rgbParams = (c: unknown) => {
  const rgb = typeof c === 'string' && c.match(/rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)/)
  return rgb ? `2;${rgb[1]};${rgb[2]};${rgb[3]}` : ''
}
async function userMessageStyle($: any): Promise<View['style']> {
  const theme = (await readJson($, `${claudeDir}/settings.json`))?.theme
  if (typeof theme !== 'string' || !theme.startsWith('custom:')) return null
  const def = await readJson($, `${claudeDir}/themes/${theme.slice('custom:'.length)}.json`)
  const bg = rgbParams(def?.overrides?.userMessageBackground)
  if (!bg) return null
  const base = BASE_COLOURS[def.base] ?? BASE_COLOURS.dark!
  const fg = (key: string) => rgbParams(def.overrides[key]) || rgbParams(base[key])
  return { bg: `48;${bg}`, text: `38;${fg('text')}`, pointer: `38;${fg('inactive')}` }
}

// Undocumented: ~/.claude/sessions/<pid>.json is the live-session registry: an active /remote-control bridge
// (bridgeSessionId) and the session's name.
async function refreshSessionEntry($: any) {
  let latest: any = null
  try {
    const dir = `${claudeDir}/sessions`
    for (const f of await $.fs.list(dir)) {
      if (!f.name.endsWith('.json')) continue
      const s = await readJson($, `${dir}/${f.name}`)
      if (s?.sessionId === sid && (s.updatedAt ?? 0) >= (latest?.updatedAt ?? 0)) latest = s
    }
  } catch {}
  cached.badge = latest?.bridgeSessionId ? link(`https://claude.ai/code/${latest.bridgeSessionId}`, green('/rc')) : ''
  cached.name = latest?.name ? String(latest.name) : '' // any source: /rename, --name, auto title or folder-derived
}

// Worktree name: a folder under .claude/worktrees, or a linked worktree (its top folder's .git is a file pointing
// into <main>/.git/worktrees/<name>). Worked out once per directory.
async function refreshWorktree($: any, cwd: string) {
  if (cached.worktree.cwd === cwd) return
  let name = cwd.replace(/\\/g, '/').match(/\/\.claude\/worktrees\/([^/]+)/)?.[1] ?? ''
  if (!name) {
    let dir = cwd.replace(/\\/g, '/').replace(/\/+$/, '')
    for (let i = 0; i < 30 && dir; i++) {
      const st = await $.fs.stat(`${dir}/.git`).catch(() => null)
      if (st) {
        if (st.kind === 'file' && /[\\/]worktrees[\\/]/.test(String(await $.fs.read(`${dir}/.git`).catch(() => '')))) name = dir.split('/').pop() || ''
        break
      }
      const up = dir.replace(/\/[^/]*$/, '')
      if (up === dir) break
      dir = up
    }
  }
  cached.worktree = { cwd, name }
}

// Open PR for the branch, from gh, at most every PR_TTL_MS per branch, in the background.
async function refreshPr($: any, cwd: string, branch: string, now: number) {
  if (cached.repo.cwd !== cwd) {
    let remote = ''
    try { remote = (await $.session.repo())?.remote ?? '' } catch {}
    cached.repo = { cwd, github: /github\.com/i.test(remote) }
  }
  const key = `${cwd}|${branch}`
  if (!cached.repo.github || !branch || /^(main|master)$/.test(branch)) { cached.pr = { key, at: now, text: '' }; return }
  if (cached.prBusy || (cached.pr.key === key && now - cached.pr.at < PR_TTL_MS)) return
  cached.prBusy = true
  const old = cached.pr.key === key ? cached.pr.text : ''
  try {
    const r = await $.process.run(['gh', 'pr', 'view', '--json', 'number,url,state,isDraft,reviewDecision'], { cwd, timeoutMs: 8000 })
    let text = ''
    if (r.exitCode === 0) {
      const j = JSON.parse(String(r.stdout))
      if (j.state === 'OPEN') {
        const review = j.isDraft ? 'draft' : String(j.reviewDecision || '').toLowerCase().replace(/_/g, ' ')
        text = `PR ${j.url ? link(j.url, `#${j.number}`) : `#${j.number}`}` + (review ? dim(` ${review}`) : '')
      }
    }
    cached.pr = { key, at: now, text }
  } catch {
    cached.pr = { key, at: now, text: old } // gh missing, offline or timed out: keep what was shown, retry later
  } finally { cached.prBusy = false }
  if (cached.pr.text !== old) kick($)
}

const resetS = (r: { resetsAt?: string }) => (r.resetsAt ? Math.floor(Date.parse(r.resetsAt) / 1000) : null)

function rateText(label: string, r: any, now: number) {
  if (r?.percentUsed == null) return ''
  const pct = Math.round(r.percentUsed)
  const reset = resetS(r)
  const left = (reset ?? 0) - now
  if (reset != null && left <= 0) return ''
  return (pct > RATE_CRIT_PCT ? red : yellow)(`${label}: ${pct}%`) + (left > 0 ? dim(` (${duration(left)})`) : '')
}

const modelName = (m: string) => {
  const x = m.match(/^claude-([a-z]+)-(\d+)-(\d+)/i)
  return x ? `${x[1]!.charAt(0).toUpperCase()}${x[1]!.slice(1)} ${x[2]}.${x[3]}` : m
}

// ---- usage log, same format and place as usage/record.mjs (state ~/.claude/usage/current.json, also read by budget.mjs) ----
let recording = false
let queued: [any, string, string, number] | null = null // a reading that came in while one was being written
async function record($: any, usage: any, model: string, cwd: string, nowMs: number) {
  if (!sid || !usage?.rateLimits?.length) return
  if (recording) { queued = [usage, model, cwd, nowMs]; return }
  recording = true
  try {
    const now = Math.floor(nowMs / 1000)
    const statePath = `${claudeDir}/usage/current.json`
    const state = (await readJson($, statePath)) || {}
    const costs = (state._costs ||= {})
    const cost = usage.cost?.usd
    // A session whose cost rose since its last reading just talked to the API: a lower % from it is real (reset/credit).
    const fresh = typeof cost === 'number' && costs[sid] != null && cost > costs[sid]
    let costChanged = false
    if (typeof cost === 'number' && !(costs[sid] >= cost)) {
      costs[sid] = cost
      costChanged = true
      const ids = Object.keys(costs)
      if (ids.length > 50) for (const k of ids.slice(0, ids.length - 50)) delete costs[k]
    }
    const lines: any[] = []
    for (const r of usage.rateLimits) {
      if (r?.percentUsed == null || !r.kind) continue
      const win = r.kind
      const pct = Math.round(r.percentUsed * 10) / 10
      const reset = resetS(r)
      if (reset != null && reset <= now) continue
      if (reset != null && reset > now + 8 * 86400) continue
      const last = state[win]
      if (last && reset != null && last.reset != null) {
        if (reset < last.reset - JITTER_S) continue
        if (reset <= last.reset + JITTER_S && (fresh ? pct === last.pct : pct <= last.pct)) continue
      } else if (last && (fresh ? pct === last.pct : pct <= last.pct)) continue
      state[win] = { pct, reset }
      lines.push({ t: new Date(nowMs).toISOString(), win, pct, resets_at: reset, session: sid, project: projectName(cwd), model, cost })
    }
    if (!lines.length && !costChanged) return
    await $.fs.write(statePath, JSON.stringify(state))
    if (!lines.length) return
    // No append in $.fs: read, add and write back only if nobody else wrote meanwhile (other sessions log too).
    const log = `${dataDir}/usage/limits.jsonl`
    const add = lines.map((l) => JSON.stringify(l)).join('\n') + '\n'
    for (let attempt = 0; attempt < 5; attempt++) {
      let version = 0, old = ''
      try {
        const st = await $.fs.stat(log)
        version = st.version ?? 0
        for (let off = 0; off < st.size; off += CHUNK) old += String(await $.fs.read(log, { offset: off, length: CHUNK }))
      } catch {}
      if (old && !old.endsWith('\n')) old += '\n'
      const r = await $.fs.write(log, old + add, { ifVersion: version })
      if (r?.isWritten !== false) return
    }
  } catch {} finally {
    recording = false
    if (queued) { const q = queued; queued = null; record($, q[0], q[1], q[2], q[3]) }
  }
}

// ---- gather everything the status line shows ----
async function tick($: any) {
  if (ticking) return
  ticking = true
  try {
    await init($)
    const nowMs: number = await $.clock.now().catch(() => Date.now())
    const now = Math.floor(nowMs / 1000)
    const [cwd, model, usage, isFast, seen] = await Promise.all([
      $.session.cwd().catch(() => ''), $.session.model().catch(() => ''), $.session.usage().catch(() => null),
      read($, fastMode).catch(() => null), read($, effortSeen).catch(() => ''),
    ])
    if (seen && !effort) effort = seen
    lastCwd = cwd
    lastModel = model
    // git: right after activity, else every GIT_IDLE_MS; never two at once. Not awaited: a changed result kicks a redraw.
    if (cwd && (gitDir !== cwd || (activity && due('git', TICK_MS, nowMs)) || due('git', GIT_IDLE_MS, nowMs))) {
      activity = false
      dueAt.git = nowMs
      refreshGit($, cwd)
    }
    if (cwd && gitDir === cwd && gitResult?.branch) refreshPr($, cwd, gitResult.branch, nowMs)
    const work: Promise<unknown>[] = [seedPrompt($)]
    if (cwd) work.push(refreshWorktree($, cwd))
    if (due('sessions', SESSIONS_MS, nowMs)) work.push(refreshSessionEntry($))
    if (due('style', STYLE_MS, nowMs)) work.push(userMessageStyle($).then((st) => { cached.style = st }))
    if (todosDirty || due('todos', TODOS_MS, nowMs)) { todosDirty = false; dueAt.todos = nowMs; work.push(openTodos($)) }
    const [proc, progress] = await Promise.all([procText($, now), progressLine($, nowMs), ...work])

    const git = gitDir === cwd ? gitResult : null
    let gitText = ''
    if (git?.branch) {
      gitText = cyan(`⎇  ${git.branch} ${git.dirty ? '●' : '✓'}`)
      if (git.ahead) gitText += ' ' + green(`↑${git.ahead}`)
      if (git.behind) gitText += ' ' + red(`↓${git.behind}`)
    }
    let modelText = '🤖 ' + white(modelName(model) || 'Claude')
    if (effort) modelText += dim(` (${effort})`)
    if (isFast === true || /[-\s(]fast\b/i.test(model)) modelText += dim(' · ') + yellow('fast')
    if (agentType) modelText += dim(' · ') + agentType
    const pctUsed = usage?.context?.percent
    let context = '🧠 ' + white('CR: --%')
    if (pctUsed != null) {
      const left = Math.max(0, Math.min(100, Math.round(100 - pctUsed)))
      context = '🧠 ' + (left < CTX_CRIT_LEFT ? red : left < CTX_WARN_LEFT ? orange : white)(`CR: ${left}%`)
    }
    const limits = usage?.rateLimits ?? []
    const rates = [
      rateText('5h', limits.find((r: any) => r.kind === 'five_hour'), now),
      rateText('7d', limits.find((r: any) => r.kind === 'seven_day'), now),
    ].filter(Boolean)
    const cache = usage?.promptCache
    let cacheText = ''
    if (cache) {
      const ttl = ((cache.expiresAt ?? 0) - nowMs) / 1000
      cacheText = cache.isWarm && ttl > 0 ? `cache ${green('●')} ${duration(ttl)}` : `cache ${dim('○ cold')}`
    }
    const cost = usage?.cost?.usd
    const prText = cached.pr.key === `${cwd}|${git?.branch ?? ''}` ? cached.pr.text : ''
    const wt = cached.worktree.cwd === cwd ? cached.worktree.name : ''
    const segments = ([
      cwd && { pri: 9, text: '📁 ' + blue(shortDir(cwd)) },
      gitText && { pri: 8, text: gitText },
      { pri: 11, text: modelText },
      { pri: 10, text: context },
      cached.todos > 0 && { pri: 6, text: '📋 ' + yellow(cached.todos) },
      rates.length && { pri: 7, text: '📊 ' + rates.join(' ') },
      cacheText && { pri: 4, text: cacheText },
      cost > 0 && { pri: 3, text: '💰 ' + white(`$${cost.toFixed(2)}`) },
      prText && { pri: 5, text: prText },
      wt && { pri: 1, text: '🌳 ' + green(wt) },
      proc && { pri: 2, text: proc },
    ] as (Segment | false | '' | 0)[]).filter(Boolean) as Segment[]

    const next: View = {
      prompt: prompt.text, segments, badge: cached.badge, progress: String(progress ?? ''),
      name: cached.name, sessionId: sid, version, style: cached.style,
    }
    // Only a change redraws: an idle session's view is mostly the same tick after tick.
    const json = JSON.stringify(next)
    if (json !== lastViewJson) {
      lastViewJson = json
      await update($, view, () => next)
    }
  } catch {} finally { ticking = false }
}

// Drops the lowest-priority segments until the line fits.
function fit(segments: Segment[], max: number) {
  const kept = [...segments]
  const total = () => kept.reduce((n, s) => n + width(s.text), 0) + SEP.length * Math.max(0, kept.length - 1)
  while (kept.length > 1 && total() > max) {
    let lowest = 0
    for (let i = 1; i < kept.length; i++) if (kept[i]!.pri <= kept[lowest]!.pri) lowest = i
    kept.splice(lowest, 1)
  }
  return kept.map((s) => s.text).join(SEP)
}

export function layout(v: View, columns: number, maxRows: number): string {
  const max = Math.max(20, columns)
  const room = v.badge ? max - width(v.badge) - 2 : max
  let line1 = fit(v.segments, room)
  if (v.badge) line1 += ' '.repeat(Math.max(2, max - width(line1) - width(v.badge))) + v.badge

  let promptRow = ''
  if (v.prompt) {
    const shown = clip(v.prompt, max - 3)
    const fill = ' '.repeat(Math.max(1, max - 2 - width(shown)))
    promptRow = v.style
      ? `\x1b[${v.style.bg};${v.style.pointer}m❯ \x1b[${v.style.text}m${shown}${fill}\x1b[0m`
      : `${magenta('❯')} ${dim(shown)}`
  }
  const progressRow = v.progress ? '⏳ ' + white(clip(v.progress, max - 3)) : ''
  let sessionRow = ''
  if (v.sessionId) {
    const label = v.name ? dim('Session: ') + magenta(v.name) : ''
    const resume = dim(`claude --resume ${v.sessionId}`)
    const ver = v.version ? `v${v.version}` : '' // flush left, under the folder
    const space = max - width(resume) - 2 - width(label)
    const pad = Math.max(ver ? ver.length + 2 : 0, Math.min(Math.floor((max - width(label)) / 2), space))
    // Leading whitespace is trimmed when drawn, so the padding starts with a blank Braille cell (U+2800).
    sessionRow = (ver ? dim(ver) + ' '.repeat(pad - ver.length) : pad ? '⠀' + ' '.repeat(pad - 1) : '') + label +
      ' '.repeat(Math.max(2, max - pad - width(label) - width(resume))) + resume
  }
  // Short on rows: keep the status line, then progress, then the prompt, then the session row.
  const rows = [
    { order: 0, keep: 2, text: promptRow }, { order: 1, keep: 0, text: line1 },
    { order: 2, keep: 1, text: progressRow }, { order: 3, keep: 3, text: sessionRow },
  ].filter((r) => r.text)
  const kept = [...rows].sort((a, b) => a.keep - b.keep).slice(0, Math.max(1, maxRows))
  return rows.filter((r) => kept.includes(r)).map((r) => r.text).join('\n')
}

export const register: Register = (on) => {
  on('session.start', async ($, e, next) => {
    const out = await next(e)
    ensureTimer($)
    await tick($)
    try { const u = await $.session.usage(); await record($, u, lastModel, lastCwd, await $.clock.now()) } catch {}
    return out
  })

  // Replaces the old UserPromptSubmit --record-prompt hook: the prompt shows at once.
  on('prompt.submit', async ($, e, next) => {
    const text = e.command ? `/${e.command.name.replace(/^\//, '')} ${e.command.args ?? ''}`.trim() : promptText(e.text)
    if (text && !e.isMeta) { prompt = { text, at: Date.now() }; activity = true; tick($) }
    return next(e)
  })

  // Usage moved (a response came back): redraw soon, and log 5h/7d like usage/record.mjs.
  on('session.measure', async ($, e, next) => {
    kick($)
    record($, { rateLimits: e.rateLimits, cost: e.cost }, lastModel, lastCwd, await $.clock.now().catch(() => Date.now()))
    return next(e)
  })

  // A tool may have changed files (git) or the todo list: refresh those on the next tick.
  on('tool.call', async ($, e, next) => {
    const out = await next(e)
    activity = true
    if (/todo|task/i.test(String(e.tool))) todosDirty = true
    kick($)
    return out
  })

  on('turn.complete', async ($, e, next) => { activity = true; kick($); return next(e) })

  // Effort in force for the main loop's requests (the old status line's "(high)").
  on('turn.step', async function* ($, e, next) {
    if (e.agentId === undefined && e.effort != null && String(e.effort) !== effort) {
      effort = String(e.effort); const v = effort
      update($, effortSeen, () => v).catch(() => {}); kick($)
    }
    return yield* next(e)
  })

  // /fast: no API reads fast mode, so the mod follows the command's answer ("on"/"off"), kept in $.state.
  on('command.run', { command: 'fast' }, async ($, e, next) => {
    const out = await next(e)
    const said = `${e.args} ${out?.text ?? ''}`
    const prev = await read($, fastMode)
    const now = /\b(off|disabled?)\b/i.test(said) ? false : /\b(on|enabled?)\b/i.test(said) ? true : !prev
    await update($, fastMode, () => now)
    kick($)
    return out
  })

  let memo = { json: '', columns: 0, rows: 0, text: '' }
  on('ui.render', { component: 'StatusLine' }, async ($, e, next) => {
    if (!timerOn) kick($)
    const v = await read($, view)
    if (!v) return next(e)
    const rows = Math.min(4, e.props.maxRows)
    if (memo.json !== lastViewJson || memo.columns !== e.props.columns || memo.rows !== rows) {
      memo = { json: lastViewJson, columns: e.props.columns, rows, text: layout(v, e.props.columns, rows) }
    }
    return next({ ...e, props: { ...e.props, text: memo.text } })
  })
}
