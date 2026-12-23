import type { Register } from 'claude-code'

// Usage budget as a mod. Same budget files as budget.mjs (set / show / clear stay there), but:
// - limits come straight from the session (session.measure), not the status-line log;
// - notes ride on tool results (like the PostToolUse hook did);
// - at the 5h pause the mod waits for the reset itself and then resumes the session (no background `budget.mjs wait`);
// - keep going: when a turn ends while the budget has a goal (and isn't paused), the mod prompts Claude to continue
//   after NUDGE_MS; typing "pause" / "stop" turns that off, "go" / "continue" / "resume" back on;
// - past stop7d every tool call is refused.
// Every decision is logged to budgets/<session>.mod.log (newest last) so a stall can be explained.
// While this mod handles a session it marks the budget file `handler: "mod"`, so the old hook stays quiet.

type Step = { cycle?: number; win?: string; at: number; say: string }
type Budget = {
  goal?: string; stop7d?: number | null; pause5h?: number | null; steps: Step[]
  cycles?: number[]; fired?: number[]; pausedCycle?: number | null; handler?: string
  pausedUntil?: number // epoch s of the 5h reset this budget is paused for
  keepGoing?: boolean // default on: an ended turn is followed by a nudge to continue
}
type Win = { pct: number; reset?: number }

const JITTER_S = 120
export const NUDGE_MS = 20_000 // after a turn ends: time for the person to start typing, else continue
const RETRY_MS = 15_000
const MAX_EMPTY = 2 // nudged turns in a row with no tool calls (blocked on the person): stop nudging

let sid: string | undefined
let dir = '' // ~/.claude/usage/budgets, set with sid
let five: Win | undefined
let seven: Win | undefined
let timer: { kind: 'resume' | 'nudge'; at: number; cancel: () => void } | undefined
let toolsThisTurn = 0
let emptyNudged = 0 // nudged turns in a row that did no work
let lastWasNudge = false
const logLines: string[] = []

const dur = (s: number) => {
  s = Math.max(0, Math.round(s))
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60)
  return h ? `${h}h ${m}m` : `${m}m`
}
const clockTime = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
const summary = (nowS: number) => {
  const p = (l: string, w?: Win) => (w ? `${l} ${Math.round(w.pct)}%` + (w.reset && w.reset > nowS ? ` (resets in ${dur(w.reset - nowS)})` : '') : `${l} ?`)
  return `${p('5h', five)} · ${p('7d', seven)}`
}
const nowMs = async ($: any): Promise<number> => { try { return await $.clock.now() } catch { return Date.now() } }

async function sessionId($: any): Promise<string | undefined> {
  if (sid) return sid
  try {
    const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME'))
    dir = `${String(home).replace(/\\/g, '/')}/.claude/usage/budgets`
    const { transcriptPath } = await $.session.info()
    sid = String(transcriptPath).split(/[\\/]/).pop()?.replace(/\.jsonl$/, '').replace(/[^\w-]/g, '')
  } catch {}
  return sid
}
async function load($: any): Promise<Budget | undefined> {
  const id = await sessionId($)
  if (!id) return undefined
  try { return JSON.parse(String(await $.fs.read(`${dir}/${id}.json`))) } catch { return undefined }
}
const save = async ($: any, b: Budget) => { try { await $.fs.write(`${dir}/${sid}.json`, JSON.stringify(b, null, 1)) } catch {} }
async function log($: any, line: string) {
  const t = new Date(await nowMs($)).toISOString().slice(11, 19)
  logLines.push(`${t} ${line}`)
  if (logLines.length > 60) logLines.splice(0, logLines.length - 60)
  if (sid) { try { await $.fs.write(`${dir}/${sid}.mod.log`, logLines.join('\n') + '\n') } catch {} }
}

function read(limits: { kind: string; percentUsed: number; resetsAt?: string }[]) {
  for (const l of limits) {
    const w: Win = { pct: l.percentUsed, reset: l.resetsAt ? Date.parse(l.resetsAt) / 1000 : undefined }
    if (l.kind === 'five_hour') five = w
    if (l.kind === 'seven_day') seven = w
  }
}

// Same rules as budget.mjs hook(): returns notes for Claude and whether to refuse tools.
export function evaluate(b: Budget, nowS: number): { notes: string[]; stop?: string } {
  b.cycles ??= []; b.fired ??= []; b.steps ??= []
  const over = !!five?.reset && five.reset <= nowS // stale figures from before a reset
  if (five?.reset && !over && !((b.cycles.at(-1) ?? 0) >= five.reset - JITTER_S)) b.cycles.push(five.reset)
  const cycle = over ? b.cycles.length + 1 : Math.max(1, b.cycles.length)
  const p5 = over ? 0 : five?.pct ?? 0, p7 = seven?.pct ?? 0
  if (b.stop7d != null && p7 >= b.stop7d)
    return { notes: [], stop: `Usage budget: 7-day usage at ${Math.round(p7)}% (stop at ${b.stop7d}%). Stop work and tell the user; they can clear the budget.` }
  const notes: string[] = []
  b.steps.forEach((s, i) => {
    if (b.fired!.includes(i)) return
    if (s.win === '7d') { if (p7 >= s.at) b.fired!.push(i), notes.push(s.say); return }
    const sc = s.cycle ?? 1
    if (sc < cycle) b.fired!.push(i)
    else if (sc === cycle && p5 >= s.at) b.fired!.push(i), notes.push(s.say)
  })
  // Paused already for this window = pausedUntil is this window's reset. (pausedCycle alone isn't enough: the old hook
  // and budget.mjs set write it without pausedUntil, and then the mod nudged on past the limit. Fixed 2026-11-27.)
  const pausedHere = !!b.pausedUntil && b.pausedUntil >= five!.reset! - JITTER_S
  if (b.pause5h != null && five?.reset && !over && p5 >= b.pause5h && !pausedHere) {
    b.pausedCycle = cycle
    b.pausedUntil = five.reset
    notes.push(`5h limit nearly used: finish the current small step, write brief progress notes, then end your turn. ` +
      `The budget mod resumes you automatically when the window resets at ${clockTime((five.reset + 60) * 1000)} (in ${dur(five.reset + 60 - nowS)}); tell the user both; do not run budget.mjs wait.`)
  }
  return { notes, stop: undefined }
}

function cancelTimer($: any) {
  if (!timer) return
  timer.cancel()
  timer = undefined
  try { $.ui.status(undefined) } catch {}
}
// One timer at a time: the resume after a 5h pause, or the keep-going nudge. Retries a busy session.
function schedule($: any, kind: 'resume' | 'nudge', at: number, now: number, text: () => string) {
  cancelTimer($)
  const fire = async (attempt: number) => {
    try {
      await $.prompt.submit({ text: text() })
      timer = undefined
      lastWasNudge = kind === 'nudge'
      try { $.ui.status(undefined) } catch {}
      await log($, `${kind}: submitted (attempt ${attempt})`)
    } catch (err: any) {
      await log($, `${kind}: submit failed (${err?.message || err}); retry in ${RETRY_MS / 1000}s`)
      if (attempt < 20) { const t = $.clock.after(RETRY_MS, () => fire(attempt + 1)); timer = { kind, at, cancel: () => t.cancel() } }
    }
  }
  const t = $.clock.after(Math.max(0, at - now), () => fire(1))
  timer = { kind, at, cancel: () => t.cancel() }
  try { $.ui.status(kind === 'resume' ? `budget: paused until ${clockTime(at)}` : `budget: continuing at ${clockTime(at)} (type to stay)`) } catch {}
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    try { read((await $.session.usage()).rateLimits ?? []) } catch {}
    const out = await next(e)
    const b = await load($)
    const now = await nowMs($)
    if (b && b.handler !== 'mod') { b.handler = 'mod'; await save($, b) }
    await log($, `loaded (goal ${b?.goal ? 'set' : 'none'}, keepGoing ${b?.keepGoing !== false}, pausedUntil ${b?.pausedUntil ? clockTime(b.pausedUntil * 1000) : '-'})`)
    // After a restart while paused: wait for the reset from here (the turn that paused is gone).
    if (b?.goal && b.pausedUntil && b.pausedUntil * 1000 > now) {
      schedule($, 'resume', (b.pausedUntil + 60) * 1000, now, () => resumeText(b))
      await log($, `resume scheduled for ${clockTime((b.pausedUntil + 60) * 1000)}`)
    } else if (b?.goal && b.keepGoing !== false) {
      // loaded mid-run (a reload, or Claude Code restarted): the turn that ended before isn't seen, so nudge from here
      schedule($, 'nudge', now + NUDGE_MS, now, () => nudgeText(b, now))
      await log($, `nudge at ${clockTime(now + NUDGE_MS)} (loaded with a goal)`)
    }
    return out
  })

  on('session.measure', async ($, e, next) => {
    read(e.rateLimits ?? [])
    return next(e)
  })

  // What the person types: "pause" / "stop" ends keep-going, "go" / "continue" / "resume" brings it back.
  // (The mod's own prompts don't pass through here.)
  on('prompt.submit', async ($, e, next) => {
    const text = String(e.text || '').trim()
    if (!(e as any).command && text) {
      cancelTimer($)
      emptyNudged = 0
      lastWasNudge = false
      const b = await load($)
      if (b?.goal) {
        const pause = /^(pause|stop|hold|wait|stop working|that's all|thats all)\b/i.test(text)
        const go = /^(go|continue|resume|keep going|keep working|carry on)\b/i.test(text)
        if (pause && b.keepGoing !== false) { b.keepGoing = false; await save($, b); await log($, `keep-going off ("${text.slice(0, 30)}")`); try { $.ui.status('budget: keep-going off (say "go" to resume)') } catch {} }
        if (go && b.keepGoing === false) { b.keepGoing = true; await save($, b); await log($, `keep-going on ("${text.slice(0, 30)}")`); try { $.ui.status(undefined) } catch {} }
      }
    }
    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    const b = await load($)
    if (!b) return next(e)
    const nowS = (await nowMs($)) / 1000
    const before = JSON.stringify(b)
    b.handler = 'mod'
    const { notes, stop } = evaluate(b, nowS)
    if (JSON.stringify(b) !== before) await save($, b)
    if (stop) { $.ui.status('budget: 7d cap reached'); return { deny: stop } }
    toolsThisTurn++
    const r = await next(e)
    if (!notes.length || r.deny !== undefined) return r
    $.ui.toast(`budget: ${notes[0]!.slice(0, 80)}`)
    return { ...r, context: [...(r.context ?? []), `[usage budget] ${summary(nowS)}. ${notes.join(' ')}`] }
  })

  on('turn.start', async ($, e, next) => {
    if ((e as any).agentId === undefined) {
      if (timer?.kind === 'nudge') cancelTimer($)
      toolsThisTurn = 0
    }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const out = await next(e)
    if (e.agentId !== undefined) return out
    const b = await load($)
    if (!b?.goal) return out
    const now = await nowMs($)
    {
      // the limits may have crossed pause5h since the last tool call: pause here rather than nudge
      const before = JSON.stringify(b)
      b.handler = 'mod'
      evaluate(b, now / 1000)
      if (JSON.stringify(b) !== before) await save($, b)
    }
    if (b.pausedUntil && b.pausedUntil * 1000 > now) {
      if (timer?.kind !== 'resume') schedule($, 'resume', (b.pausedUntil + 60) * 1000, now, () => resumeText(b))
      await log($, `turn ended while paused: resume at ${clockTime((b.pausedUntil + 60) * 1000)}`)
      return out
    }
    if (e.isAborted) { await log($, 'turn interrupted by the person: no nudge'); return out }
    if (b.keepGoing === false) { await log($, 'turn ended, keep-going off: no nudge'); return out }
    emptyNudged = lastWasNudge && toolsThisTurn === 0 ? emptyNudged + 1 : 0
    if (emptyNudged >= MAX_EMPTY) {
      await log($, `turn ended: ${emptyNudged} nudged turns without work, stopping nudges until the person types`)
      try { $.ui.status('budget: waiting for you (Claude said it is blocked)') } catch {}
      return out
    }
    schedule($, 'nudge', now + NUDGE_MS, now, () => nudgeText(b, now))
    await log($, `turn ended (${toolsThisTurn} tool calls): nudge at ${clockTime(now + NUDGE_MS)}`)
    return out
  })
}

const resumeText = (b: Budget) => `5h window has reset. Continue the usage budget${b.goal ? `: ${b.goal}` : ''}. Re-read your progress notes first.`
const nudgeText = (b: Budget, now: number) => `[usage budget] Keep going (${summary(now / 1000)}): ${b.goal}. Pick the next item from your notes / roadmap and keep working; don't end the turn after a report. If you are truly blocked on the user, say so in one line and end the turn.`
