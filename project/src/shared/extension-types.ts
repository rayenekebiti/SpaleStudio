export type ExtensionId = string;


export type ExtensionPermission =
  | 'shell.openExternal'
  | 'clipboard.write'
  | 'notifications';

export const EXTENSION_PERMISSIONS: readonly ExtensionPermission[] = [
  'shell.openExternal',
  'clipboard.write',
  'notifications',
];

export function isExtensionPermission(value: unknown): value is ExtensionPermission {
  return typeof value === 'string' && (EXTENSION_PERMISSIONS as readonly string[]).includes(value);
}

export const EXTENSION_PERMISSION_LABELS: Record<ExtensionPermission, string> = {
  'shell.openExternal': 'Open links in your web browser',
  'clipboard.write': 'Write to the system clipboard',
  notifications: 'Show notifications',
};

export interface ExtensionChannelRule {
  prefix: string;
  extensionId: ExtensionId;
  permission: ExtensionPermission;
}

export const EXTENSION_CHANNEL_RULES: readonly ExtensionChannelRule[] = [];

export const ENFORCED_EXTENSION_PERMISSIONS: readonly ExtensionPermission[] =
  EXTENSION_CHANNEL_RULES.map((r) => r.permission);

export function resolveExtensionChannel(channel: string): ExtensionChannelRule | undefined {
  if (typeof channel !== 'string') return undefined;
  for (const rule of EXTENSION_CHANNEL_RULES) {
    if (channel.startsWith(rule.prefix)) return rule;
  }
  return undefined;
}

export const EXTENSION_DENIED_NOT_INSTALLED = 'extension_not_installed' as const;
export const EXTENSION_DENIED_NO_PERMISSION = 'extension_permission_denied' as const;

export const SPALE_EXTENSION_SCHEMA = 1 as const;

export const SPALE_EXTENSION_FILE_EXT = 'spaleextension' as const;

export interface SpaleExtensionFile {
  spaleExtension: number;
  id: ExtensionId;
  name: string;
  version: string;
  description?: string;
  publisher?: string;
  icon?: string;
  iconColor?: string;
  permissions?: ExtensionPermission[];
}

export interface ExtensionCatalogEntry {
  id: ExtensionId;
  name: string;
  description: string;
  version: string;
  publisher: string;
  icon: string;
  iconColor: string;
  requires?: string[];
  permissions?: ExtensionPermission[];
}

export interface InstalledExtensionRecord {
  id: ExtensionId;
  enabled: boolean;
  installedAt: number;
  version?: string;
  source?: string;
  permissions?: ExtensionPermission[];
}

export interface ExtensionsSettings {
  installed: Record<ExtensionId, InstalledExtensionRecord>;
}

export const DEFAULT_EXTENSIONS_SETTINGS: ExtensionsSettings = {
  installed: {},
};

export interface ExtensionMutationResult {
  ok: boolean;
  error?: string;
  installed?: Record<ExtensionId, InstalledExtensionRecord>;
  installedId?: ExtensionId;
}

export interface ExtensionsSnapshot {
  available: ExtensionCatalogEntry[];
  installed: Record<ExtensionId, InstalledExtensionRecord>;
}
