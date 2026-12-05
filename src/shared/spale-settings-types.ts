export interface ProviderSettings {
  ai: 'claude-code-max' | 'anthropic-api' | 'openai-api' | 'local' | 'none';
  localEndpoint?: string;
  localModel?: string;
  aiModels?: Partial<Record<'anthropic-api' | 'openai-api' | 'local' | 'claude-code-max', string>>;
  aiModelsSeen?: string[];
}


export interface TraySettings {
  enabled: boolean;
  minimizeToTrayOnClose: boolean;
  startOnStartup: boolean;
  startMinimized: boolean;
  detailedNotifications: boolean;
}


export const SHORTCUT_IDS = ['openClaudeTerminal', 'toggleOverlay'] as const;

export type ShortcutId = (typeof SHORTCUT_IDS)[number];

export type ShortcutMap = Record<ShortcutId, string>;


export interface OverlaySettings {
  enabled: boolean;
}


export interface SpaleNotificationPrefs {
  perTypeEnabled: Record<string, boolean>;
}


export interface SpaleStudioSettings {
  providers: ProviderSettings;
  tray: TraySettings;
  shortcutMap: ShortcutMap;
  notifPrefs: SpaleNotificationPrefs;
  overlay: OverlaySettings;
}


export const DEFAULT_SPALE_SETTINGS: SpaleStudioSettings = {
  providers: {
    ai: 'claude-code-max',
    localEndpoint: '',
    localModel: '',
  },
  tray: {
    enabled: true,
    minimizeToTrayOnClose: false,
    startOnStartup: false,
    startMinimized: false,
    detailedNotifications: false,
  },
  shortcutMap: {
    openClaudeTerminal: 'Ctrl+Shift+C',
    toggleOverlay: 'Alt+`',
  },
  notifPrefs: {
    perTypeEnabled: {},
  },
  overlay: {
    enabled: false,
  },
};
