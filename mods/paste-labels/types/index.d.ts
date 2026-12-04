/** label shown in the prompt box -> the full pasted text it stands for, oldest first */
export type PasteLabels = Record<string, string>

declare module 'claude-code' {
  interface PluginState {
    'paste-labels': { labels: PasteLabels }
  }
}
