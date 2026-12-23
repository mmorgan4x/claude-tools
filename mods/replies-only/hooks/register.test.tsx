import { expect, test } from 'claude-code/testing'

const base = { tool_use_id: 'r1', tool: 'Bash', input: { command: 'ls' }, output: { stdout: 'x', stderr: '', interrupted: false }, isRunning: false, isErrored: false, isInterrupted: false }
const group = { calls: [], isActive: false, isExpanded: false }
const isDrawn = async ($: any, component: string, props: object) => {
  const ui = await $.ui.mount({ plugin: 'replies-only', surface: 'terminal', component, requestId: 'r1', props })
  const hit = await ui.find({ type: 'Text', text: /engine/ })
  await ui.unmount()
  return !!hit
}

test('tool rows are hidden; ctrl+o and questions are not', async ($, on) => {
  on('ui.render', ($: any, e: any) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })
  for (const c of ['ToolUse', 'ToolResult']) {
    expect(await isDrawn($, c, base)).toBe(false)
    expect(await isDrawn($, c, { ...base, isErrored: true })).toBe(false)
    expect(await isDrawn($, c, { ...base, isExpanded: true })).toBe(true)
    expect(await isDrawn($, c, { ...base, tool: 'AskUserQuestion' })).toBe(true)
  }
  expect(await isDrawn($, 'ToolGroup', group)).toBe(false)
  expect(await isDrawn($, 'ToolProgress', { tool_use_id: 'r1', kind: 'background_hint' })).toBe(false)
  expect(await isDrawn($, 'ToolGroup', { ...group, isExpanded: true })).toBe(true)
  const message = (kind: string) => ({ text: 'hi', origin: { kind }, isExpanded: false })
  expect(await isDrawn($, 'UserMessage', message('task-notification'))).toBe(false)
  expect(await isDrawn($, 'UserMessage', message('composer'))).toBe(true)
})
