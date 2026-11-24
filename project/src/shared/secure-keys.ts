export type PluginKeyName = `pluginKey:${string}`;

export type SshPasswordName = `sshPassword:${string}`;

export type SecureKeyName =
  | 'anthropicApiKey'
  | 'openaiApiKey'
  | PluginKeyName
  | SshPasswordName;

export const SECURE_KEY_NAMES: readonly SecureKeyName[] = [
  'anthropicApiKey',
  'openaiApiKey',
] as const;

export type SecureKeyStatus = 'set' | 'unset' | 'invalid';
