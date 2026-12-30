export type Segment = { pri: number; text: string }

/** Everything the status line draws, gathered on a timer; the render hook only lays it out. */
export type View = {
  prompt: string
  segments: Segment[]
  badge: string
  progress: string
  name: string
  sessionId: string
  /** this mod's version (plugin.json), drawn dim after the resume command */
  version?: string
  /** SGR parameters of a user message in the active custom theme, or null. */
  style: { bg: string; text: string; pointer: string } | null
}

declare module 'claude-code' {
  interface PluginState {
    statusline: { view: View | null; fast: boolean | null; effort: string }
  }
}
