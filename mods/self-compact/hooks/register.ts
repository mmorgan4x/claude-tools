import type { Register } from 'claude-code'

// Claude calls request_compact during a turn; when the main turn ends, the mod runs the same
// compaction /compact runs (with Claude's instructions), then sends a message so the work resumes.
// An interrupted turn (Esc) cancels the request: the person has taken over.

type Pending = { instructions?: string; resume: string }
let pending: Pending | undefined

const DESCRIPTION = [
  'Compact this conversation when the current turn ends, then continue automatically.',
  'Use it at a natural break in long work (a feature finished, committed, docs updated) when the context is getting large,',
  'instead of waiting for auto-compact to cut in mid-task. Save anything important to files first.',
  '`instructions`: what the summary must keep (the current goal, next steps, rules the user gave).',
  '`resume`: the message sent after compacting (default: continue where you left off).',
  'End your turn right after calling this.',
].join(' ')

// Context-size nudge: Claude can't see how big its context is, so it asked to compact far too
// late (often at 650k+). After each main-loop request, read the context size from its usage; once
// it passes NUDGE_AT, the next tool result carries a reminder, then again every NUDGE_STEP more.
const NUDGE_AT = 150_000
const NUDGE_STEP = 100_000
let ctxTokens = 0
let nextNudge = NUDGE_AT

export const register: Register = on => {
  on('turn.step', async function* ($, e, next) {
    const out = yield* next(e)
    if (e.agentId !== undefined || !out.usage) return out
    const u = out.usage
    ctxTokens = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0)
    if (ctxTokens < NUDGE_AT - 30_000) nextNudge = NUDGE_AT // compacted or fresh: re-arm
    return out
  })

  on('tool.call', async ($, e, next) => {
    const out = await next(e)
    if (e.agentId !== undefined || pending || ctxTokens < nextNudge || 'deny' in out && out.deny !== undefined) return out
    nextNudge = ctxTokens + NUDGE_STEP
    const k = Math.round(ctxTokens / 1000)
    const note = `Context is now ~${k}k tokens; every call re-reads all of it, and any gap over 1h re-caches it. ` +
      'At the next natural break (a step finished, committed), save notes and next steps to files, then call request_compact ' +
      '(or, if the task is done, suggest a fresh session). Keep tool output small meanwhile.'
    return { ...out, context: [...(out.context ?? []), note] }
  })

  on('session.start', async ($, e, next) => {
    await $.tool.register({
      name: 'request_compact',
      description: DESCRIPTION,
      inputSchema: {
        type: 'object',
        properties: {
          instructions: { type: 'string', description: 'What the compaction summary must keep.' },
          resume: { type: 'string', description: 'Message to send after compacting so work continues.' },
        },
      },
    })
    return next(e)
  })

  on('tool.run', { tool: 'mcp__self-compact__request_compact' }, ($, e) => {
    const input = e as unknown as { instructions?: unknown; resume?: unknown }
    pending = {
      instructions: typeof input.instructions === 'string' && input.instructions.trim() ? input.instructions.trim() : undefined,
      resume: typeof input.resume === 'string' && input.resume.trim()
        ? input.resume.trim()
        : 'Context was compacted at your request. Continue where you left off.',
    }
    $.ui.status('compact queued for end of turn')
    return { result: 'Compaction scheduled: it runs when this turn ends, then the resume message is sent. End your turn now.' }
  })

  on('turn.complete', async ($, e, next) => {
    const out = await next(e)
    if (e.agentId !== undefined || !pending) return out
    const job = pending
    pending = undefined
    if (e.isAborted) { $.ui.status(undefined); $.ui.toast('self-compact: cancelled (turn interrupted)'); return out }
    $.clock.after(1000, async () => {
      // compact() rejects while a turn still runs: retry briefly.
      for (let i = 0; i < 20; i++) {
        try {
          const r = await $.session.compact(job.instructions ? { instructions: job.instructions } : {})
          $.ui.status(undefined)
          if (r && 'skip' in r && r.skip) { $.ui.toast(`self-compact: skipped (${String(r.skip)})`); return }
          await $.prompt.submit({ text: job.resume })
          return
        } catch {
          await $.clock.sleep(1500)
        }
      }
      $.ui.status(undefined)
      $.ui.toast('self-compact: could not compact (session stayed busy)')
    })
    return out
  })
}
