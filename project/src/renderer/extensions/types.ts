import type React from 'react';
import type { LucideIcon } from 'lucide-react';
import type { ExtensionPermission } from '../../shared/extension-types';

export interface ExtensionPanelDef {
  component: string;
  tabId: string;
  title: string;
  icon?: LucideIcon;
  iconColor?: string;
  render: (config?: Record<string, unknown>) => React.ReactNode;
}

export interface ExtensionSettingsSection {
  id: string;
  label: string;
  icon: LucideIcon;
  render: () => React.ReactNode;
}

export interface ExtensionManifest {
  id: string;
  name: string;
  description?: string;
  icon: LucideIcon;
  iconColor?: string;
  panel: ExtensionPanelDef;
  sidebarLabel?: string;
  settingsSection?: ExtensionSettingsSection;
  permissions?: ExtensionPermission[];
  notificationTypes?: string[];
  onActivate?: () => void;
}
