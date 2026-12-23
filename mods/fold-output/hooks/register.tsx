// Folds tool output and diffs to one clickable line. Errors stay visible; ctrl+o still shows everything.
// Oxide has its own copy (Claude Chat extension, "Terminal look"), so this one stays off there.
import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

const isFolding = atom({ plugin: 'fold-output', key: 'isFolding' } as const, true)
const opened = atom({ plugin: 'fold-output', key: 'opened' } as const, [], { shape: 'opened-1' })

const ALWAYS_SHOWN = new Set(['AskUserQuestion', 'ExitPlanMode', 'TodoWrite'])
const SHELLS = new Set(['Bash', 'PowerShell'])

let isOxide = false

// "+added −removed" from an edit's structuredPatch, or from the files a shell command changed (bashEditDiff).
function diffCount(output: any): string | undefined {
  const files = output?.bashEditDiff?.files
  const hunks = Array.isArray(files) ? files.flatMap((f: any) => f?.hunks ?? []) : output?.structuredPatch
  if (!Array.isArray(hunks) || !hunks.length) return undefined
  let add = 0
  let del = 0
  for (const h of hunks)
    for (const l of h?.lines ?? []) {
      if (l.startsWith('+')) add++
      else if (l.startsWith('-')) del++
    }
  return `+${add} −${del}`
}

function lineCount(output: any): string | undefined {
  let n: unknown
  if (typeof output?.stdout === 'string' || typeof output?.stderr === 'string') {
    const text = [output.stdout, output.stderr].filter(Boolean).join('\n').trim()
    n = text ? text.split('\n').length : 0
  } else n = output?.file?.numLines ?? output?.numLines ?? output?.numFiles
  return typeof n === 'number' && n > 0 ? `${n} line${n === 1 ? '' : 's'}` : undefined
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    isOxide = ((await $.env.get('TERM_PROGRAM')) ?? '').toLowerCase() === 'oxide'
    if (!isOxide) await $.command.register({ name: 'fold', description: 'Hide or show coding details (ctrl+o shows everything)' })
    return next(e)
  })

  on('command.run', { command: 'fold' }, async $ => {
    const now = !(await read($, isFolding))
    await update($, isFolding, () => now)
    return { text: now ? 'Coding details hidden.' : 'Coding details shown.' }
  })

  // Shell rows show what the command does, not the command itself.
  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    const input = e.props.input as any
    if (isOxide || e.props.isExpanded || !SHELLS.has(e.props.tool) || !input?.description) return next(e)
    if (!(await read($, isFolding))) return next(e)
    return next({ ...e, props: { ...e.props, input: { ...input, command: input.description } } })
  })

  on('ui.render', { component: 'ToolResult' }, async ($, e, next) => {
    const { tool, tool_use_id: id, output, isErrored, isExpanded } = e.props
    if (isOxide || isExpanded || isErrored || ALWAYS_SHOWN.has(tool)) return next(e)
    if (!(await read($, isFolding))) return next(e)

    const { Box, Text, Button } = $.ui.resolve(e)
    const isOpen = (await read($, opened)).includes(id)
    const count = [lineCount(output), diffCount(output)].filter(Boolean).join(', ')
    const label = isOpen ? '▾ hide' : `▸ show${count ? ` (${count})` : ''}`
    const toggle = async () => {
      await update($, opened, l => (l.includes(id) ? l.filter(x => x !== id) : [...l, id].slice(-200)))
    }

    return (
      <Box flexDirection="column">
        <Box>
          <Text>{'  '}</Text>
          <Button key={`t-${id}`} label={label} plain dimColor onPress={toggle} />
        </Box>
        {isOpen ? await next(e) : null}
      </Box>
    )
  })
}
