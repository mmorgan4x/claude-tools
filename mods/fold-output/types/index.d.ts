export type Opened = string[]

declare module 'claude-code' {
  interface PluginState {
    'fold-output': {
      isFolding: boolean
      opened: Shaped<Opened>
    }
  }
}
