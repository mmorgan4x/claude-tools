export type GuardKind = 'twice' | 'offbranch' | 'both' | 'closed' | 'forked'

export type GuardInfo = {
  kind: GuardKind
  /** When the other live window started (ms), for twice/both. */
  otherStarted: number
  /** Replies another window added while this one sat idle. */
  foreign: number
  /** When the newest of those was written (ms). */
  lastForeign: number
  sessionId: string
  /** Parent session id when this window's resume forked the session; '' otherwise. */
  forkedFrom: string
}

declare module 'claude-code' {
  interface PluginState {
    'session-guard': {
      instanceId: string
      started: number
      info: GuardInfo | null
      dismissed: string
      /** this window's own turns [start, end] (end 0 while running); kept across hot reloads */
      turns: Array<[number, number]>
    }
  }
}
