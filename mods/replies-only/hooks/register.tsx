// Shows only Claude's replies: tool rows, their output and diffs are not drawn. ctrl+o still shows everything.
// Oxide has its own version (Claude Chat extension, "Terminal look"), so this one stays off there.
import type { Register } from 'claude-code'

// Rows that are for the person, not coding details.
const ALWAYS_SHOWN = new Set(['AskUserQuestion', 'ExitPlanMode', 'SendUserFile'])

// A module variable, not $.state: every tool row waits for this hook, and a state read would slow each one.
let isHiding = true

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    if ((await $.env.get('TERM_PROGRAM'))?.toLowerCase() === 'oxide') isHiding = false
    else await $.command.register({ name: 'details', description: 'Show or hide tool calls (ctrl+o shows everything)' })
    return next(e)
  })

  on('command.run', { command: 'details' }, $ => {
    isHiding = !isHiding
    $.ui.invalidate('ui.render')
    return { text: isHiding ? 'Tool calls hidden.' : 'Tool calls shown.' }
  })

  on('ui.render', { component: ['ToolUse', 'ToolResult', 'ToolGroup', 'ToolProgress'] }, ($, e, next) => {
    const tool = 'tool' in e.props ? e.props.tool : ''
    if (!isHiding || ('isExpanded' in e.props && e.props.isExpanded) || ALWAYS_SHOWN.has(tool)) return next(e)
    const { Box } = $.ui.resolve(e)
    return <Box />
  })

  // "Background command ... completed" notices.
  on('ui.render', { component: 'UserMessage', props: { origin: { kind: 'task-notification' } } }, ($, e, next) => {
    if (!isHiding || e.props.isExpanded) return next(e)
    const { Box } = $.ui.resolve(e)
    return <Box />
  })
}
