declare module 'claude-code' {
  interface PluginState {
    'rc-follow': {
      /** /remote-control was started in this session */
      rcOn: boolean
      /** accountUuid the session's Remote Control was last started under */
      account: string
      /** a claude-in-chrome tool was called in this session */
      chromeUsed: boolean
      /** accountUuid Claude in Chrome was last seen under */
      chromeAccount: string
    }
  }
}
export type RcFollow = true
