// Shows only Claude's replies: tool rows, their output and diffs are not drawn. ctrl+o still shows everything.
// Oxide has its own version (Claude Chat extension, "Terminal look"), so this one stays off there.
import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

const isFolding = atom({ plugin: 'fold-output', key: 'isFolding' } as const, true)

// Rows that are for the person, not coding details.
const ALWAYS_SHOWN = new Set(['AskUserQuestion', 'ExitPlanMode', 'SendUserFile'])

let isOxide = false

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    isOxide = ((await $.env.get('TERM_PROGRAM')) ?? '').toLowerCase() === 'oxide'
    if (!isOxide) await $.command.register({ name: 'fold', description: 'Hide or show tool calls (ctrl+o shows everything)' })
    return next(e)
  })

  on('command.run', { command: 'fold' }, async $ => {
    const now = !(await read($, isFolding))
    await update($, isFolding, () => now)
    return { text: now ? 'Tool calls hidden.' : 'Tool calls shown.' }
  })

  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    if (isOxide || e.props.isExpanded || ALWAYS_SHOWN.has(e.props.tool) || !(await read($, isFolding))) return next(e)
    const { Box } = $.ui.resolve(e)
    return <Box />
  })

  on('ui.render', { component: 'ToolResult' }, async ($, e, next) => {
    if (isOxide || e.props.isExpanded || ALWAYS_SHOWN.has(e.props.tool) || !(await read($, isFolding))) return next(e)
    const { Box } = $.ui.resolve(e)
    return <Box />
  })

  on('ui.render', { component: 'ToolGroup' }, async ($, e, next) => {
    if (isOxide || e.props.isExpanded || !(await read($, isFolding))) return next(e)
    const { Box } = $.ui.resolve(e)
    return <Box />
  })
}
