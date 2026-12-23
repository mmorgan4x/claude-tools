import { expect, test } from 'claude-code/testing'

const DIFF = { files: [{ filePath: 'a.csv', hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 2, lines: ['-a', '+b', '+c'] }] }] }
const result = (props: object) =>
  ({
    plugin: 'fold-output', surface: 'terminal', component: 'ToolResult', requestId: 'r1',
    props: { tool_use_id: 'r1', tool: 'Bash', isErrored: false, output: { stdout: 'x\ny', stderr: '', interrupted: false, bashEditDiff: DIFF }, ...props },
  }) as any

const engine = (on: any) =>
  on('ui.render', ($: any, e: any) => {
    const { Text } = $.ui.resolve(e)
    return <Text>{`engine ${e.props.input?.command ?? ''}`}</Text>
  })

test('shell output and its file diffs fold, and open on press', async ($, on) => {
  engine(on)
  const ui = await $.ui.mount(result({}))
  expect(JSON.stringify(await ui.find({ type: 'Button' }))).toContain('▸ show (2 lines, +2 −1)')
  expect(await ui.find({ type: 'Text', text: /engine/ })).toBeFalsy()
  await ui.press({ key: 't-r1' } as any)
  expect(await ui.find({ type: 'Text', text: /engine/ })).toBeTruthy()
  await ui.unmount()
})

test('errors and ctrl+o are left alone', async ($, on) => {
  engine(on)
  for (const p of [{ isErrored: true }, { isExpanded: true }, { tool: 'AskUserQuestion' }]) {
    const ui = await $.ui.mount(result(p))
    expect(await ui.find({ type: 'Text', text: /engine/ })).toBeTruthy()
    await ui.unmount()
  }
})

test('a shell row shows its description', async ($, on) => {
  engine(on)
  const ui = await $.ui.mount({
    plugin: 'fold-output', surface: 'terminal', component: 'ToolUse', requestId: 'r1',
    props: { tool_use_id: 'r1', tool: 'Bash', input: { command: 'ls -la', description: 'List files' }, isRunning: false, isErrored: false, isInterrupted: false },
  } as any)
  expect(await ui.find({ type: 'Text', text: /engine List files/ })).toBeTruthy()
  await ui.unmount()
})
