import type { ExtensionManifest, ExtensionPanelDef } from './types';

const registry = new Map<string, ExtensionManifest>();

export function registerExtension(manifest: ExtensionManifest): void {
  registry.set(manifest.id, manifest);
}

export function getExtensionManifest(id: string): ExtensionManifest | undefined {
  return registry.get(id);
}

export function getAllExtensionManifests(): ExtensionManifest[] {
  return Array.from(registry.values());
}

export function getExtensionPanel(
  component: string,
): { manifest: ExtensionManifest; panel: ExtensionPanelDef } | undefined {
  for (const manifest of registry.values()) {
    if (manifest.panel.component === component) return { manifest, panel: manifest.panel };
  }
  return undefined;
}

export function getExtensionPanelTitle(component: string): string | undefined {
  return getExtensionPanel(component)?.panel.title;
}
