import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

// rc-follow: when this session has Remote Control on (/remote-control) and the
// logged-in account changes under it (cswap switch), Claude Code drops the
// bridge. This re-runs /remote-control so the session reappears on the phone
// under the new account. Cheap: one stat of ~/.claude.json every TICK_MS, a
// parse only when it changed. Sessions count as having Remote Control when you
// ran /remote-control in them, or when remoteControlAtStartup is on.

const TICK_MS = 5000
const SETTLE_MS = 3000 // let the switch finish writing before reconnecting

const rcOn = atom({ plugin: 'rc-follow', key: 'rcOn' } as const, false)
const account = atom({ plugin: 'rc-follow', key: 'account' } as const, '')

let configFile = ''
let lastMtime = 0
let current = '' // accountUuid seen last
let email = ''
let atStartup = false // remoteControlAtStartup: every session starts Remote Control
let busy = false

async function findConfig($: any) {
  if (configFile) return
  const tp: string = (await $.session.info().catch(() => ({ transcriptPath: '' }))).transcriptPath
  if (!tp) return
  // <config>/projects/<project>/<sid>.jsonl; .claude.json sits in <config> when
  // CLAUDE_CONFIG_DIR is set, else next to it in the home folder
  const parts = tp.replace(/\\/g, '/').split('/')
  const cfg = parts.slice(0, -3).join('/')
  const inside = `${cfg}/.claude.json`
  configFile = (await $.fs.exists(inside).catch(() => false)) ? inside : `${parts.slice(0, -4).join('/')}/.claude.json`
}

async function readAccount($: any): Promise<string> {
  await findConfig($)
  if (!configFile) return current
  const st = await $.fs.stat(configFile).catch(() => null)
  if (!st || st.mtimeMs === lastMtime) return current
  lastMtime = st.mtimeMs
  try {
    const cfg = JSON.parse(await $.fs.read(configFile))
    atStartup = cfg.remoteControlAtStartup === true
    const a = cfg.oauthAccount ?? {}
    if (a.accountUuid) {
      current = String(a.accountUuid)
      email = String(a.emailAddress ?? '')
    }
  } catch {} // mid-write: try again next tick
  return current
}

// The session's title (/rename, else Claude's auto title) from the transcript's
// tail, so the reconnected phone session isn't a generic name: a reconnect after
// an account switch carries no history to title itself from.
async function sessionTitle($: any): Promise<string> {
  const tp: string = (await $.session.info().catch(() => ({ transcriptPath: '' }))).transcriptPath
  if (!tp) return ''
  const size = await $.fs.stat(tp).then((st: any) => st.size).catch(() => 0)
  const offset = Math.max(0, size - 512 * 1024)
  const text: string = await $.fs.read(tp, { offset, length: size - offset }).catch(() => '')
  let custom = ''
  let ai = ''
  for (const line of text.split('\n')) {
    if (!line.includes('-title"')) continue
    try {
      const d = JSON.parse(line)
      if (d.type === 'custom-title' && d.customTitle) custom = String(d.customTitle)
      if (d.type === 'ai-title' && d.aiTitle) ai = String(d.aiTitle)
    } catch {}
  }
  return (custom || ai).replace(/\s+/g, ' ').trim().slice(0, 80)
}

async function tick($: any) {
  if (busy) return
  busy = true
  try {
    const now = await readAccount($)
    if (!now || !(atStartup || (await read($, rcOn)))) return
    const was = await read($, account)
    if (!was) {
      await update($, account, () => now)
      return
    }
    if (was === now) return
    await $.clock.sleep(SETTLE_MS)
    if ((await readAccount($)) !== now) return // still moving; next tick
    await update($, account, () => now)
    await $.command.run({ command: 'remote-control', args: await sessionTitle($) })
    $.ui.toast(`Remote Control reconnected on ${email || 'the new account'}`)
  } catch (err) {
    $.ui.toast(`rc-follow: could not restart Remote Control (${String(err).slice(0, 120)})`)
  } finally {
    busy = false
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const r = await next(e)
    $.clock.every(TICK_MS, () => void tick($))
    return r
  })

  // the person (or the phone) starting Remote Control in this session
  on('command.run', { command: 'remote-control' }, async ($, e, next) => {
    const r = await next(e)
    if (e.origin.kind !== 'plugin') {
      await update($, rcOn, () => true)
      await update($, account, () => current)
    }
    return r
  })
}
