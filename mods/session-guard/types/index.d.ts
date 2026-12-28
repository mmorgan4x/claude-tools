export type GuardKind = 'twice' | 'offbranch' | 'both' | 'closed'

export type GuardInfo = {
  kind: GuardKind
  /** When the other live window started (ms), for twice/both. */
  otherStarted: number
  /** Replies another window added while this one sat idle. */
  foreign: number
  /** When the newest of those was written (ms). */
  lastForeign: number
  sessionId: string
}

declare module 'claude-code' {
  interface PluginState {
    'session-guard': {
      instanceId: string
      started: number
      info: GuardInfo | null
      dismissed: string
    }
  }
}
