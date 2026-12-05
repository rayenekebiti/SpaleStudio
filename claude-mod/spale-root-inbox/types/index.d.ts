export type SpaleRootInboxOutcome = 'attempting' | 'accepted' | 'refused';
export type SpaleRootInboxRecord = { outcome: SpaleRootInboxOutcome; at: number; reason?: string };
declare module 'claude-code' {
  interface PluginState {
    'spale-root-inbox': { records: Record<string, SpaleRootInboxRecord> };
  }
}
