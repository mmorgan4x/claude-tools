import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

// rc-follow: when this session has Remote Control on (/remote-control) and the
// logged-in account changes under it (cswap switch), Claude Code drops the
// bridge. This re-runs /remote-control so the session reappears on the phone
// under the new account. Cheap: one stat of ~/.claude.json every TICK_MS, a
// parse only when it changed. Sessions count as having Remote Control when you
// ran /remote-control in them, or when remoteControlAtStartup is on.

const TICK_MS = 5000
const SETTLE_MS = 12000 // Claude needs ~10 s to drop the old bridge; sooner lands on its "isn't connected" dialog

const rcOn = atom({ plugin: 'rc-follow', key: 'rcOn' } as const, false)
const account = atom({ plugin: 'rc-follow', key: 'account' } as const, '')
const chromeUsed = atom({ plugin: 'rc-follow', key: 'chromeUsed' } as const, false)
const chromeAccount = atom({ plugin: 'rc-follow', key: 'chromeAccount' } as const, '')

const CHROME = 'claude-in-chrome'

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

// Claude in Chrome after a switch: the call redials the server; the extension
// only pairs again when Chrome's claude.ai sign-in matches the new account,
// which a mod can't do, so say what to do when no browser answers.
async function chromeFollow($: any, now: string) {
  if (!(await read($, chromeUsed))) return
  const was = await read($, chromeAccount)
  if (!was) return void (await update($, chromeAccount, () => now))
  if (was === now) return
  await update($, chromeAccount, () => now)
  let text = ''
  try {
    const r: any = await $.mcp.call(CHROME, 'list_connected_browsers')
    text = (r?.content ?? []).map((c: any) => c?.text ?? '').join(' ')
    if (r?.isError) throw new Error(text)
  } catch (err) {
    text = 'error: ' + String(err)
  }
  if (/error|no (connected )?browsers|not connected|\[\]/i.test(text) || !text.trim())
    $.ui.toast(`Claude in Chrome: no browser after switch. Sign the extension in to ${email || 'the new account'}, then /mcp > ${CHROME} > Reconnect`)
  else $.ui.toast('Claude in Chrome reconnected')
}

async function tick($: any) {
  if (busy) return
  busy = true
  try {
    const now = await readAccount($)
    if (now) await chromeFollow($, now).catch(() => {})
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

// A hot reload (a cswap switch reloads mods) stops `every` and resets this flag, and
// session.start doesn't fire again, so every hook below restarts the loop.
let timerOn = false
let toolOn = false
function ensureTimer($: any) {
  if (!toolOn) { toolOn = true; registerTool($).catch(() => { toolOn = false }) }
  if (timerOn) return
  try { $.clock.every(TICK_MS, () => void tick($)); timerOn = true } catch {}
}

// remote_control: Claude turns Remote Control on when asked ("rc now"). Runs when the turn ends,
// like a typed /remote-control, and marks the session so later account switches follow it.
let rcQueued = false
async function registerTool($: any) {
  await $.tool.register({
    name: 'remote_control',
    description: 'Turn Remote Control on (or back on) for this session, as if the user typed /remote-control. ' +
      'Use when the user or another of their sessions asks to "rc", reconnect Remote Control, or show this session on the phone. ' +
      'It runs when this turn ends; end your turn after calling it.',
    inputSchema: { type: 'object', properties: {} },
  })
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const r = await next(e)
    ensureTimer($)
    return r
  })
  on('tool.run', { tool: /^mcp__rc-follow__remote_control$/ }, async ($) => {
    rcQueued = true
    return { result: 'Remote Control queued: /remote-control runs when this turn ends. End your turn now.' }
  })
  on('prompt.submit', async ($, e, next) => { ensureTimer($); return next(e) })
  on('turn.complete', async ($, e, next) => {
    ensureTimer($)
    const out = await next(e)
    if (e.agentId !== undefined || !rcQueued) return out
    rcQueued = false
    if (e.isAborted) return out
    $.clock.after(1000, async () => {
      try {
        await update($, rcOn, () => true)
        if (current) await update($, account, () => current)
        await $.command.run({ command: 'remote-control', args: await sessionTitle($) })
        $.ui.toast('Remote Control on')
      } catch (err) { $.ui.toast(`rc-follow: /remote-control failed (${String(err).slice(0, 120)})`) }
    })
    return out
  })
  on('session.measure', async ($, e, next) => { ensureTimer($); return next(e) })

  // remember that this session uses Claude in Chrome
  on('tool.call', async ($, e, next) => {
    ensureTimer($)
    if (String(e.tool).startsWith(`mcp__${CHROME}__`) && !(await read($, chromeUsed))) {
      await update($, chromeUsed, () => true)
      await update($, chromeAccount, () => current)
    }
    return next(e)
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
