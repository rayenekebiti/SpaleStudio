import type { Plugin } from './catalogue';
import type { InstalledEntry } from './plugin-install';

export interface PluginInput {
  id: string;
  label: string;
  help: string;
  kind: 'file' | 'identifier';
  target: 'command' | 'env';
  field?: string;
  fileNames?: string[];
  homePath?: { windows: string; mac: string; linux: string };
}

export function validInput(input: PluginInput, value: string): boolean {
  if (!value || value.length > 2048 || /[\x00-\x1f\x7f"`$;&|<>^'!%(){}*?]/.test(value)) return false;
  if (input.kind === 'identifier') return /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(value);
  if (!/^(?:[A-Za-z]:[\\/]|\/(?!\/))/.test(value) || value.split(/[\\/]/).includes('..')) return false;
  return !input.fileNames || input.fileNames.includes(value.split(/[\\/]/).pop() ?? '');
}

export function initialInputs(plugin: Plugin, entry?: InstalledEntry | null): Record<string, string> {
  return Object.fromEntries((plugin.inputs ?? []).map(input => {
    const transport = plugin.transport;
    const value = input.target === 'command' ? entry?.command ?? (transport.kind === 'stdio' ? transport.launcher : undefined)
      : entry?.env[input.field!] ?? (transport.kind === 'stdio' ? transport.env?.[input.field!] : undefined);
    return [input.id, value && validInput(input, value) ? value : ''];
  }));
}

export function configuredPlugin(plugin: Plugin, values: Record<string, string>): Plugin | null {
  if (!plugin.inputs?.length) return plugin;
  if (plugin.inputs.some(input => !validInput(input, values[input.id]?.trim() ?? ''))) return null;
  if (plugin.transport.kind !== 'stdio') return null;
  const transport = { ...plugin.transport, env: { ...plugin.transport.env } };
  for (const input of plugin.inputs) {
    const value = values[input.id].trim();
    if (input.target === 'command') transport.launcher = value;
    else transport.env[input.field!] = value;
  }
  return { ...plugin, transport };
}

export function pluginForEntry(plugin: Plugin, entry?: InstalledEntry | null): Plugin {
  return configuredPlugin(plugin, initialInputs(plugin, entry)) ?? plugin;
}
