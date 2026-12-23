export type IsFolding = boolean

declare module 'claude-code' {
  interface PluginState {
    'fold-output': { isFolding: IsFolding }
  }
}
