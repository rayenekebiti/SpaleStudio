export const HOOK_BUNDLE_REVISION = 'focus-hooks-2026-09-27';
export const HOOK_ADDONS = [
  { id: 'claude', name: 'Claude Code', capabilities: ['File reads and edits', 'Turn completion', 'Native subagents'] },
  { id: 'codex', name: 'Codex', capabilities: ['File tool observations (Codex 0.154+)', 'Turn completion'] },
  { id: 'opencode', name: 'OpenCode', capabilities: ['File reads and edits', 'Turn completion'] },
  { id: 'kimi', name: 'Kimi', capabilities: ['Session lifecycle', 'Turn completion'] },
  { id: 'cursor', name: 'Cursor', capabilities: ['Turn completion'] },
  { id: 'droid', name: 'Droid', capabilities: ['Turn completion', 'Notifications'] },
  { id: 'copilot', name: 'Copilot', capabilities: ['Turn completion'] },
  { id: 'antigravity', name: 'Antigravity', capabilities: ['Turn completion notifications'] },
] as const;
export type HookAddonId = typeof HOOK_ADDONS[number]['id'];
export type HookConfigurationState = 'current' | 'missing' | 'outdated' | 'conflict' | 'error';
export interface HookAddonStatus {
  id: string;
  name: string;
  cliAvailable: boolean;
  configuration: HookConfigurationState;
  state: HookConfigurationState | 'provider-missing';
  capabilities: string[];
  canCompose?: boolean;
  error?: string;
}
export interface HookAddonSnapshot {
  schema: 1;
  bundleRevision: string;
  available: boolean;
  nodeAvailable: boolean;
  error?: string;
  listener: { listening: boolean; error?: string };
  providers: HookAddonStatus[];
}
export interface HookAddonMutation { ok: boolean; error?: string; snapshot: HookAddonSnapshot }
