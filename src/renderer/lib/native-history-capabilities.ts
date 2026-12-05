export const supportsNativeHistoryVerification = (provider: string): boolean =>
  provider === 'claude' || provider === 'codex' || provider === 'opencode';
