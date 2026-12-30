import type { Register } from 'claude-code'

// session-ids: lets a session be addressed by its session ID. Claude Code keeps
// a registry of live sessions in <config>/sessions/<pid>.json with sessionId and
// the name SendMessage/ListAgents use; this maps one to the other.

type Live = { sessionId: string; name: string; cwd: string }

const ID = /^(?:bridge:)?([0-9a-f]{8}(?:-[0-9a-f]{4}){0,3}(?:-[0-9a-f]{0,12})?)$/i

async function sessionsDir($: any): Promise<string> {
  // <config>/projects/<project>/<sid>.jsonl -> <config>/sessions
  const tp: string = (await $.session.info().catch(() => ({ transcriptPath: '' }))).transcriptPath
  if (!tp) return ''
  return `${tp.replace(/\\/g, '/').split('/').slice(0, -3).join('/')}/sessions`
}

async function liveSessions($: any): Promise<Live[]> {
  const dir = await sessionsDir($)
  if (!dir) return []
  const entries = await $.fs.list(dir).catch(() => [])
  const out: Live[] = []
  for (const f of entries) {
    if (f.kind !== 'file' || !/^\d+\.json$/.test(f.name)) continue
    try {
      const d = JSON.parse(await $.fs.read(`${dir}/${f.name}`))
      if (d.sessionId && d.name) out.push({ sessionId: String(d.sessionId), name: String(d.name), cwd: String(d.cwd ?? '') })
    } catch {}
  }
  return out
}

export const register: Register = on => {
  on('tool.call', { tool: 'SendMessage' }, async ($, e, next) => {
    const to = String((e as any).to ?? '').trim()
    const m = ID.exec(to)
    if (!m) return next(e)
    const prefix = (m[1] ?? '').toLowerCase()
    const hits = (await liveSessions($)).filter(s => s.sessionId.toLowerCase().startsWith(prefix))
    if (hits.length === 1) return next({ ...e, to: hits[0]!.name } as any)
    if (hits.length > 1) return { deny: `session-ids: ${to} matches ${hits.length} sessions (${hits.map(h => h.name).join(', ')}); give more of the ID or the name.` }
    return next(e) // not a live session ID: let SendMessage say so
  })

  on('tool.call', { tool: 'ListAgents' }, async ($, e, next) => {
    const ran: any = await next(e)
    if (ran.deny !== undefined) return ran
    const live = await liveSessions($)
    if (!live.length) return ran
    const lines = live.map(s => `${s.name} = ${s.sessionId}`).join('\n')
    return { ...ran, context: [...(ran.context ?? []), `Session IDs (SendMessage also accepts an ID or its first 8 characters):\n${lines}`] }
  })
}
