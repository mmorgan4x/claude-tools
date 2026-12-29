import { expect, test } from 'claude-code/testing'

const reg = {
  '111.json': { sessionId: '6006d3b1-0e7c-4fb2-9d7e-203b21c257bc', name: 'Quote schema vocab validation', cwd: 'C:/x' },
  '222.json': { sessionId: '28a69d1e-f423-4dbf-8c1c-23c92fb5fd1b', name: 'aq research', cwd: 'C:/x' },
}
function world(on: any) {
  const sent: string[] = []
  on('session.info', () => ({ value: { transcriptPath: 'C:/u/.claude/projects/p/s.jsonl' } }))
  on('fs.list', () => ({ value: Object.keys(reg).map(name => ({ name, kind: 'file', size: 1, mtimeMs: 1, isLink: false })) }))
  on('fs.read', (_: any, e: any) => ({ value: JSON.stringify((reg as any)[e.path.replace(/\\/g, '/').split('/').pop()]) }))
  on('tool.call', (_: any, e: any) => { if (e.tool === 'SendMessage') sent.push(e.to); return { result: 'ok' } })
  return sent
}

test('an ID or its prefix is sent to that session by name; names pass through', async ($, on) => {
  const sent = world(on)
  await $.tool.call({ tool: 'SendMessage', to: '28a69d1e-f423-4dbf-8c1c-23c92fb5fd1b', message: 'hi' } as any)
  await $.tool.call({ tool: 'SendMessage', to: '6006d3b1', message: 'hi' } as any)
  await $.tool.call({ tool: 'SendMessage', to: 'aq research', message: 'hi' } as any)
  expect(sent).toEqual(['aq research', 'Quote schema vocab validation', 'aq research'])
})

test('ListAgents gains the ID list', async ($, on) => {
  world(on)
  const r: any = await $.tool.call({ tool: 'ListAgents' } as any)
  expect(String(r.context?.[0])).toContain('aq research = 28a69d1e-f423-4dbf-8c1c-23c92fb5fd1b')
})
